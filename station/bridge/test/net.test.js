// The wireless station: the `net` transport, pairing over USB, one station over two links.
// SYNTHETIC TEST VECTORS throughout. The "stations" are test sockets on 127.0.0.1 and fake
// links; no value here is a measurement and no real station is contacted.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StationManager, readStationFile, STATION_FILE } from '../src/station.js';
import { parseArgs, DEFAULT_STATION_PORT } from '../src/cli.js';
import { parseHello, parseNetInfo } from '../src/record.js';
import { validateRecord } from '../src/schema.js';
import { makeHub, rLine } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.resolve(here, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what = 'condition', timeout = 8000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const DEV = 'aabbccddeeff';
/** A station hello as the UNO R4 WiFi firmware sends it, on the given link. */
function stationHello({ link = 'usb', boot = 'a1b2c3d4', dev = DEV, wifi = 'up', ip = '127.0.0.1', port = 8788, ssid = 'test-net', rssi = -58, sim } = {}) {
  const o = { t: 'hello', v: 1, fw: 'fahsai-station 0.2.0', board: 'uno_r4', role: 'sensor', display: false, sensor: 'M702-UART', boot, warmup_s: 120, dev, link, wifi, ssid, ip, port, rssi };
  if (dev === null) delete o.dev;
  if (sim !== undefined) o.sim = sim;
  return JSON.stringify(o);
}
const netLine = ({ boot = 'a1b2c3d4', wifi = 'up', ip = '127.0.0.1', port = 8788, ssid = 'test-net', rssi = -60 } = {}) =>
  JSON.stringify({ t: 'net', v: 1, boot, up_ms: 300000, wifi, ssid, ip, port, rssi, clients: 1, rejoins: 0 });

/** A fake station: a TCP server on 127.0.0.1 that speaks the line protocol like the firmware. */
async function fakeStation({ dev = DEV, boot = 'a1b2c3d4', sim } = {}) {
  const st = { dev, boot, socks: new Set(), connections: 0, got: '' };
  const server = net.createServer((sock) => {
    st.socks.add(sock);
    st.connections += 1;
    sock.write(st.hello() + '\n'); // hello on connect
    sock.on('data', (d) => { st.got += d; if (String(d).includes('?')) sock.write(st.hello() + '\n'); });
    sock.on('error', () => {});
    sock.on('close', () => st.socks.delete(sock));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  st.port = server.address().port;
  st.hello = () => stationHello({ link: 'wifi', boot: st.boot, dev: st.dev, port: st.port, sim });
  st.send = (line) => { for (const s of st.socks) s.write(line + '\n'); };
  /** The board restarts: every client is dropped, and it comes back with a new boot id. */
  st.restart = (newBoot) => { st.boot = newBoot; for (const s of st.socks) s.destroy(); };
  st.close = () => { for (const s of st.socks) s.destroy(); server.close(); };
  return st;
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-net-'));
const IDLE = { state: 'idle', last_round_at: null, tried: 0, found_at: null, next_round_at: null, rounds_without_result: 0 };
/** No test may look through a real network or run a system tool: these stand in for both. */
const NO_NETWORK = {
  candidates: () => { throw new Error('a test tried to search a real network'); },
  arpLookup: async () => null,
  gatewayLookup: async () => [],
  netSignature: () => 'test-network',
};

// ---- parsing ---------------------------------------------------------------------------------------

test('hello carries the wireless keys; bad ones become null instead of breaking the hello', () => {
  const info = parseHello(JSON.parse(stationHello({ link: 'wifi', ip: '192.168.1.23', rssi: -58 }))).info;
  assert.deepEqual([info.dev, info.link, info.board, info.role], [DEV, 'wifi', 'uno_r4', 'sensor']);
  assert.deepEqual(info.net, { wifi: 'up', ssid: 'test-net', ip: '192.168.1.23', port: 8788, rssi: -58 });
  const odd = parseHello({ t: 'hello', board: 'uno_r4', boot: 'a1b2c3d4', dev: 'not-an-id', link: 'carrier pigeon', wifi: 'maybe', ip: '999.1.1.1', port: 70000, rssi: 'loud' });
  assert.equal(odd.ok, true);
  assert.deepEqual([odd.info.dev, odd.info.link], [null, null]);
  assert.deepEqual(odd.info.net, { wifi: null, ssid: null, ip: null, port: null, rssi: null });
  assert.equal(parseHello({ t: 'hello', board: 'uno_r4', boot: 'a1b2c3d4' }).info.net, null); // older firmware: no Wi-Fi keys
  assert.equal(parseNetInfo({ ip: '0.0.0.0', wifi: 'joining' }).ip, null);
  assert.equal(parseHello(JSON.parse(stationHello({ dev: 'AABBCCDDEEFF' }))).info.dev, DEV);
});

test('--station: host or host:port, default port 8788, repeatable', () => {
  assert.equal(DEFAULT_STATION_PORT, 8788);
  const o = parseArgs(['--station', '192.168.1.23', '--station', 'station.local:9000', '--no-serial']);
  assert.deepEqual(o.stations, [{ host: '192.168.1.23', port: 8788 }, { host: 'station.local', port: 9000 }]);
  assert.equal(o.noSerial, true);
  assert.throws(() => parseArgs(['--station', 'a:b:c']), /--station wants host or host:port/);
  assert.throws(() => parseArgs(['--station', '1.2.3.4:0']), /--station wants/);
  assert.throws(() => parseArgs(['--station']), /needs a value/);
});

// ---- marking ---------------------------------------------------------------------------------------

test('marking: a net station is live data; --tcp stays fixture whatever it claims; sim over net is fixture', () => {
  const live = makeHub();
  const wifi = live.connect('net');
  wifi.send(stationHello({ link: 'wifi' }));
  wifi.send(rLine({ seq: 1 }));
  const l = live.hub.latest();
  assert.deepEqual([l.state, l.fixture, l.mode, l.record.fixture, l.record.source.kind], ['live', false, 'live', false, 'live_device']);
  assert.deepEqual(validateRecord(l.record), []);
  const h = live.hub.health();
  assert.deepEqual([h.serial, h.transport, h.link, h.mode], ['connected', 'net', 'wifi', 'live']);
  assert.deepEqual(h.station, { dev: DEV, ip: '127.0.0.1', port: 8788, ssid: 'test-net', rssi: -58, search: IDLE });

  const test = makeHub();
  const tcp = test.connect('tcp', { forced: true });
  tcp.send(stationHello({ link: 'wifi', sim: false })); // claims everything a real station would
  tcp.send(rLine({ seq: 1 }));
  assert.deepEqual([test.hub.latest().record.fixture, test.hub.latest().record.source.kind, test.hub.health().mode], [true, 'dev_fixture', 'simulated']);

  const sim = makeHub();
  const simLink = sim.connect('net');
  simLink.send(stationHello({ link: 'wifi', sim: true }));
  simLink.send(rLine({ seq: 1 }));
  assert.deepEqual([sim.hub.latest().record.fixture, sim.hub.health().mode], [true, 'simulated']);
});

test('the net line is accepted, and only a real link can say where the station is', () => {
  const h = makeHub();
  const events = [];
  h.hub.on('station', (s) => events.push(s));
  const usb = h.connect('serial');
  usb.send(netLine()); // before a hello: ignored
  usb.send(stationHello({ link: 'usb', wifi: 'joining', ip: '0.0.0.0' }));
  assert.equal(events.length, 0); // not up yet: nothing to connect to
  usb.send(netLine({ wifi: 'up', ip: '192.168.1.23', rssi: -61 }));
  assert.deepEqual(events.at(-1), { dev: DEV, ip: '192.168.1.23', port: 8788, ssid: 'test-net', rssi: -61, wifi: 'up', via: 'serial', linkId: usb.id });
  assert.equal(h.hub.counters.net_lines, 1);
  assert.equal(h.hub.counters.unknown_type, 0);
  assert.deepEqual(h.hub.deviceList().devices[0].net, { wifi: 'up', ssid: 'test-net', ip: '192.168.1.23', port: 8788, rssi: -61 });
  usb.send(netLine({ wifi: 'ap', ip: '192.168.4.1', ssid: 'fahsai-station' }));
  assert.deepEqual([events.at(-1).wifi, events.at(-1).ip], ['ap', '192.168.4.1']); // access-point fallback
  usb.send(netLine({ boot: 'feedf00d' })); // another boot: ask who it is, learn nothing
  assert.equal(events.length, 2);

  // a test transport saying the same things teaches the bridge nothing
  for (const transport of ['tcp', 'pty']) {
    const fake = h.connect(transport, { forced: true });
    fake.send(stationHello({ link: 'usb', dev: '111111111111', ip: '10.9.9.9' }));
    fake.send(netLine({ ip: '10.9.9.9' }));
  }
  assert.equal(events.length, 2);
  // nor does a simulator on a real link
  const sim = h.connect('serial');
  sim.send(stationHello({ dev: '222222222222', ip: '10.8.8.8', sim: true }));
  assert.equal(events.length, 2);
});

// ---- one station, two links ------------------------------------------------------------------------

test('one station over USB and Wi-Fi: USB preferred, every reading stored once, failover both ways', () => {
  const h = makeHub();
  const usb = h.connect('serial');
  const wifi = h.connect('net');
  usb.send(stationHello({ link: 'usb' }));
  wifi.send(stationHello({ link: 'wifi' }));
  const seen = [];
  h.hub.on('reading', (r) => seen.push(r));
  let seq = 0;
  const both = (order = ['usb', 'wifi']) => {
    seq += 1;
    const line = rLine({ seq, up_ms: 200000 + seq * 2000, pm25: 10 + seq });
    for (const which of order) (which === 'usb' ? usb : wifi).send(line);
    h.run(2000);
  };
  const only = (link) => {
    seq += 1;
    link.send(rLine({ seq, up_ms: 200000 + seq * 2000, pm25: 10 + seq }));
    h.run(2000);
  };

  both(); both(); both(['wifi', 'usb']); // whichever copy arrives first is the one stored
  assert.deepEqual(seen.map((r) => r.seq), [1, 2, 3]);
  assert.equal(h.hub.counters.duplicates_other_link, 3);
  assert.equal(h.hub.counters.records_rejected, 0); // a second copy is normal, not a problem
  let health = h.hub.health();
  assert.deepEqual([health.link, health.transport, health.port, health.serial], ['usb', 'serial', usb.path, 'connected']);
  assert.deepEqual(h.hub.deviceList().devices.map((d) => [d.link, d.is_source, d.dev]), [['usb', true, DEV], ['wifi', false, DEV]]);

  // USB goes quiet without being unplugged: Wi-Fi carries on, and not one reading is lost
  only(wifi); only(wifi); only(wifi);
  assert.deepEqual(seen.map((r) => r.seq), [1, 2, 3, 4, 5, 6]);
  only(wifi);
  health = h.hub.health();
  assert.deepEqual([health.link, health.transport, health.state], ['wifi', 'net', 'live']); // within 6 s of USB's last reading
  assert.ok(seen.every((r) => !r.quality.flags.includes('gap_before')));

  // USB comes back: it is the source again
  both();
  assert.deepEqual([h.hub.health().link, seen.at(-1).seq], ['usb', 8]);

  // the cable is pulled: Wi-Fi takes over at once
  h.hub.detach(usb.id, 'unplugged');
  assert.deepEqual([h.hub.health().link, h.hub.health().serial, h.hub.latest().state], ['wifi', 'connected', 'live']);
  only(wifi); only(wifi);
  assert.deepEqual(seen.map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // the cable is plugged in again
  const usb2 = h.connect('serial');
  usb2.send(stationHello({ link: 'usb' }));
  assert.equal(h.hub.health().link, 'wifi'); // until USB has delivered a reading
  seq += 1;
  const line = rLine({ seq, up_ms: 200000 + seq * 2000 });
  usb2.send(line);
  wifi.send(line);
  assert.equal(h.hub.health().link, 'usb');
  assert.deepEqual(seen.map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

  // Wi-Fi drops: USB alone
  h.hub.detach(wifi.id, 'connection closed');
  only(usb2);
  assert.deepEqual([h.hub.health().link, seen.at(-1).seq], ['usb', 12]);

  // the stored records are the same whichever link carried them
  for (const r of seen) {
    assert.deepEqual(validateRecord(r), []);
    assert.deepEqual([r.fixture, r.source.kind, r.source.board, r.source.boot], [false, 'live_device', 'uno_r4', 'a1b2c3d4']);
  }
  assert.equal(new Set(seen.map((r) => JSON.stringify({ ...r, host_ts: 0, seq: 0, up_ms: 0, raw: 0, measured: 0 }))).size, 1);
  assert.equal(h.hub.history({ step_s: 0 }).records.length, 12);
  assert.ok(h.hub.counters.link_changes >= 3);
});

test('two links: the same line stream gives the same records whether it came by USB or by Wi-Fi', () => {
  const lines = [1, 2, 3, 4].map((seq) => rLine({ seq, up_ms: 200000 + seq * 2000, pm25: 20 + seq, rh: 60.2 }));
  const run = (transport) => {
    const h = makeHub();
    const link = h.connect(transport);
    link.send(stationHello({ link: transport === 'serial' ? 'usb' : 'wifi' }));
    for (const l of lines) { link.send(l); h.run(2000); }
    return h.hub.history({ step_s: 0 }).records;
  };
  assert.deepEqual(run('net'), run('serial')); // same fake clock, so even host_ts is equal
});

test('two links without a device id count as one station when the boot id is the same', () => {
  const h = makeHub();
  const usb = h.connect('serial');
  const wifi = h.connect('net');
  usb.send(stationHello({ link: 'usb', dev: null }));
  wifi.send(stationHello({ link: 'wifi', dev: null }));
  const line = rLine({ seq: 1 });
  wifi.send(line);
  usb.send(line);
  assert.equal(h.hub.history({ step_s: 0 }).records.length, 1);
  assert.equal(h.hub.counters.duplicates_other_link, 1);
  assert.equal(h.hub.health().link, 'usb');

  // two different stations are not merged: the second one is simply not the source
  const other = h.connect('net');
  other.send(stationHello({ link: 'wifi', dev: '0123456789ab', boot: 'feedf00d' }));
  other.send(rLine({ boot: 'feedf00d', seq: 1, pm25: 999 }));
  assert.equal(h.hub.history({ step_s: 0 }).records.length, 1);
  assert.equal(h.hub.counters.records_ignored_not_source, 1);
});

test('the station restarts: a new boot id on both links, and the readings carry on', () => {
  const h = makeHub();
  const usb = h.connect('serial');
  const wifi = h.connect('net');
  usb.send(stationHello({ link: 'usb' }));
  wifi.send(stationHello({ link: 'wifi' }));
  for (const l of [usb, wifi]) l.send(rLine({ seq: 40, up_ms: 280000 }));
  h.run(2000);
  // restart: seq starts again from 0 under a new boot id
  usb.send(stationHello({ link: 'usb', boot: '0badcafe' }));
  usb.send(rLine({ boot: '0badcafe', seq: 0, up_ms: 2100, warm: true }));
  wifi.send(rLine({ boot: '0badcafe', seq: 0, up_ms: 2100, warm: true })); // its hello has not arrived yet
  assert.equal(h.hub.counters.rejected.boot_mismatch, 1);
  wifi.send(stationHello({ link: 'wifi', boot: '0badcafe' }));
  h.run(2000);
  for (const l of [wifi, usb]) l.send(rLine({ boot: '0badcafe', seq: 1, up_ms: 4100, warm: true }));
  const recs = h.hub.history({ step_s: 0 }).records;
  assert.deepEqual(recs.map((r) => [r.source.boot, r.seq]), [['a1b2c3d4', 40], ['0badcafe', 0], ['0badcafe', 1]]);
});

test('a paired address that answers as another device is refused', () => {
  const h = makeHub();
  const link = { id: 'n1', path: 'net://10.0.0.9:8788', transport: 'net', forced: true, expectDev: DEV, written: [] };
  link.write = (t) => link.written.push(t);
  h.hub.attach(link);
  h.hub.onLine('n1', stationHello({ link: 'wifi', dev: '0123456789ab' }));
  h.hub.onLine('n1', rLine({ seq: 1 }));
  assert.equal(h.hub.latest().state, 'no_data');
  assert.equal(h.hub.counters.bad_hello, 1);
  assert.match(h.hub.deviceList().devices[0].hello_error, /is not the paired station aabbccddeeff/);
  h.hub.onLine('n1', stationHello({ link: 'wifi', dev: DEV })); // the right one
  h.hub.onLine('n1', rLine({ seq: 2 }));
  assert.equal(h.hub.latest().state, 'live');
});

test('liveness on the net link: "?" after 10 s of silence, reconnect after 45 s', () => {
  const h = makeHub();
  const wifi = h.connect('net', { forced: true });
  wifi.send(stationHello({ link: 'wifi' }));
  const silent = [];
  h.hub.on('silent', (id) => silent.push(id));
  h.run(11000);
  assert.equal(wifi.written.filter((w) => w === '?\n').length, 1);
  h.run(40000);
  assert.deepEqual(silent, [wifi.id]);
});

// ---- pairing, with real sockets ---------------------------------------------------------------------

test('pairing over USB: the address is saved, the bridge connects out, and both links feed one series', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const st = await fakeStation();
  const h = makeHub();
  const mgr = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, scan: false, ...NO_NETWORK });
  mgr.start();
  try {
    assert.equal(mgr.hasStations(), false);
    assert.equal(h.hub.health().station, null);
    const usb = h.connect('serial');
    usb.send(stationHello({ link: 'usb', port: st.port }));

    // saved, with no password and nothing else
    const saved = JSON.parse(fs.readFileSync(path.join(dir, STATION_FILE), 'utf8'));
    assert.deepEqual(Object.keys(saved), ['dev', 'ip', 'port', 'ssid', 'learned_at']);
    assert.deepEqual([saved.dev, saved.ip, saved.port, saved.ssid], [DEV, '127.0.0.1', st.port, 'test-net']);
    assert.equal(saved.learned_at, new Date(h.clock.now()).toISOString());
    assert.ok(!/pass/i.test(JSON.stringify(saved)));

    // the bridge connected out to it, and the station said hello
    await until(() => h.hub.deviceList().devices.filter((d) => d.state === 'ready').length === 2, 'the Wi-Fi link');
    assert.deepEqual(h.hub.deviceList().devices.map((d) => [d.transport, d.link, d.fixture]), [['serial', 'usb', false], ['net', 'wifi', false]]);
    assert.deepEqual(h.hub.deviceList().ports.length, 0); // (the server wires port status in)
    assert.deepEqual(mgr.status().map((p) => [p.path, p.transport, p.state]), [[`net://127.0.0.1:${st.port}`, 'net', 'open']]);

    // the same reading on both links is stored once
    const line = rLine({ seq: 1, pm25: 31 });
    usb.send(line);
    st.send(line);
    await until(() => h.hub.counters.duplicates_other_link === 1, 'the second copy');
    assert.equal(h.hub.history({ step_s: 0 }).records.length, 1);
    assert.deepEqual([h.hub.health().link, h.hub.health().station.ip, h.hub.health().station.port], ['usb', '127.0.0.1', st.port]);

    // cable pulled: the Wi-Fi link carries on alone, as live data
    h.hub.detach(usb.id, 'unplugged');
    st.send(rLine({ seq: 2, up_ms: 202000, pm25: 32 }));
    await until(() => h.hub.history({ step_s: 0 }).records.length === 2, 'a reading over Wi-Fi');
    const l = h.hub.latest();
    assert.deepEqual([l.state, l.fixture, l.mode, l.record.fixture, l.record.measured.pm25_ugm3], ['live', false, 'live', false, 32]);
    assert.deepEqual([h.hub.health().link, h.hub.health().transport, h.hub.health().serial], ['wifi', 'net', 'connected']);

    // hearing the same address again rewrites nothing
    const before = fs.statSync(path.join(dir, STATION_FILE)).mtimeMs;
    h.clock.advance(30000);
    st.send(netLine({ port: st.port }));
    await until(() => h.hub.counters.net_lines === 1, 'the net line');
    assert.equal(fs.statSync(path.join(dir, STATION_FILE)).mtimeMs, before);
  } finally {
    mgr.stop();
    st.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a later start reads the saved address and connects without USB', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const st = await fakeStation();
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '127.0.0.1', port: st.port, ssid: 'test-net', learned_at: '2026-12-26T15:00:00.000Z' }));
  const h = makeHub();
  const mgr = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, scan: false, ...NO_NETWORK });
  try {
    assert.equal(mgr.hasStations(), true);
    mgr.start();
    assert.deepEqual(h.hub.health().station, { dev: DEV, ip: '127.0.0.1', port: st.port, ssid: 'test-net', rssi: null, search: IDLE }); // known before it answers
    await until(() => h.hub.deviceList().devices.some((d) => d.state === 'ready'), 'the Wi-Fi link');
    st.send(rLine({ seq: 5 }));
    await until(() => h.hub.latest().state === 'live', 'a live reading');
    assert.deepEqual([h.hub.latest().record.fixture, h.hub.health().link, h.hub.health().station.rssi], [false, 'wifi', -58]);

    // a broken or foreign file is not used
    fs.writeFileSync(path.join(dir, STATION_FILE), '{"dev":"x","ip":"not an ip","port":8788}');
    assert.equal(readStationFile(dir), null);
    assert.equal(readStationFile(path.join(dir, 'nowhere')), null);
  } finally {
    mgr.stop();
    st.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the address changes: a later net line moves the connection, and the file follows', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const first = await fakeStation();
  const second = await fakeStation(); // the same station at a new address
  const h = makeHub();
  const mgr = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, scan: false, ...NO_NETWORK });
  mgr.start();
  try {
    const usb = h.connect('serial');
    usb.send(stationHello({ link: 'usb', port: first.port }));
    await until(() => first.connections === 1, 'the first connection');
    h.clock.advance(60000);
    usb.send(netLine({ port: second.port, rssi: -70 })); // rejoined the network and got a new address
    await until(() => second.connections === 1, 'the connection to the new address');
    await until(() => first.socks.size === 0, 'the old connection to close');
    assert.deepEqual(mgr.status().map((p) => p.path), [`net://127.0.0.1:${second.port}`]);
    const saved = readStationFile(dir);
    assert.deepEqual([saved.port, saved.learned_at], [second.port, new Date(h.clock.now()).toISOString()]);

    // another station heard over Wi-Fi does not replace the paired one; over USB it does (that is pairing)
    const evil = { dev: '0123456789ab', ip: '127.0.0.1', port: 1, ssid: 'x', rssi: 0, wifi: 'up', linkId: 'z' };
    h.hub.emit('station', { ...evil, via: 'net' });
    assert.equal(readStationFile(dir).dev, DEV);
    h.hub.emit('station', { ...evil, via: 'serial', port: first.port });
    assert.deepEqual([readStationFile(dir).dev, readStationFile(dir).port], ['0123456789ab', first.port]);
  } finally {
    mgr.stop();
    first.close();
    second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the real server process -----------------------------------------------------------------------

function startBridge(args) {
  const child = spawn(process.execPath, ['src/server.js', ...args], { cwd: BRIDGE });
  const b = { child, out: '', err: '' };
  child.stdout.on('data', (d) => { b.out += d; });
  child.stderr.on('data', (d) => { b.err += d; });
  b.exit = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  b.port = until(() => { const m = /bridge on http:\/\/127\.0\.0\.1:(\d+)/.exec(b.out); return m && Number(m[1]); }, 'the bridge to start');
  return b;
}
const getJson = async (base, p) => (await fetch(base + p)).json();

test('end to end with --station: live marking, health, reconnect after the station restarts', { timeout: 60000 }, async () => {
  const dir = tmpDir();
  const st = await fakeStation();
  // --no-serial and --no-scan: this test must never open a real USB port or look through a real network
  const bridge = startBridge(['--station', `127.0.0.1:${st.port}`, '--no-serial', '--no-scan', '--http-port', '0', '--data-dir', dir]);
  try {
    const base = `http://127.0.0.1:${await bridge.port}`;
    assert.deepEqual(await getJson(base, '/api/telemetry/latest'), { state: 'no_data', age_ms: null, record: null, fixture: false, mode: 'live' });
    await until(() => st.socks.size === 1, 'the bridge to connect out');
    await until(async () => (await getJson(base, '/api/devices')).devices.some((d) => d.state === 'ready'), 'the station to be classified');
    st.send(rLine({ seq: 1, up_ms: 200000, pm25: 23 }));
    const live = await until(async () => { const l = await getJson(base, '/api/telemetry/latest'); return l.state === 'live' && l; }, 'live');
    assert.deepEqual([live.fixture, live.mode, live.record.fixture, live.record.source.kind, live.record.measured.pm25_ugm3], [false, 'live', false, 'live_device', 23]);
    assert.deepEqual(validateRecord(live.record), []);
    assert.deepEqual(Object.keys(live.record), ['schema', 'fixture', 'source', 'site', 'host_ts', 'seq', 'up_ms', 'raw', 'measured', 'indicative', 'estimated', 'quality']); // the record is unchanged

    const health = await getJson(base, '/api/health');
    assert.deepEqual([health.ok, health.mode, health.fixture, health.state, health.serial, health.transport, health.link, health.port],
      [true, 'live', false, 'live', 'connected', 'net', 'wifi', `net://127.0.0.1:${st.port}`]);
    assert.deepEqual(health.station, { dev: DEV, ip: '127.0.0.1', port: st.port, ssid: 'test-net', rssi: -58, search: IDLE });
    const devs = await getJson(base, '/api/devices');
    assert.deepEqual(devs.devices.map((d) => [d.transport, d.link, d.dev, d.is_source, d.fixture]), [['net', 'wifi', DEV, true, false]]);
    assert.deepEqual(devs.ports.map((p) => [p.path, p.transport, p.state]), [[`net://127.0.0.1:${st.port}`, 'net', 'open']]);

    // a station named by the operator is remembered for later starts
    assert.deepEqual([readStationFile(dir).dev, readStationFile(dir).port], [DEV, st.port]);

    // the station restarts: the socket drops, the bridge reconnects by itself, a new boot id arrives
    st.restart('0badcafe');
    await until(async () => (await getJson(base, '/api/health')).serial === 'searching', 'the drop to be noticed');
    assert.equal((await getJson(base, '/api/telemetry/latest')).state, 'stale'); // nothing connected: not live
    await until(() => st.socks.size === 1, 'the bridge to reconnect', 10000);
    await until(async () => (await getJson(base, '/api/devices')).devices.some((d) => d.boot === '0badcafe'), 'the new hello');
    st.send(rLine({ boot: '0badcafe', seq: 0, up_ms: 2100, warm: true, pm25: 24 }));
    const back = await until(async () => { const l = await getJson(base, '/api/telemetry/latest'); return l.state === 'live' && l.record.source.boot === '0badcafe' && l; }, 'live again');
    assert.deepEqual([back.record.fixture, back.record.seq, back.record.quality.flags.includes('warmup')], [false, 0, true]);
    assert.equal(st.connections, 2);

    bridge.child.kill('SIGTERM');
    assert.equal(await bridge.exit, 0);
  } finally {
    bridge.child.kill('SIGKILL');
    st.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--tcp is still the test transport: fixture-marked, and it cannot pair a station', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const st = await fakeStation(); // says dev, ip, port, wifi up: everything a real station says
  const bridge = startBridge(['--tcp', `127.0.0.1:${st.port}`, '--http-port', '0', '--data-dir', dir]);
  try {
    const base = `http://127.0.0.1:${await bridge.port}`;
    assert.equal((await getJson(base, '/api/health')).mode, 'simulated');
    await until(async () => (await getJson(base, '/api/devices')).devices.some((d) => d.state === 'ready'), 'the device');
    st.send(netLine({ port: st.port }));
    st.send(rLine({ seq: 1 }));
    const l = await until(async () => { const x = await getJson(base, '/api/telemetry/latest'); return x.state === 'live' && x; }, 'a reading');
    assert.deepEqual([l.fixture, l.mode, l.record.fixture, l.record.source.kind], [true, 'simulated', true, 'dev_fixture']);
    const health = await getJson(base, '/api/health');
    assert.deepEqual([health.transport, health.link, health.mode], ['tcp', 'wifi', 'simulated']); // link: what the simulator claims
    assert.equal(fs.existsSync(path.join(dir, STATION_FILE)), false); // nothing was paired
    assert.equal(st.connections, 1); // and no second, "live" connection was opened to it
    assert.deepEqual((await getJson(base, '/api/devices')).ports.map((p) => p.transport), ['tcp']); // no search entry
    assert.deepEqual(health.station.search, IDLE); // a test run never searches the network
  } finally {
    bridge.child.kill('SIGKILL');
    st.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- beacons (off by default) and finding a paired station again (on by default) -------------------

import dgram from 'node:dgram';
import { buildCandidates, localSubnets, parseArp, parseGateways, probeStation, roundGapMs, SCAN_AFTER_MS, SCAN_EVERY_MS, SCAN_CAP, SCAN_PARALLEL, CHEAP_EVERY_MS } from '../src/station.js';

test('defaults: no inbound socket; the search for a paired station is on; --no-scan turns it off', () => {
  const o = parseArgs([]);
  assert.deepEqual([o.listenBeacons, o.scan, o.noSerial, o.stations], [false, true, false, []]);
  assert.deepEqual([parseArgs(['--listen-beacons']).listenBeacons, parseArgs(['--no-scan']).scan, parseArgs(['--scan']).scan], [true, false, true]);

  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '127.0.0.1', port: 9, ssid: 'x', learned_at: null }));
  const noLink = () => ({ start() {}, stop() {}, status: () => ({}) });
  let rounds = 0;
  const counting = { ...NO_NETWORK, candidates: () => { rounds += 1; return []; } };
  try {
    // default: on
    const h = makeHub();
    const on = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, makeLink: noLink, ...counting });
    assert.equal(on.beacon.sock, null);
    assert.equal(on.scanEnabled, true);
    // --no-scan: nothing, however long the station is away
    const h2 = makeHub();
    const off = new StationManager({ hub: h2.hub, dataDir: dir, clock: h2.clock, makeLink: noLink, scan: false, ...counting });
    h2.clock.advance(10 * 60000);
    off.tick();
    assert.equal(off.scanEnabled, false);
    assert.equal(off.search.rounds, 0);
    // a --tcp test run has no data folder for pairing: it never searches, even when asked to
    const h3 = makeHub();
    const testRun = new StationManager({ hub: h3.hub, dataDir: null, clock: h3.clock, makeLink: noLink, scan: true, ...counting });
    h3.clock.advance(10 * 60000);
    testRun.tick();
    assert.equal(testRun.scanEnabled, false);
    // and with nothing paired there is nothing to look for
    const h4 = makeHub();
    const unpaired = new StationManager({ hub: h4.hub, dataDir: tmpDir(), clock: h4.clock, makeLink: noLink, ...counting });
    h4.clock.advance(10 * 60000);
    unpaired.tick();
    assert.equal(rounds, 0);
    assert.deepEqual(h4.hub.health().station, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--listen-beacons: a beacon moves the paired station to its new address, and never pairs a new one', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const oldPlace = await fakeStation();
  const newPlace = await fakeStation();
  const send = (port, obj) => new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.send(Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)), port, '127.0.0.1', () => { s.close(); resolve(); });
  });
  const beacon = (o = {}) => ({ t: 'beacon', v: 1, dev: DEV, boot: 'a1b2c3d4', ip: '127.0.0.1', port: newPlace.port, fw: 'fahsai-station 0.2.0', ...o });

  // nothing paired: beacons are counted and ignored
  const h0 = makeHub();
  const unpaired = new StationManager({ hub: h0.hub, dataDir: dir, clock: h0.clock, listenBeacons: true, beaconPort: 0, scan: false, ...NO_NETWORK });
  unpaired.start();
  await until(() => unpaired.beacon.state === 'listening', 'the beacon socket');
  await send(unpaired.beacon.port, beacon());
  await until(() => unpaired.beacon.seen === 1, 'the beacon');
  assert.equal(unpaired.beacon.used, 0);
  assert.equal(fs.existsSync(path.join(dir, STATION_FILE)), false);
  assert.equal(h0.hub.deviceList().devices.length, 0);
  unpaired.stop();

  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '127.0.0.1', port: oldPlace.port, ssid: 'test-net', learned_at: '2026-12-26T15:00:00.000Z' }));
  const h = makeHub();
  const mgr = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, listenBeacons: true, beaconPort: 0, scan: false, ...NO_NETWORK });
  mgr.start();
  try {
    await until(() => mgr.beacon.state === 'listening' && oldPlace.connections === 1, 'start');
    const p = mgr.beacon.port;
    await send(p, 'not json');
    await send(p, beacon({ dev: '0123456789ab' })); // another station
    await send(p, beacon({ ip: '10.1.2.3' })); // names an address it did not come from
    await send(p, beacon({ t: 'hello' }));
    await until(() => mgr.beacon.seen === 2, 'the ignored beacons');
    assert.equal(mgr.beacon.used, 0);
    assert.equal(readStationFile(dir).port, oldPlace.port);

    await send(p, beacon()); // the paired station, from a new place
    await until(() => newPlace.connections === 1, 'the connection to the new address');
    assert.deepEqual([readStationFile(dir).dev, readStationFile(dir).port, readStationFile(dir).ssid], [DEV, newPlace.port, 'test-net']);
    await until(() => h.hub.deviceList().devices.some((d) => d.state === 'ready' && d.path === `net://127.0.0.1:${newPlace.port}`), 'the new link');
    newPlace.send(rLine({ seq: 1 }));
    await until(() => h.hub.latest().state === 'live', 'live');
    assert.equal(h.hub.latest().record.fixture, false);
    assert.ok(mgr.status().some((x) => x.transport === 'beacon' && x.state === 'listening'));
  } finally {
    mgr.stop();
    oldPlace.close();
    newPlace.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an address change is found by a search round: only the paired device, once a minute, saved, no restart', { timeout: 30000 }, async () => {
  const dir = tmpDir();
  const stranger = await fakeStation({ dev: '0123456789ab' }); // another station on the same port
  const moved = await fakeStation(); // the paired station at its new address
  const dead = await fakeStation();
  const deadPort = dead.port;
  dead.close(); // the old address: nothing answers there any more
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '127.0.0.1', port: deadPort, ssid: 'test-net', learned_at: null }));
  const h = makeHub();
  let lists = 0;
  let addresses = [{ host: '127.0.0.1', port: deadPort }, { host: '127.0.0.1', port: stranger.port }];
  // full rounds get the address list; the quick tries in between get nothing in this test
  const mgr = new StationManager({ hub: h.hub, dataDir: dir, clock: h.clock, ...NO_NETWORK, candidates: (o) => { if (o.cheapOnly) return []; lists += 1; return addresses; } });
  mgr.start();
  clearInterval(mgr.timer); // this test drives the clock itself
  try {
    assert.deepEqual(h.hub.health().station.search, IDLE);
    mgr.tick();
    h.clock.advance(SCAN_AFTER_MS - 1000);
    mgr.tick();
    assert.equal(lists, 0); // not yet: it has 20 s to answer at the address we know
    h.clock.advance(1000);
    mgr.tick();
    assert.equal(lists, 0); // the round has started: hints first, then the address list
    assert.equal(h.hub.health().station.search.state, 'searching');
    await mgr.roundDone;
    assert.equal(lists, 1);
    assert.equal(stranger.connections, 1); // it was asked who it is,
    assert.deepEqual(mgr.search.notOurs, [`127.0.0.1:${stranger.port}`]); // and noted as not ours
    assert.equal(readStationFile(dir).port, deadPort);
    let search = h.hub.health().station.search;
    assert.deepEqual([search.state, search.tried, search.found_at, search.last_round_at], ['searching', 2, null, new Date(h.clock.now()).toISOString()]);

    addresses = [{ host: '127.0.0.1', port: deadPort }, { host: '127.0.0.1', port: stranger.port }, { host: '127.0.0.1', port: moved.port }];
    h.clock.advance(SCAN_EVERY_MS - 1000);
    mgr.tick();
    await mgr.roundDone;
    assert.equal(lists, 1); // at most one round a minute
    h.clock.advance(1000);
    mgr.tick();
    await mgr.roundDone;
    assert.equal(lists, 2);

    // found: saved, connected, and readings flow again as live data
    assert.deepEqual([readStationFile(dir).dev, readStationFile(dir).port, readStationFile(dir).ssid], [DEV, moved.port, 'test-net']);
    await until(() => h.hub.hasStationLink(DEV), 'the link to the found station');
    moved.send(rLine({ seq: 7 }));
    await until(() => h.hub.latest().state === 'live', 'a live reading');
    assert.deepEqual([h.hub.latest().record.fixture, h.hub.health().link], [false, 'wifi']);
    search = h.hub.health().station.search;
    assert.deepEqual([search.state, search.tried, search.found_at], ['found', 3, new Date(h.clock.now()).toISOString()]);
    assert.equal(h.hub.health().station.port, moved.port);
    const entry = mgr.status().find((x) => x.transport === 'scan');
    assert.deepEqual([entry.state, entry.rounds, entry.not_ours.length], ['found', 2, 1]);

    h.clock.advance(10 * 60000);
    mgr.tick();
    assert.equal(lists, 2); // it answers: nothing more is tried
    assert.equal(stranger.connections, 2);
  } finally {
    mgr.stop();
    stranger.close();
    moved.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a round tries addresses in the given order, 64 at a time, stops when the station is found, and survives missing system tools', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '192.168.1.23', port: 8788, ssid: 'venue', learned_at: null }));
  const h = makeHub();
  const order = [];
  let open = 0;
  let most = 0;
  let asked = null;
  const stationAt = '192.168.2.77';
  const mgr = new StationManager({
    hub: h.hub,
    dataDir: dir,
    clock: h.clock,
    makeLink: () => ({ start() {}, stop() {}, status: () => ({}) }),
    netSignature: () => 'test-network',
    arpLookup: async () => { throw new Error('arp: command not found'); },
    gatewayLookup: async () => { throw new Error('netstat: timed out'); },
    candidates: (o) => { asked = o; return Array.from({ length: 600 }, (_, i) => ({ host: i === 200 ? stationAt : `192.168.9.${i}`, port: 8788 })); },
    probe: async (host) => {
      order.push(host);
      open += 1;
      most = Math.max(most, open);
      await sleep(5);
      open -= 1;
      return { connected: host === stationAt, dev: host === stationAt ? DEV : null };
    },
  });
  try {
    h.clock.advance(SCAN_AFTER_MS);
    mgr.tick();
    await mgr.roundDone;
    assert.deepEqual(asked, { port: 8788, lastKnown: { ip: '192.168.1.23', port: 8788 }, named: [], arpIp: null, gateways: [], cheapOnly: false }); // the hints failed quietly
    assert.deepEqual(order.slice(0, 3), ['192.168.9.0', '192.168.9.1', '192.168.9.2']); // in the order given
    assert.equal(most, SCAN_PARALLEL);
    assert.equal(SCAN_PARALLEL, 64);
    assert.ok(order.includes(stationAt));
    assert.ok(order.length < 300, `stopped early, tried ${order.length} of 600`);
    assert.deepEqual([readStationFile(dir).ip, mgr.searchStatus().state, mgr.searchStatus().tried], [stationAt, 'found', order.length]);
  } finally {
    mgr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('candidates: neighbour table, named, last known, gateway, the last known /24, then the real subnet', () => {
  // the venue: a /22, this machine at 192.168.1.109
  const venue = { lo0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }], en0: [{ family: 'IPv4', address: '192.168.1.109', netmask: '255.255.252.0', internal: false }, { family: 'IPv6', address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', internal: false }] };
  assert.deepEqual(localSubnets(venue).map((s) => [s.name, s.address, s.network, s.broadcast]), [['en0', '192.168.1.109', 3232235520, 3232236543]]); // 192.168.0.0 to 192.168.3.255

  const c = buildCandidates({ port: 8788, lastKnown: { ip: '192.168.2.40', port: 8788 }, named: [{ host: '192.168.3.9', port: 9000 }], arpIp: '192.168.0.77', gateways: ['192.168.0.254'], interfaces: venue });
  assert.deepEqual(c.slice(0, 5).map((x) => [x.host, x.port, x.why]), [
    ['192.168.0.77', 8788, 'neighbour table'],
    ['192.168.3.9', 9000, 'named'],
    ['192.168.2.40', 8788, 'last known'],
    ['192.168.0.254', 8788, 'gateway'],
    ['192.168.0.1', 8788, 'gateway'],
  ]);
  assert.deepEqual(c.slice(5, 8).map((x) => x.host), ['192.168.2.1', '192.168.2.2', '192.168.2.3']); // the last known /24 next
  assert.ok(c.slice(5, 258).every((x) => x.why === 'last known /24' && x.host.startsWith('192.168.2.')));
  assert.equal(c[258].why, 'subnet');
  // every other host of the /22 exactly once, never this machine, never the network or broadcast address
  const hosts = c.map((x) => x.host);
  assert.equal(new Set(c.map((x) => `${x.host}:${x.port}`)).size, c.length);
  assert.equal(c.filter((x) => x.port === 8788).length, 1021); // 1022 hosts minus this machine
  assert.ok(!hosts.includes('192.168.1.109') && !hosts.includes('192.168.0.0') && !hosts.includes('192.168.3.255'));
  assert.ok(hosts.includes('192.168.0.5') && hosts.includes('192.168.3.254') && !hosts.includes('192.168.4.1'));
  assert.ok(c.length <= SCAN_CAP);

  // access-point mode: this machine joined the station's own network, the station is the gateway
  const ap = { en0: [{ family: 'IPv4', address: '192.168.4.2', netmask: '255.255.255.0', internal: false }] };
  const viaAp = buildCandidates({ port: 8788, lastKnown: { ip: '192.168.1.23', port: 8788 }, gateways: ['192.168.4.1'], interfaces: ap });
  assert.deepEqual(viaAp.slice(0, 2).map((x) => [x.host, x.why]), [['192.168.1.23', 'last known'], ['192.168.4.1', 'gateway']]);
  assert.ok(viaAp.slice(1).every((x) => x.host.startsWith('192.168.4.'))); // the old /24 is not ours any more: not scanned
  assert.equal(viaAp.length, 1 + 253);
  // no routing table: the usual gateway address is still tried early
  assert.equal(buildCandidates({ port: 8788, lastKnown: { ip: '192.168.4.9', port: 8788 }, interfaces: ap })[1].host, '192.168.4.1');
});

test('candidates: one round is capped at 1,024 addresses; a wide subnet is cut to the /22 around the last known address', () => {
  const wide = { en0: [{ family: 'IPv4', address: '10.20.0.5', netmask: '255.255.0.0', internal: false }] };
  assert.equal(SCAN_CAP, 1024);
  const c = buildCandidates({ port: 8788, lastKnown: { ip: '10.20.130.7', port: 8788 }, interfaces: wide });
  assert.ok(c.length <= 1024, `${c.length}`);
  const scanned = c.filter((x) => x.why === 'subnet' || x.why === 'last known /24').map((x) => x.host);
  assert.ok(scanned.length >= 1000);
  assert.ok(scanned.every((h) => /^10\.20\.(128|129|130|131)\.\d+$/.test(h)), 'only 10.20.128.0/22'); // the /22 that holds 10.20.130.7
  assert.ok(scanned.includes('10.20.128.1') && scanned.includes('10.20.131.254'));

  // last known address elsewhere: the /22 around this machine instead
  const here = buildCandidates({ port: 8788, lastKnown: { ip: '192.168.4.1', port: 8788 }, interfaces: wide });
  assert.ok(here.length <= 1024);
  assert.ok(here.filter((x) => x.why === 'subnet').every((x) => /^10\.20\.[0-3]\.\d+$/.test(x.host)));

  // several networks: still capped, and public or point-to-point interfaces are never scanned
  const many = {
    en0: [{ family: 'IPv4', address: '192.168.1.109', netmask: '255.255.252.0', internal: false }],
    en7: [{ family: 'IPv4', address: '10.0.0.2', netmask: '255.255.252.0', internal: false }],
    en9: [{ family: 'IPv4', address: '8.8.4.4', netmask: '255.255.255.0', internal: false }],
    utun3: [{ family: 'IPv4', address: '10.99.0.2', netmask: '255.255.255.255', internal: false }],
  };
  const m = buildCandidates({ port: 8788, lastKnown: { ip: '192.168.1.23', port: 8788 }, interfaces: many });
  assert.equal(m.length, 1024);
  assert.ok(m.every((x) => /^(192\.168\.[0-3]|10\.0\.[0-3])\./.test(x.host)));
  assert.deepEqual(buildCandidates({ port: 8788, interfaces: {} }), []);
  assert.deepEqual(buildCandidates({ port: 8788, lastKnown: { ip: '8.8.8.8', port: 8788 }, interfaces: {} }), []); // a public address is never tried
});

test('system hints: the neighbour table and the routing table are read, never written', async () => {
  const arp = parseArp([
    '? (192.168.1.1) at 0:11:32:ab:cd:ef on en0 ifscope [ethernet]',
    '? (192.168.1.23) at aa:bb:c:d:ee:ff on en0 ifscope [ethernet]', // macOS drops leading zeros
    '? (192.168.1.50) at (incomplete) on en0 ifscope [ethernet]',
    '? (224.0.0.251) at 1:0:5e:0:0:fb on en0 ifscope permanent [ethernet]',
    'garbage',
  ].join('\n'));
  assert.equal(arp.get('aabb0c0deeff'), '192.168.1.23');
  assert.equal(arp.get('001132abcdef'), '192.168.1.1');
  assert.equal(arp.size, 3);
  assert.equal(parseArp('').size, 0);
  assert.deepEqual(parseGateways([
    'Routing tables', '', 'Internet:', 'Destination        Gateway            Flags               Netif Expire',
    'default            192.168.0.1        UGScg                 en0       ',
    'default            link#22            UCSIg           bridge100      !',
    'default            10.0.0.1           UGScIg                en7       ',
    '127                127.0.0.1          UCS                   lo0       ',
  ].join('\n')), ['192.168.0.1', '10.0.0.1']);
  assert.deepEqual(parseGateways(''), []);

  // the neighbour-table hint leads the round
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '192.168.1.23', port: 8788, ssid: 'venue', learned_at: null }));
  const h = makeHub();
  const order = [];
  const venue = { en0: [{ family: 'IPv4', address: '192.168.1.109', netmask: '255.255.252.0', internal: false }] };
  const mgr = new StationManager({
    hub: h.hub, dataDir: dir, clock: h.clock, makeLink: () => ({ start() {}, stop() {}, status: () => ({}) }),
    netSignature: () => 'test-network',
    arpLookup: async (dev) => (dev === DEV ? '192.168.3.200' : null),
    gatewayLookup: async () => ['192.168.0.1'],
    candidates: (o) => buildCandidates({ ...o, interfaces: venue }),
    probe: async (host) => { order.push(host); return { connected: host === '192.168.3.200', dev: host === '192.168.3.200' ? DEV : null }; },
  });
  try {
    h.clock.advance(SCAN_AFTER_MS);
    mgr.tick();
    await mgr.roundDone;
    assert.deepEqual(order.slice(0, 3), ['192.168.3.200', '192.168.1.23', '192.168.0.1']); // neighbour table, last known, gateway
    assert.ok(order.length <= SCAN_PARALLEL); // found by the first one: the round stopped
    assert.equal(readStationFile(dir).ip, '192.168.3.200');
  } finally {
    mgr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the probe says who answered: the device id, or nobody', async () => {
  const st = await fakeStation();
  try {
    assert.deepEqual(await probeStation('127.0.0.1', st.port), { connected: true, dev: DEV });
    const port = st.port;
    st.close();
    await sleep(50);
    assert.deepEqual(await probeStation('127.0.0.1', port), { connected: false, dev: null });
  } finally {
    st.close();
  }
});

// ---- the pace of the search (fake clock throughout) -------------------------------------------------

/** A paired station that is away, a manager driven one second at a time, and a record of what it tried. */
function searching({ find = () => false, gateways = () => [] } = {}) {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, STATION_FILE), JSON.stringify({ dev: DEV, ip: '192.168.1.23', port: 8788, ssid: 'venue', learned_at: null }));
  const h = makeHub();
  const t0 = h.clock.now();
  const tries = []; // { at: seconds since the start, full }
  const net = { signature: 'en0:192.168.1.109' };
  const mgr = new StationManager({
    hub: h.hub,
    dataDir: dir,
    clock: h.clock,
    makeLink: () => ({ start() {}, stop() {}, status: () => ({}) }),
    arpLookup: async () => null,
    gatewayLookup: async () => gateways(),
    netSignature: () => net.signature,
    candidates: (o) => {
      tries.push({ at: (h.clock.now() - t0) / 1000, full: !o.cheapOnly });
      return o.cheapOnly ? [{ host: '192.168.1.23', port: 8788 }] : [{ host: '192.168.1.23', port: 8788 }, { host: '192.168.2.50', port: 8788 }];
    },
    probe: async (host) => (find(host, tries.at(-1)) ? { connected: true, dev: DEV } : { connected: false, dev: null }),
  });
  mgr.start();
  clearInterval(mgr.timer); // the test is the timer
  /** Let fake time pass, one tick a second, as the real timer does. */
  const pass = async (seconds) => {
    for (let i = 0; i < seconds; i++) {
      h.clock.advance(1000);
      mgr.tick();
      await mgr.roundDone;
    }
  };
  const fullAt = () => tries.filter((x) => x.full).map((x) => x.at);
  const quickAt = () => tries.filter((x) => !x.full).map((x) => x.at);
  return { h, mgr, dir, net, tries, pass, fullAt, quickAt, done: () => { mgr.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('pace: 3 rounds a minute apart, 6 rounds five minutes apart, then one every 15 minutes', async () => {
  assert.deepEqual([0, 1, 2, 3, 8, 9, 50].map(roundGapMs), [60000, 60000, 60000, 300000, 300000, 900000, 900000]);
  const s = searching();
  try {
    await s.pass(20 + 2 * 3600); // two hours with the station switched off
    const m = 60;
    assert.deepEqual(s.fullAt(), [
      20, 20 + m, 20 + 2 * m, // the first three, a minute apart
      20 + 7 * m, 20 + 12 * m, 20 + 17 * m, 20 + 22 * m, 20 + 27 * m, 20 + 32 * m, // six, five minutes apart
      20 + 47 * m, 20 + 62 * m, 20 + 77 * m, 20 + 92 * m, 20 + 107 * m, // then every quarter of an hour
    ]);
    // in two hours: 14 rounds, not 120
    assert.equal(s.mgr.search.rounds, 14);
    const status = s.mgr.searchStatus();
    assert.deepEqual([status.state, status.rounds_without_result], ['searching', 14]);
    assert.equal(status.next_round_at, new Date(s.h.clock.now() - (20 + 7200) * 1000 + (20 + 122 * m) * 1000).toISOString());
    assert.equal(s.h.hub.health().station.search.rounds_without_result, 14);

    // between rounds the few likely addresses are still tried every 20 s
    const quick = s.quickAt();
    assert.deepEqual(quick.slice(0, 4), [40, 60, 100, 120]); // 80 and 140 are full rounds
    assert.ok(quick.every((at, i) => i === 0 || at - quick[i - 1] === 20 || at - quick[i - 1] === 40));
    const all = s.tries.map((x) => x.at);
    assert.ok(all.every((at, i) => i === 0 || at - all[i - 1] === 20), 'something is tried every 20 s, never more often');
    assert.equal(s.mgr.status().find((x) => x.transport === 'scan').quick_tries, quick.length);
  } finally {
    s.done();
  }
});

test('pace: the quick try finds a station that came back, and the pace starts afresh', async () => {
  let back = false;
  const s = searching({ find: (host) => back && host === '192.168.1.23' });
  try {
    await s.pass(20 + 10 * 60); // long enough to be on the five-minute pace
    assert.equal(s.mgr.searchStatus().rounds_without_result, 4);
    const before = s.tries.length;
    back = true; // it is switched on again, at the address we know
    await s.pass(20);
    assert.equal(s.tries.length, before + 1);
    assert.equal(s.tries.at(-1).full, false); // found by the quick try, not by a sweep
    let status = s.mgr.searchStatus();
    assert.deepEqual([status.state, status.rounds_without_result, status.next_round_at], ['found', 0, null]);
    assert.equal(status.found_at, new Date(s.h.clock.now()).toISOString());

    // lost again later: the fast pace applies again
    back = false;
    const from = s.tries.length;
    await s.pass(20 + 150);
    const full = s.tries.slice(from).filter((x) => x.full).map((x) => x.at);
    assert.deepEqual(full.map((at) => at - full[0]), [0, 60, 120]);
    status = s.mgr.searchStatus();
    assert.deepEqual([status.state, status.rounds_without_result], ['searching', 3]);
  } finally {
    s.done();
  }
});

test('pace: a USB link to the station resets it', async () => {
  const s = searching();
  try {
    await s.pass(20 + 10 * 60);
    assert.equal(s.mgr.searchStatus().rounds_without_result, 4);
    const usb = s.h.connect('serial');
    usb.send(stationHello({ link: 'usb', ip: '192.168.1.23' })); // the cable is plugged in
    const before = s.tries.length;
    await s.pass(120);
    assert.equal(s.tries.length, before); // it is attached: nothing is tried
    assert.deepEqual([s.mgr.searchStatus().state, s.mgr.searchStatus().rounds_without_result, s.mgr.searchStatus().next_round_at], ['idle', 0, null]);

    s.h.hub.detach(usb.id, 'unplugged');
    const from = s.tries.length;
    await s.pass(20 + 130);
    const full = s.tries.slice(from).filter((x) => x.full).map((x) => x.at);
    assert.deepEqual(full.map((at) => at - full[0]), [0, 60, 120]); // a minute apart again
  } finally {
    s.done();
  }
});

test('pace: a change of this machine\'s network (address or gateway) resets it, never faster than a round a minute', async () => {
  let gw = ['192.168.0.1'];
  const s = searching({ gateways: () => gw });
  try {
    await s.pass(20 + 40 * 60); // on the 15-minute pace
    assert.equal(s.mgr.searchStatus().rounds_without_result, 9);
    const lastFull = s.fullAt().at(-1);
    assert.ok(Date.parse(s.mgr.searchStatus().next_round_at) - s.h.clock.now() > 5 * 60000); // the next round is far away

    s.net.signature = 'en0:172.20.10.4'; // the Mac joined another network (a phone hotspot, say)
    await s.pass(2);
    const next = s.fullAt().at(-1);
    assert.ok(next > lastFull && next - lastFull >= 60, 'a round at once, but never two inside a minute');
    assert.equal(s.mgr.searchStatus().rounds_without_result, 1); // counting afresh
    await s.pass(130);
    const full = s.fullAt();
    assert.deepEqual([full.at(-1) - full.at(-2), full.at(-2) - full.at(-3)], [60, 60]);

    // the same address but another gateway is also a different network; a quick try notices it
    await s.pass(12 * 60);
    assert.ok(s.mgr.searchStatus().rounds_without_result >= 4);
    const fullBefore = s.fullAt().length;
    gw = ['192.168.4.1'];
    await s.pass(61);
    assert.equal(s.fullAt().length, fullBefore + 1);
    assert.equal(s.mgr.searchStatus().rounds_without_result, 1);
  } finally {
    s.done();
  }
});

test('quick tries use only the few likely addresses', () => {
  const venue = { en0: [{ family: 'IPv4', address: '192.168.1.109', netmask: '255.255.252.0', internal: false }] };
  const c = buildCandidates({ port: 8788, lastKnown: { ip: '192.168.2.40', port: 8788 }, named: [{ host: '192.168.3.9', port: 9000 }], arpIp: '192.168.0.77', gateways: ['192.168.0.254'], interfaces: venue, cheapOnly: true });
  assert.deepEqual(c.map((x) => [x.host, x.why]), [['192.168.0.77', 'neighbour table'], ['192.168.3.9', 'named'], ['192.168.2.40', 'last known'], ['192.168.0.254', 'gateway'], ['192.168.0.1', 'gateway']]);
  assert.equal(CHEAP_EVERY_MS, 20000);
  assert.equal(SCAN_EVERY_MS, 60000);
});
