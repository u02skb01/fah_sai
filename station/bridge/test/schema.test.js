// SYNTHETIC TEST VECTORS throughout. No value here is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, validateRecord, assertSupported, telemetrySchema, SCHEMA_PATH } from '../src/schema.js';
import { verifyReading, makeRecord, parseHello } from '../src/record.js';
import { QualityTracker } from '../src/quality.js';
import { rLine, helloLine, SITE } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// station/bridge/test -> the build folder that holds shared/
const SHARED = path.resolve(here, '..', '..', '..', '..', 'shared');

function produced({ fixture = false, fields = {}, warm = false } = {}) {
  const device = parseHello(JSON.parse(helloLine())).info;
  const v = verifyReading(JSON.parse(rLine({ ...fields, warm })));
  assert.equal(v.ok, true);
  const quality = new QualityTracker().assess({ fields: v.reading.fields, raw: v.reading.raw, warm, hostMs: 1000, prevHostMs: null });
  return makeRecord({ reading: v.reading, device, site: SITE, hostMs: Date.parse('2026-12-26T14:00:00.123Z'), quality, fixture });
}
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the schema uses only keywords the validator implements', () => {
  assert.doesNotThrow(() => assertSupported(telemetrySchema()));
  assert.throws(() => assertSupported({ type: 'object', oneOf: [] }), /unsupported keyword "oneOf"/);
  assert.throws(() => assertSupported({ properties: { a: { format: 'email' } } }), /unsupported format/);
});

test('the bridge copy of the schema is the shared contract, byte for byte', { skip: !fs.existsSync(path.join(SHARED, 'schemas', 'telemetry.schema.json')) && 'shared/ not present' }, () => {
  assert.equal(fs.readFileSync(SCHEMA_PATH, 'utf8'), fs.readFileSync(path.join(SHARED, 'schemas', 'telemetry.schema.json'), 'utf8'));
});

test('the shared development fixture validates', { skip: !fs.existsSync(path.join(SHARED, 'fixtures', 'telemetry-record.dev-fixture.json')) && 'shared/ not present' }, () => {
  const rec = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixtures', 'telemetry-record.dev-fixture.json'), 'utf8'));
  assert.deepEqual(validateRecord(rec), []);
});

test('records the bridge produces validate, live and fixture', () => {
  const live = produced();
  assert.deepEqual(validateRecord(live), []);
  assert.equal(live.fixture, false);
  assert.equal(live.source.kind, 'live_device');
  assert.equal(live.host_ts, '2026-12-26T14:00:00.123Z');
  assert.deepEqual(live.measured, { pm25_ugm3: 12, pm10_ugm3: 15, temp_c: 27.4, rh_pct: 51.2 });
  assert.deepEqual(live.indicative, { tvoc_ugm3: 103 });
  assert.deepEqual(live.estimated, { eco2_ppm: 412, ech2o_ugm3: 8 });

  const fx = produced({ fixture: true, fields: { tc: -3.5, rh: 90.1 }, warm: true });
  assert.deepEqual(validateRecord(fx), []);
  assert.equal(fx.fixture, true);
  assert.equal(fx.source.kind, 'dev_fixture');
  assert.deepEqual(fx.quality, { ok: true, flags: ['warmup', 'rh_high'] });
});

test('the validator rejects what the schema forbids', () => {
  const bad = (mutate, re) => {
    const r = clone(produced());
    mutate(r);
    const errors = validateRecord(r);
    assert.ok(errors.length > 0, 'expected an error');
    assert.match(errors.join('\n'), re);
  };
  bad((r) => { delete r.raw; }, /missing "raw"/);
  bad((r) => { r.extra = 1; }, /unexpected "extra"/);
  bad((r) => { r.measured.co2 = 1; }, /unexpected "co2"/);
  bad((r) => { r.schema = 'fahsai.telemetry/2'; }, /must equal/);
  bad((r) => { r.fixture = 'false'; }, /expected boolean/);
  bad((r) => { r.source.kind = 'live'; }, /must be one of/);
  bad((r) => { r.source.board = 'esp32c3'; }, /must be one of/);
  bad((r) => { r.source.sensor = 'SM300D2'; }, /must equal/);
  bad((r) => { r.source.boot = 'A1B2C3D4'; }, /does not match/);
  bad((r) => { r.raw = r.raw.slice(2); }, /does not match/);
  bad((r) => { r.seq = -1; }, /below minimum/);
  bad((r) => { r.seq = 1.5; }, /expected integer/);
  bad((r) => { r.host_ts = '26 Dec 2026'; }, /not a date-time/);
  bad((r) => { r.host_ts = '2026-13-45T00:00:00Z'; }, /not a date-time/);
  bad((r) => { r.measured.pm25_ugm3 = '12'; }, /expected number/);
  bad((r) => { r.measured.temp_c = null; }, /expected number/);
  bad((r) => { r.quality.flags = ['smoky']; }, /must be one of/);
  bad((r) => { r.quality = []; }, /expected object/);
});

test('validator basics', () => {
  assert.deepEqual(validate({ type: 'array', items: { type: 'integer', minimum: 0, maximum: 3 } }, [0, 3]), []);
  assert.equal(validate({ type: 'array', items: { type: 'integer', maximum: 3 } }, [4, 'x']).length, 2);
  assert.deepEqual(validate({ type: 'number' }, NaN).length, 1);
  assert.deepEqual(validate({ enum: ['a', 1] }, 1), []);
});
