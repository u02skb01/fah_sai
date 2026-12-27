// SYNTHETIC TEST VECTORS throughout. No value here is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import { QualityTracker, STUCK_FRAMES, FLAG_ORDER } from '../src/quality.js';
import { telemetrySchema } from '../src/schema.js';

const base = { eco2: 412, ech2o: 8, tvoc: 103, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2 };
let n = 0;
const assess = (fields = {}, extra = {}) =>
  new QualityTracker().assess({ fields: { ...base, ...fields }, raw: `raw${n++}`, warm: false, hostMs: 10000, prevHostMs: 8000, ...extra });
const brief = (q) => ({ ok: q.ok, flags: q.flags });

test('the flag names and their order are the schema\'s', () => {
  assert.deepEqual(FLAG_ORDER, telemetrySchema().properties.quality.properties.flags.items.enum);
});

test('a plain reading is ok with no flags', () => {
  assert.deepEqual(assess(), { ok: true, flags: [], range_channels: [], voc_range_channels: [] });
});

test('warmup is flagged, does not make ok false, and does not hide PM', () => {
  assert.deepEqual(brief(assess({}, { warm: true })), { ok: true, flags: ['warmup'] });
});

test('range: only the measured channels, at each stated limit; makes ok false', () => {
  const out = [
    [{ pm25: 1000 }, 'pm25'], [{ pm10: 1001 }, 'pm10'],
    [{ rh: 100.1 }, 'rh'], [{ tc: -40.1 }, 'tc'], [{ tc: 100.1 }, 'tc'],
  ];
  for (const [fields, channel] of out) {
    const q = assess(fields);
    assert.ok(q.flags.includes('range'), JSON.stringify(fields));
    assert.deepEqual(q.range_channels, [channel]);
    assert.equal(q.ok, false);
  }
  assert.deepEqual(brief(assess({ pm25: 999, pm10: 1000, rh: 85, tc: -40 })), { ok: true, flags: [] });
  assert.deepEqual(brief(assess({ pm25: 0, pm10: 0, rh: 0, tc: 100 })), { ok: true, flags: [] });
  // range is checked during warm-up too: PM, temperature and humidity are valid from power-on
  assert.deepEqual(brief(assess({ pm25: 1000 }, { warm: true })), { ok: false, flags: ['warmup', 'range'] });
});

test('voc_range: TVOC, eCO2 or eCH2O outside its range is flagged and ok stays true', () => {
  const out = [
    [{ tvoc: 2001 }, 'tvoc'], [{ eco2: 399 }, 'eco2'], [{ eco2: 5001 }, 'eco2'], [{ ech2o: 1001 }, 'ech2o'], [{ eco2: 0 }, 'eco2'],
  ];
  for (const [fields, channel] of out) {
    const q = assess(fields);
    assert.deepEqual(brief(q), { ok: true, flags: ['voc_range'] }, JSON.stringify(fields));
    assert.deepEqual(q.voc_range_channels, [channel]);
    assert.deepEqual(q.range_channels, []);
  }
  assert.deepEqual(brief(assess({ tvoc: 2000, eco2: 400, ech2o: 1000 })), { ok: true, flags: [] });
  assert.deepEqual(brief(assess({ tvoc: 0, eco2: 5000, ech2o: 0 })), { ok: true, flags: [] });
  // a doubtful estimate does not hide a good particle reading, and a bad one is still caught
  assert.deepEqual(brief(assess({ eco2: 65535, pm25: 14 })), { ok: true, flags: ['voc_range'] });
  assert.deepEqual(brief(assess({ eco2: 65535, pm25: 1500 })), { ok: false, flags: ['range', 'voc_range'] });
});

test('voc_range is not checked while warming up', () => {
  const q = assess({ eco2: 0, tvoc: 9999, ech2o: 5000 }, { warm: true });
  assert.deepEqual(brief(q), { ok: true, flags: ['warmup'] });
  assert.deepEqual(q.voc_range_channels, []);
});

test('rh_high above 85 %: flagged, still ok', () => {
  assert.deepEqual(brief(assess({ rh: 85.1 })), { ok: true, flags: ['rh_high'] });
  assert.deepEqual(assess({ rh: 85 }).flags, []);
  assert.deepEqual(assess({ rh: 100 }).flags, ['rh_high']);
});

test('gap_before: more than 6 s since the previous record', () => {
  assert.deepEqual(assess({}, { hostMs: 20000, prevHostMs: 13999 }).flags, ['gap_before']);
  assert.deepEqual(assess({}, { hostMs: 20000, prevHostMs: 14000 }).flags, []);
  assert.deepEqual(assess({}, { hostMs: 20000, prevHostMs: null }).flags, []);
});

test('moved comes from the device', () => {
  assert.deepEqual(brief(assess({}, { moved: true })), { ok: true, flags: ['moved'] });
});

test(`stuck: the same frame ${STUCK_FRAMES} times in a row; cleared by a change or a reset`, () => {
  const t = new QualityTracker();
  const feed = (raw) => t.assess({ fields: base, raw, warm: false, hostMs: 0, prevHostMs: 0 });
  for (let i = 1; i < STUCK_FRAMES; i++) assert.deepEqual(feed('same').flags, [], `frame ${i}`);
  const q = feed('same');
  assert.deepEqual(q.flags, ['stuck']);
  assert.equal(q.ok, false);
  assert.deepEqual(feed('same').flags, ['stuck']);
  assert.deepEqual(feed('other').flags, []);
  for (let i = 0; i < STUCK_FRAMES - 2; i++) feed('same');
  t.reset(); // new source or new boot
  assert.deepEqual(feed('same').flags, []);
});

test('flags come in a fixed order', () => {
  const q = assess({ rh: 90, pm25: 2000, tvoc: 3000 }, { moved: true, hostMs: 30000, prevHostMs: 0 });
  assert.deepEqual(q.flags, ['range', 'voc_range', 'rh_high', 'gap_before', 'moved']);
  const w = assess({ rh: 90, pm25: 2000, tvoc: 3000 }, { warm: true, moved: true, hostMs: 30000, prevHostMs: 0 });
  assert.deepEqual(w.flags, ['warmup', 'range', 'rh_high', 'gap_before', 'moved']);
});
