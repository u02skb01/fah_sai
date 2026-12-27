// The mock, the bundled sample data, the captured API samples and the review-request tool.
// SYNTHETIC TEST VECTORS throughout. No value here is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store, logFileName, logFilesBetween } from '../src/store.js';
import { Hub } from '../src/hub.js';
import { validateRecord } from '../src/schema.js';
import { decodeHex, encodeFrame, toHex } from '../src/m702.js';
import { generateSample, sampleText, SAMPLE_FILE } from '../tools/make_sample.js';
import { buildReviewRequest, ReviewError, LIMITS, utcStamp, parseArgs } from '../tools/review_request.js';
import { makeHub, helloLine, rLine, frameBytes, hex, FakeClock, SITE } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.resolve(here, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(BRIDGE, ...p), 'utf8'));

/** Every module a file reaches through imports: local files (resolved) and package names. */
function importGraph(entry) {
  const seen = new Set();
  const names = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(file), spec);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) walk(target);
      } else names.add(spec);
    }
  };
  walk(path.join(BRIDGE, entry));
  return { files: [...seen].map((f) => path.relative(BRIDGE, f).split(path.sep).join('/')), names: [...names] };
}

// ---- frame encoder --------------------------------------------------------------------------------

test('encodeFrame is the inverse of the decoder', () => {
  for (const f of [{ eco2: 412, ech2o: 8, tvoc: 103, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2 }, { eco2: 5000, ech2o: 1000, tvoc: 2000, pm25: 999, pm10: 1000, tc: -27.5, rh: 100 }, { eco2: 400, ech2o: 0, tvoc: 0, pm25: 0, pm10: 0, tc: 0, rh: 0 }]) {
    const r = decodeHex(toHex(encodeFrame(f)));
    assert.equal(r.ok, true);
    assert.deepEqual(r.fields, f);
    assert.equal(r.frac_gt9, false);
  }
  assert.equal(toHex(encodeFrame({ eco2: 412, ech2o: 8, tvoc: 103, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2 })), hex(frameBytes()));
});

// ---- bundled sample log ---------------------------------------------------------------------------

test('the bundled sample log is the generator output, and is plainly simulated', () => {
  const onDisk = fs.readFileSync(SAMPLE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(onDisk, sampleText(), 'run "node tools/make_sample.js" to regenerate');
  const recs = generateSample();
  assert.ok(recs.length >= 430 && recs.length <= 450);
  for (const r of recs) {
    assert.deepEqual(validateRecord(r), []);
    assert.equal(r.fixture, true);
    assert.equal(r.source.kind, 'dev_fixture');
    assert.match(r.site.label, /SIMULATED, not a measurement/);
    assert.equal(decodeHex(r.raw).fields.pm25, r.measured.pm25_ugm3); // raw and values agree
  }
  const t = recs.map((r) => Date.parse(r.host_ts));
  assert.ok(t.at(-1) - t[0] >= 14 * 60000 && t.at(-1) - t[0] <= 15 * 60000); // about 15 minutes
  const steps = t.slice(1).map((x, i) => x - t[i]);
  assert.equal(steps.filter((s) => s !== 2000).length, 1); // every 2 s, except one gap
  assert.ok(Math.max(...steps) > 6000 && Math.max(...steps) < 30000); // a short one
  const flagged = (f) => recs.filter((r) => r.quality.flags.includes(f));
  assert.ok(recs[0].quality.flags.includes('warmup') && flagged('warmup').length >= 50); // a warm-up start
  assert.ok(!recs.at(-1).quality.flags.includes('warmup'));
  assert.ok(flagged('rh_high').length >= 10); // a humid stretch
  assert.equal(flagged('range').length, 1); // one out-of-range record
  assert.equal(recs.filter((r) => !r.quality.ok).length, 1);
  assert.equal(flagged('gap_before').length, 1);
  assert.equal(flagged('voc_range').length, 1);
  assert.equal(flagged('voc_range')[0].quality.ok, true);
  assert.equal(flagged('stuck').length, 0);
});

// ---- mock -----------------------------------------------------------------------------------------

test('npm scripts contain no shell syntax', () => {
  const scripts = readJson('package.json').scripts;
  assert.equal(scripts.mock, 'node tools/mock.js');
  for (const [name, cmd] of Object.entries(scripts)) assert.match(cmd, /^node [\w./ -]+$/, name);
});

test('the mock, replay and review paths never load the serial library', () => {
  for (const entry of ['tools/mock.js', 'tools/replay.js', 'tools/review_request.js', 'tools/derived_check.js', 'tools/make_sample.js']) {
    const g = importGraph(entry);
    assert.ok(!g.names.includes('serialport'), entry);
    assert.ok(!g.files.includes('src/transports.js'), entry);
    assert.ok(g.names.every((n) => n.startsWith('node:')), `${entry} imports only Node built-ins: ${g.names}`);
  }
  // and the check itself can see the library where it is used
  assert.ok(importGraph('src/server.js').names.includes('serialport'));
});

test('the mock runs with no installed packages and serves the API in replay mode', { timeout: 30000 }, async () => {
  // A copy of the package without node_modules: what a fresh checkout looks like before any install.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-mock-'));
  for (const name of ['src', 'tools', 'schema', 'samples', 'package.json']) fs.cpSync(path.join(BRIDGE, name), path.join(dir, name), { recursive: true });
  assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
  const child = spawn(process.execPath, [path.join('tools', 'mock.js'), '--http-port', '0', '--speed', '20'], { cwd: dir });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  try {
    const end = Date.now() + 8000;
    let port = null;
    while (!port && Date.now() < end) {
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      port = m && Number(m[1]);
      if (!port) await sleep(50);
    }
    assert.ok(port, `mock did not start: ${out} ${err}`);
    assert.match(out, /SIMULATED/);
    await sleep(700);
    const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
    const health = await get('/api/health');
    assert.deepEqual([health.ok, health.mode, health.fixture, health.serial], [true, 'replay', true, 'none']);
    assert.deepEqual([health.replay.file, health.replay.loop, health.replay.records], ['sample-telemetry.ndjson', true, generateSample().length]);
    assert.match(health.site.label, /SIMULATED, not a measurement/);
    const latest = await get('/api/telemetry/latest');
    assert.deepEqual([latest.state, latest.fixture, latest.mode, latest.record.fixture, latest.record.source.kind], ['live', true, 'replay', true, 'dev_fixture']);
    assert.match(latest.record.site.label, /^REPLAY of a recording.*SIMULATED, not a measurement/);
    assert.deepEqual(validateRecord(latest.record), []);
    const hist = await get('/api/telemetry/history?minutes=5&step_s=0');
    assert.ok(hist.records.length >= 3);
    assert.ok(hist.records.every((r) => r.fixture === true && r.source.kind === 'dev_fixture'));
    assert.equal(new Set(hist.records.map((r) => r.site.label)).size, 1); // one label for the whole run
    const sum = await get('/api/telemetry/summary?minutes=5');
    assert.deepEqual([sum.mode, sum.fixture], ['replay', true]);
    assert.deepEqual((await get('/api/devices')).devices, []);
    const res = await fetch(`http://127.0.0.1:${port}/api/telemetry/latest`, { headers: { Origin: 'null' } });
    assert.equal(res.headers.get('access-control-allow-origin'), 'null'); // a page opened from a file
    await res.arrayBuffer();
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the mock refuses odd arguments', () => {
  const run = (args) => spawnSync(process.execPath, [path.join('tools', 'mock.js'), ...args], { cwd: BRIDGE, encoding: 'utf8', timeout: 10000 });
  assert.equal(run(['--frobnicate']).status, 2);
  assert.equal(run(['some-file.ndjson']).status, 2); // the mock serves only the bundled sample
  assert.equal(run(['--help']).status, 0);
});

// ---- captured API samples ------------------------------------------------------------------------

test('samples/api: captured responses are fixture-marked and have the keys the code returns today', () => {
  const s = (name) => readJson('samples', 'api', name);
  // what the code returns now, from an in-process hub in the same simulated situation
  const h = makeHub({ startFixture: true });
  const empty = h.hub.latest();
  const sensor = h.connect('tcp', { forced: true });
  const display = h.connect('tcp', { forced: true });
  sensor.send(helloLine({ sim: true }));
  display.send(helloLine({ board: 'wio_terminal', role: 'display', display: true, boot: '0000beef', sim: true }));
  sensor.send(rLine({ seq: 1 }));
  h.run(1000);
  const keys = (o) => Object.keys(o).sort();
  // Every key in a captured sample must still be returned today. The code may have gained keys
  // since the capture (additions are allowed by the contract); it may not have lost any.
  const still = (sample, now, what) => { for (const k of Object.keys(sample)) assert.ok(k in now, `${what}: "${k}" is no longer returned`); };

  assert.deepEqual(s('latest-no_data.json'), empty);
  assert.deepEqual(s('latest-no_data.json'), { state: 'no_data', age_ms: null, record: null, fixture: true, mode: 'simulated' });

  const live = s('latest-live.json');
  still(live, h.hub.latest(), 'latest');
  assert.deepEqual([live.state, live.fixture, live.mode], ['live', true, 'simulated']);
  assert.ok(live.age_ms <= 6000);
  const stale = s('latest-stale.json');
  assert.deepEqual([stale.state, stale.fixture, stale.mode], ['stale', true, 'simulated']);
  assert.ok(stale.age_ms > 6000);
  assert.deepEqual(stale.record, live.record); // the same record, only older

  const health = s('health.json');
  still(health, h.hub.health(), 'health');
  still(health.source, h.hub.health().source, 'health.source');
  still(health.counters, h.hub.health().counters, 'health.counters');
  assert.deepEqual([health.mode, health.fixture, health.serial, health.transport, health.source.sim], ['simulated', true, 'connected', 'tcp', true]);

  const hist = s('history.json');
  still(hist, h.hub.history({}), 'history');
  assert.deepEqual([hist.mode, hist.fixture, hist.step_s], ['simulated', true, 10]);
  assert.ok(hist.records.length >= 2 && hist.records.length <= 5 && hist.count === hist.records.length);

  const sum = s('summary.json');
  const sumNow = h.hub.summary({});
  still(sum, sumNow, 'summary');
  still(sum.counts, sumNow.counts, 'summary.counts');
  assert.deepEqual(keys(sum.channels), keys(sumNow.channels));
  still(sum.channels.pm25_ugm3, sumNow.channels.pm25_ugm3, 'summary.channels.pm25_ugm3');
  still(sum.gaps, sumNow.gaps, 'summary.gaps');
  assert.deepEqual([sum.mode, sum.fixture], ['simulated', true]);
  assert.deepEqual(sum.counts.rejected_by_reason, { field_mismatch: 1, checksum: 1 });

  const devs = s('devices.json');
  still(devs, h.hub.deviceList(), 'devices');
  assert.equal(devs.devices.length, 2);
  for (const d of devs.devices) {
    still(d, h.hub.deviceList().devices[0], 'devices[]');
    assert.equal(d.fixture, true);
  }

  for (const r of [live.record, stale.record, ...hist.records]) {
    assert.deepEqual(validateRecord(r), []);
    assert.equal(r.fixture, true);
    assert.equal(r.source.kind, 'dev_fixture');
    assert.match(r.site.label, /SIMULATED, not a measurement/);
  }

  // the event stream, as raw text
  const text = fs.readFileSync(path.join(BRIDGE, 'samples', 'api', 'stream.txt'), 'utf8').replace(/\r\n/g, '\n');
  const events = text.split('\n\n').filter((b) => b.startsWith('event: ')).map((b) => ({ event: /^event: (.+)$/m.exec(b)[1], data: JSON.parse(/^data: (.+)$/m.exec(b)[1]) }));
  assert.ok(events.length >= 4);
  assert.equal(events[0].event, 'status');
  for (const kind of ['status', 'reading', 'problem']) assert.ok(events.some((e) => e.event === kind), kind);
  assert.ok(events.every((e) => e.data.fixture === true));
  assert.deepEqual(validateRecord(events.find((e) => e.event === 'reading').data), []);

  // no file in the folder claims to be live
  for (const name of fs.readdirSync(path.join(BRIDGE, 'samples', 'api'))) {
    const body = fs.readFileSync(path.join(BRIDGE, 'samples', 'api', name), 'utf8');
    assert.ok(!/"fixture": ?false/.test(body) && !/"mode": ?"live"/.test(body) && !/live_device/.test(body), name);
  }
});

// ---- review request --------------------------------------------------------------------------------

/** A bridge log in a temp folder, written by the real pipeline from a fake device. */
function loggedSession({ transport = 'serial', readings = 30, startAt = '2026-12-26T14:50:00.000Z' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-review-'));
  const clock = new FakeClock(Date.parse(startAt));
  const store = new Store({ clock, dataDir: dir });
  const hub = new Hub({ clock, store, site: SITE });
  hub.attach({ id: 'l1', path: '/dev/fake', transport, forced: true, write: () => {} });
  hub.onLine('l1', helloLine({ board: 'uno_r4', boot: 'a1b2c3d4' }));
  for (let i = 0; i < readings; i++) {
    hub.onLine('l1', rLine({ seq: i, up_ms: 300000 + i * 2000, pm25: 20 + i, pm10: 30 + i, tc: 26.5, rh: 55, tvoc: 120 + i }));
    clock.advance(2000);
  }
  return { dir, clock, store, hub, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const sha = (file) => `0x${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;

test('review request: built from the log, with the exact lines and their hash', () => {
  const s = loggedSession(); // 30 readings, 14:50:00 to 14:50:58; the clock now reads 14:51:00
  try {
    s.clock.advance(9 * 60000); // 15:00:00
    const now = s.clock.now();
    const r = buildReviewRequest({ now, minutes: 10, reason: '  Haze seen from the window at 21:50.  ', agreement: 2, dataDir: s.dir });

    assert.equal(path.basename(r.requestFile), 'review-20261226T150000Z.json');
    assert.equal(path.dirname(r.requestFile), path.join(s.dir, 'review')); // default: <data-dir>/review
    const onDisk = JSON.parse(fs.readFileSync(r.requestFile, 'utf8'));
    assert.deepEqual(onDisk, r.request);
    assert.equal(r.requestSha256, sha(r.requestFile));

    assert.deepEqual(Object.keys(onDisk), ['schema', 'fixture', 'created_at', 'kind', 'trigger_rule', 'reason', 'agreement_hint', 'site', 'window', 'source', 'summary', 'records_file', 'records_sha256', 'limits']);
    assert.equal(onDisk.schema, 'fahsai.review-request/1');
    assert.equal(onDisk.fixture, false);
    assert.equal(onDisk.created_at, '2026-12-26T15:00:00.000Z');
    assert.equal(onDisk.kind, 'operator_request'); // there is no automatic trigger
    assert.equal(onDisk.trigger_rule, null);
    assert.equal(onDisk.reason, 'Haze seen from the window at 21:50.');
    assert.equal(onDisk.agreement_hint, 2);
    assert.deepEqual(onDisk.site, SITE);
    assert.deepEqual(onDisk.window, { from: '2026-12-26T14:50:00.000Z', to: '2026-12-26T15:00:00.000Z', minutes: 10 });
    assert.deepEqual(onDisk.source, { board: 'uno_r4', sensor: 'M702-UART', fw: 'fahsai-station 0.1.0', boots: ['a1b2c3d4'] });
    assert.deepEqual(onDisk.limits, LIMITS);
    assert.equal(LIMITS.length, 3);

    // summary: same numbers as the API's summary code, measured channels and TVOC only
    assert.deepEqual(Object.keys(onDisk.summary), ['stats_over', 'voc_stats_over', 'counts', 'flags', 'channels', 'gaps']);
    assert.deepEqual(Object.keys(onDisk.summary.channels), ['pm25_ugm3', 'pm10_ugm3', 'temp_c', 'rh_pct', 'tvoc_ugm3']);
    const api = s.store.summary({ minutes: 10 }, false);
    for (const name of Object.keys(onDisk.summary.channels)) assert.deepEqual(onDisk.summary.channels[name], api.channels[name]);
    assert.deepEqual(onDisk.summary.channels.pm25_ugm3, { group: 'measured', n: 30, min: 20, mean: 34.5, max: 49 });
    assert.deepEqual(onDisk.summary.counts, { valid: 30, quality_ok: 30, quality_not_ok: 0 });
    assert.deepEqual(onDisk.summary.gaps, api.gaps);

    // the records file: exactly the log lines of the window, and the hash matches
    assert.equal(onDisk.records_file, 'review-20261226T150000Z.records.ndjson');
    assert.equal(onDisk.records_sha256, sha(r.recordsFile));
    const log = fs.readFileSync(path.join(s.dir, logFileName(now)), 'utf8');
    assert.equal(fs.readFileSync(r.recordsFile, 'utf8'), log);
    assert.equal(r.records, 30);

    // a second run in the same second does not overwrite the first
    assert.throws(() => buildReviewRequest({ now, minutes: 10, reason: 'again', dataDir: s.dir }), (e) => e instanceof ReviewError && e.code === 'exists');
  } finally {
    s.cleanup();
  }
});

test('review request: only the records inside the window are used', () => {
  const s = loggedSession({ readings: 60 }); // 14:50:00 .. 14:51:58
  try {
    const now = Date.parse('2026-12-26T14:52:00.000Z');
    const out = path.join(s.dir, 'elsewhere');
    const r = buildReviewRequest({ now, minutes: 1, reason: 'last minute only', dataDir: s.dir, outDir: out });
    assert.equal(path.dirname(r.requestFile), out);
    const lines = fs.readFileSync(r.recordsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 30); // 14:51:00 .. 14:51:58
    assert.equal(lines[0].host_ts, '2026-12-26T14:51:00.000Z');
    assert.equal(r.request.summary.counts.valid, 30);
    assert.equal(r.request.summary.channels.pm25_ugm3.min, 50);
    assert.equal(r.request.agreement_hint, null);
  } finally {
    s.cleanup();
  }
});

test('review request: refuses when there is no valid record', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-review-'));
  const s = loggedSession();
  try {
    assert.throws(() => buildReviewRequest({ minutes: 10, reason: 'x', dataDir: empty }), (e) => e.code === 'no_records' && /no valid record in the last 10 minutes/.test(e.message));
    // records exist, but all older than the window
    const later = Date.parse('2026-12-26T16:00:00.000Z');
    assert.throws(() => buildReviewRequest({ now: later, minutes: 10, reason: 'x', dataDir: s.dir }), (e) => e.code === 'no_records');
    // a log holding only broken lines
    fs.writeFileSync(path.join(empty, logFileName(later)), 'garbage\n{"schema":"fahsai.telemetry/1"}\n');
    assert.throws(() => buildReviewRequest({ now: later, minutes: 10, reason: 'x', dataDir: empty }), (e) => e.code === 'no_records');
    assert.equal(fs.existsSync(path.join(empty, 'review')), false); // nothing written on refusal
    assert.equal(fs.existsSync(path.join(s.dir, 'review')), false);
  } finally {
    s.cleanup();
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('review request: refuses simulated records unless told, and then says SIMULATED', () => {
  const s = loggedSession({ transport: 'tcp' }); // the test transport: every record is a fixture
  try {
    const now = s.clock.now();
    assert.throws(() => buildReviewRequest({ now, minutes: 10, reason: 'haze', dataDir: s.dir }), (e) => e.code === 'fixtures' && /30 simulated \(fixture\) records/.test(e.message));
    assert.equal(fs.existsSync(path.join(s.dir, 'review')), false);

    const r = buildReviewRequest({ now, minutes: 10, reason: 'haze', dataDir: s.dir, includeFixtures: true });
    assert.equal(r.request.fixture, true);
    assert.equal(r.request.reason, 'SIMULATED: haze');
    assert.equal(r.request.kind, 'operator_request');
    assert.equal(r.request.trigger_rule, null);
    assert.ok(fs.readFileSync(r.recordsFile, 'utf8').trim().split('\n').every((l) => JSON.parse(l).fixture === true));
  } finally {
    s.cleanup();
  }
});

test('review request: one simulated record among real ones is enough to refuse', () => {
  const s = loggedSession({ readings: 5 });
  try {
    s.hub.detach('l1');
    s.hub.attach({ id: 'l2', path: 'tcp://sim', transport: 'tcp', forced: true, write: () => {} });
    s.hub.onLine('l2', helloLine({ boot: '51510000', sim: true }));
    s.hub.onLine('l2', rLine({ boot: '51510000', seq: 1 }));
    const now = s.clock.advance(1000);
    assert.throws(() => buildReviewRequest({ now, minutes: 10, reason: 'x', dataDir: s.dir }), (e) => e.code === 'fixtures' && /1 simulated \(fixture\) record out of 6/.test(e.message));
    const r = buildReviewRequest({ now, minutes: 10, reason: 'x', dataDir: s.dir, includeFixtures: true });
    assert.deepEqual([r.request.fixture, r.request.reason, r.request.source.boots], [true, 'SIMULATED: x', ['a1b2c3d4', '51510000']]);
  } finally {
    s.cleanup();
  }
});

test('review request: arguments', () => {
  const s = loggedSession({ readings: 3 });
  try {
    const now = s.clock.now();
    for (const bad of [{ minutes: 0 }, { minutes: NaN }, { minutes: 10, reason: '   ' }, { minutes: 10, reason: 'x'.repeat(501) }, { minutes: 10, reason: 'x', agreement: -1 }, { minutes: 10, reason: 'x', agreement: 1.5 }]) {
      assert.throws(() => buildReviewRequest({ now, reason: 'ok', dataDir: s.dir, ...bad }), (e) => e.code === 'usage', JSON.stringify(bad));
    }
    assert.deepEqual(parseArgs(['--minutes', '10', '--reason', 'why', '--agreement', '3', '--include-fixtures']).agreement, 3);
    assert.throws(() => parseArgs(['--agreement', 'two']), (e) => e.code === 'usage');
    assert.throws(() => parseArgs(['--send']), (e) => e.code === 'usage');
    assert.equal(utcStamp(Date.parse('2026-01-02T03:04:05.678Z')), '20260102T030405Z');
    assert.match(utcStamp(Date.now()), /^\d{8}T\d{6}Z$/); // no colon: valid in a Windows file name
  } finally {
    s.cleanup();
  }
});

test('review request: a window that crosses midnight reads both daily logs', () => {
  const from = new Date(2026, 11, 26, 23, 55).getTime();
  const to = new Date(2026, 11, 27, 0, 5).getTime();
  assert.deepEqual(logFilesBetween('d', from, to).map((f) => path.basename(f)), ['telemetry-20261226.ndjson', 'telemetry-20261227.ndjson']);
  assert.deepEqual(logFilesBetween('d', to, to).map((f) => path.basename(f)), ['telemetry-20261227.ndjson']);
});

test('review request: no network, no chain, no serial port anywhere in its code', () => {
  const g = importGraph('tools/review_request.js');
  assert.deepEqual(g.names.sort(), ['node:crypto', 'node:fs', 'node:path', 'node:url']);
  assert.ok(!g.files.includes('src/api.js') && !g.files.includes('src/transports.js') && !g.files.includes('src/hub.js'));
  for (const f of g.files) {
    const src = fs.readFileSync(path.join(BRIDGE, f), 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(src) && !/XMLHttpRequest|WebSocket|child_process/.test(src), f);
  }
});

test('review request from the command line: prints the hash; refusals exit 1; usage errors exit 2', () => {
  const s = loggedSession();
  const nowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-review-'));
  try {
    // the command line uses the real clock, so write a log line dated a few seconds ago
    const rec = JSON.parse(fs.readFileSync(path.join(s.dir, logFileName(s.clock.now())), 'utf8').split('\n')[0]);
    const dated = (fixture) => JSON.stringify({ ...rec, host_ts: new Date(Date.now() - 5000).toISOString(), fixture, source: { ...rec.source, kind: fixture ? 'dev_fixture' : 'live_device' } });
    const logFile = path.join(nowDir, logFileName(Date.now() - 5000));
    fs.writeFileSync(logFile, dated(false) + '\n');
    const run = (args) => spawnSync(process.execPath, [path.join('tools', 'review_request.js'), ...args], { cwd: BRIDGE, encoding: 'utf8', timeout: 10000 });

    const ok = run(['--minutes', '10', '--reason', 'Smell of smoke in the room', '--agreement', '2', '--data-dir', nowDir]);
    assert.equal(ok.status, 0, ok.stderr);
    const file = /request:\s+(.+\.json)/.exec(ok.stdout)[1].trim();
    assert.ok(ok.stdout.includes(`request sha256: ${sha(file)}`));
    assert.match(ok.stdout, /Nothing was sent anywhere/);
    const req = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([req.fixture, req.kind, req.trigger_rule, req.agreement_hint, req.reason], [false, 'operator_request', null, 2, 'Smell of smoke in the room']);

    const none = run(['--minutes', '10', '--reason', 'x', '--data-dir', s.dir]); // that log is dated in the fake past
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no valid record in the last 10 minutes/);

    fs.writeFileSync(logFile, dated(true) + '\n');
    const fx = run(['--minutes', '10', '--reason', 'x', '--data-dir', nowDir]);
    assert.equal(fx.status, 1);
    assert.match(fx.stderr, /simulated \(fixture\) record/);
    const fxOk = run(['--minutes', '10', '--reason', 'x', '--data-dir', nowDir, '--include-fixtures', '--out', path.join(nowDir, 'out2')]);
    assert.equal(fxOk.status, 0, fxOk.stderr);
    assert.match(fxOk.stdout, /^SIMULATED review request/);
    const fxReq = JSON.parse(fs.readFileSync(/request:\s+(.+\.json)/.exec(fxOk.stdout)[1].trim(), 'utf8'));
    assert.deepEqual([fxReq.fixture, fxReq.reason], [true, 'SIMULATED: x']);

    assert.equal(run(['--reason', 'x']).status, 2); // no --minutes
    assert.equal(run(['--minutes', '10']).status, 2); // no --reason
    assert.equal(run(['--minutes', '10', '--reason', 'x', '--post']).status, 2);
  } finally {
    s.cleanup();
    fs.rmSync(nowDir, { recursive: true, force: true });
  }
});
