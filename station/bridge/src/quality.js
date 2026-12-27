// Quality flags for one accepted reading. The firmware passes on every checksum-valid frame;
// judging the values is done here and only here.
//
// Ranges are the ones a project page quotes from the module's specification (not a datasheet
// we hold).
//
//   range      a MEASURED channel is outside its stated range: PM2.5 0-999, PM10 0-1000 ug/m3,
//              humidity 0-100 %, temperature -40..100 C. Makes quality.ok false.
//   voc_range  TVOC (0-2000 ug/m3), eCO2 (400-5000 ppm) or eCH2O (0-1000 ug/m3) is outside its
//              stated range. quality.ok stays true: a doubtful estimate must never hide a good
//              particle reading. Not checked while `warmup` is set, because warm-up (2 minutes)
//              is exactly the time those three channels are not settled.
//   warmup     concerns only TVOC, eCO2 and eCH2O. PM, temperature and humidity are valid from
//              power-on, so it never makes quality.ok false.

export const MEASURED_RANGES = {
  pm25: [0, 999],
  pm10: [0, 1000],
  tc: [-40, 100],
  rh: [0, 100],
};
export const VOC_RANGES = {
  tvoc: [0, 2000],
  eco2: [400, 5000],
  ech2o: [0, 1000],
};
export const RH_HIGH_PCT = 85;
export const STUCK_FRAMES = 60;
export const GAP_MS = 6000;
/** Same order as the schema's list. */
export const FLAG_ORDER = ['warmup', 'range', 'voc_range', 'stuck', 'rh_high', 'gap_before', 'moved'];
export const NOT_OK_FLAGS = ['range', 'stuck'];

function outside(fields, ranges) {
  const bad = [];
  for (const [key, [lo, hi]] of Object.entries(ranges)) {
    const v = fields[key];
    if (typeof v !== 'number' || Number.isNaN(v) || v < lo || v > hi) bad.push(key);
  }
  return bad;
}

export class QualityTracker {
  constructor() {
    this.reset();
  }

  /** Call when the source device or its boot id changes. */
  reset() {
    this.lastRaw = null;
    this.sameCount = 0;
  }

  /**
   * @param {{fields: object, raw: string, warm: boolean, moved?: boolean, hostMs: number, prevHostMs: number|null}} r
   * @returns {{ok: boolean, flags: string[], range_channels: string[], voc_range_channels: string[]}}
   */
  assess({ fields, raw, warm, moved, hostMs, prevHostMs }) {
    const set = new Set();
    if (warm) set.add('warmup');
    const range_channels = outside(fields, MEASURED_RANGES);
    if (range_channels.length) set.add('range');
    const voc_range_channels = warm ? [] : outside(fields, VOC_RANGES);
    if (voc_range_channels.length) set.add('voc_range');

    if (raw === this.lastRaw) this.sameCount += 1;
    else { this.lastRaw = raw; this.sameCount = 1; }
    if (this.sameCount >= STUCK_FRAMES) set.add('stuck');

    if (fields.rh > RH_HIGH_PCT) set.add('rh_high');
    if (prevHostMs != null && hostMs - prevHostMs > GAP_MS) set.add('gap_before');
    if (moved === true) set.add('moved');

    const flags = FLAG_ORDER.filter((f) => set.has(f));
    return { ok: !flags.some((f) => NOT_OK_FLAGS.includes(f)), flags, range_channels, voc_range_channels };
  }
}
