// The device hub: classifies each connected device by its `hello`, takes one sensor source,
// verifies and stores its readings, and forwards `D` lines to every display that is not the source.
//
// Transports: `serial` (USB) and `net` (a named or USB-paired station over Wi-Fi) carry live
// data; `tcp` and `pty` are test transports. One station may be attached over USB and Wi-Fi at
// once: it is one logical device, USB is preferred, and each reading is stored once.
//
// Honesty rules enforced here:
//   - a reading is accepted only after a `hello` (so we know whether the device is a simulator);
//   - anything from a test transport (tcp, pty) or from a device that ever said `sim: true` is a
//     fixture: its records, the health mode and the `D` lines it causes all say so;
//   - live and fixture records are separate series; the API serves one series at a time;
//   - nothing is synthesised, interpolated or repeated as new.

import { EventEmitter } from 'node:events';
import { parseHello, verifyReading, makeRecord, normaliseBoot, parseNetInfo } from './record.js';
import { QualityTracker } from './quality.js';
import { validateRecord } from './schema.js';

export const PROBE_FIRST_MS = 300; // first `?` this long after the port opens
export const PROBE_EVERY_MS = 1500; // then again at this interval
export const PROBE_TRIES = 6; // unanswered tries before an auto-discovered port is "not ours"
export const SILENT_PROBE_MS = 10000; // a classified device that says nothing for this long is asked `?` again
export const SILENT_DROP_MS = 45000; // and after this long (the hello period is 30 s) its port is closed and reopened
export const PAUSE_MS = 6000; // the bridge's own clock jumping by more than this means the process was paused (laptop sleep)
export const UNTIMED_MS = 1000; // readings handled this soon after a pause were waiting in the port: their time is unknown
export const DISPLAY_EVERY_MS = 1000;
export const STATUS_EVERY_MS = 5000;
const MAX_LINE = 1024;
const KNOWN_ERROR_CODES = ['checksum', 'cksum_off80', 'timeout', 'range'];
const LIVE_TRANSPORTS = ['serial', 'net'];

export class Hub extends EventEmitter {
  /**
   * @param {object} o
   * @param {{now: () => number}} o.clock
   * @param {import('./store.js').Store} o.store
   * @param {{id: string, label: string, indoor: boolean}} o.site
   * @param {boolean} [o.noDisplay]      do not send `D` lines
   * @param {boolean} [o.startFixture]   true when only the test transport is configured
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ clock, store, site, noDisplay = false, startFixture = false, log = () => {} }) {
    super();
    this.setMaxListeners(0); // one set of listeners per open event stream
    this.clock = clock;
    this.store = store;
    this.site = site;
    this.noDisplay = noDisplay;
    this.log = log;
    this.devices = new Map();
    this.source = null;
    // Which series the API serves: follows the current source; stays put when there is none.
    this.viewFixture = startFixture === true;
    this.tracker = new QualityTracker();
    this.startedMs = clock.now();
    this.lastDisplayMs = -Infinity;
    this.lastStatusMs = -Infinity;
    this.lastState = null;
    this.dirty = false;
    this.portStatus = () => [];
    this.paired = null; // { dev, ip, port, ssid }: the station paired over USB, set by the station manager
    // The search for a paired station whose address changed; the station manager replaces this.
    this.searchStatus = () => ({ state: 'idle', last_round_at: null, tried: 0, found_at: null, next_round_at: null, rounds_without_result: 0 });
    this.lastStored = null; // { boot, seq, fixture }: the newest reading stored, to store each one once
    this.counters = {
      lines_in: 0,
      non_json_lines: 0,
      json_errors: 0,
      oversize_lines: 0,
      unknown_type: 0,
      hello: 0,
      bad_hello: 0,
      records_valid: 0,
      records_rejected: 0,
      rejected: {},
      records_ignored_not_source: 0,
      device_errors: {},
      d_lines_sent: 0,
      devices_attached: 0,
      devices_detached: 0,
      boots_seen: 0,
      source_changes: 0,
      frac_gt9: 0,
      net_lines: 0,
      link_changes: 0,
      duplicates_other_link: 0,
      pauses: 0,
      internal_errors: 0,
    };
    this.lastInternalError = null;
    this.lastSeenMs = null;
    this.untimedUntilMs = -Infinity;
  }

  // ---- connections -------------------------------------------------------------------------

  /**
   * link: { id, path, transport: 'serial'|'net'|'pty'|'tcp', forced: boolean, write(text), expectDev? }
   * expectDev: accept this connection only if its hello carries this device id (a paired station).
   */
  attach(link) {
    const now = this.clock.now();
    const dev = {
      id: link.id,
      path: link.path,
      transport: link.transport,
      forced: link.forced === true,
      write: link.write,
      fixture: !LIVE_TRANSPORTS.includes(link.transport), // tcp and pseudo-terminals are test transports: always fixture
      expectDev: link.expectDev || null,
      net: null, // the device's last Wi-Fi report: { wifi, ssid, ip, port, rssi, at }
      state: 'probing', // probing | ready | not_ours | silent (the last two only while being closed)
      info: null,
      helloError: null,
      attachedMs: now,
      heardMs: now, // start of the current silence: the last line, the attach, or the end of a pause of the bridge
      lastLineMs: null,
      lastHelloMs: null,
      lastValidMs: null,
      probes: 0,
      lastProbeMs: null,
      wantHello: false,
      lastAccepted: null,
      lastText: null,
      counters: { lines: 0, non_json: 0, json_errors: 0, hello: 0, readings_valid: 0, readings_rejected: 0, device_errors: 0, d_lines: 0 },
    };
    this.devices.set(dev.id, dev);
    this.counters.devices_attached += 1;
    this.log(`opened ${dev.path}${dev.fixture ? ' (test transport, fixture)' : ''}`);
    this.dirty = true;
    return dev;
  }

  detach(id, reason = 'closed') {
    const dev = this.devices.get(id);
    if (!dev) return;
    this.devices.delete(id);
    this.counters.devices_detached += 1;
    this.log(`closed ${dev.path}: ${reason}`);
    this._pickSource(this.clock.now()); // the device is gone from the map, so a lost source is replaced or cleared here
    this.dirty = true;
  }

  // ---- lines from a device -----------------------------------------------------------------

  onLine(id, line) {
    try {
      this._onLine(id, line);
    } catch (err) {
      this._internalError('a device line', err);
    }
  }

  /** A bug must not stop the bridge, and must not pass unnoticed: it shows in /api/health. */
  _internalError(where, err) {
    this.counters.internal_errors += 1;
    this.lastInternalError = `${where}: ${err && err.message}`;
    this.log(`internal error handling ${where}: ${err && err.stack}`);
  }

  /**
   * Called on every timer tick and every line. The timer runs four times a second, so a jump of
   * more than 6 s between two calls means this process was not running (laptop sleep). Lines that
   * were already waiting in the port then come out all at once, and nobody knows when they were
   * sent: readings handled in the next second are dropped and counted. The first reading after
   * that carries `gap_before`, because the previous record is more than 6 s old.
   */
  _noteTime(now) {
    if (this.lastSeenMs !== null && now - this.lastSeenMs > PAUSE_MS) {
      this.untimedUntilMs = now + UNTIMED_MS;
      this.counters.pauses += 1;
      for (const d of this.devices.values()) d.heardMs = now; // the devices were not silent, we were not listening
      this.log(`the bridge was paused for ${Math.round((now - this.lastSeenMs) / 1000)} s; readings that were waiting in the port are dropped (their time is unknown)`);
      this.dirty = true;
    }
    this.lastSeenMs = now;
  }

  _onLine(id, line) {
    const dev = this.devices.get(id);
    if (!dev) return;
    const now = this.clock.now();
    this._noteTime(now);
    const text = String(line).trim();
    if (!text) return;
    dev.lastLineMs = now;
    dev.heardMs = now;
    dev.counters.lines += 1;
    this.counters.lines_in += 1;
    if (text.length > MAX_LINE) { this.counters.oversize_lines += 1; return; }
    if (text[0] !== '{') {
      this.counters.non_json_lines += 1;
      dev.counters.non_json += 1;
      dev.lastText = text.slice(0, 120);
      return;
    }
    let msg;
    try { msg = JSON.parse(text); } catch { msg = undefined; }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
      this.counters.json_errors += 1;
      dev.counters.json_errors += 1;
      return;
    }
    if (msg.t === 'hello') this._onHello(dev, msg, now);
    else if (msg.t === 'r') this._onReading(dev, msg, now);
    else if (msg.t === 'e') this._onDeviceError(dev, msg, now);
    else if (msg.t === 'net') this._onNet(dev, msg, now);
    else this.counters.unknown_type += 1;
  }

  _onHello(dev, msg, now) {
    const res = parseHello(msg);
    if (!res.ok) {
      this.counters.bad_hello += 1;
      dev.helloError = res.reason;
      this._problem(dev, now, { kind: 'bad_hello', detail: res.reason });
      return;
    }
    const prev = dev.info;
    const info = res.info;
    if (dev.expectDev && info.dev !== dev.expectDev) {
      // The address of the paired station now answers as something else: not the station we paired with.
      const reason = `device id ${JSON.stringify(info.dev)} is not the paired station ${dev.expectDev}`;
      this.counters.bad_hello += 1;
      dev.helloError = reason;
      this._problem(dev, now, { kind: 'bad_hello', detail: reason });
      return;
    }
    dev.info = info;
    dev.helloError = null;
    dev.lastHelloMs = now;
    dev.wantHello = false;
    dev.counters.hello += 1;
    this.counters.hello += 1;
    if (info.sim && !dev.fixture) dev.fixture = true; // once a simulator, always a fixture on this connection
    if (dev.state !== 'ready') {
      dev.state = 'ready';
      this.log(`${dev.path}: ${info.board}, role ${info.role}${info.display ? ', display' : ''}${dev.fixture ? ', FIXTURE (simulated)' : ''}, fw "${info.fw}", boot ${info.boot}`);
      this.dirty = true;
    } else if (prev && prev.boot !== info.boot) {
      // The board restarted (also normal right after the port is opened).
      this.counters.boots_seen += 1;
      dev.lastAccepted = null;
      if (this.source === dev) this.tracker.reset();
      this.log(`${dev.path}: restarted, boot ${prev.boot} -> ${info.boot}`);
      this.dirty = true;
    } else if (prev && (prev.role !== info.role || prev.display !== info.display)) {
      this.log(`${dev.path}: now role ${info.role}${info.display ? ', display' : ''}`);
      this.dirty = true;
    }
    if (info.net) this._noteNet(dev, info.net, now);
    this._pickSource(now);
  }

  /** A `net` line: the device's Wi-Fi state, sent on every change and every 30 s. */
  _onNet(dev, msg, now) {
    if (dev.state !== 'ready') return; // who is speaking is not known yet
    if (normaliseBoot(msg.boot) !== dev.info.boot) { dev.wantHello = true; return; }
    this.counters.net_lines += 1;
    this._noteNet(dev, parseNetInfo(msg), now);
  }

  _noteNet(dev, net, now) {
    const before = dev.net;
    dev.net = { ...net, at: now };
    if (!before || before.wifi !== net.wifi || before.ip !== net.ip || before.port !== net.port || before.ssid !== net.ssid) {
      this.log(`${dev.path}: wifi ${net.wifi || 'unknown'}${net.ssid ? ` "${net.ssid}"` : ''}${net.ip ? ` at ${net.ip}:${net.port}` : ''}`);
      this.dirty = true;
    }
    // Where the station can be reached over Wi-Fi. Only a real link may say so: a test transport
    // can never make the bridge open a connection that would count as live.
    const id = dev.info.dev;
    if (dev.fixture || !LIVE_TRANSPORTS.includes(dev.transport) || !id) return;
    if (!net.ip || !net.port || !(net.wifi === 'up' || net.wifi === 'ap')) return;
    this.emit('station', { dev: id, ip: net.ip, port: net.port, ssid: net.ssid, rssi: net.rssi, wifi: net.wifi, via: dev.transport, linkId: dev.id });
  }

  /** Is this station attached right now over a real link (USB or Wi-Fi)? */
  hasStationLink(devId) {
    for (const d of this.devices.values()) {
      if (d.state === 'ready' && !d.fixture && LIVE_TRANSPORTS.includes(d.transport) && d.info.dev === devId) return true;
    }
    return false;
  }

  /** "usb" or "wifi" for a real link; for a test transport, what the device itself claims. */
  _linkOf(dev) {
    if (dev.transport === 'serial') return 'usb';
    if (dev.transport === 'net') return 'wifi';
    return dev.info ? dev.info.link : null;
  }

  /** Two connections to one station: same device id, or the same boot id when an id is missing. */
  _same(a, b) {
    if (a === b) return true;
    if (!a.info || !b.info || a.fixture !== b.fixture) return false;
    return a.info.dev && b.info.dev ? a.info.dev === b.info.dev : a.info.boot === b.info.boot;
  }

  _reject(dev, now, reason, detail) {
    this.counters.records_rejected += 1;
    this.counters.rejected[reason] = (this.counters.rejected[reason] || 0) + 1;
    dev.counters.readings_rejected += 1;
    this.store.noteRejected(reason, dev.fixture);
    this._problem(dev, now, { kind: 'rejected', reason, detail });
  }

  _onReading(dev, msg, now) {
    if (dev.state !== 'ready') {
      // Not accepted before a hello: until then we do not know the board, or whether it is a simulator.
      return this._reject(dev, now, 'no_hello', 'reading arrived before a hello');
    }
    if (dev.info.role !== 'sensor') {
      dev.wantHello = true;
      return this._reject(dev, now, 'not_sensor_role', `device announced role ${dev.info.role}`);
    }
    if (normaliseBoot(msg.boot) !== dev.info.boot) {
      dev.wantHello = true; // it restarted and we missed the hello
      return this._reject(dev, now, 'boot_mismatch', `line boot ${JSON.stringify(msg.boot)}, hello boot ${dev.info.boot}`);
    }
    if (now < this.untimedUntilMs) {
      return this._reject(dev, now, 'untimed_after_pause', 'received right after the bridge was paused; when it was sent is unknown');
    }
    const v = verifyReading(msg, { warmup_s: dev.info.warmup_s });
    if (!v.ok) return this._reject(dev, now, v.reason, v.detail);
    const rd = v.reading;
    if (dev.lastAccepted && dev.lastAccepted.seq === rd.seq && dev.lastAccepted.up_ms === rd.up_ms) {
      return this._reject(dev, now, 'duplicate', `seq ${rd.seq} at up_ms ${rd.up_ms} was already received`);
    }
    dev.lastAccepted = { seq: rd.seq, up_ms: rd.up_ms };
    dev.lastValidMs = now;

    this._pickSource(now);
    if (!this.source || !this._same(this.source, dev)) {
      this.counters.records_ignored_not_source += 1;
      return undefined;
    }
    // One station over two links sends every reading twice. Each (boot, seq) is stored once,
    // from whichever link delivers it first; the record is the same either way.
    const ls = this.lastStored;
    if (ls && ls.boot === dev.info.boot && ls.fixture === dev.fixture && rd.seq <= ls.seq) {
      if (ls.linkId === dev.id) return this._reject(dev, now, 'duplicate', `seq ${rd.seq} is not after seq ${ls.seq}, already stored from this boot`);
      this.counters.duplicates_other_link += 1;
      return undefined;
    }
    const quality = this.tracker.assess({
      fields: rd.fields,
      raw: rd.raw,
      warm: rd.warm,
      moved: rd.moved,
      hostMs: now,
      prevHostMs: this.store.lastMs(dev.fixture),
    });
    const record = makeRecord({ reading: rd, device: dev.info, site: this.site, hostMs: now, quality, fixture: dev.fixture });
    const errors = validateRecord(record);
    if (errors.length) return this._reject(dev, now, 'schema', errors.join('; '));

    this.store.add(record, now);
    this.lastStored = { boot: dev.info.boot, seq: rd.seq, fixture: dev.fixture, linkId: dev.id };
    if (rd.frac_gt9) this.counters.frac_gt9 += 1;
    this.counters.records_valid += 1;
    dev.counters.readings_valid += 1;
    this.emit('reading', record);
    this._statusIfChanged(now);
    return record;
  }

  _onDeviceError(dev, msg, now) {
    const code = KNOWN_ERROR_CODES.includes(msg.code) ? msg.code : 'other';
    this.counters.device_errors[code] = (this.counters.device_errors[code] || 0) + 1;
    dev.counters.device_errors += 1;
    const p = { kind: 'device_error', code };
    if (code === 'other' && typeof msg.code === 'string') p.detail = msg.code.slice(0, 40);
    if (typeof msg.raw === 'string' && /^[0-9a-fA-F]{0,64}$/.test(msg.raw)) p.raw = msg.raw.toLowerCase();
    if (Number.isInteger(msg.up_ms)) p.up_ms = msg.up_ms;
    // A frame the device threw away is a rejected frame of the served series (a timeout is not a frame).
    if (code !== 'timeout' && code !== 'other' && dev === this.source) this.store.noteRejected(code, dev.fixture);
    this._problem(dev, now, p);
  }

  _problem(dev, now, body) {
    this.emit('problem', {
      host_ts: new Date(now).toISOString(),
      device: dev.path,
      board: dev.info ? dev.info.board : null,
      fixture: dev.fixture,
      ...body,
    });
  }

  // ---- source selection --------------------------------------------------------------------

  _fresh(dev, now) {
    return dev.lastValidMs !== null && now - dev.lastValidMs <= this.store.staleMs;
  }

  /**
   * One sensor source at a time. Order of preference: a real device with fresh readings, a
   * fixture with fresh readings, a real device without, a fixture without; then USB before
   * Wi-Fi; then the current source; then the device that connected first.
   * So a station on both links is read over USB, over Wi-Fi within 6 s of USB going quiet (at
   * once when the cable is pulled), and over USB again when it returns.
   */
  _pickSource(now) {
    const cands = [...this.devices.values()].filter((d) => d.state === 'ready' && d.info.role === 'sensor');
    const rank = (d) => (this._fresh(d, now) ? 0 : 2) + (d.fixture ? 1 : 0);
    const wifi = (d) => (this._linkOf(d) === 'wifi' ? 1 : 0);
    cands.sort((a, b) =>
      rank(a) - rank(b)
      || wifi(a) - wifi(b)
      || (a === this.source ? 0 : 1) - (b === this.source ? 0 : 1)
      || a.attachedMs - b.attachedMs
      || String(a.id).localeCompare(String(b.id)));
    const next = cands[0] || null;
    if (next !== this.source) {
      const prev = this.source;
      const sameStation = !!(prev && next && this._same(prev, next));
      this.source = next;
      if (sameStation) this.counters.link_changes += 1; // same station, other link: the series carries on
      else this.tracker.reset();
      this.counters.source_changes += 1;
      this.log(next ? `sensor source: ${next.path} (${next.info.board}${this._linkOf(next) ? `, ${this._linkOf(next)}` : ''}${next.fixture ? ', FIXTURE' : ''})` : 'sensor source: none');
      this.dirty = true;
    }
    if (next && this.viewFixture !== next.fixture) {
      this.viewFixture = next.fixture;
      this.dirty = true;
    }
  }

  // ---- timers ------------------------------------------------------------------------------

  /** Call a few times a second. */
  tick() {
    try {
      this._tick();
    } catch (err) {
      this._internalError('the timer', err);
    }
  }

  _tick() {
    const now = this.clock.now();
    this._noteTime(now);
    for (const d of this.devices.values()) {
      if (d.state === 'probing') {
        const due = d.lastProbeMs === null ? now - d.attachedMs >= PROBE_FIRST_MS : now - d.lastProbeMs >= PROBE_EVERY_MS;
        if (!due) continue;
        if (!d.forced && d.probes >= PROBE_TRIES) {
          d.state = 'not_ours';
          this.log(`${d.path}: no hello after ${d.probes} tries, not a Fah Sai station`);
          this.dirty = true;
          this.emit('not_ours', d.id);
          continue;
        }
        this._write(d, '?\n');
        d.probes += 1;
        d.lastProbeMs = now;
      } else if (d.state === 'ready') {
        const silentMs = now - d.heardMs;
        if (silentMs >= SILENT_DROP_MS) {
          // Unplugged without the system telling us, or hung. Closing lets the transport start afresh.
          d.state = 'silent';
          this.log(`${d.path}: silent for ${Math.round(silentMs / 1000)} s, reopening`);
          this.dirty = true;
          this.emit('silent', d.id);
          continue;
        }
        const sinceProbe = d.lastProbeMs === null ? Infinity : now - d.lastProbeMs;
        if ((d.wantHello && sinceProbe >= PROBE_EVERY_MS) || (silentMs >= SILENT_PROBE_MS && sinceProbe >= SILENT_PROBE_MS)) {
          this._write(d, '?\n');
          d.lastProbeMs = now;
        }
      }
    }
    this._pickSource(now);
    if (!this.noDisplay && now - this.lastDisplayMs >= DISPLAY_EVERY_MS) {
      this.lastDisplayMs = now;
      this._sendDisplays();
    }
    this._statusIfChanged(now, now - this.lastStatusMs >= STATUS_EVERY_MS);
  }

  _write(dev, text) {
    try { dev.write(text); } catch { /* the transport reports the failure by closing */ }
  }

  /**
   * The newest record of the served series and its state. `live` needs three things: the record
   * is at most 6 s old, it was received by this process, and a sensor source is connected now.
   * With no source connected the newest record is at best `stale`, whatever its age.
   */
  _latest() {
    const l = this.store.latest(this.viewFixture);
    if (l.state === 'live' && !this.source) l.state = 'stale';
    return l;
  }

  _statusIfChanged(now, force = false) {
    const state = this._latest().state;
    if (force || this.dirty || state !== this.lastState) {
      if (this.lastState !== null && state !== this.lastState) this.log(`telemetry: ${this.lastState} -> ${state}`);
      this.lastState = state;
      this.lastStatusMs = now;
      this.dirty = false;
      this.emit('status', this.health());
    }
  }

  // ---- display link ------------------------------------------------------------------------

  /** The `D` payload: the newest real record of the served series, or its absence. */
  displayPayload() {
    const l = this._latest();
    const p = { state: l.state };
    if (l.record) {
      const m = l.record.measured;
      p.age_ms = l.age_ms;
      p.pm25 = m.pm25_ugm3;
      p.pm10 = m.pm10_ugm3;
      p.tc = m.temp_c;
      p.rh = m.rh_pct;
      p.flags = l.record.quality.flags;
      p.src = l.record.source.board;
      p.seq = l.record.seq;
    }
    if (this.viewFixture || (l.record && l.record.fixture)) p.fixture = true;
    return p;
  }

  _sendDisplays() {
    let line = null;
    for (const d of this.devices.values()) {
      if (d.state !== 'ready' || !d.info.display || d === this.source) continue;
      if (line === null) line = `D ${JSON.stringify(this.displayPayload())}\n`;
      this._write(d, line);
      d.counters.d_lines += 1;
      this.counters.d_lines_sent += 1;
    }
  }

  // ---- API views ---------------------------------------------------------------------------

  mode() { return this.viewFixture ? 'simulated' : 'live'; }

  latest() {
    return { ...this._latest(), fixture: this.viewFixture, mode: this.mode() };
  }

  history(query) {
    return { mode: this.mode(), ...this.store.history(query, this.viewFixture) };
  }

  summary(query) {
    return { mode: this.mode(), site: this.site, bridge_uptime_s: Math.round((this.clock.now() - this.startedMs) / 1000), ...this.store.summary(query, this.viewFixture) };
  }

  /**
   * What is known about the station's Wi-Fi side: from the source (either link), else the paired
   * station. `search` tells whether the bridge is looking for a paired station that moved.
   */
  _stationInfo() {
    const info = this._stationAddress();
    return info ? { ...info, search: this.searchStatus() } : null;
  }

  _stationAddress() {
    const src = this.source;
    if (src) {
      let best = null;
      for (const d of this.devices.values()) {
        if (d.state === 'ready' && d.net && this._same(d, src) && (!best || d.net.at > best.net.at)) best = d;
      }
      if (best) return { dev: src.info.dev || best.info.dev, ip: best.net.ip, port: best.net.port, ssid: best.net.ssid, rssi: best.net.rssi };
      if (!src.fixture && this.paired && src.info.dev === this.paired.dev) return { dev: this.paired.dev, ip: this.paired.ip, port: this.paired.port, ssid: this.paired.ssid, rssi: null };
      if (src.info.dev) return { dev: src.info.dev, ip: null, port: null, ssid: null, rssi: null };
      return null;
    }
    return this.paired ? { dev: this.paired.dev, ip: this.paired.ip, port: this.paired.port, ssid: this.paired.ssid, rssi: null } : null;
  }

  health() {
    const now = this.clock.now();
    const l = this._latest();
    const src = this.source;
    const problems = [];
    if (this.store.lastLogError) problems.push(`log write failed: ${this.store.lastLogError}`);
    if (this.counters.internal_errors) problems.push(`${this.counters.internal_errors} internal error(s), last in ${this.lastInternalError}`);
    return {
      ok: problems.length === 0,
      mode: this.mode(),
      fixture: this.viewFixture,
      state: l.state,
      serial: src ? 'connected' : 'searching',
      port: src ? src.path : null,
      transport: src ? src.transport : null,
      link: src ? this._linkOf(src) : null,
      station: this._stationInfo(),
      source: src ? { board: src.info.board, fw: src.info.fw, boot: src.info.boot, sim: src.info.sim, fixture: src.fixture } : null,
      last_frame_age_ms: l.age_ms,
      displays: [...this.devices.values()].filter((d) => d.state === 'ready' && d.info.display && d !== src).length,
      devices: this.devices.size,
      site: this.site,
      started_at: new Date(this.startedMs).toISOString(),
      uptime_s: Math.round((now - this.startedMs) / 1000),
      problems,
      counters: { ...this.counters, ...this.store.counters },
    };
  }

  deviceList() {
    const now = this.clock.now();
    const age = (ms) => (ms === null ? null : now - ms);
    const devices = [...this.devices.values()].map((d) => ({
      path: d.path,
      transport: d.transport,
      link: this._linkOf(d),
      dev: d.info ? d.info.dev : null,
      state: d.state,
      role: d.info ? d.info.role : null,
      board: d.info ? d.info.board : null,
      display: d.info ? d.info.display : null,
      sim: d.info ? d.info.sim : null,
      fixture: d.fixture,
      fw: d.info ? d.info.fw : null,
      sensor: d.info ? d.info.sensor : null,
      boot: d.info ? d.info.boot : null,
      is_source: d === this.source,
      receives_display_lines: !this.noDisplay && d.state === 'ready' && d.info.display && d !== this.source,
      connected_s: Math.round((now - d.attachedMs) / 1000),
      last_line_age_ms: age(d.lastLineMs),
      last_valid_reading_age_ms: age(d.lastValidMs),
      hello_error: d.helloError,
      net: d.net ? { wifi: d.net.wifi, ssid: d.net.ssid, ip: d.net.ip, port: d.net.port, rssi: d.net.rssi } : null,
      last_text: d.lastText,
      counters: d.counters,
    }));
    return { mode: this.mode(), devices, ports: this.portStatus() };
  }
}
