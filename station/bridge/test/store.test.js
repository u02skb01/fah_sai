// SYNTHETIC TEST VECTORS throughout. No value here is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, logFileName, readLog } from '../src/store.js';
import { verifyReading, makeRecord, parseHello } from '../src/record.js';
import { validateRecord } from '../src/schema.js';
import { rLine, helloLine, SITE, FakeClock } from './helpers.js';

const device = parseHello(JSON.parse(helloLine())).info;
let seq = 0;
function rec(clock, { fixture = false, ok = true, flags = [], ...fields } = {}) {
  const v = verifyReading(JSON.parse(rLine({ seq: ++seq, ...fields })));
  return makeRecord({ reading: v.reading, device, site: SITE, hostMs: clock.now(), quality: { ok, flags }, fixture });
}
const put = (store, clock, o) => { const r = rec(clock, o); store.add(r, clock.now()); return r; };

test('state machine with a fake clock: no_data -> live -> stale -> live', () => {
  const clock = new FakeClock();
  const store = new Store({ clock });
  assert.deepEqual(store.latest(false), { state: 'no_data', age_ms: null, record: null });

  const first = put(store, clock, { pm25: 20 });
  assert.deepEqual(store.latest(false), { state: 'live', age_ms: 0, record: first });

  clock.advance(6000);
  assert.equal(store.latest(false).state, 'live'); // exactly 6 s is still live
  clock.advance(1);
  const stale = store.latest(false);
  assert.equal(stale.state, 'stale');
  assert.equal(stale.age_ms, 6001);
  assert.equal(stale.record, first); // the same stored record, untouched: nothing is re-stamped
  assert.equal(stale.record.host_ts, first.host_ts);

  clock.advance(60000);
  assert.equal(store.latest(false).state, 'stale');
  assert.equal(store.latest(false).age_ms, 66001);

  const second = put(store, clock, { pm25: 21 });
  assert.deepEqual(store.latest(false), { state: 'live', age_ms: 0, record: second });
});

test('live and fixture records are separate series', () => {
  const clock = new FakeClock();
  const store = new Store({ clock });
  put(store, clock, { fixture: true, pm25: 500 });
  assert.equal(store.latest(false).state, 'no_data');
  assert.equal(store.history({}, false).records.length, 0);
  assert.equal(store.summary({}, false).counts.valid, 0);
  assert.equal(store.latest(true).record.fixture, true);
  clock.advance(2000);
  put(store, clock, { pm25: 9 });
  assert.equal(store.latest(false).record.measured.pm25_ugm3, 9);
  assert.ok(store.history({ step_s: 0 }, false).records.every((r) => r.fixture === false));
  assert.ok(store.history({ step_s: 0 }, true).records.every((r) => r.fixture === true));
  assert.equal(store.summary({}, false).channels.pm25_ugm3.max, 9); // the simulated 500 is not in the live statistics
});

test('history: last record of each step, gaps left as gaps', () => {
  const clock = new FakeClock(Date.parse('2026-12-26T14:00:00.000Z'));
  const store = new Store({ clock });
  for (let i = 0; i < 15; i++) { put(store, clock, { pm25: i }); clock.advance(2000); } // 0..28 s
  clock.advance(60000 - 2000); // a gap: next record at 88 s
  put(store, clock, { pm25: 99 });
  clock.advance(1000);

  const all = store.history({ minutes: 5, step_s: 0 }, false);
  assert.equal(all.records.length, 16);
  const h = store.history({ minutes: 5, step_s: 10 }, false);
  // buckets 0-10 s, 10-20 s, 20-30 s hold the last of each: pm25 4, 9, 14; then nothing until 80-90 s
  assert.deepEqual(h.records.map((r) => r.measured.pm25_ugm3), [4, 9, 14, 99]);
  assert.equal(h.count, 4);
  assert.equal(h.fixture, false);
  for (const r of h.records) assert.deepEqual(validateRecord(r), []);
  // a window that ends before the data
  assert.equal(store.history({ minutes: 0.2, step_s: 10 }, false).records.length, 1);
  // bad parameters fall back to the defaults
  assert.equal(store.history({ minutes: 'x', step_s: '' }, false).step_s, 10);
});

test('summary: min, mean, max over ok records; counts; gaps', () => {
  const clock = new FakeClock();
  const store = new Store({ clock });
  put(store, clock, { pm25: 10, tc: 20 }); clock.advance(2000);
  put(store, clock, { pm25: 20, tc: 22 }); clock.advance(2000);
  put(store, clock, { pm25: 3000, ok: false, flags: ['range'] }); clock.advance(10000); // a 10 s gap
  put(store, clock, { pm25: 30, tc: 24, flags: ['gap_before'] });
  store.noteRejected('field_mismatch', false);
  store.noteRejected('raw_checksum', false);
  store.noteRejected('raw_checksum', true); // other series
  clock.advance(500);

  const s = store.summary({ minutes: 60 }, false);
  assert.deepEqual(s.counts, { valid: 4, quality_ok: 3, quality_not_ok: 1, rejected: 2, rejected_by_reason: { field_mismatch: 1, raw_checksum: 1 } });
  assert.deepEqual(s.channels.pm25_ugm3, { group: 'measured', n: 3, min: 10, mean: 20, max: 30 });
  assert.deepEqual(s.channels.temp_c, { group: 'measured', n: 3, min: 20, mean: 22, max: 24 });
  assert.equal(s.channels.eco2_ppm.group, 'estimated');
  assert.equal(s.channels.tvoc_ugm3.group, 'indicative');
  assert.deepEqual(s.flags, { range: 1, gap_before: 1 });
  assert.equal(s.gaps.count, 1);
  assert.equal(s.gaps.longest_s, 10);
  assert.equal(s.observed_s, 4);
  assert.equal(s.since_last_s, 0.5);

  const empty = store.summary({ minutes: 60 }, true);
  assert.equal(empty.counts.valid, 0);
  assert.equal(empty.channels.pm25_ugm3.mean, null);
  assert.equal(empty.counts.rejected, 1);
});

test('the ring keeps 6 hours', () => {
  const clock = new FakeClock();
  const store = new Store({ clock });
  put(store, clock, {});
  clock.advance(6 * 3600 * 1000 - 1);
  assert.equal(store.latest(false).state, 'stale');
  clock.advance(2);
  assert.equal(store.latest(false).state, 'no_data');
});

test('log file: one valid line per record; restart loads them back as old records, never as new', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-store-'));
  try {
    const clock = new FakeClock(Date.parse('2026-12-26T14:00:00.000Z'));
    const store = new Store({ clock, dataDir: dir });
    const a = put(store, clock, { pm25: 7 }); clock.advance(2000);
    const b = put(store, clock, { pm25: 8, fixture: true }); clock.advance(2000);
    const file = path.join(dir, logFileName(clock.now()));
    assert.match(path.basename(file), /^telemetry-\d{8}\.ndjson$/);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, [a, b]);
    fs.appendFileSync(file, 'not json\n{"schema":"other"}\n');
    assert.deepEqual(readLog(file).skipped, 2);

    clock.advance(600000); // ten minutes later, a new process
    const again = new Store({ clock, dataDir: dir });
    again.restore();
    assert.equal(again.counters.restored, 2);
    assert.equal(again.counters.restore_skipped, 2);
    const l = again.latest(false);
    assert.equal(l.state, 'stale');
    assert.deepEqual(l.record, a); // same receipt time as when it was received
    assert.equal(l.age_ms, 604000);
    assert.equal(again.latest(true).record.fixture, true); // a logged fixture stays a fixture

    // restarted within 6 s of the last record: still not live, the record belongs to the earlier run
    const quick = new Store({ clock: new FakeClock(Date.parse('2026-12-26T14:00:01.000Z')), dataDir: dir });
    quick.restore();
    assert.deepEqual([quick.latest(false).state, quick.latest(false).age_ms], ['stale', 1000]);
    assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 4); // restoring writes nothing
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a log that cannot be written is reported, not hidden', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-store-'));
  try {
    const blocker = path.join(dir, 'file');
    fs.writeFileSync(blocker, 'x');
    const clock = new FakeClock();
    const store = new Store({ clock, dataDir: path.join(blocker, 'sub') }); // a directory cannot be made under a file
    put(store, clock, {});
    assert.equal(store.counters.log_write_errors, 1);
    assert.ok(store.lastLogError);
    assert.equal(store.latest(false).state, 'live'); // the real record is still served
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('summary: TVOC and the two estimates leave out warm-up and voc_range records; PM does not', () => {
  const clock = new FakeClock();
  const store = new Store({ clock });
  put(store, clock, { pm25: 10, tvoc: 9000, eco2: 9000, flags: ['warmup'] }); clock.advance(2000);
  put(store, clock, { pm25: 20, tvoc: 100, eco2: 520 }); clock.advance(2000);
  put(store, clock, { pm25: 30, tvoc: 5000, eco2: 520, flags: ['voc_range'] }); clock.advance(2000);
  put(store, clock, { pm25: 40, tvoc: 300, eco2: 760 });
  const s = store.summary({ minutes: 5 }, false);
  assert.deepEqual(s.channels.pm25_ugm3, { group: 'measured', n: 4, min: 10, mean: 25, max: 40 });
  assert.deepEqual(s.channels.tvoc_ugm3, { group: 'indicative', n: 2, min: 100, mean: 200, max: 300 });
  assert.deepEqual(s.channels.eco2_ppm, { group: 'estimated', n: 2, min: 520, mean: 640, max: 760 });
  assert.equal(s.counts.quality_ok, 4);
  assert.match(s.voc_stats_over, /neither warmup nor voc_range/);
});
