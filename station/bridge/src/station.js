// The station's Wi-Fi side: which address to connect to, remembering it, and finding it again.
//
// A station is read over Wi-Fi only if it was named on the command line (--station) or paired
// over USB: when a USB device's `hello` or `net` line says its Wi-Fi is up and where, the bridge
// saves { dev, ip, port, ssid, learned_at } to <data-dir>/station-net.json and connects there.
// On later starts the file is read and the connection made without USB. The file holds no
// password. By default the bridge only ever connects OUT; nothing here listens on the network.
//
// Finding a paired station whose address changed (on by default, --no-scan turns it off):
// when the paired station has not answered for 20 s, the bridge looks for it with outbound TCP
// connections to its port, at most one round a minute, at most 1,024 addresses a round, about
// 64 at a time with a 400 ms connect limit, and stops as soon as it is found.
// A station that stays away must not keep a shared network busy: the first 3 fruitless rounds
// are a minute apart, the next 6 five minutes apart, then one every 15 minutes. The fast pace
// returns when the station is found, when it appears on USB, or when this machine's network
// changes. Between rounds only a handful of likely addresses are tried, every 20 s. Only a peer whose
// `hello` carries the paired device id is accepted. Order: an address the system's neighbour
// table gives for the device's MAC, addresses named with --station, the last known address, the
// default gateway of each active interface (in access-point mode the station is the gateway),
// the rest of the last known /24, then the rest of the interface's real subnet.
// It never looks outside the private networks this machine is attached to.
//
// --listen-beacons (off by default) opens one inbound UDP socket on port 8789 for the paired
// station's own beacon. Neither helper can pair a new station.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import dgram from 'node:dgram';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { TcpLink } from './transports.js';
import { normaliseDev, validIp } from './record.js';

export const STATION_FILE = 'station-net.json';
export const BEACON_PORT = 8789;
export const SCAN_AFTER_MS = 20000; // the paired station silent this long before a round
export const SCAN_EVERY_MS = 60000; // at most one round a minute
export const CHEAP_EVERY_MS = 20000; // between rounds: only the few likely addresses
/** The pause before the next full round, after `fruitless` rounds in a row found nothing. */
export function roundGapMs(fruitless) {
  if (fruitless < 3) return SCAN_EVERY_MS; // rounds 1 to 3: a minute apart
  if (fruitless < 9) return 5 * 60000; // the next 6: five minutes apart
  return 15 * 60000; // then every quarter of an hour
}
export const SCAN_CAP = 1024; // addresses in one round
export const SCAN_PARALLEL = 64;
export const SCAN_CONNECT_MS = 400;
const COMMAND_MS = 500;
const PRIVATE_NET = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;

// ---- addresses --------------------------------------------------------------------------------------

export const ipToInt = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
export const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** The private IPv4 networks this machine is attached to, with their real netmask. */
export function localSubnets(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !validIp(a.address) || !PRIVATE_NET.test(a.address)) continue;
      if (typeof a.netmask !== 'string' || !/^\d+\.\d+\.\d+\.\d+$/.test(a.netmask)) continue;
      const mask = ipToInt(a.netmask);
      const self = ipToInt(a.address);
      const network = (self & mask) >>> 0;
      const broadcast = (network | (~mask >>> 0)) >>> 0;
      if (broadcast - network < 3) continue; // a point-to-point link: nothing to look through
      out.push({ name, address: a.address, self, network, broadcast });
    }
  }
  return out;
}

/**
 * The addresses of one round, in the order they are tried, without duplicates, at most `cap`.
 * Each is { host, port, why }. With cheapOnly, only the few likely ones (no subnet sweep).
 * Scanned addresses always lie inside a private network this
 * machine is attached to; a subnet wider than /22 is reduced to the /22 around the last known
 * address (or around this machine's own address when the last known one is elsewhere).
 */
export function buildCandidates({ port, lastKnown = null, named = [], arpIp = null, gateways = [], interfaces = os.networkInterfaces(), cap = SCAN_CAP, cheapOnly = false }) {
  const subnets = localSubnets(interfaces);
  const own = new Set(subnets.map((s) => s.address));
  const onLink = (ip) => validIp(ip) && subnets.some((s) => { const n = ipToInt(ip); return n > s.network && n < s.broadcast; });
  const out = [];
  const seen = new Set();
  const add = (host, p, why) => {
    const key = `${host}:${p}`;
    if (out.length >= cap || seen.has(key) || own.has(host)) return;
    seen.add(key);
    out.push({ host, port: p, why });
  };

  if (arpIp && onLink(arpIp)) add(arpIp, port, 'neighbour table');
  for (const n of named) add(n.host, n.port, 'named'); // the operator's own choice: taken as given
  if (lastKnown && validIp(lastKnown.ip) && PRIVATE_NET.test(lastKnown.ip)) add(lastKnown.ip, lastKnown.port || port, 'last known');
  for (const g of gateways) if (onLink(g)) add(g, port, 'gateway');
  for (const s of subnets) add(intToIp(s.network + 1), port, 'gateway'); // the usual gateway address, in case the routing table could not be read
  if (cheapOnly) return out; // the handful tried between full rounds

  const last = lastKnown && validIp(lastKnown.ip) ? ipToInt(lastKnown.ip) : null;
  if (last !== null) {
    const base = (last & 0xffffff00) >>> 0;
    for (let i = 1; i < 255; i++) { const ip = intToIp(base + i); if (onLink(ip)) add(ip, port, 'last known /24'); }
  }
  // the subnet that holds the last known address first
  const ordered = [...subnets].sort((a, b) => Number(last !== null && last > b.network && last < b.broadcast) - Number(last !== null && last > a.network && last < a.broadcast));
  for (const s of ordered) {
    let lo = s.network + 1;
    let hi = s.broadcast - 1;
    if (hi - lo + 1 > 1022) { // wider than /22
      const centre = last !== null && last > s.network && last < s.broadcast ? last : s.self;
      const base22 = (centre & 0xfffffc00) >>> 0;
      lo = Math.max(lo, base22 + 1);
      hi = Math.min(hi, base22 + 1022);
    }
    for (let n = lo; n <= hi && out.length < cap; n++) add(intToIp(n), port, 'subnet');
  }
  return out;
}

// ---- read-only hints from the system ---------------------------------------------------------------

/** Run a system tool and return its output, or '' when it is absent, fails, or takes too long. */
export function runTool(cmd, args, timeoutMs = COMMAND_MS) {
  return new Promise((resolve) => {
    try {
      const env = { ...process.env, PATH: `${process.env.PATH || ''}${path.delimiter}/usr/sbin${path.delimiter}/sbin` };
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20, env }, (err, stdout) => resolve(err ? '' : String(stdout)));
    } catch {
      resolve('');
    }
  });
}

/** `arp -an` -> Map of MAC (12 hex digits) to IPv4. macOS prints octets without leading zeros. */
export function parseArp(text) {
  const map = new Map();
  for (const line of String(text).split('\n')) {
    const m = /\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})\b/.exec(line);
    if (!m || !validIp(m[1])) continue;
    map.set(m[2].split(':').map((x) => x.padStart(2, '0')).join('').toLowerCase(), m[1]);
  }
  return map;
}

/** `netstat -rn -f inet` -> the default gateways. */
export function parseGateways(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = /^default\s+(\d+\.\d+\.\d+\.\d+)\s/.exec(line.trim());
    if (m && validIp(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * Connect out, read the first line (a station says hello on connect), close.
 * Resolves with { connected, dev }: dev is the device id from its hello, or null.
 */
export function probeStation(host, port, { connectMs = SCAN_CONNECT_MS, helloMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let buf = '';
    let done = false;
    let connected = false;
    const finish = (dev) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); resolve({ connected, dev }); };
    let timer = setTimeout(() => finish(null), connectMs);
    sock.on('connect', () => { connected = true; clearTimeout(timer); timer = setTimeout(() => finish(null), helloMs); });
    sock.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) { if (buf.length > 2048) finish(null); return; }
      try {
        const m = JSON.parse(buf.slice(0, i));
        finish(m && m.t === 'hello' ? normaliseDev(m.dev) : null);
      } catch { finish(null); }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

// ---- the saved pairing ------------------------------------------------------------------------------

export function readStationFile(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, STATION_FILE), 'utf8'));
    const dev = normaliseDev(s.dev);
    if (!dev || !validIp(s.ip) || !Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return null;
    return { dev, ip: s.ip, port: s.port, ssid: typeof s.ssid === 'string' ? s.ssid : null, learned_at: typeof s.learned_at === 'string' ? s.learned_at : null };
  } catch {
    return null;
  }
}

export function writeStationFile(dataDir, s) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, STATION_FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ dev: s.dev, ip: s.ip, port: s.port, ssid: s.ssid, learned_at: s.learned_at }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

export class StationManager {
  /**
   * @param {object} o
   * @param {import('./hub.js').Hub} o.hub
   * @param {string|null} o.dataDir        where station-net.json lives; null turns pairing and searching off
   * @param {{host: string, port: number}[]} [o.named]   stations from --station
   * @param {boolean} [o.scan]             look for the paired station when it stops answering (default on)
   * @param {boolean} [o.listenBeacons]    inbound UDP 8789 (default off)
   * For tests: candidates (the address list of a round), probe, arpLookup, gatewayLookup,
   * netSignature (this machine's addresses, to notice a change of network), makeLink.
   */
  constructor({
    hub, dataDir, named = [], clock = { now: () => Date.now() }, log = () => {}, makeLink = (o) => new TcpLink(o),
    listenBeacons = false, beaconPort = BEACON_PORT,
    scan = true, candidates = buildCandidates, probe = probeStation,
    arpLookup = async (dev) => parseArp(await runTool('arp', ['-an'])).get(dev) || null,
    gatewayLookup = async () => parseGateways(await runTool('netstat', ['-rn', '-f', 'inet'])),
    netSignature = () => localSubnets().map((x) => `${x.name}:${x.address}:${x.broadcast}`).join(','),
  }) {
    this.hub = hub;
    this.dataDir = dataDir;
    this.named = named;
    this.clock = clock;
    this.log = log;
    this.makeLink = makeLink;
    this.links = new Map(); // "host:port" -> { link, named }
    this.paired = dataDir ? readStationFile(dataDir) : null;
    this.error = null;
    this.onStation = (s) => this._learned(s);
    this.listenBeacons = listenBeacons;
    this.beaconPort = beaconPort;
    this.beacon = { sock: null, state: 'off', error: null, port: null, seen: 0, used: 0 };
    this.scanEnabled = scan === true && dataDir !== null;
    this.candidates = candidates;
    this.probe = probe;
    this.arpLookup = arpLookup;
    this.gatewayLookup = gatewayLookup;
    this.netSignature = netSignature;
    this.search = {
      running: false, missing: false, rounds: 0, lastRoundMs: null, tried: 0, foundMs: null, foundCurrent: false, notOurs: [],
      fruitless: 0, // full rounds in a row that found nothing: sets the pace
      nextRoundMs: null, // when the next full round is due; null means as soon as allowed
      lastTryMs: null, // the last round or quick try
      quickTries: 0,
    };
    this.lastAddresses = null;
    this.lastGateways = null;
    this.lastAnswerMs = clock.now();
    this.roundDone = null;
    this.timer = null;
    this.stopped = false;
  }

  hasStations() { return this.named.length > 0 || this.paired !== null; }

  start() {
    this.hub.searchStatus = () => this.searchStatus();
    for (const n of this.named) this._ensure(n.host, n.port, { named: true });
    if (this.paired) {
      this.hub.paired = { dev: this.paired.dev, ip: this.paired.ip, port: this.paired.port, ssid: this.paired.ssid };
      this.log(`paired station ${this.paired.dev}: trying ${this.paired.ip}:${this.paired.port}`);
      this._ensure(this.paired.ip, this.paired.port, { expectDev: this.paired.dev });
    }
    this.hub.on('station', this.onStation);
    if (this.dataDir && this.listenBeacons) this._listen();
    if (this.scanEnabled) this.timer = setInterval(() => this.tick(), 1000);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.hub.off('station', this.onStation);
    if (this.beacon.sock) { try { this.beacon.sock.close(); } catch { /* already closed */ } }
    for (const e of this.links.values()) e.link.stop();
    this.links.clear();
  }

  /**
   * For /api/health: { state: idle | searching | found, last_round_at, tried, found_at,
   * next_round_at, rounds_without_result }. The last two show the pace while searching.
   */
  searchStatus() {
    const s = this.search;
    const state = s.missing ? 'searching' : s.foundCurrent ? 'found' : 'idle';
    return {
      state,
      last_round_at: iso(s.lastRoundMs),
      tried: s.tried,
      found_at: iso(s.foundMs),
      next_round_at: s.missing ? iso(this._roundDueMs(this.clock.now())) : null,
      rounds_without_result: s.fruitless,
    };
  }

  /** When the next full round may start: the pace, and never less than a minute after the last one. */
  _roundDueMs(now) {
    const s = this.search;
    const paced = s.nextRoundMs === null ? now : s.nextRoundMs;
    return s.lastRoundMs === null ? paced : Math.max(paced, s.lastRoundMs + SCAN_EVERY_MS);
  }

  /** Back to one round a minute: the station was seen, or something changed that may bring it back. */
  _fastPace(why) {
    const s = this.search;
    if (s.fruitless >= 3 && s.missing) this.log(`search for station ${this.paired ? this.paired.dev : ''}: back to one round a minute (${why})`);
    s.fruitless = 0;
    s.nextRoundMs = null;
  }

  status() {
    const out = [...this.links.values()].map((e) => e.link.status());
    if (this.listenBeacons) out.push({ path: `udp://0.0.0.0:${this.beacon.port || this.beaconPort}`, transport: 'beacon', forced: true, state: this.beacon.state, error: this.beacon.error, retry_in_ms: null, beacons_seen: this.beacon.seen, beacons_used: this.beacon.used });
    if (this.scanEnabled && this.paired) {
      out.push({ path: `search for paired station ${this.paired.dev}`, transport: 'scan', forced: true, error: null, retry_in_ms: null, ...this.searchStatus(), round_running: this.search.running, rounds: this.search.rounds, quick_tries: this.search.quickTries, not_ours: this.search.notOurs });
    }
    return out;
  }

  // ---- optional: beacons (inbound UDP, only with --listen-beacons) ---------------------------

  _listen() {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.beacon.sock = sock;
    this.beacon.state = 'binding';
    sock.on('error', (err) => {
      this.beacon.state = 'error';
      this.beacon.error = err.message;
      this.log(`beacon listener: ${err.message}`);
      try { sock.close(); } catch { /* not open */ }
    });
    sock.on('message', (buf, rinfo) => this._beacon(buf, rinfo));
    sock.bind(this.beaconPort, () => {
      this.beacon.state = 'listening';
      this.beacon.port = sock.address().port;
      this.log(`listening for the paired station's beacon on UDP ${this.beacon.port}`);
    });
  }

  /** A beacon may move the address of the station already paired. It never pairs a new one. */
  _beacon(buf, rinfo) {
    if (buf.length > 512) return;
    let m;
    try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (!m || m.t !== 'beacon') return;
    this.beacon.seen += 1;
    if (!this.paired || normaliseDev(m.dev) !== this.paired.dev) return;
    if (!validIp(m.ip) || m.ip !== rinfo.address) return; // it must come from the address it names
    if (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535) return;
    this.beacon.used += 1;
    this._learned({ dev: this.paired.dev, ip: m.ip, port: m.port, ssid: this.paired.ssid, via: 'beacon' });
  }

  // ---- finding the paired station again (outbound only) --------------------------------------

  /**
   * Called once a second. When the paired station has been away for 20 s: a full round when one
   * is due, otherwise a quick try of the few likely addresses every 20 s.
   */
  tick() {
    if (!this.scanEnabled || !this.paired || this.stopped) return;
    const now = this.clock.now();
    const s = this.search;
    // A different address on this machine means a different network: the station may be there.
    const addresses = this.netSignature();
    if (this.lastAddresses !== null && addresses !== this.lastAddresses) this._fastPace('the network of this machine changed');
    this.lastAddresses = addresses;

    if (this.hub.hasStationLink(this.paired.dev)) { // it answers, over Wi-Fi or over USB
      this.lastAnswerMs = now;
      s.missing = false;
      this._fastPace('the station is attached');
      return;
    }
    if (now - this.lastAnswerMs < SCAN_AFTER_MS) return;
    if (!s.missing) {
      s.missing = true;
      s.foundCurrent = false;
      this.log(`paired station ${this.paired.dev} has not answered for ${Math.round((now - this.lastAnswerMs) / 1000)} s: looking for it on the local network (outbound connections only)`);
    }
    if (s.running) return;
    const full = now >= this._roundDueMs(now);
    if (!full && s.lastTryMs !== null && now - s.lastTryMs < CHEAP_EVERY_MS) return;
    s.lastTryMs = now;
    s.running = true;
    if (full) s.lastRoundMs = now;
    this.roundDone = this._try(full, now).catch((err) => this.log(`search failed: ${err.message}`)).finally(() => { s.running = false; });
  }

  /** One full round, or (full = false) a quick try of the few likely addresses. */
  async _try(full, startedMs) {
    const want = this.paired;
    const s = this.search;
    if (full) { s.rounds += 1; s.tried = 0; s.notOurs = []; } else s.quickTries += 1;
    const [arpIp, gateways] = await Promise.all([
      Promise.resolve().then(() => this.arpLookup(want.dev)).catch(() => null),
      Promise.resolve().then(() => this.gatewayLookup()).catch(() => []),
    ]);
    // A different default gateway also means a different network.
    const gw = Array.isArray(gateways) ? gateways.join(',') : '';
    const gatewayChanged = this.lastGateways !== null && gw !== this.lastGateways;
    this.lastGateways = gw;

    const cands = this.candidates({ port: want.port, lastKnown: { ip: want.ip, port: want.port }, named: this.named, arpIp, gateways, cheapOnly: !full }).slice(0, SCAN_CAP);
    let found = null;
    let i = 0;
    const worker = async () => {
      while (i < cands.length && !found && !this.stopped && !this.hub.hasStationLink(want.dev)) {
        const c = cands[i++];
        if (full) s.tried += 1;
        const r = await this.probe(c.host, c.port, { connectMs: SCAN_CONNECT_MS });
        if (r && r.dev === want.dev) { if (!found) found = c; } // only the paired device counts
        else if (r && r.connected && full) s.notOurs.push(`${c.host}:${c.port}`); // answers on the port, but is not our station
      }
    };
    await Promise.all(Array.from({ length: SCAN_PARALLEL }, worker));
    if (this.stopped || this.paired !== want) return;
    if (!found) {
      if (full && !this.hub.hasStationLink(want.dev)) {
        s.fruitless += 1;
        s.nextRoundMs = startedMs + roundGapMs(s.fruitless);
        if (s.fruitless === 3 || s.fruitless === 9) this.log(`station ${want.dev} not found in ${s.fruitless} rounds: next rounds every ${roundGapMs(s.fruitless) / 60000} minutes (a few likely addresses are still tried every ${CHEAP_EVERY_MS / 1000} s)`);
      }
      if (gatewayChanged) this._fastPace('the gateway of this machine changed');
      return;
    }
    s.foundMs = this.clock.now();
    s.foundCurrent = true;
    s.missing = false;
    this._fastPace('the station was found');
    this.lastAnswerMs = s.foundMs; // give the new connection its 20 s before looking again
    const host = validIp(found.host) ? found.host : want.ip;
    this._learned({ dev: want.dev, ip: host, port: found.port, ssid: want.ssid, via: 'scan' });
  }

  _ensure(host, port, { named = false, expectDev = null } = {}) {
    const key = `${host}:${port}`;
    const existing = this.links.get(key);
    if (existing) { if (named) existing.named = true; return; }
    // A station named by the operator is taken as it is; the paired one must answer with its own id.
    const link = this.makeLink({ hub: this.hub, host, port, transport: 'net', expectDev: named ? null : expectDev });
    this.links.set(key, { link, named });
    link.start();
  }

  /**
   * Where a station is, learned over USB (that is pairing), over Wi-Fi from the station itself,
   * from its beacon, or by a search round. Only USB may change WHICH station is paired; with
   * nothing paired yet, a station the operator named pairs too. Beacons and searches never pair.
   */
  _learned(s) {
    if (!this.dataDir) return;
    const cur = this.paired;
    if (s.via !== 'serial' && cur && cur.dev !== s.dev) return;
    if ((s.via === 'beacon' || s.via === 'scan') && !cur) return;
    if (cur && cur.dev === s.dev && cur.ip === s.ip && cur.port === s.port && cur.ssid === s.ssid) return;
    const next = { dev: s.dev, ip: s.ip, port: s.port, ssid: s.ssid, learned_at: new Date(this.clock.now()).toISOString() };
    try {
      writeStationFile(this.dataDir, next);
      this.error = null;
    } catch (err) {
      this.error = err.message;
      this.log(`could not save ${STATION_FILE}: ${err.message}`);
    }
    const moved = !cur || cur.ip !== next.ip || cur.port !== next.port || cur.dev !== next.dev;
    this.paired = next;
    this.hub.paired = { dev: next.dev, ip: next.ip, port: next.port, ssid: next.ssid };
    const how = { serial: 'over USB', net: 'over Wi-Fi', beacon: 'from its beacon', scan: 'by searching the local network' }[s.via] || s.via;
    this.log(`station ${next.dev} is at ${next.ip}:${next.port}${next.ssid ? ` on "${next.ssid}"` : ''} (learned ${how}), saved to ${STATION_FILE}`);
    if (!moved) return;
    if (s.via !== 'scan') this.search.foundCurrent = false;
    // Drop the connection to the old address unless the operator named it.
    if (cur) {
      const oldKey = `${cur.ip}:${cur.port}`;
      const old = this.links.get(oldKey);
      if (old && !old.named && oldKey !== `${next.ip}:${next.port}`) {
        old.link.stop();
        this.links.delete(oldKey);
      }
    }
    this._ensure(next.ip, next.port, { expectDev: next.dev });
  }
}
