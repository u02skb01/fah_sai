// Turns device lines into verified readings and telemetry records.
// The bridge never trusts the device's decoded fields: it decodes `raw` itself and rejects a
// line whose fields disagree. The values in a record are the bridge's own decode of `raw`.

import { decodeHex } from './m702.js';

export const BOARDS = ['wio_terminal', 'uno_r4', 'esp32s3'];
export const ROLES = ['sensor', 'display'];
export const SENSOR_NAME = 'M702-UART';
const INT_FIELDS = ['pm25', 'pm10', 'tvoc', 'eco2', 'ech2o'];
const TENTH_FIELDS = ['tc', 'rh'];

/** A boot id is a 32-bit number in hex. Accept either case and missing leading zeros. */
export function normaliseBoot(boot) {
  if (typeof boot !== 'string' || !/^[0-9a-fA-F]{1,8}$/.test(boot)) return null;
  return boot.toLowerCase().padStart(8, '0');
}

/** A stable device id: 12 hex digits. */
export function normaliseDev(dev) {
  return typeof dev === 'string' && /^[0-9a-fA-F]{12}$/.test(dev) ? dev.toLowerCase() : null;
}

export function validIp(ip) {
  const m = typeof ip === 'string' ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip) : null;
  return !!m && m.slice(1).every((x) => Number(x) <= 255) && ip !== '0.0.0.0';
}

/** The Wi-Fi part of a `hello` or `net` line. Anything unusable becomes null. */
export function parseNetInfo(msg) {
  return {
    wifi: ['off', 'joining', 'up', 'ap'].includes(msg.wifi) ? msg.wifi : null,
    ssid: typeof msg.ssid === 'string' && msg.ssid ? msg.ssid.slice(0, 64) : null,
    ip: validIp(msg.ip) ? msg.ip : null,
    port: Number.isInteger(msg.port) && msg.port > 0 && msg.port < 65536 ? msg.port : null,
    rssi: Number.isFinite(msg.rssi) ? msg.rssi : null,
  };
}

/**
 * Check a `hello` line. Returns { ok: true, info } or { ok: false, reason }.
 * info: { board, role, display, sim, fw, sensor, boot, warmup_s, dev, link, net }
 *   dev: stable device id or null; link: "usb" | "wifi" | null (what the device says this line
 *   travels on); net: Wi-Fi state when the device reports one, else null.
 */
export function parseHello(msg) {
  if (!msg || msg.t !== 'hello') return { ok: false, reason: 'not a hello' };
  if (!BOARDS.includes(msg.board)) return { ok: false, reason: `unknown board ${JSON.stringify(msg.board)}` };
  const boot = normaliseBoot(msg.boot);
  if (!boot) return { ok: false, reason: `bad boot id ${JSON.stringify(msg.boot)}` };
  // Before section 9, a hello had no role: such a device reads a sensor.
  const role = msg.role === undefined ? 'sensor' : msg.role;
  if (!ROLES.includes(role)) return { ok: false, reason: `unknown role ${JSON.stringify(msg.role)}` };
  return {
    ok: true,
    info: {
      board: msg.board,
      role,
      display: msg.display === true, // D lines go only to a device that says it takes them
      sim: msg.sim === true,
      fw: typeof msg.fw === 'string' ? msg.fw : 'unknown',
      // The only frame format this bridge accepts is the M702's, so an absent name means that.
      // A different name makes the device's records fail the schema, and they are rejected.
      sensor: typeof msg.sensor === 'string' ? msg.sensor : SENSOR_NAME,
      boot,
      warmup_s: Number.isFinite(msg.warmup_s) && msg.warmup_s >= 0 ? msg.warmup_s : 120,
      dev: normaliseDev(msg.dev),
      link: msg.link === 'usb' || msg.link === 'wifi' ? msg.link : null,
      net: msg.wifi !== undefined ? parseNetInfo(msg) : null,
    },
  };
}

/**
 * Re-verify one `r` line against its raw frame.
 * Returns { ok: true, reading } or { ok: false, reason, detail }.
 * reason: bad_shape | raw_hex | raw_header | raw_checksum | raw_cksum_off80 | field_mismatch
 */
export function verifyReading(msg, { warmup_s = 120 } = {}) {
  if (!Number.isInteger(msg.seq) || msg.seq < 0) return { ok: false, reason: 'bad_shape', detail: 'seq is not a non-negative integer' };
  if (!Number.isInteger(msg.up_ms) || msg.up_ms < 0) return { ok: false, reason: 'bad_shape', detail: 'up_ms is not a non-negative integer' };
  if (msg.warm !== undefined && typeof msg.warm !== 'boolean') return { ok: false, reason: 'bad_shape', detail: 'warm is not a boolean' };

  const dec = decodeHex(msg.raw);
  if (!dec.ok) {
    const reason = { hex: 'raw_hex', length: 'raw_hex', header: 'raw_header', checksum: 'raw_checksum', cksum_off80: 'raw_cksum_off80' }[dec.error];
    return { ok: false, reason, detail: `raw frame: ${dec.error}` };
  }
  const f = dec.fields;
  const wrong = [];
  for (const k of INT_FIELDS) {
    if (!(Number.isInteger(msg[k]) && msg[k] === f[k])) wrong.push(`${k}: line ${JSON.stringify(msg[k])}, raw ${f[k]}`);
  }
  for (const k of TENTH_FIELDS) {
    if (!(typeof msg[k] === 'number' && Math.abs(msg[k] - f[k]) <= 0.051)) wrong.push(`${k}: line ${JSON.stringify(msg[k])}, raw ${f[k]}`);
  }
  if (wrong.length) return { ok: false, reason: 'field_mismatch', detail: wrong.join('; ') };

  return {
    ok: true,
    reading: {
      seq: msg.seq,
      up_ms: msg.up_ms,
      raw: dec.raw, // lower case
      fields: f,
      // The device says whether it is warming up; if it does not, use its uptime.
      warm: typeof msg.warm === 'boolean' ? msg.warm : msg.up_ms < warmup_s * 1000,
      moved: msg.moved === true,
      frac_gt9: dec.frac_gt9,
    },
  };
}

/** Build the record that is logged and served. `fixture` true marks it as not a measurement. */
export function makeRecord({ reading, device, site, hostMs, quality, fixture }) {
  const f = reading.fields;
  return {
    schema: 'fahsai.telemetry/1',
    fixture: fixture === true,
    source: {
      kind: fixture === true ? 'dev_fixture' : 'live_device',
      board: device.board,
      sensor: device.sensor,
      fw: device.fw,
      boot: device.boot,
    },
    site: { id: site.id, label: site.label, indoor: site.indoor },
    host_ts: new Date(hostMs).toISOString(),
    seq: reading.seq,
    up_ms: reading.up_ms,
    raw: reading.raw,
    measured: { pm25_ugm3: f.pm25, pm10_ugm3: f.pm10, temp_c: f.tc, rh_pct: f.rh },
    indicative: { tvoc_ugm3: f.tvoc },
    estimated: { eco2_ppm: f.eco2, ech2o_ugm3: f.ech2o },
    quality: { ok: quality.ok, flags: quality.flags },
  };
}
