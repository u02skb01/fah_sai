// Transports: USB serial (auto-discovered or forced paths) and the test-only TCP client.
// Both speak the same line protocol and hand lines to the hub.
//
// USB serial cautions (UNO R4, Wio Terminal):
//   - the port is opened at 115200 and NEVER at 1200 baud (1200 resets these boards into the bootloader);
//   - DTR/RTS are left exactly as the open itself sets them; this code never toggles them;
//   - a board may restart when its port is opened, so the hub retries `?` for several seconds.

import fs from 'node:fs';
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { SerialPort } from 'serialport';

export const BAUD = 115200;
export const SCAN_MS = 2000;
export const NOT_OURS_COOLDOWN_MS = 30000;
const MAX_PENDING = 8192;

export class LineSplitter {
  constructor(onLine) {
    this.onLine = onLine;
    this.decoder = new StringDecoder('utf8');
    this.pending = '';
    this.dropped = 0;
  }

  push(chunk) {
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    let i;
    while ((i = this.pending.indexOf('\n')) >= 0) {
      const line = this.pending.slice(0, i);
      this.pending = this.pending.slice(i + 1);
      this.onLine(line);
    }
    if (this.pending.length > MAX_PENDING) { // a stream with no line ends is not our protocol
      this.pending = '';
      this.dropped += 1;
    }
  }
}

/** Candidate ports on macOS: /dev/cu.usbmodem* */
export function listCandidates(dir = '/dev', prefix = 'cu.usbmodem') {
  try {
    return fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort().map((n) => `${dir}/${n}`);
  } catch {
    return [];
  }
}

/**
 * A pseudo-terminal is not a device. `--port` accepts one for tests, and everything that
 * arrives through it is marked fixture, whatever its hello says (same rule as --tcp).
 */
export function isPseudoTerminal(path) {
  let real = path;
  try { real = fs.realpathSync(path); } catch { /* not there yet */ }
  return /^\/dev\/(ttys\d+|pts\/\d+|pty[a-z0-9]+|tty[p-zP-T][0-9a-f])$/.test(real);
}

function openSerial(path) {
  if (BAUD === 1200) throw new Error('refusing to open a port at 1200 baud');
  // lock: true is an advisory lock (flock). It keeps a second bridge off the port. It does not
  // keep out a program that never asks for the lock, such as the Arduino serial monitor: with
  // both open, the bytes are split between the two readers. The README says to close the monitor.
  return new SerialPort({ path, baudRate: BAUD, autoOpen: false, lock: true });
}

export class SerialScanner {
  /**
   * @param {object} o
   * @param {import('./hub.js').Hub} o.hub
   * @param {string[]} [o.forced]  explicit paths (--port); when given, nothing else is opened
   */
  constructor({ hub, forced = [], scanMs = SCAN_MS, clock = { now: () => Date.now() }, list = listCandidates, open = openSerial, exists = fs.existsSync }) {
    this.hub = hub;
    this.forced = forced;
    this.scanMs = scanMs;
    this.clock = clock;
    this.list = list;
    this.open = open;
    this.exists = exists;
    this.ports = new Map(); // path -> entry
    this.seq = 0;
    this.timer = null;
    this.stopped = false;
    this.onNotOurs = (id) => {
      for (const e of this.ports.values()) {
        if (e.id === id && e.port) {
          e.state = 'not_ours';
          e.retryAt = this.clock.now() + NOT_OURS_COOLDOWN_MS;
          this._closed(e, 'no hello: not a Fah Sai station');
        }
      }
    };
    this.onSilent = (id) => {
      for (const e of this.ports.values()) if (e.id === id && e.port) this._closed(e, 'no line for 45 s');
    };
    hub.on('not_ours', this.onNotOurs);
    hub.on('silent', this.onSilent);
  }

  start() {
    this._scan();
    this.timer = setInterval(() => this._scan(), this.scanMs);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.hub.off('not_ours', this.onNotOurs);
    this.hub.off('silent', this.onSilent);
    for (const e of this.ports.values()) if (e.port) this._closed(e, 'bridge stopping');
  }

  status() {
    const now = this.clock.now();
    return [...this.ports.values()].map((e) => ({
      path: e.path,
      forced: e.forced,
      state: e.state, // opening | open | open_failed | closed | not_ours
      error: e.error,
      retry_in_ms: e.port ? null : Math.max(0, e.retryAt - now),
    }));
  }

  _scan() {
    if (this.stopped) return;
    const now = this.clock.now();
    const forced = this.forced.length > 0;
    const present = forced ? this.forced : this.list();
    for (const [path, e] of [...this.ports]) {
      if (forced) {
        // A forced USB path that vanished was unplugged. (A pseudo-terminal's node always exists.)
        if (e.port && !this.exists(path)) this._closed(e, 'device node disappeared');
        continue;
      }
      if (present.includes(path)) continue;
      if (e.port) this._closed(e, 'device node disappeared');
      this.ports.delete(path); // forget failures and cool-downs of a device that went away
    }
    for (const path of present) {
      const e = this.ports.get(path);
      if (e && (e.port || now < e.retryAt)) continue;
      this._open(path, forced);
    }
  }

  _open(path, forced) {
    const entry = { path, forced, id: `serial:${path}#${++this.seq}`, port: null, state: 'opening', error: null, retryAt: 0, attached: false };
    this.ports.set(path, entry);
    let port;
    try {
      port = this.open(path);
    } catch (err) {
      entry.state = 'open_failed';
      entry.error = err.message;
      entry.retryAt = 0; // try again at the next scan (every 2 s)
      return;
    }
    entry.port = port;
    const splitter = new LineSplitter((line) => this.hub.onLine(entry.id, line));
    port.on('data', (d) => splitter.push(d));
    port.on('error', (err) => this._closed(entry, err.message));
    port.on('close', (err) => this._closed(entry, err ? err.message : 'closed'));
    port.open((err) => {
      if (entry.port !== port) return; // closed meanwhile
      if (err) {
        entry.port = null;
        entry.state = 'open_failed';
        entry.error = err.message;
        entry.retryAt = 0; // try again at the next scan (every 2 s)
        return;
      }
      entry.state = 'open';
      entry.error = null;
      entry.attached = true;
      this.hub.attach({
        id: entry.id,
        path,
        transport: isPseudoTerminal(path) ? 'pty' : 'serial',
        forced,
        // Skip a write when the device is not reading, instead of queueing without limit.
        write: (text) => { if (port.isOpen && port.writableLength < 4096) port.write(text); },
      });
    });
  }

  _closed(entry, reason) {
    const port = entry.port;
    if (!port) return;
    entry.port = null;
    if (entry.state !== 'not_ours') {
      entry.state = 'closed';
      entry.error = reason;
      entry.retryAt = 0; // try again at the next scan (every 2 s)
    }
    if (entry.attached) {
      entry.attached = false;
      this.hub.detach(entry.id, reason);
    }
    port.removeAllListeners('data');
    port.on('error', () => {}); // a late error from a dying port must not crash the bridge
    if (port.isOpen) port.close(() => {});
  }
}

export const CONNECT_TIMEOUT_MS = 4000;

/**
 * A TCP client speaking the line protocol. The bridge connects OUT to host:port (it opens no
 * inbound socket); one connection is one device; it reconnects every 2 s while down.
 *   transport 'tcp': the test transport. Everything from it is a fixture.
 *   transport 'net': a named or USB-paired station over Wi-Fi. Live data.
 * expectDev: accept the peer only if its hello carries this device id.
 */
export class TcpLink {
  constructor({ hub, host, port, retryMs = SCAN_MS, transport = 'tcp', expectDev = null, connectTimeoutMs = CONNECT_TIMEOUT_MS }) {
    this.hub = hub;
    this.host = host;
    this.port = port;
    this.retryMs = retryMs;
    this.transport = transport === 'net' ? 'net' : 'tcp';
    this.expectDev = expectDev;
    this.connectTimeoutMs = connectTimeoutMs;
    this.path = `${this.transport}://${host}:${port}`;
    this.seq = 0;
    this.sock = null;
    this.timer = null;
    this.stopped = false;
    this.state = 'connecting';
    this.error = null;
  }

  start() { this._connect(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.sock) this.sock.destroy();
  }

  status() {
    return { path: this.path, transport: this.transport, forced: true, state: this.state, error: this.error, retry_in_ms: null };
  }

  _connect() {
    if (this.stopped) return;
    const id = `${this.path}#${++this.seq}`;
    const sock = net.connect({ host: this.host, port: this.port });
    this.sock = sock;
    this.state = 'connecting';
    let attached = false;
    const splitter = new LineSplitter((line) => this.hub.onLine(id, line));
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 5000);
    // An address that does not answer must not hold the retry loop for the system's long default.
    const connectTimer = setTimeout(() => sock.destroy(new Error('connect timed out')), this.connectTimeoutMs);
    sock.once('connect', () => clearTimeout(connectTimer));
    sock.once('close', () => clearTimeout(connectTimer));
    const onSilent = (silentId) => { if (silentId === id) sock.destroy(); };
    this.hub.on('silent', onSilent);
    sock.on('close', () => this.hub.off('silent', onSilent));
    sock.on('connect', () => {
      attached = true;
      this.state = 'open';
      this.error = null;
      this.hub.attach({
        id,
        path: this.path,
        transport: this.transport,
        forced: true,
        expectDev: this.expectDev,
        write: (text) => { if (!sock.destroyed && sock.writableLength < 65536) sock.write(text); },
      });
    });
    sock.on('data', (d) => splitter.push(d));
    sock.on('error', (err) => { this.error = err.message; });
    sock.on('close', () => {
      if (attached) this.hub.detach(id, this.error || 'connection closed');
      this.state = 'closed';
      if (!this.stopped) this.timer = setTimeout(() => this._connect(), this.retryMs);
    });
  }
}
