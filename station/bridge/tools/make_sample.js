#!/usr/bin/env node
// Generates samples/sample-telemetry.ndjson: about 15 minutes of OBVIOUSLY ARTIFICIAL records
// at one every 2 s, for developing a dashboard with no hardware (see tools/mock.js).
//
//   node tools/make_sample.js
//
// Nothing here is a measurement. Every record has "fixture": true, source.kind "dev_fixture",
// and a site label that says "SIMULATED, not a measurement". The values are straight ramps:
//   - PM2.5 climbs 5 -> 65 and back in a triangle every 10 minutes; PM10 is PM2.5 + 5;
//   - temperature climbs 24 -> 30 C in a straight line; TVOC is a sawtooth 100 -> 300;
//   - the first 2 minutes carry `warmup`;
//   - one record at 400 s is out of range (PM2.5 1500): `range`, quality.ok false;
//   - humidity ramps to 92 % around 450-540 s: `rh_high`;
//   - 22 s are missing after 658 s: a gap, and `gap_before` on the next record;
//   - one record at 700 s has TVOC 2500, above its range: `voc_range`, quality.ok still true.
// The records go through the bridge's own checks and flag rules, so they are shaped exactly
// like real ones. The output is the same on every run.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFrame, toHex } from '../src/m702.js';
import { verifyReading, makeRecord } from '../src/record.js';
import { QualityTracker } from '../src/quality.js';
import { validateRecord } from '../src/schema.js';
import { isMain } from '../src/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SAMPLE_FILE = path.join(here, '..', 'samples', 'sample-telemetry.ndjson');

const BASE_MS = Date.parse('2026-01-01T00:00:00.000Z'); // an arbitrary date, not a time anything was measured
const STEP_MS = 2000;
const STEPS = 450; // 15 minutes
const SITE = { id: 'simulated', label: 'SIMULATED, not a measurement (generated sample data)', indoor: true };
const DEVICE = { board: 'none', sensor: 'M702-UART', fw: 'sample-generator 1', boot: '00000000', warmup_s: 120 };

const frac = (x) => x - Math.floor(x);
const triangle = (x) => 1 - Math.abs(2 * frac(x) - 1);
const ramp = (t, t0, t1, v0, v1) => v0 + (v1 - v0) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));

/** The artificial values at t seconds. */
export function valuesAt(t) {
  const pm25 = t === 400 ? 1500 : 5 + Math.round(60 * triangle(t / 600));
  const tvoc = t === 700 ? 2500 : 100 + Math.round(200 * frac(t / 300));
  let rh = 50;
  if (t >= 400 && t < 460) rh = ramp(t, 400, 460, 50, 92);
  else if (t >= 460 && t < 520) rh = 92;
  else if (t >= 520 && t < 580) rh = ramp(t, 520, 580, 92, 50);
  return {
    pm25,
    pm10: pm25 + 5,
    tc: Math.round(ramp(t, 0, 898, 24, 30) * 10) / 10,
    rh: Math.round(rh * 10) / 10,
    tvoc,
    eco2: 400 + tvoc,
    ech2o: Math.round(tvoc / 10),
  };
}

/** Returns the sample as an array of records. */
export function generateSample() {
  const tracker = new QualityTracker();
  const records = [];
  let prevMs = null;
  for (let i = 0; i < STEPS; i++) {
    const t = (i * STEP_MS) / 1000;
    if (t >= 660 && t < 680) continue; // the gap
    const f = valuesAt(t);
    const upMs = 2000 + i * STEP_MS;
    const line = { t: 'r', v: 1, boot: DEVICE.boot, seq: i, up_ms: upMs, raw: toHex(encodeFrame(f)), ...f, warm: upMs < DEVICE.warmup_s * 1000 };
    const v = verifyReading(line, { warmup_s: DEVICE.warmup_s });
    if (!v.ok) throw new Error(`generator bug at t=${t}: ${v.reason} ${v.detail}`);
    const hostMs = BASE_MS + i * STEP_MS;
    const quality = tracker.assess({ fields: v.reading.fields, raw: v.reading.raw, warm: v.reading.warm, moved: false, hostMs, prevHostMs: prevMs });
    const record = makeRecord({ reading: v.reading, device: DEVICE, site: SITE, hostMs, quality, fixture: true });
    const errors = validateRecord(record);
    if (errors.length) throw new Error(`generator bug at t=${t}: ${errors.join('; ')}`);
    records.push(record);
    prevMs = hostMs;
  }
  return records;
}

export const sampleText = () => generateSample().map((r) => JSON.stringify(r)).join('\n') + '\n';

if (isMain(import.meta.url)) {
  fs.mkdirSync(path.dirname(SAMPLE_FILE), { recursive: true });
  fs.writeFileSync(SAMPLE_FILE, sampleText());
  const n = generateSample().length;
  process.stdout.write(`wrote ${n} SIMULATED records (fixture: true) to ${SAMPLE_FILE}\n`);
}
