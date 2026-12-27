// SYNTHETIC TEST VECTORS throughout. The "devices" here are in-memory fakes; no value is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PROBE_TRIES } from '../src/hub.js';
import { validateRecord } from '../src/schema.js';
import { makeHub, helloLine, rLine, frameBytes, hex } from './helpers.js';

const UNO = { board: 'uno_r4', role: 'sensor', display: false, boot: 'a1b2c3d4' };
const WIO = { board: 'wio_terminal', role: 'display', display: true, boot: '0000beef' };

/** Feed one reading every 2 s of fake time, like the sensor does. */
function feed(h, link, count, { boot = 'a1b2c3d4', startSeq = 1, fields = (i) => ({ pm25: 10 + (i % 5) }) } = {}) {
  for (let i = 0; i < count; i++) {
    link.send(rLine({ boot, seq: startSeq + i, up_ms: 200000 + (startSeq + i) * 2000, ...fields(i) }));
    h.run(2000);
  }
}

test('a port is probed with "?" and nothing is accepted before a hello', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  h.run(250);
  assert.deepEqual(uno.written, []); // not in the first 300 ms
  h.run(250);
  assert.deepEqual(uno.written, ['?\n']);
  h.run(1500);
  assert.deepEqual(uno.written, ['?\n', '?\n']);

  uno.send(rLine({ seq: 1 })); // a perfectly valid reading, but we do not know who sent it
  assert.equal(h.hub.latest().state, 'no_data');
  assert.equal(h.hub.counters.rejected.no_hello, 1);

  uno.send(helloLine(UNO));
  h.run(3000);
  assert.equal(uno.written.length, 2); // no more probes once it has answered
  uno.send(rLine({ seq: 2 }));
  const l = h.hub.latest();
  assert.equal(l.state, 'live');
  assert.equal(l.record.seq, 2);
  assert.deepEqual(validateRecord(l.record), []);
  assert.equal(l.record.fixture, false);
  assert.equal(l.record.source.kind, 'live_device');
  assert.equal(l.record.source.board, 'uno_r4');
  assert.equal(l.record.host_ts, new Date(h.clock.now()).toISOString());
  const health = h.hub.health();
  assert.deepEqual([health.ok, health.mode, health.serial, health.port, health.state], [true, 'live', 'connected', uno.path, 'live']);
  assert.equal(health.counters.records_valid, 1);
});

test('a silent auto-discovered port is given up as "not ours"; a forced one is probed for ever', () => {
  const h = makeHub();
  const stranger = h.connect('serial');
  const forced = h.connect('serial', { forced: true });
  const notOurs = [];
  h.hub.on('not_ours', (id) => notOurs.push(id));
  stranger.send('m702_probe: press ? for help'); // text from some other firmware
  h.run(12000);
  assert.deepEqual(notOurs, [stranger.id]);
  assert.equal(stranger.written.length, PROBE_TRIES);
  assert.ok(forced.written.length > PROBE_TRIES);
  assert.equal(h.hub.counters.non_json_lines, 1);
  assert.equal(h.hub.deviceList().devices[0].last_text, 'm702_probe: press ? for help');
});

test('a reading whose fields disagree with its raw frame is rejected and counted', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const problems = [];
  h.hub.on('problem', (p) => problems.push(p));

  uno.send(rLine({ seq: 1, override: { pm25: 13 } })); // raw says 12
  uno.send(rLine({ seq: 2, override: { tc: 27.5 } })); // raw says 27.4
  uno.send(rLine({ seq: 3, override: { eco2: undefined } })); // field missing
  uno.send(rLine({ seq: 4, override: { raw: hex(frameBytes({ cksumDelta: 1 })) } }));
  uno.send(rLine({ seq: 5, override: { raw: hex(frameBytes({ cksumDelta: 0x80 })) } }));
  uno.send(rLine({ seq: 6, override: { raw: '3c02' } }));
  uno.send(rLine({ seq: 7, override: { seq: -1 } }));
  uno.send(rLine({ seq: 8, override: { up_ms: 'soon' } }));
  uno.send('{"t":"r","v":1,'); // cut off
  assert.equal(h.hub.latest().state, 'no_data');
  const c = h.hub.counters;
  assert.deepEqual(c.rejected, { field_mismatch: 3, raw_checksum: 1, raw_cksum_off80: 1, raw_hex: 1, bad_shape: 2 });
  assert.equal(c.records_rejected, 8);
  assert.equal(c.json_errors, 1);
  assert.equal(c.records_valid, 0);
  assert.equal(problems.length, 8);
  assert.match(problems[0].detail, /pm25: line 13, raw 12/);
  assert.equal(h.hub.summary({}).counts.rejected, 8);

  uno.send(rLine({ seq: 9, tc: 27.4, override: { tc: 27.40001 } })); // float noise is not a disagreement
  assert.equal(h.hub.latest().record.seq, 9);
  assert.equal(h.hub.latest().record.measured.temp_c, 27.4); // the bridge's own decode of raw
});

test('the same line twice is not a new reading', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const line = rLine({ seq: 5, up_ms: 300000 });
  uno.send(line);
  uno.send(line);
  assert.equal(h.hub.counters.records_valid, 1);
  assert.equal(h.hub.counters.rejected.duplicate, 1);
  assert.equal(h.hub.history({ step_s: 0 }).records.length, 1);
});

test('device error lines are counted and passed on as problems, never as readings', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const problems = [];
  h.hub.on('problem', (p) => problems.push(p));
  uno.send(JSON.stringify({ t: 'e', v: 1, boot: 'a1b2c3d4', up_ms: 40990, code: 'timeout' }));
  uno.send(JSON.stringify({ t: 'e', v: 1, boot: 'a1b2c3d4', up_ms: 41990, code: 'cksum_off80', raw: hex(frameBytes({ cksumDelta: 0x80 })) }));
  uno.send(JSON.stringify({ t: 'x' }));
  assert.deepEqual(h.hub.counters.device_errors, { timeout: 1, cksum_off80: 1 });
  assert.equal(h.hub.counters.unknown_type, 1);
  assert.deepEqual(problems.map((p) => [p.kind, p.code]), [['device_error', 'timeout'], ['device_error', 'cksum_off80']]);
  assert.equal(h.hub.latest().state, 'no_data');
});

test('a board that restarts: new boot id is taken from its hello; a reading with an unknown boot is refused', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  feed(h, uno, 2);
  uno.written.length = 0;
  // restart, and the boot-time hello was lost
  uno.send(rLine({ boot: 'feedf00d', seq: 0, up_ms: 1500 }));
  assert.equal(h.hub.counters.rejected.boot_mismatch, 1);
  h.run(1500);
  assert.ok(uno.written.includes('?\n')); // the bridge asks who it is
  uno.send(helloLine({ ...UNO, boot: 'feedf00d' }));
  uno.send(rLine({ boot: 'feedf00d', seq: 1, up_ms: 3500, warm: true }));
  const l = h.hub.latest();
  assert.equal(l.record.source.boot, 'feedf00d');
  assert.deepEqual(l.record.quality.flags, ['warmup']);
  assert.equal(l.record.quality.ok, true);
  assert.equal(h.hub.counters.boots_seen, 1);
});

test('stale after 6 s without a valid record; unplug and replug recovers; the gap is flagged', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const statuses = [];
  h.hub.on('status', (s) => statuses.push(s.state));
  feed(h, uno, 3);
  const before = h.hub.latest();
  assert.equal(before.state, 'live');

  h.hub.detach(uno.id, 'unplugged');
  assert.equal(h.hub.health().serial, 'searching');
  // With no sensor connected nothing is live, even a reading only 2 s old.
  assert.deepEqual([h.hub.latest().state, h.hub.latest().age_ms, h.hub.health().state], ['stale', 2000, 'stale']);
  h.run(5000);
  const stale = h.hub.latest();
  assert.equal(stale.state, 'stale');
  assert.deepEqual(stale.record, before.record); // the last real record, unchanged
  assert.equal(stale.age_ms, 7000);
  assert.equal(h.hub.health().mode, 'live'); // still the live series, just old

  const again = h.connect('serial');
  again.send(helloLine({ ...UNO, boot: '12345678' }));
  again.send(rLine({ boot: '12345678', seq: 1, up_ms: 2500, warm: true }));
  const l = h.hub.latest();
  assert.equal(l.state, 'live');
  assert.deepEqual(l.record.quality.flags, ['warmup', 'gap_before']);
  assert.ok(statuses.includes('stale') && statuses.indexOf('stale') < statuses.lastIndexOf('live'));
});

test('readings that only garble never refresh "live"', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  feed(h, uno, 1);
  for (let i = 0; i < 4; i++) {
    uno.send(rLine({ seq: 10 + i, up_ms: 400000 + i * 2000, override: { pm25: 999 } }));
    h.run(2000);
  }
  assert.equal(h.hub.latest().state, 'stale');
  assert.equal(h.hub.latest().record.seq, 1);
});

test('display forwarding: one D line a second to each display that is not the source', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  const wio = h.connect('serial');
  const mute = h.connect('serial');
  uno.send(helloLine(UNO));
  wio.send(helloLine(WIO));
  mute.send(helloLine({ board: 'esp32s3', role: 'display', display: false, boot: '00000002' }));

  h.run(1000);
  assert.deepEqual(wio.dLines().at(-1), { state: 'no_data' }); // no value keys at all

  uno.send(rLine({ seq: 17, up_ms: 240000, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2, warm: true }));
  uno.written.length = 0;
  wio.written.length = 0;
  h.run(10000);
  const d = wio.dLines();
  assert.ok(d.length >= 9 && d.length <= 11, `about one a second, got ${d.length}`);
  const { age_ms: firstAge, ...firstRest } = d[0];
  assert.deepEqual(firstRest, { state: 'live', pm25: 12, pm10: 15, tc: 27.4, rh: 51.2, flags: ['warmup'], src: 'uno_r4', seq: 17 });
  assert.ok(firstAge > 0 && firstAge <= 1000);
  assert.equal(uno.dLines().length, 0); // the source gets none
  assert.equal(mute.dLines().length, 0); // display:false gets none
  assert.ok(wio.written.every((w) => w === '?\n' || (w.startsWith('D {') && w.endsWith('}\n')))); // one line each, newline-ended

  // After 6 s the same real values go out as stale with their true age. Never refreshed, never invented.
  for (let i = 1; i < d.length; i++) assert.equal(d[i].age_ms - d[i - 1].age_ms, 1000);
  for (const x of d) {
    assert.equal(x.state, x.age_ms > 6000 ? 'stale' : 'live');
    assert.deepEqual([x.pm25, x.pm10, x.tc, x.rh, x.seq], [12, 15, 27.4, 51.2, 17]);
  }
  assert.equal(d.at(-1).state, 'stale');
  assert.ok(d.at(-1).age_ms > 9000);
  assert.ok(d.every((x) => !('fixture' in x)));
  assert.equal(h.hub.health().displays, 1);
});

test('direct topology: a Wio that announces itself as sensor becomes the source and gets no D lines', () => {
  const h = makeHub();
  const wio = h.connect('serial');
  wio.send(helloLine(WIO));
  h.run(2000);
  assert.ok(wio.dLines().length >= 1);
  assert.equal(h.hub.health().serial, 'searching');
  wio.send(rLine({ boot: '0000beef', seq: 1 })); // still announced as display: refused
  assert.equal(h.hub.counters.rejected.not_sensor_role, 1);

  wio.send(helloLine({ ...WIO, role: 'sensor' }));
  wio.written.length = 0;
  feed(h, wio, 3, { boot: '0000beef' });
  assert.equal(h.hub.latest().record.source.board, 'wio_terminal');
  assert.equal(wio.dLines().length, 0);
  assert.equal(h.hub.deviceList().devices[0].is_source, true);
});

test('two sensors: one source at a time; the one with fresh readings wins', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  const wio = h.connect('serial');
  uno.send(helloLine(UNO)); // sensor node with no sensor attached: says sensor, sends nothing
  wio.send(helloLine({ ...WIO, role: 'sensor' }));
  h.run(500);
  assert.equal(h.hub.health().port, uno.path); // first come
  feed(h, wio, 2, { boot: '0000beef' });
  assert.equal(h.hub.health().port, wio.path);
  assert.equal(h.hub.latest().record.source.board, 'wio_terminal');
  assert.ok(uno.dLines().length === 0); // the UNO is not a display
  // both fresh: the current source is kept, the other is ignored
  uno.send(rLine({ seq: 1 }));
  assert.equal(h.hub.health().port, wio.path);
  assert.equal(h.hub.counters.records_ignored_not_source, 1);
});

test('--no-display: nothing is sent to displays', () => {
  const h = makeHub({ noDisplay: true });
  const uno = h.connect('serial');
  const wio = h.connect('serial');
  uno.send(helloLine(UNO));
  wio.send(helloLine(WIO));
  feed(h, uno, 3);
  assert.equal(wio.dLines().length, 0);
  assert.equal(h.hub.counters.d_lines_sent, 0);
});

test('fixture marking: a device that says sim:true', () => {
  const h = makeHub();
  const sim = h.connect('serial');
  const wio = h.connect('serial');
  sim.send(helloLine({ ...UNO, sim: true }));
  wio.send(helloLine(WIO));
  feed(h, sim, 2);
  const l = h.hub.latest();
  assert.equal(l.state, 'live');
  assert.equal(l.record.fixture, true);
  assert.equal(l.record.source.kind, 'dev_fixture');
  assert.equal(l.fixture, true);
  assert.deepEqual(validateRecord(l.record), []);
  const health = h.hub.health();
  assert.deepEqual([health.mode, health.fixture, health.source.sim], ['simulated', true, true]);
  assert.ok(wio.dLines().filter((d) => d.state !== 'no_data').every((d) => d.fixture === true));
  assert.ok(wio.dLines().filter((d) => d.state !== 'no_data').length >= 2);
  assert.ok(h.hub.history({ step_s: 0 }).records.every((r) => r.fixture === true && r.source.kind === 'dev_fixture'));
  assert.equal(h.hub.summary({}).fixture, true);

  // It cannot talk its way out: a later hello without sim on the same connection changes nothing.
  sim.send(helloLine({ ...UNO, sim: false }));
  sim.send(rLine({ seq: 50, up_ms: 900000 }));
  assert.equal(h.hub.latest().record.fixture, true);
  assert.equal(h.hub.health().mode, 'simulated');

  // After it goes away the API still serves the simulated series as simulated, now stale.
  h.hub.detach(sim.id);
  h.run(7000);
  assert.deepEqual([h.hub.latest().state, h.hub.latest().fixture, h.hub.health().mode], ['stale', true, 'simulated']);
  assert.equal(wio.dLines().at(-1).fixture, true);
  assert.equal(wio.dLines().at(-1).state, 'stale');
});

test('fixture marking: everything over the test transports, whatever the hello says', () => {
  for (const transport of ['tcp', 'pty']) {
    const h = makeHub({ startFixture: transport === 'tcp' });
    if (transport === 'tcp') assert.equal(h.hub.health().mode, 'simulated'); // before anything connects
    const dev = h.connect(transport, { forced: true });
    const wio = h.connect(transport, { forced: true });
    dev.send(helloLine({ ...UNO, sim: false })); // claims to be real
    wio.send(helloLine(WIO));
    feed(h, dev, 2);
    const l = h.hub.latest();
    assert.equal(l.record.fixture, true, transport);
    assert.equal(l.record.source.kind, 'dev_fixture');
    assert.equal(h.hub.health().mode, 'simulated');
    assert.equal(wio.dLines().at(-1).fixture, true);
    assert.equal(h.hub.deviceList().devices[0].fixture, true);
  }
});

test('a simulator and a real device together: the real one is served, and the two never mix', () => {
  const h = makeHub();
  const sim = h.connect('tcp', { forced: true });
  const wio = h.connect('serial');
  sim.send(helloLine({ ...UNO, boot: '51510000', sim: true }));
  wio.send(helloLine(WIO));
  feed(h, sim, 2, { boot: '51510000', fields: () => ({ pm25: 800 }) });
  assert.equal(h.hub.health().mode, 'simulated');

  const real = h.connect('serial');
  real.send(helloLine(UNO));
  h.run(500);
  assert.equal(h.hub.health().mode, 'simulated'); // the real one has not delivered anything yet
  real.send(rLine({ seq: 1, pm25: 11 }));
  assert.equal(h.hub.health().mode, 'live');
  assert.equal(h.hub.health().port, real.path);
  wio.written.length = 0;
  for (let i = 0; i < 3; i++) {
    sim.send(rLine({ boot: '51510000', seq: 100 + i, up_ms: 700000 + i * 2000, pm25: 800 }));
    real.send(rLine({ seq: 2 + i, up_ms: 300000 + i * 2000, pm25: 11 }));
    h.run(2000);
  }
  const l = h.hub.latest();
  assert.equal(l.record.fixture, false);
  assert.equal(l.record.measured.pm25_ugm3, 11);
  const hist = h.hub.history({ step_s: 0 }).records;
  assert.equal(hist.length, 4);
  assert.ok(hist.every((r) => r.fixture === false && r.measured.pm25_ugm3 === 11));
  assert.equal(h.hub.summary({}).channels.pm25_ugm3.max, 11);
  assert.ok(wio.dLines().every((d) => d.pm25 === 11 && !('fixture' in d)));
});

test('every record the hub emits validates against the schema', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const seen = [];
  h.hub.on('reading', (r) => seen.push(r));
  feed(h, uno, 70, { fields: () => ({}) }); // identical frames: ends up flagged stuck
  feed(h, uno, 3, { startSeq: 100, fields: (i) => ({ rh: 90 + i, tc: -5.5, pm25: 1200 }) });
  assert.equal(seen.length, 73);
  for (const r of seen) assert.deepEqual(validateRecord(r), []);
  assert.deepEqual(seen[58].quality, { ok: true, flags: [] });
  assert.deepEqual(seen[59].quality, { ok: false, flags: ['stuck'] });
  assert.deepEqual(seen[72].quality, { ok: false, flags: ['range', 'rh_high'] });
  assert.equal(seen[72].measured.temp_c, -5.5);
});

test('a hello with an unknown board is refused, so its readings are never accepted', () => {
  const h = makeHub();
  const dev = h.connect('serial', { forced: true });
  dev.send(JSON.stringify({ t: 'hello', v: 1, board: 'esp32c3', role: 'sensor', boot: 'a1b2c3d4' }));
  dev.send(rLine({ seq: 1 }));
  assert.equal(h.hub.counters.bad_hello, 1);
  assert.equal(h.hub.counters.rejected.no_hello, 1);
  assert.equal(h.hub.latest().state, 'no_data');
  assert.match(h.hub.deviceList().devices[0].hello_error, /unknown board/);
});

test('a classified device that falls silent is asked again, then its port is reopened', () => {
  const h = makeHub();
  const wio = h.connect('serial');
  wio.send(helloLine(WIO));
  const silent = [];
  h.hub.on('silent', (id) => silent.push(id));
  h.run(9000);
  assert.ok(!wio.written.includes('?\n'));
  h.run(2000);
  assert.equal(wio.written.filter((w) => w === '?\n').length, 1); // after 10 s of silence
  wio.send(helloLine(WIO)); // it answers: all is well
  h.run(9000);
  assert.deepEqual(silent, []);
  h.run(40000); // now it never answers
  assert.deepEqual(silent, [wio.id]);
  assert.ok(wio.written.filter((w) => w === '?\n').length >= 4);
});

test('an internal error is contained and shows in health', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const original = h.store.add;
  h.store.add = () => { throw new Error('synthetic failure'); };
  assert.doesNotThrow(() => uno.send(rLine({ seq: 1 })));
  h.store.add = original;
  const health = h.hub.health();
  assert.equal(health.ok, false);
  assert.match(health.problems[0], /1 internal error\(s\), last in a device line: synthetic failure/);
  uno.send(rLine({ seq: 2, up_ms: 202000 }));
  assert.equal(h.hub.latest().record.seq, 2); // and the bridge carries on
});

test('live needs a connected sensor source: a display alone, or a restored log, is at best stale', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  const wio = h.connect('serial');
  uno.send(helloLine(UNO));
  wio.send(helloLine(WIO));
  uno.send(rLine({ seq: 1 }));
  h.run(1000);
  assert.equal(wio.dLines().at(-1).state, 'live');
  h.hub.detach(uno.id, 'unplugged');
  h.run(1000);
  // the display is still connected and is told at once that the values are no longer current
  const d = wio.dLines().at(-1);
  assert.deepEqual([d.state, d.pm25], ['stale', 12]);
  assert.ok(d.age_ms <= 6000);
  assert.equal(h.hub.latest().state, 'stale');
});

test('firmware parity: a fraction byte above 9 is read as 9 on both sides, and counted', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  // the firmware also reports its own count in hello; the extra key is accepted
  uno.send(JSON.stringify({ ...JSON.parse(helloLine(UNO)), frac_gt9: 3 }));
  assert.equal(h.hub.deviceList().devices[0].state, 'ready');
  const b = frameBytes({ tc: 27.4, rh: 51.2 });
  b[13] = 12; // temperature fraction 12: not a tenth
  b[15] = 200; // humidity fraction 200
  b[16] = b.slice(0, 16).reduce((a, x) => a + x, 0) & 0xff;
  // the firmware clamps to 9 and prints 27.9 and 51.9
  uno.send(rLine({ seq: 1, override: { raw: hex(b), tc: 27.9, rh: 51.9 } }));
  const l = h.hub.latest();
  assert.equal(l.state, 'live');
  assert.deepEqual([l.record.measured.temp_c, l.record.measured.rh_pct, l.record.raw], [27.9, 51.9, hex(b)]);
  assert.equal(h.hub.health().counters.frac_gt9, 1);
  // an unclamped reading of the same frame (28.2) is a disagreement
  uno.send(rLine({ seq: 2, up_ms: 202000, override: { raw: hex(b), tc: 28.2, rh: 51.9 } }));
  assert.equal(h.hub.counters.rejected.field_mismatch, 1);
  // an ordinary frame does not count
  uno.send(rLine({ seq: 3, up_ms: 204000 }));
  assert.equal(h.hub.health().counters.frac_gt9, 1);
});

test('value policy: every checksum-valid frame is accepted; the bridge alone judges the values', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  const q = (fields, extra = {}) => {
    uno.send(rLine({ seq: q.n, up_ms: 300000 + q.n * 2000, ...fields, ...extra }));
    q.n += 1;
    h.run(2000);
    return h.hub.history({ step_s: 0 }).records.at(-1).quality;
  };
  q.n = 1;
  assert.deepEqual(q({ eco2: 65535, pm25: 14 }), { ok: true, flags: ['voc_range'] });
  assert.deepEqual(q({ tvoc: 2500 }), { ok: true, flags: ['voc_range'] });
  assert.deepEqual(q({ eco2: 0, tvoc: 0, ech2o: 0 }, { warm: true }), { ok: true, flags: ['warmup'] });
  assert.deepEqual(q({ pm25: 1500 }), { ok: false, flags: ['range'] });
  assert.deepEqual(q({ pm25: 65535, pm10: 65535, eco2: 65535 }), { ok: false, flags: ['range', 'voc_range'] });
  assert.equal(h.hub.counters.records_valid, 5);
  assert.equal(h.hub.counters.records_rejected, 0);
  for (const r of h.hub.history({ step_s: 0 }).records) assert.deepEqual(validateRecord(r), []);
  // an old firmware's `e` line with code "range" is still understood
  uno.send(JSON.stringify({ t: 'e', v: 1, boot: 'a1b2c3d4', up_ms: 400000, code: 'range' }));
  assert.deepEqual(h.hub.counters.device_errors, { range: 1 });
  // the summary leaves doubtful VOC values out of the VOC statistics, and keeps PM
  const s = h.hub.summary({});
  assert.equal(s.channels.pm25_ugm3.n, 3); // the three records with quality.ok
  assert.equal(s.channels.eco2_ppm.n, 0); // none of them has a settled, in-range estimate
  assert.equal(s.channels.tvoc_ugm3.mean, null);
});

test('after the bridge itself was paused, readings waiting in the port are dropped as untimed', () => {
  const h = makeHub();
  const uno = h.connect('serial');
  uno.send(helloLine(UNO));
  feed(h, uno, 3);
  assert.equal(h.hub.counters.pauses, 0);

  // laptop sleep: the clock jumps 5 minutes with no timer tick in between,
  // then the lines that were queued in the port arrive in one burst
  h.clock.advance(300000);
  uno.send(rLine({ seq: 10, up_ms: 220000 }));
  uno.send(rLine({ seq: 11, up_ms: 222000 }));
  assert.equal(h.hub.counters.pauses, 1);
  assert.equal(h.hub.counters.rejected.untimed_after_pause, 2);
  assert.equal(h.hub.latest().record.seq, 3);
  assert.equal(h.hub.latest().state, 'stale');
  h.run(750);
  uno.send(rLine({ seq: 12, up_ms: 224000 })); // still inside the first second
  assert.equal(h.hub.counters.rejected.untimed_after_pause, 3);

  h.run(1000);
  uno.send(rLine({ seq: 150, up_ms: 500000 })); // a reading that arrives in real time
  const l = h.hub.latest();
  assert.deepEqual([l.state, l.record.seq, l.record.quality.flags], ['live', 150, ['gap_before']]);
  assert.equal(h.hub.counters.pauses, 1);

  // the pause can also be noticed by the timer first; a paused bridge does not mistake its own
  // absence for a silent device, so no port is closed
  const silent = [];
  h.hub.on('silent', (id) => silent.push(id));
  h.clock.advance(60000);
  h.hub.tick();
  assert.deepEqual(silent, []);
  assert.equal(h.hub.deviceList().devices[0].state, 'ready');
  uno.send(rLine({ seq: 151, up_ms: 502000 }));
  assert.equal(h.hub.counters.pauses, 2);
  assert.equal(h.hub.counters.rejected.untimed_after_pause, 4);
  // an ordinary 5.9 s hiccup is not a pause
  h.run(2000);
  h.clock.advance(5900);
  uno.send(rLine({ seq: 152, up_ms: 510000 }));
  assert.equal(h.hub.counters.pauses, 2);
  assert.equal(h.hub.latest().record.seq, 152);
});
