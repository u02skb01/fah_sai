// YYS M702-UART frame decoder.
//
// Frame layout (17 bytes, big-endian 16-bit fields). Source: the builder's notes, the
// ESPHome driver for the sibling module SM300D2, and a project page quoting the module's
// specification. It becomes fact for this unit only when real frames pass the checksum.
//
//   0-1   header 0x3C 0x02
//   2-3   eCO2   ppm      (equivalent value derived from TVOC, not a measured gas)
//   4-5   eCH2O  ug/m3    (equivalent value derived from TVOC, not a measured gas)
//   6-7   TVOC   ug/m3
//   8-9   PM2.5  ug/m3
//   10-11 PM10   ug/m3
//   12    temperature integer part; bit 7 is the sign flag (0x9B = -27 C, 0x1B = 27 C)
//   13    temperature fraction. ASSUMPTION: tenths. The specification does not state the scale.
//   14    humidity integer part, % RH
//   15    humidity fraction. ASSUMPTION: tenths.
//         A fraction byte above 9 does not fit "tenths". Like the firmware, the decoder then
//         reads it as 9 and says so (`frac_gt9`), so the two sides always agree. If real frames
//         ever show such a byte, the assumption is wrong and both sides change together.
//   16    checksum = low 8 bits of the sum of bytes 0-15
//
// A checksum that is off by exactly 0x80 (seen on the sibling module) is INVALID here, but
// reported separately as `cksum_off80` so we can see whether this unit does it.

export const FRAME_LEN = 17;
export const HEADER0 = 0x3c;
export const HEADER1 = 0x02;

export function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < FRAME_LEN - 1; i++) sum += bytes[i];
  return sum & 0xff;
}

const round1 = (x) => {
  const r = Math.round(x * 10) / 10;
  return r === 0 ? 0 : r; // no negative zero
};

const tenths = (v) => (v > 9 ? 9 : v);

/** True when a fraction byte is above 9, which the "tenths" reading cannot represent. */
export const fracGt9 = (b) => b[13] > 9 || b[15] > 9;

/** Decode the seven fields. Does not check header or checksum. */
export function decodeFields(b) {
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  const tMag = (b[12] & 0x7f) + tenths(b[13]) / 10;
  return {
    eco2: u16(2),
    ech2o: u16(4),
    tvoc: u16(6),
    pm25: u16(8),
    pm10: u16(10),
    tc: round1(b[12] & 0x80 ? -tMag : tMag),
    rh: round1(b[14] + tenths(b[15]) / 10),
  };
}

/**
 * Verify and decode one 17-byte frame.
 * Returns { ok: true, fields, raw, frac_gt9 } or { ok: false, error, computed?, received? }
 * error: 'length' | 'header' | 'checksum' | 'cksum_off80'
 */
export function decodeFrame(bytes) {
  if (!bytes || bytes.length !== FRAME_LEN) return { ok: false, error: 'length' };
  if (bytes[0] !== HEADER0 || bytes[1] !== HEADER1) return { ok: false, error: 'header' };
  const computed = checksum(bytes);
  const received = bytes[FRAME_LEN - 1];
  if (computed !== received) {
    const error = ((computed ^ 0x80) & 0xff) === received ? 'cksum_off80' : 'checksum';
    return { ok: false, error, computed, received };
  }
  return { ok: true, fields: decodeFields(bytes), raw: toHex(bytes), frac_gt9: fracGt9(bytes) };
}

export function toHex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/**
 * Build a frame from field values (the inverse of decodeFields, checksum included).
 * Used only to make simulated and test data; a real frame always comes from the sensor.
 */
export function encodeFrame({ eco2, ech2o, tvoc, pm25, pm10, tc, rh }) {
  const b = new Uint8Array(FRAME_LEN);
  b[0] = HEADER0;
  b[1] = HEADER1;
  const put = (i, v) => { b[i] = (v >> 8) & 0xff; b[i + 1] = v & 0xff; };
  put(2, eco2); put(4, ech2o); put(6, tvoc); put(8, pm25); put(10, pm10);
  const t = Math.round(Math.abs(tc) * 10);
  b[12] = (Math.floor(t / 10) & 0x7f) | (tc < 0 ? 0x80 : 0);
  b[13] = t % 10;
  const h = Math.round(rh * 10);
  b[14] = Math.floor(h / 10) & 0xff;
  b[15] = h % 10;
  b[16] = checksum(b);
  return b;
}

/** Verify and decode a frame given as 34 hex characters (either case). error may also be 'hex'. */
export function decodeHex(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{34}$/.test(hex)) return { ok: false, error: 'hex' };
  const bytes = new Uint8Array(FRAME_LEN);
  for (let i = 0; i < FRAME_LEN; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return decodeFrame(bytes);
}

/**
 * Byte-stream decoder: feed chunks of any size, get frames and errors back.
 * Resyncs on the header after garbage. A candidate that fails the checksum is reported and
 * skipped by ONE byte, so a real frame that starts inside it is not lost (the bytes 3C 02 can
 * occur inside a frame, for example humidity 60.2 %).
 */
export class M702Stream {
  constructor() {
    this.buf = [];
    this.counters = { bytes: 0, discarded: 0, frames: 0, valid: 0, checksum: 0, cksum_off80: 0, frac_gt9: 0 };
  }

  push(chunk) {
    const out = [];
    for (let i = 0; i < chunk.length; i++) this.buf.push(chunk[i]);
    this.counters.bytes += chunk.length;
    for (;;) {
      // find a header
      let start = -1;
      for (let i = 0; i + 1 < this.buf.length; i++) {
        if (this.buf[i] === HEADER0 && this.buf[i + 1] === HEADER1) { start = i; break; }
      }
      if (start < 0) {
        // keep a trailing 0x3C: it may be the first half of a header
        const keep = this.buf.length && this.buf[this.buf.length - 1] === HEADER0 ? 1 : 0;
        this.counters.discarded += this.buf.length - keep;
        this.buf = keep ? [HEADER0] : [];
        return out;
      }
      if (start > 0) {
        this.counters.discarded += start;
        this.buf.splice(0, start);
      }
      if (this.buf.length < FRAME_LEN) return out; // wait for the rest
      const candidate = Uint8Array.from(this.buf.slice(0, FRAME_LEN));
      const res = decodeFrame(candidate);
      this.counters.frames += 1;
      if (res.ok) {
        this.counters.valid += 1;
        if (res.frac_gt9) this.counters.frac_gt9 += 1;
        this.buf.splice(0, FRAME_LEN);
        out.push({ type: 'frame', raw: res.raw, fields: res.fields, frac_gt9: res.frac_gt9 });
      } else {
        this.counters[res.error] += 1;
        this.buf.splice(0, 1);
        this.counters.discarded += 1;
        out.push({ type: 'error', code: res.error, raw: toHex(candidate), computed: res.computed, received: res.received });
      }
    }
  }
}
