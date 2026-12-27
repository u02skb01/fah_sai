#!/usr/bin/env node
// Does this unit compute eCO2 and eCH2O from TVOC, and PM10 from PM2.5?
//
//   node tools/derived_check.js <log.ndjson> [more logs] [--json] [--include-fixtures]
//
// A project page quoting the module's specification says the CO2 and CH2O outputs are equivalent
// values derived from TVOC. This tool checks that statement on a real log from this unit.
// For each pair it reports the correlation and the best-fit line, and a plain verdict.
// It needs at least 300 records with some variation. Fixture records are left out unless
// --include-fixtures is given, and then the output says it is not a result.

import { isMain } from '../src/main.js';
import { readLog } from '../src/store.js';

export const MIN_RECORDS = 300;
export const MIN_DISTINCT_X = 5;
const MIN_REPEATS = 100; // records sharing their x value with another record, for the same-x test
const EXACT_RESIDUAL = 1.0; // one unit: the module reports whole numbers

export const PAIRS = [
  { y: 'eCO2', x: 'TVOC', gy: (r) => r.estimated.eco2_ppm, gx: (r) => r.indicative.tvoc_ugm3, vocDerived: true },
  { y: 'eCH2O', x: 'TVOC', gy: (r) => r.estimated.ech2o_ugm3, gx: (r) => r.indicative.tvoc_ugm3, vocDerived: true },
  { y: 'PM10', x: 'PM2.5', gy: (r) => r.measured.pm10_ugm3, gx: (r) => r.measured.pm25_ugm3, vocDerived: false },
];

const round = (v, d) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Least-squares line y = intercept + slope * x, with Pearson r. r is null when x or y does not vary. */
export function fit(xs, ys) {
  const n = xs.length;
  if (n === 0) return { n, r: null, slope: null, intercept: null, max_abs_residual: null, rms_residual: null };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  if (sxx === 0) return { n, r: null, slope: null, intercept: null, max_abs_residual: null, rms_residual: null };
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let maxRes = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const res = ys[i] - (intercept + slope * xs[i]);
    maxRes = Math.max(maxRes, Math.abs(res));
    ss += res * res;
  }
  return { n, r: syy === 0 ? null : sxy / Math.sqrt(sxx * syy), slope, intercept, max_abs_residual: maxRes, rms_residual: Math.sqrt(ss / n) };
}

export function analysePair(pair, records) {
  const xs = [];
  const ys = [];
  const byX = new Map();
  for (const r of records) {
    const x = pair.gx(r);
    const y = pair.gy(r);
    xs.push(x);
    ys.push(y);
    if (!byX.has(x)) byX.set(x, { count: 0, min: y, max: y });
    const g = byX.get(x);
    g.count += 1;
    g.min = Math.min(g.min, y);
    g.max = Math.max(g.max, y);
  }
  const f = fit(xs, ys);
  let repeats = 0;
  let spread = 0;
  for (const g of byX.values()) {
    if (g.count > 1) repeats += g.count;
    spread = Math.max(spread, g.max - g.min);
  }
  const res = {
    y: pair.y,
    x: pair.x,
    n: xs.length,
    distinct_x: byX.size,
    r: round(f.r, 4),
    slope: round(f.slope, 4),
    intercept: round(f.intercept, 2),
    max_abs_residual: round(f.max_abs_residual, 2),
    rms_residual: round(f.rms_residual, 3),
    records_with_repeated_x: repeats,
    max_spread_at_same_x: spread,
    determined: false,
    fixed_function: null,
    verdict: '',
  };
  // Both values are reported as whole numbers: rounding x moves y by up to half a slope, rounding y by half a unit.
  const tolerance = Math.max(EXACT_RESIDUAL, 0.75 + 0.5 * Math.abs(f.slope ?? 0));
  if (res.n < MIN_RECORDS) {
    res.verdict = `not determined, n too small (${res.n} usable records, ${MIN_RECORDS} needed)`;
  } else if (res.distinct_x < MIN_DISTINCT_X) {
    res.verdict = `not determined, too little variation (${pair.x} took ${res.distinct_x} distinct value${res.distinct_x === 1 ? '' : 's'}, ${MIN_DISTINCT_X} needed)`;
  } else if (f.max_abs_residual <= tolerance) {
    res.determined = true;
    res.fixed_function = true;
    res.verdict = `${pair.y} is a fixed function of ${pair.x} on this unit: ${pair.y} = ${res.intercept} + ${res.slope} x ${pair.x}, largest deviation ${res.max_abs_residual} (rounding allows ${round(tolerance, 2)})`;
  } else if (repeats >= MIN_REPEATS && spread <= 1) {
    res.determined = true;
    res.fixed_function = true;
    res.verdict = `${pair.y} is a fixed function of ${pair.x} on this unit: the same ${pair.x} always gave the same ${pair.y} (${repeats} records, within one unit), though not on one straight line`;
  } else if (repeats >= MIN_REPEATS) {
    res.determined = true;
    res.fixed_function = false;
    res.verdict = `${pair.y} is not a fixed function of ${pair.x} in this log (r = ${res.r ?? 'n/a'}; the same ${pair.x} gave ${pair.y} values up to ${spread} apart)`;
  } else {
    res.verdict = `not determined: not on one straight line (r = ${res.r ?? 'n/a'}, largest deviation ${res.max_abs_residual}), and too few records repeat a ${pair.x} value (${repeats} of ${MIN_REPEATS} needed) to test for another fixed relation`;
  }
  return res;
}

/**
 * @param {object[]} records telemetry records
 * @param {{includeFixtures?: boolean}} [opts]
 */
export function analyse(records, { includeFixtures = false } = {}) {
  const excluded = { fixture: 0, quality_not_ok: 0 };
  const used = [];
  let fixturesUsed = 0;
  for (const r of records) {
    if (r.fixture && !includeFixtures) { excluded.fixture += 1; continue; }
    if (!r.quality.ok) { excluded.quality_not_ok += 1; continue; }
    if (r.fixture) fixturesUsed += 1;
    used.push(r);
  }
  // The VOC-derived channels are not valid during warm-up, and doubtful when flagged voc_range; PM is neither.
  const warm = used.filter((r) => r.quality.flags.includes('warmup')).length;
  const settled = used.filter((r) => !r.quality.flags.includes('warmup') && !r.quality.flags.includes('voc_range'));
  return {
    records_read: records.length,
    excluded,
    warmup_left_out_of_voc_pairs: warm,
    voc_range_left_out_of_voc_pairs: used.length - settled.length - warm,
    is_result: fixturesUsed === 0,
    fixtures_included: fixturesUsed,
    pairs: PAIRS.map((p) => analysePair(p, p.vocDerived ? settled : used)),
  };
}

export function report(a, files) {
  const out = [];
  out.push(`derived_check: ${files.join(', ')}`);
  if (!a.is_result) {
    out.push('*** FIXTURE DATA INCLUDED. This output is NOT a result about the sensor. ***');
  }
  out.push(`records read ${a.records_read}; left out: ${a.excluded.fixture} fixture, ${a.excluded.quality_not_ok} with quality not ok; ${a.warmup_left_out_of_voc_pairs} warm-up and ${a.voc_range_left_out_of_voc_pairs} voc_range records left out of the TVOC pairs`);
  if (a.excluded.fixture && a.is_result) out.push('(fixture records are not analysed; --include-fixtures analyses them and labels the output)');
  out.push('');
  for (const p of a.pairs) {
    out.push(`${p.y} vs ${p.x}: n=${p.n}, distinct ${p.x}=${p.distinct_x}, r=${p.r ?? 'n/a'}, fit ${p.y} = ${p.intercept ?? 'n/a'} + ${p.slope ?? 'n/a'} x ${p.x}, largest deviation ${p.max_abs_residual ?? 'n/a'}, same-${p.x} spread ${p.max_spread_at_same_x}`);
    out.push(`  ${a.is_result ? 'verdict' : 'FIXTURE, not a result'}: ${p.verdict}`);
  }
  return out.join('\n') + '\n';
}

function main(argv) {
  const files = argv.filter((a) => !a.startsWith('--'));
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const known = ['--json', '--include-fixtures', '--help'];
  const unknown = [...flags].filter((f) => !known.includes(f));
  if (!files.length || flags.has('--help') || unknown.length) {
    process.stderr.write('usage: node tools/derived_check.js <log.ndjson> [more logs] [--json] [--include-fixtures]\n');
    process.exit(files.length && !unknown.length ? 0 : 2);
  }
  const records = [];
  let skipped = 0;
  for (const file of files) {
    try {
      const parsed = readLog(file);
      records.push(...parsed.records);
      skipped += parsed.skipped;
    } catch (err) {
      process.stderr.write(`cannot read ${file}: ${err.message}\n`);
      process.exit(1);
    }
  }
  const a = analyse(records, { includeFixtures: flags.has('--include-fixtures') });
  a.lines_skipped = skipped;
  if (flags.has('--json')) process.stdout.write(JSON.stringify({ files, ...a }, null, 2) + '\n');
  else process.stdout.write(report(a, files) + (skipped ? `(${skipped} lines were not valid records and were skipped)\n` : ''));
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2));
}
