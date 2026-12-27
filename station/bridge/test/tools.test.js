// SYNTHETIC TEST VECTORS throughout. No value here is a measurement, and no verdict printed by
// these tests says anything about the real sensor.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Replay, asReplay, MAX_GAP_MS } from '../tools/replay.js';
import { analyse, analysePair, fit, report, PAIRS, MIN_RECORDS } from '../tools/derived_check.js';
import { createApi, listen } from '../src/api.js';
import { validateRecord } from '../src/schema.js';
import { verifyReading, makeRecord, parseHello } from '../src/record.js';
import { rLine, helloLine, SITE, FakeClock } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.resolve(here, '..');
const device = parseHello(JSON.parse(helloLine())).info;

/** A synthetic record shaped exactly like a live one (fixture false), to prove the tools re-mark it. */
function record(i, fields = {}, { hostMs = Date.parse('2026-12-26T10:00:00.000Z') + i * 2000, fixture = false, flags = [], ok = true } = {}) {
  const v = verifyReading(JSON.parse(rLine({ seq: i, up_ms: 200000 + i * 2000, ...fields })));
  return makeRecord({ reading: v.reading, device, site: SITE, hostMs, quality: { ok, flags }, fixture });
}

// ---- replay ------------------------------------------------------------------------------------

test('replay marking: every served record is a fixture, however it was recorded', () => {
  const recorded = [record(1, { pm25: 10 }), record(2, { pm25: 11 }), record(3, { pm25: 12 }, { hostMs: Date.parse('2026-12-26T10:05:00.000Z') })];
  const before = JSON.stringify(recorded);
  const clock = new FakeClock(Date.parse('2026-12-27T02:00:00.000Z'));
  const replay = new Replay({ records: recorded, file: 'synthetic.ndjson', clock });
  const served = [];
  replay.on('reading', (r) => served.push(r));

  assert.equal(replay.health().mode, 'replay'); // before anything is served
  assert.match(replay.health().site.label, /^REPLAY of a recording/);
  assert.deepEqual(replay.latest(), { state: 'no_data', age_ms: null, record: null, fixture: true, mode: 'replay' });
  // same health keys as the bridge, plus `replay`
  for (const key of ['ok', 'mode', 'fixture', 'state', 'serial', 'port', 'transport', 'source', 'last_frame_age_ms', 'displays', 'devices', 'site', 'started_at', 'uptime_s', 'problems', 'counters']) {
    assert.ok(key in replay.health(), key);
  }

  assert.equal(replay.step(), 2000); // the recorded spacing
  clock.advance(2000);
  assert.equal(replay.step(), MAX_GAP_MS); // a 5-minute pause in the recording is shortened
  clock.advance(MAX_GAP_MS);
  assert.equal(replay.step(), null); // end of file
  assert.equal(replay.step(), null); // and nothing after it
  assert.equal(served.length, 3);

  for (const r of served) {
    assert.equal(r.fixture, true);
    assert.equal(r.source.kind, 'dev_fixture');
    assert.equal(r.site.label, `REPLAY of a recording from 2026-12-26T10:00:02.000Z, not live: ${SITE.label}`); // one label for the whole replay
    assert.deepEqual(validateRecord(r), []);
  }
  assert.equal(served[0].host_ts, '2026-12-27T02:00:00.000Z'); // served time, not measured time
  assert.equal(JSON.stringify(recorded), before); // the recording itself is not altered

  const l = replay.latest();
  assert.deepEqual([l.state, l.fixture, l.mode, l.record.fixture], ['live', true, 'replay', true]);
  assert.ok(replay.history({ step_s: 0 }).records.every((r) => r.fixture === true && r.source.kind === 'dev_fixture'));
  assert.equal(replay.history({}).mode, 'replay');
  assert.equal(replay.summary({}).fixture, true);
  const h = replay.health();
  assert.deepEqual([h.mode, h.fixture, h.replay.finished], ['replay', true, true]);

  clock.advance(6001); // the file is over: the last record goes stale, nothing is repeated
  assert.equal(replay.latest().state, 'stale');
  assert.equal(replay.counters.records_served, 3);
});

test('replay: an already-fixture record stays one, and --loop starts again', () => {
  const r = asReplay(asReplay(record(1), 1000), 2000);
  assert.equal(r.fixture, true);
  assert.equal((r.site.label.match(/REPLAY/g) || []).length, 1);

  const clock = new FakeClock();
  const replay = new Replay({ records: [record(1), record(2)], loop: true, speed: 4, clock });
  assert.equal(replay.step(), 500); // 2 s at speed 4
  assert.equal(replay.step(), 2000); // pause before looping
  assert.equal(replay.step(), 500);
  assert.equal(replay.counters.loops, 1);
  assert.equal(replay.health().replay.finished, false);
});

test('replay over HTTP, started from the command line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-replay-'));
  const file = path.join(dir, 'telemetry-20261226.ndjson');
  fs.writeFileSync(file, [record(1), record(2), record(3)].map((r) => JSON.stringify(r)).join('\n') + '\nnot a record\n');
  const child = spawn(process.execPath, ['tools/replay.js', file, '--http-port', '0', '--speed', '20'], { cwd: BRIDGE });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out); if (m) resolve(Number(m[1])); });
      child.on('exit', (code) => reject(new Error(`replay exited ${code}: ${out}`)));
      setTimeout(() => reject(new Error('replay did not start')), 5000).unref();
    });
    await new Promise((r) => setTimeout(r, 400));
    const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
    const health = await get('/api/health');
    assert.equal(health.mode, 'replay');
    assert.equal(health.fixture, true);
    assert.equal(health.counters.skipped_invalid, 1);
    const latest = await get('/api/telemetry/latest');
    assert.deepEqual([latest.mode, latest.fixture], ['replay', true]);
    assert.equal(latest.record.fixture, true);
    assert.equal(latest.record.source.kind, 'dev_fixture');
    assert.match(latest.record.site.label, /^REPLAY/);
    const hist = await get('/api/telemetry/history?minutes=5&step_s=0');
    assert.equal(hist.records.length, 3);
    assert.ok(hist.records.every((r) => r.fixture === true));
    assert.deepEqual((await get('/api/devices')).devices, []);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay in-process API uses the same routes as the bridge', async () => {
  const replay = new Replay({ records: [record(1)] });
  replay.step();
  const server = createApi(replay);
  const port = await listen(server, 0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/telemetry/latest`);
    const body = await res.json();
    assert.deepEqual([body.mode, body.fixture, body.record.fixture], ['replay', true, true]);
  } finally {
    server.close();
  }
});

// ---- derived_check -----------------------------------------------------------------------------

/** Synthetic series. `rule` turns a TVOC value into the other fields. */
function series(n, rule, opts = {}) {
  const out = [];
  let x = 7;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff; // fixed generator, so the test is repeatable
    const tvoc = 50 + ((x >> 4) % 40) * 5;
    out.push(record(i + 1, { tvoc, ...rule(tvoc, x >> 4) }, opts));
  }
  return out;
}

test('fit: an exact line', () => {
  const f = fit([0, 1, 2, 3], [400, 402, 404, 406]);
  assert.deepEqual([f.slope, f.intercept, f.r, f.max_abs_residual], [2, 400, 1, 0]);
  assert.equal(fit([5, 5, 5], [1, 2, 3]).r, null);
});

test('derived_check on a synthetic unit that computes eCO2 and eCH2O from TVOC', () => {
  const a = analyse(series(400, (tvoc, x) => ({ eco2: 400 + Math.round(1.2 * tvoc), ech2o: Math.round(tvoc / 10), pm25: 5 + (x % 23), pm10: 5 + (x % 23) + ((x >> 8) % 9) })));
  const [eco2, ech2o, pm] = a.pairs;
  assert.equal(a.is_result, true);
  assert.equal(eco2.fixed_function, true);
  assert.match(eco2.verdict, /^eCO2 is a fixed function of TVOC on this unit/);
  assert.ok(Math.abs(eco2.slope - 1.2) < 0.01);
  assert.equal(ech2o.fixed_function, true);
  assert.equal(pm.fixed_function, false);
  assert.match(pm.verdict, /^PM10 is not a fixed function of PM2.5 in this log/);
});

test('derived_check: a fixed relation that is not a straight line', () => {
  const a = analyse(series(400, (tvoc) => ({ eco2: tvoc < 150 ? 400 : 400 + (tvoc - 150) * 7 })));
  assert.equal(a.pairs[0].fixed_function, true);
  assert.match(a.pairs[0].verdict, /same TVOC always gave the same eCO2/);
});

test('derived_check: too few records, or no variation, is "not determined"', () => {
  const few = analyse(series(MIN_RECORDS - 1, (tvoc) => ({ eco2: 400 + tvoc })));
  assert.equal(few.pairs[0].determined, false);
  assert.match(few.pairs[0].verdict, /^not determined, n too small/);

  const flat = analyse(Array.from({ length: 350 }, (_, i) => record(i + 1, { tvoc: 100, eco2: 520 })));
  assert.equal(flat.pairs[0].determined, false);
  assert.match(flat.pairs[0].verdict, /^not determined, too little variation/);
});

test('derived_check: fixture records are left out; with --include-fixtures the output says it is not a result', () => {
  const sim = series(400, (tvoc) => ({ eco2: 400 + tvoc }), { fixture: true });
  const a = analyse(sim);
  assert.equal(a.excluded.fixture, 400);
  assert.equal(a.pairs[0].n, 0);
  assert.match(a.pairs[0].verdict, /^not determined/);

  const b = analyse(sim, { includeFixtures: true });
  assert.equal(b.is_result, false);
  const text = report(b, ['synthetic.ndjson']);
  assert.match(text, /FIXTURE DATA INCLUDED\. This output is NOT a result/);
  assert.ok(!/\n {2}verdict:/.test(text));
  assert.match(text, /FIXTURE, not a result: eCO2 is a fixed function/);
});

test('derived_check: warm-up and not-ok records', () => {
  const recs = [
    ...series(350, (tvoc) => ({ eco2: 400 + tvoc })),
    ...series(40, () => ({ eco2: 0 }), { flags: ['warmup'] }),
    ...series(10, () => ({ eco2: 9999 }), { flags: ['range'], ok: false }),
  ];
  const a = analyse(recs);
  assert.equal(a.excluded.quality_not_ok, 10);
  assert.equal(a.warmup_left_out_of_voc_pairs, 40);
  assert.equal(a.pairs[0].n, 350); // TVOC pairs: settled records only
  assert.equal(a.pairs[2].n, 390); // PM pair: warm-up records count, PM is valid from power-on
  assert.equal(a.pairs[0].fixed_function, true);
  assert.equal(analysePair(PAIRS[0], []).n, 0);
});

test('derived_check from the command line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-derived-'));
  const file = path.join(dir, 'synthetic.ndjson');
  fs.writeFileSync(file, series(320, (tvoc) => ({ eco2: 400 + tvoc })).map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const run = (args) => new Promise((resolve) => {
      const child = spawn(process.execPath, ['tools/derived_check.js', ...args], { cwd: BRIDGE });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('exit', (code) => resolve({ code, out }));
    });
    const text = await run([file]);
    assert.equal(text.code, 0);
    assert.match(text.out, /eCO2 vs TVOC: n=320/);
    const js = await run([file, '--json']);
    assert.equal(JSON.parse(js.out).pairs.length, 3);
    assert.equal((await run([])).code, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
