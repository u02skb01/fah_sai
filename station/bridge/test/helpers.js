// Test helpers. EVERYTHING built here is a SYNTHETIC TEST VECTOR, made by hand from the frame
// table in src/m702.js. None of it is a measurement.

import { Store } from '../src/store.js';
import { Hub } from '../src/hub.js';

export const SITE = { id: 'test-site', label: 'SYNTHETIC TEST SITE, not a measurement', indoor: true };

/** Build a 17-byte synthetic frame. `cksumDelta` corrupts the checksum on purpose. */
export function frameBytes({ eco2 = 412, ech2o = 8, tvoc = 103, pm25 = 12, pm10 = 15, tc = 27.4, rh = 51.2, cksumDelta = 0 } = {}) {
  const b = new Uint8Array(17);
  b[0] = 0x3c; b[1] = 0x02;
  const put = (i, v) => { b[i] = (v >> 8) & 0xff; b[i + 1] = v & 0xff; };
  put(2, eco2); put(4, ech2o); put(6, tvoc); put(8, pm25); put(10, pm10);
  const tTenths = Math.round(Math.abs(tc) * 10);
  b[12] = Math.floor(tTenths / 10) | (tc < 0 ? 0x80 : 0);
  b[13] = tTenths % 10;
  const hTenths = Math.round(rh * 10);
  b[14] = Math.floor(hTenths / 10);
  b[15] = hTenths % 10;
  let sum = 0;
  for (let i = 0; i < 16; i++) sum += b[i];
  b[16] = (sum + cksumDelta) & 0xff;
  return b;
}

export const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');

export function helloLine({ board = 'uno_r4', role = 'sensor', display = false, boot = 'a1b2c3d4', sim, fw = 'fahsai-station 0.1.0', sensor = 'M702-UART' } = {}) {
  const o = { t: 'hello', v: 1, fw, board, role, display, sensor, boot, warmup_s: 120 };
  if (sim !== undefined) o.sim = sim;
  return JSON.stringify(o);
}

/** A device `r` line whose fields agree with its raw frame, unless `override` says otherwise. */
export function rLine({ boot = 'a1b2c3d4', seq = 1, up_ms = 200000, warm = false, override = {}, ...fields } = {}) {
  const f = { eco2: 412, ech2o: 8, tvoc: 103, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2, ...fields };
  const o = { t: 'r', v: 1, boot, seq, up_ms, raw: hex(frameBytes(f)), pm25: f.pm25, pm10: f.pm10, tc: f.tc, rh: f.rh, tvoc: f.tvoc, eco2: f.eco2, ech2o: f.ech2o, warm, ...override };
  return JSON.stringify(o);
}

export class FakeClock {
  constructor(t = Date.parse('2026-12-26T14:00:00.000Z')) { this.t = t; }
  now() { return this.t; }
  advance(ms) { this.t += ms; return this.t; }
}

/** A hub with a fake clock, no log file, and fake links that record what the hub writes. */
export function makeHub({ startFixture = false, noDisplay = false } = {}) {
  const clock = new FakeClock();
  const store = new Store({ clock, dataDir: null });
  const hub = new Hub({ clock, store, site: SITE, noDisplay, startFixture });
  let n = 0;
  const connect = (transport = 'serial', { forced = false, path } = {}) => {
    const link = { id: `link${++n}`, path: path || `/dev/fake${n}`, transport, forced, written: [] };
    link.write = (text) => link.written.push(text);
    link.send = (line) => hub.onLine(link.id, line);
    link.dLines = () => link.written.filter((w) => w.startsWith('D ')).map((w) => JSON.parse(w.slice(2)));
    hub.attach(link);
    return link;
  };
  /** Advance the fake clock in 250 ms steps, ticking the hub like the real timer does. */
  const run = (ms) => {
    for (let t = 0; t < ms; t += 250) { clock.advance(250); hub.tick(); }
  };
  return { clock, store, hub, connect, run };
}
