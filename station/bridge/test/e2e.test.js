// End-to-end tests: the real server process, fed over the test transport, checked over HTTP.
// SYNTHETIC TEST VECTORS throughout. The "devices" are test sockets; no value is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApi, listen } from '../src/api.js';
import { validateRecord } from '../src/schema.js';
import { logFileName } from '../src/store.js';
import { parseArgs, loadSite, DEFAULT_SITE } from '../src/cli.js';
import { makeHub, helloLine, rLine, SITE } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.resolve(here, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, { timeout = 8000, every = 100, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(every);
  }
}

/** A test socket the bridge connects to with --tcp. It plays one device. */
async function fakeDevice() {
  const dev = { lines: [], sock: null, connections: 0 };
  const server = net.createServer((sock) => {
    dev.sock = sock;
    dev.connections += 1;
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { dev.lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  dev.port = server.address().port;
  dev.send = (line) => dev.sock.write(line + '\n');
  dev.dLines = () => dev.lines.filter((l) => l.startsWith('D ')).map((l) => JSON.parse(l.slice(2)));
  dev.drop = () => { dev.sock.destroy(); dev.sock = null; };
  dev.close = () => { if (dev.sock) dev.sock.destroy(); server.close(); };
  return dev;
}

function startBridge(args) {
  const child = spawn(process.execPath, ['src/server.js', ...args], { cwd: BRIDGE });
  const b = { child, out: '', err: '' };
  child.stdout.on('data', (d) => { b.out += d; });
  child.stderr.on('data', (d) => { b.err += d; });
  b.exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  b.port = until(() => { const m = /bridge on http:\/\/127\.0\.0\.1:(\d+)/.exec(b.out); return m && Number(m[1]); }, { what: 'the bridge to start' });
  b.stop = async () => { child.kill('SIGTERM'); return b.exit; };
  return b;
}

const getJson = async (base, p, headers) => {
  const res = await fetch(base + p, { headers });
  return { status: res.status, headers: res.headers, body: await res.json() };
};

/** Collect server-sent events. */
function openStream(base) {
  const events = [];
  const req = http.get(base + '/api/telemetry/stream', (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block);
        const data = /^data: (.+)$/m.exec(block);
        if (ev && data) events.push({ event: ev[1], data: JSON.parse(data[1]) });
      }
    });
  });
  req.on('error', () => {});
  return { events, close: () => req.destroy() };
}

test('end to end over --tcp: API, fixture marking, display lines, stale, replug', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-e2e-'));
  const sensor = await fakeDevice();
  const display = await fakeDevice();
  const bridge = startBridge(['--tcp', `127.0.0.1:${sensor.port}`, '--tcp', `127.0.0.1:${display.port}`, '--http-port', '0', '--data-dir', dir]);
  let stream;
  try {
    const base = `http://127.0.0.1:${await bridge.port}`;

    // --- no data yet: the documented shape. Over the test transport it is "simulated" from the first moment.
    const empty = await getJson(base, '/api/telemetry/latest');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { state: 'no_data', age_ms: null, record: null, fixture: true, mode: 'simulated' });
    assert.equal((await getJson(base, '/api/health')).body.mode, 'simulated');

    // --- the bridge asks each device who it is
    await until(() => sensor.lines.includes('?') && display.lines.includes('?'), { what: 'the "?" probes' });
    sensor.send(helloLine({ board: 'uno_r4', role: 'sensor', display: false, boot: 'a1b2c3d4' })); // claims to be real
    display.send(helloLine({ board: 'wio_terminal', role: 'display', display: true, boot: '0000beef' }));
    const devs = await until(async () => {
      const d = (await getJson(base, '/api/devices')).body;
      return d.devices.length === 2 && d.devices.every((x) => x.state === 'ready') && d;
    }, { what: 'both devices ready' });
    const byBoard = Object.fromEntries(devs.devices.map((d) => [d.board, d]));
    assert.deepEqual([byBoard.uno_r4.role, byBoard.uno_r4.is_source, byBoard.uno_r4.fixture, byBoard.uno_r4.transport], ['sensor', true, true, 'tcp']);
    assert.deepEqual([byBoard.wio_terminal.role, byBoard.wio_terminal.display, byBoard.wio_terminal.receives_display_lines], ['display', true, true]);

    // --- one reading
    stream = openStream(base);
    await until(() => stream.events.length >= 1, { what: 'the first stream event' });
    assert.equal(stream.events[0].event, 'status'); // on connect: a status, not an old reading
    const t0 = Date.now();
    sensor.send(rLine({ seq: 17, up_ms: 240213, pm25: 12, pm10: 15, tc: 27.4, rh: 60.2, tvoc: 103, eco2: 412, ech2o: 8 }));
    const live = await until(async () => { const l = (await getJson(base, '/api/telemetry/latest')).body; return l.state === 'live' && l; }, { what: 'state live' });
    assert.deepEqual([live.fixture, live.mode], [true, 'simulated']);
    assert.ok(live.age_ms >= 0 && live.age_ms < 3000);
    assert.deepEqual(validateRecord(live.record), []);
    const { host_ts, site, ...rest } = live.record;
    assert.deepEqual(rest, {
      schema: 'fahsai.telemetry/1',
      fixture: true,
      source: { kind: 'dev_fixture', board: 'uno_r4', sensor: 'M702-UART', fw: 'fahsai-station 0.1.0', boot: 'a1b2c3d4' },
      seq: 17,
      up_ms: 240213,
      raw: '3c02019c00080067000c000f1b043c02c2',
      measured: { pm25_ugm3: 12, pm10_ugm3: 15, temp_c: 27.4, rh_pct: 60.2 },
      indicative: { tvoc_ugm3: 103 },
      estimated: { eco2_ppm: 412, ech2o_ugm3: 8 },
      quality: { ok: true, flags: [] },
    });
    assert.deepEqual(site, { id: 'venue-4seas', label: 'Hackathon venue, Nimman, Chiang Mai (indoors)', indoor: true });
    assert.ok(Date.parse(host_ts) >= t0 - 50 && Date.parse(host_ts) <= Date.now());
    assert.match(host_ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

    const health = (await getJson(base, '/api/health')).body;
    assert.deepEqual(
      [health.ok, health.mode, health.fixture, health.state, health.serial, health.port, health.transport, health.displays, health.devices],
      [true, 'simulated', true, 'live', 'connected', `tcp://127.0.0.1:${sensor.port}`, 'tcp', 1, 2]);
    assert.deepEqual(health.source, { board: 'uno_r4', fw: 'fahsai-station 0.1.0', boot: 'a1b2c3d4', sim: false, fixture: true });
    assert.equal(typeof health.last_frame_age_ms, 'number');
    assert.equal(health.counters.records_valid, 1);
    assert.deepEqual(health.problems, []);
    assert.ok(!('data_dir' in health)); // no local paths in an API any page may read

    // --- the display is told, and told it is simulated
    const d = await until(() => display.dLines().find((x) => x.state === 'live'), { what: 'a live D line' });
    assert.deepEqual([d.pm25, d.pm10, d.tc, d.rh, d.src, d.seq, d.fixture], [12, 15, 27.4, 60.2, 'uno_r4', 17, true]);
    assert.equal(sensor.dLines().length, 0);

    // --- a line that disagrees with its raw frame is rejected, counted, and reported as a problem
    sensor.send(rLine({ seq: 18, up_ms: 242213, override: { pm25: 99 } }));
    await until(async () => (await getJson(base, '/api/health')).body.counters.rejected.field_mismatch === 1, { what: 'the rejection' });
    assert.equal((await getJson(base, '/api/telemetry/latest')).body.record.seq, 17);
    await until(() => stream.events.some((e) => e.event === 'problem' && e.data.reason === 'field_mismatch'), { what: 'a problem event' });

    // --- a second reading arrives on the stream exactly once
    sensor.send(rLine({ seq: 19, up_ms: 244213, pm25: 14 }));
    await until(() => stream.events.some((e) => e.event === 'reading' && e.data.seq === 19), { what: 'a reading event' });
    const lastGood = Date.now();
    assert.deepEqual(stream.events.filter((e) => e.event === 'reading').map((e) => e.data.seq), [17, 19]);
    assert.ok(stream.events.filter((e) => e.event === 'reading').every((e) => e.data.fixture === true));

    // --- history and summary
    const hist = (await getJson(base, '/api/telemetry/history?minutes=5&step_s=0')).body;
    assert.deepEqual([hist.mode, hist.fixture, hist.minutes, hist.step_s, hist.count], ['simulated', true, 5, 0, 2]);
    assert.deepEqual(hist.records.map((r) => r.seq), [17, 19]);
    assert.ok(Date.parse(hist.to) - Date.parse(hist.from) === 300000);
    assert.equal((await getJson(base, '/api/telemetry/history')).body.step_s, 10);
    const sum = (await getJson(base, '/api/telemetry/summary?minutes=60')).body;
    assert.deepEqual([sum.mode, sum.fixture, sum.minutes, sum.stats_over], ['simulated', true, 60, 'records with quality.ok true']);
    assert.deepEqual(sum.counts, { valid: 2, quality_ok: 2, quality_not_ok: 0, rejected: 1, rejected_by_reason: { field_mismatch: 1 } });
    assert.deepEqual(sum.channels.pm25_ugm3, { group: 'measured', n: 2, min: 12, mean: 13, max: 14 });
    assert.deepEqual(Object.keys(sum.gaps).sort(), ['count', 'list', 'longest_s', 'rule', 'total_s']);
    assert.equal(typeof sum.observed_s, 'number');

    // --- CORS: readable from a file page, a dev server, an https site; never with credentials
    for (const [origin, expected] of [['null', 'null'], ['http://localhost:5173', 'http://localhost:5173'], ['https://u02skb01.github.io', 'https://u02skb01.github.io'], [undefined, '*']]) {
      const res = await fetch(base + '/api/telemetry/latest', { headers: origin ? { Origin: origin } : {} });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), expected, `origin ${origin}`);
      assert.equal(res.headers.get('access-control-allow-credentials'), null);
      await res.arrayBuffer();
    }
    const pre = await fetch(base + '/api/telemetry/stream', { method: 'OPTIONS', headers: { Origin: 'https://u02skb01.github.io', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Private-Network': 'true' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://u02skb01.github.io');
    assert.equal(pre.headers.get('access-control-allow-private-network'), 'true');
    assert.match(pre.headers.get('access-control-allow-methods'), /GET/);
    assert.equal(pre.headers.get('access-control-allow-credentials'), null);

    // --- read-only, JSON index, 404
    assert.equal((await fetch(base + '/api/telemetry/latest', { method: 'POST' })).status, 405);
    assert.equal((await getJson(base, '/nope')).status, 404);
    const index = await getJson(base, '/');
    assert.match(index.headers.get('content-type'), /^application\/json/);
    assert.equal(index.body.mode, 'simulated');
    assert.ok(index.body.routes.length >= 6);

    // --- the log: one valid line per accepted record, all marked fixture
    const logged = fs.readFileSync(path.join(dir, logFileName(Date.now())), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(logged.map((r) => r.seq), [17, 19]);
    for (const r of logged) {
      assert.deepEqual(validateRecord(r), []);
      assert.equal(r.fixture, true);
      assert.equal(r.source.kind, 'dev_fixture');
    }

    // --- silence: stale after 6 s, same record, still marked; the display is told "stale"
    const stale = await until(async () => { const l = (await getJson(base, '/api/telemetry/latest')).body; return l.state === 'stale' && l; }, { timeout: 9000, what: 'state stale' });
    assert.ok(Date.now() - lastGood >= 5900, 'not stale before 6 s');
    assert.ok(stale.age_ms > 6000);
    assert.deepEqual([stale.fixture, stale.mode, stale.record.seq, stale.record.host_ts], [true, 'simulated', 19, hist.records[1].host_ts]);
    const sd = await until(() => display.dLines().find((x) => x.state === 'stale'), { what: 'a stale D line' });
    assert.deepEqual([sd.pm25, sd.seq, sd.fixture], [14, 19, true]);
    assert.ok(sd.age_ms > 6000);
    await until(() => stream.events.some((e) => e.event === 'status' && e.data.state === 'stale'), { what: 'a stale status event' });
    assert.equal(display.dLines().filter((x) => x.state === 'live').every((x) => x.age_ms <= 6000), true);

    // --- unplug and replug the sensor: the bridge reconnects by itself and goes live again
    sensor.drop();
    await until(async () => (await getJson(base, '/api/health')).body.serial === 'searching', { what: 'serial searching' });
    sensor.lines.length = 0;
    await until(() => sensor.connections === 2 && sensor.lines.includes('?'), { timeout: 8000, what: 'the bridge to reconnect and probe' });
    sensor.send(helloLine({ board: 'uno_r4', role: 'sensor', display: false, boot: '0badcafe' }));
    sensor.send(rLine({ boot: '0badcafe', seq: 0, up_ms: 2100, warm: true, pm25: 13 }));
    const back = await until(async () => { const l = (await getJson(base, '/api/telemetry/latest')).body; return l.state === 'live' && l; }, { what: 'live again' });
    assert.equal(back.record.source.boot, '0badcafe');
    assert.deepEqual(back.record.quality, { ok: true, flags: ['warmup', 'gap_before'] });
    assert.equal(back.record.fixture, true);

    // --- clean stop
    stream.close();
    const exit = await bridge.stop();
    assert.equal(exit.code, 0);
    assert.equal(bridge.err, '');
  } finally {
    if (stream) stream.close();
    bridge.child.kill('SIGKILL');
    sensor.close();
    display.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a restart loads the log back as old records: stale, never live', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-e2e-'));
  const sensor = await fakeDevice();
  const args = ['--tcp', `127.0.0.1:${sensor.port}`, '--http-port', '0', '--data-dir', dir, '--no-display'];
  let bridge = startBridge(args);
  try {
    let base = `http://127.0.0.1:${await bridge.port}`;
    await until(() => sensor.lines.includes('?'), { what: 'probe' });
    sensor.send(helloLine({ sim: true }));
    sensor.send(rLine({ seq: 1 }));
    const first = await until(async () => { const l = (await getJson(base, '/api/telemetry/latest')).body; return l.state === 'live' && l; }, { what: 'live' });
    await bridge.stop();
    sensor.drop();

    // restarted at once, well inside 6 s of the last record, and with no device attached
    bridge = startBridge(args);
    base = `http://127.0.0.1:${await bridge.port}`;
    const l = (await getJson(base, '/api/telemetry/latest')).body;
    assert.equal(l.state, 'stale'); // never live: no sensor is connected to this process
    assert.ok(l.age_ms < 6000, `age ${l.age_ms}`);
    assert.deepEqual(l.record, first.record); // same receipt time: an old record, not a new one
    const health = (await getJson(base, '/api/health')).body;
    assert.deepEqual([health.state, health.serial], ['stale', 'searching']);
    assert.equal((await getJson(base, '/api/health')).body.counters.restored, 1);
    assert.equal(fs.readFileSync(path.join(dir, logFileName(Date.now())), 'utf8').trim().split('\n').length, 1);
  } finally {
    bridge.child.kill('SIGKILL');
    sensor.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the live path over HTTP (in-process, fake serial link): documented shapes', async () => {
  const h = makeHub();
  const server = createApi(h.hub);
  const base = `http://127.0.0.1:${await listen(server, 0)}`;
  try {
    // exactly the documented no-data answer
    assert.deepEqual((await getJson(base, '/api/telemetry/latest')).body, { state: 'no_data', age_ms: null, record: null, fixture: false, mode: 'live' });
    const idle = (await getJson(base, '/api/health')).body;
    assert.deepEqual([idle.mode, idle.fixture, idle.state, idle.serial, idle.port, idle.source], ['live', false, 'no_data', 'searching', null, null]);

    const uno = h.connect('serial', { path: '/dev/cu.usbmodem-fake' });
    uno.send(helloLine({ board: 'uno_r4', role: 'sensor', display: false, boot: 'a1b2c3d4' }));
    uno.send(rLine({ seq: 17, up_ms: 40213, warm: true }));
    h.clock.advance(840);
    const live = (await getJson(base, '/api/telemetry/latest')).body;
    assert.deepEqual([live.state, live.age_ms, live.fixture, live.mode], ['live', 840, false, 'live']);
    assert.deepEqual([live.record.fixture, live.record.source.kind, live.record.site.label], [false, 'live_device', SITE.label]);
    assert.deepEqual(live.record.quality, { ok: true, flags: ['warmup'] });
    assert.deepEqual(Object.keys(live.record), ['schema', 'fixture', 'source', 'site', 'host_ts', 'seq', 'up_ms', 'raw', 'measured', 'indicative', 'estimated', 'quality']);
    const health = (await getJson(base, '/api/health')).body;
    assert.deepEqual(Object.keys(health), ['ok', 'mode', 'fixture', 'state', 'serial', 'port', 'transport', 'link', 'station', 'source', 'last_frame_age_ms', 'displays', 'devices', 'site', 'started_at', 'uptime_s', 'problems', 'counters']);
    assert.deepEqual([health.mode, health.serial, health.port, health.transport, health.link, health.station, health.last_frame_age_ms], ['live', 'connected', '/dev/cu.usbmodem-fake', 'serial', 'usb', null, 840]);

    h.clock.advance(5160); // 6.000 s: still live
    assert.equal((await getJson(base, '/api/telemetry/latest')).body.state, 'live');
    h.clock.advance(1); // 6.001 s
    const stale = (await getJson(base, '/api/telemetry/latest')).body;
    assert.deepEqual([stale.state, stale.age_ms, stale.fixture, stale.mode], ['stale', 6001, false, 'live']);
    assert.deepEqual(stale.record, live.record);

    const hist = (await getJson(base, '/api/telemetry/history?minutes=30&step_s=10')).body;
    assert.deepEqual(Object.keys(hist), ['mode', 'fixture', 'minutes', 'step_s', 'from', 'to', 'count', 'records']);
    assert.deepEqual([hist.mode, hist.fixture, hist.count], ['live', false, 1]);
    const sum = (await getJson(base, '/api/telemetry/summary?minutes=60')).body;
    for (const key of ['mode', 'fixture', 'minutes', 'from', 'to', 'stats_over', 'counts', 'channels', 'gaps', 'observed_s']) assert.ok(key in sum, key);
    assert.deepEqual(Object.keys(sum.channels), ['pm25_ugm3', 'pm10_ugm3', 'temp_c', 'rh_pct', 'tvoc_ugm3', 'eco2_ppm', 'ech2o_ugm3']);

    // a frame the device itself threw away counts as rejected, under the device's code
    uno.send(JSON.stringify({ t: 'e', v: 1, boot: 'a1b2c3d4', up_ms: 50000, code: 'checksum', raw: '00' }));
    uno.send(JSON.stringify({ t: 'e', v: 1, boot: 'a1b2c3d4', up_ms: 56000, code: 'timeout' }));
    const sum2 = (await getJson(base, '/api/telemetry/summary?minutes=60')).body;
    assert.deepEqual([sum2.counts.rejected, sum2.counts.rejected_by_reason], [1, { checksum: 1 }]);
  } finally {
    server.close();
  }
});

const python = spawnSync('python3', ['--version']).status === 0;
const PTY_PIPE = `
import os, pty, sys, select, tty
m, s = pty.openpty()
tty.setraw(s)
os.write(1, (os.ttyname(s) + "\\n").encode())
while True:
    r, _, _ = select.select([m, 0], [], [])
    if m in r:
        try:
            d = os.read(m, 4096)
        except OSError:
            d = b""
        if d:
            os.write(1, d)
    if 0 in r:
        d = os.read(0, 4096)
        if not d:
            break
        os.write(m, d)
`;

test('--port with a pseudo-terminal: the serial path works, and its data is marked fixture', { timeout: 30000, skip: !python && 'python3 not available to make a pseudo-terminal' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-e2e-'));
  const pipe = spawn('python3', ['-c', PTY_PIPE]);
  let fromBridge = '';
  let ptyPath = null;
  pipe.stdout.on('data', (d) => {
    fromBridge += d;
    if (!ptyPath && fromBridge.includes('\n')) { ptyPath = fromBridge.slice(0, fromBridge.indexOf('\n')); fromBridge = fromBridge.slice(fromBridge.indexOf('\n') + 1); }
  });
  let bridge;
  try {
    await until(() => ptyPath, { what: 'the pseudo-terminal' });
    bridge = startBridge(['--port', ptyPath, '--http-port', '0', '--data-dir', dir]);
    const base = `http://127.0.0.1:${await bridge.port}`;
    await until(() => fromBridge.includes('?\n'), { what: 'the "?" probe on the pty' });
    // a display-capable sensor node that claims to be real
    pipe.stdin.write(helloLine({ board: 'esp32s3', role: 'sensor', display: false, boot: '00c0ffee' }) + '\r\n'); // CRLF, like println
    pipe.stdin.write(rLine({ boot: '00c0ffee', seq: 3, up_ms: 130000, pm25: 21 }) + '\r\n');
    const live = await until(async () => { const l = (await getJson(base, '/api/telemetry/latest')).body; return l.state === 'live' && l; }, { what: 'live over the pty' });
    assert.deepEqual([live.record.measured.pm25_ugm3, live.record.source.board], [21, 'esp32s3']);
    assert.deepEqual([live.fixture, live.mode, live.record.fixture, live.record.source.kind], [true, 'simulated', true, 'dev_fixture']);
    const devs = (await getJson(base, '/api/devices')).body;
    assert.deepEqual([devs.devices[0].transport, devs.devices[0].path, devs.devices[0].state, devs.devices[0].fixture], ['pty', ptyPath, 'ready', true]);
    assert.deepEqual([devs.ports[0].path, devs.ports[0].state, devs.ports[0].forced], [ptyPath, 'open', true]);
    const exit = await bridge.stop();
    assert.equal(exit.code, 0);
  } finally {
    if (bridge) bridge.child.kill('SIGKILL');
    pipe.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('command line: usage errors, help, port in use', { timeout: 20000 }, async () => {
  const run = (args) => spawnSync(process.execPath, ['src/server.js', ...args], { cwd: BRIDGE, encoding: 'utf8', timeout: 10000 });
  const bad = run(['--tcp', 'nonsense']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--tcp wants host:port/);
  assert.equal(run(['--frobnicate']).status, 2);
  assert.equal(run(['--port']).status, 2);
  const help = run(['--help']);
  assert.equal(help.status, 0);
  for (const flag of ['--port', '--tcp', '--http-port', '--data-dir', '--no-display', '--config']) assert.ok(help.stdout.includes(flag), flag);

  // --config: the site description comes from the named file; broken parts fall back to the default
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-cfg-'));
  const cfg = path.join(cfgDir, 'site.json');
  fs.writeFileSync(cfg, JSON.stringify({ site: { id: 'x1', label: 'SYNTHETIC TEST SITE', indoor: false } }));
  assert.equal(parseArgs(['--config', cfg]).config, cfg);
  assert.deepEqual(loadSite(cfg), { id: 'x1', label: 'SYNTHETIC TEST SITE', indoor: false });
  fs.writeFileSync(cfg, '{"site": {"id": 7}}');
  assert.deepEqual(loadSite(cfg), DEFAULT_SITE);
  assert.deepEqual(loadSite(path.join(cfgDir, 'missing.json')), DEFAULT_SITE);
  assert.deepEqual(loadSite(), DEFAULT_SITE); // the bundled config.json is the venue
  fs.rmSync(cfgDir, { recursive: true, force: true });

  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  try {
    const busy = run(['--tcp', '127.0.0.1:9', '--http-port', String(blocker.address().port), '--data-dir', os.tmpdir()]);
    assert.equal(busy.status, 1);
    assert.match(busy.stderr, /already in use/);
  } finally {
    blocker.close();
  }
});
