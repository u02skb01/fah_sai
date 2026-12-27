// Port handling, tested with fake ports because no board is connected.
// SYNTHETIC TEST VECTORS throughout. No value here is a measurement.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SerialScanner, LineSplitter, isPseudoTerminal, BAUD, NOT_OURS_COOLDOWN_MS } from '../src/transports.js';
import { makeHub, helloLine, rLine } from './helpers.js';

class FakePort extends EventEmitter {
  constructor(path, failWith) {
    super();
    this.path = path;
    this.failWith = failWith;
    this.isOpen = false;
    this.writableLength = 0;
    this.written = [];
  }
  open(cb) {
    if (this.failWith) return cb(new Error(this.failWith));
    this.isOpen = true;
    return cb(null);
  }
  write(text) { this.written.push(text); }
  close(cb) { this.isOpen = false; if (cb) cb(null); this.emit('close', null); }
  /** The device sends text. */
  feed(text) { this.emit('data', Buffer.from(text)); }
  /** The cable is pulled. */
  unplug() { this.isOpen = false; const e = new Error('Port disconnected'); e.disconnected = true; this.emit('close', e); }
}

function setup({ forced = [] } = {}) {
  const h = makeHub();
  const present = [];
  const gone = new Set(); // forced paths whose device node is missing
  const opened = [];
  let failNext = null;
  const scanner = new SerialScanner({
    hub: h.hub,
    forced,
    clock: h.clock,
    list: () => [...present],
    open: (path) => { const p = new FakePort(path, failNext || (gone.has(path) ? 'Error: No such file or directory' : null)); failNext = null; opened.push(p); return p; },
    exists: (path) => !gone.has(path),
  });
  /** Advance fake time, scanning every 2 s and ticking the hub every 250 ms, like the real timers. */
  const run = (ms) => {
    for (let t = 0; t < ms; t += 250) {
      h.clock.advance(250);
      if (h.clock.now() % 2000 === 0) scanner._scan();
      h.hub.tick();
    }
  };
  return { ...h, scanner, present, gone, opened, run, failNextOpen: (msg) => { failNext = msg; } };
}

const UNO = '/dev/cu.usbmodem1101';
const WIO = '/dev/cu.usbmodem2201';

test('the port speed is 115200, never 1200', () => {
  assert.equal(BAUD, 115200);
});

test('a board that appears is opened, asked "?", classified, and read', () => {
  const s = setup();
  s.run(2000);
  assert.equal(s.opened.length, 0); // nothing there
  s.present.push(UNO);
  s.run(2500);
  assert.equal(s.opened.length, 1);
  assert.deepEqual(s.opened[0].written, ['?\n']);
  // the answer arrives in pieces, with CRLF line ends, after some boot text
  const hello = helloLine({ board: 'uno_r4', boot: 'a1b2c3d4' });
  s.opened[0].feed('boot text\r\n' + hello.slice(0, 20));
  s.opened[0].feed(hello.slice(20) + '\r\n' + rLine({ seq: 1 }) + '\r\n');
  const l = s.hub.latest();
  assert.equal(l.state, 'live');
  assert.equal(l.record.fixture, false); // a real serial path with no sim flag
  assert.equal(s.hub.health().port, UNO);
  assert.deepEqual(s.scanner.status().map((p) => [p.path, p.state, p.forced]), [[UNO, 'open', false]]);
  assert.equal(s.hub.deviceList().devices[0].transport, 'serial');
});

test('unplug and replug: closed, reopened, asked again, live again', () => {
  const s = setup();
  s.present.push(UNO);
  s.run(2500);
  s.opened[0].feed(helloLine({ boot: 'a1b2c3d4' }) + '\n' + rLine({ seq: 1 }) + '\n');
  assert.equal(s.hub.health().serial, 'connected');

  s.opened[0].unplug();
  s.present.length = 0;
  assert.equal(s.hub.health().serial, 'searching');
  assert.equal(s.hub.deviceList().devices.length, 0);
  s.run(8000);
  assert.equal(s.hub.latest().state, 'stale');
  assert.equal(s.opened.length, 1); // nothing to open while it is away

  s.present.push(UNO);
  s.run(2500);
  assert.equal(s.opened.length, 2);
  assert.deepEqual(s.opened[1].written, ['?\n']);
  s.opened[1].feed(helloLine({ boot: '0000beef' }) + '\n' + rLine({ boot: '0000beef', seq: 0, up_ms: 1800, warm: true }) + '\n');
  const l = s.hub.latest();
  assert.equal(l.state, 'live');
  assert.deepEqual(l.record.quality.flags, ['warmup', 'gap_before']);
});

test('the device node vanishing without a close event still closes the port', () => {
  const s = setup();
  s.present.push(UNO);
  s.run(2500);
  s.opened[0].feed(helloLine() + '\n');
  s.present.length = 0;
  s.run(2000);
  assert.equal(s.hub.deviceList().devices.length, 0);
  assert.equal(s.opened[0].isOpen, false);
  assert.deepEqual(s.scanner.status(), []);
});

test('a busy port is reported and retried every 2 s', () => {
  const s = setup();
  s.failNextOpen('Error: Resource busy, cannot open /dev/cu.usbmodem1101');
  s.present.push(UNO);
  s.run(2000);
  assert.deepEqual(s.scanner.status().map((p) => [p.state, p.error]), [['open_failed', 'Error: Resource busy, cannot open /dev/cu.usbmodem1101']]);
  assert.equal(s.hub.deviceList().ports.length, 0); // (the server wires status into /api/devices)
  s.run(2000);
  assert.equal(s.opened.length, 2); // second try succeeded
  assert.equal(s.scanner.status()[0].state, 'open');
});

test('a port that never says hello is closed, left alone for 30 s, then tried again', () => {
  const s = setup();
  s.present.push(UNO);
  s.run(2000);
  s.opened[0].feed('m702_probe ready, press ? for help\r\n');
  s.run(12000);
  assert.equal(s.opened[0].isOpen, false);
  assert.equal(s.opened[0].written.length, 6);
  assert.ok(s.opened[0].written.every((w) => w === '?\n')); // nothing else is ever sent to a stranger
  assert.equal(s.scanner.status()[0].state, 'not_ours');
  s.run(NOT_OURS_COOLDOWN_MS - 6000);
  assert.equal(s.opened.length, 1);
  s.run(8000);
  assert.equal(s.opened.length, 2);

  // reflashed: the node goes away and comes back, and is tried at once
  s.run(12000);
  assert.equal(s.scanner.status()[0].state, 'not_ours');
  s.present.length = 0;
  s.run(2000);
  s.present.push(UNO);
  s.run(2000);
  assert.equal(s.opened.length, 3);
});

test('two boards: a sensor node and a display, each on its own port', () => {
  const s = setup();
  s.present.push(UNO, WIO);
  s.run(2500);
  const [uno, wio] = s.opened;
  uno.feed(helloLine({ board: 'uno_r4', role: 'sensor', display: false, boot: 'a1b2c3d4' }) + '\n');
  wio.feed(helloLine({ board: 'wio_terminal', role: 'display', display: true, boot: '0000beef' }) + '\n');
  uno.feed(rLine({ seq: 1, pm25: 18 }) + '\n');
  s.run(2000);
  const d = wio.written.filter((w) => w.startsWith('D ')).map((w) => JSON.parse(w.slice(2)));
  assert.ok(d.length >= 1);
  assert.deepEqual([d.at(-1).state, d.at(-1).pm25, d.at(-1).src], ['live', 18, 'uno_r4']);
  assert.ok(!('fixture' in d.at(-1)));
  assert.ok(uno.written.every((w) => w === '?\n'));

  // pull the display: the sensor carries on; plug it back: it gets lines again
  wio.unplug();
  uno.feed(rLine({ seq: 2, up_ms: 202000, pm25: 19 }) + '\n');
  assert.equal(s.hub.latest().record.measured.pm25_ugm3, 19);
  s.run(2500);
  const wio2 = s.opened[2];
  assert.equal(wio2.path, WIO);
  wio2.feed(helloLine({ board: 'wio_terminal', role: 'display', display: true, boot: '00000042' }) + '\n');
  s.run(1500);
  assert.ok(wio2.written.some((w) => w.startsWith('D ')));
});

test('a write that fails closes the port instead of crashing', () => {
  const s = setup();
  s.present.push(UNO);
  s.run(2500);
  s.opened[0].feed(helloLine() + '\n');
  s.opened[0].emit('error', new Error('EIO: i/o error, write'));
  assert.equal(s.hub.deviceList().devices.length, 0);
  assert.doesNotThrow(() => s.opened[0].emit('error', new Error('late error')));
  s.run(2500);
  assert.equal(s.opened.length, 2);
});

test('--port: only the named path is opened, and it is probed for ever', () => {
  const s = setup({ forced: ['/dev/cu.usbmodem-forced'] });
  s.present.push(UNO); // auto-discovery is off
  s.run(20000);
  assert.deepEqual(s.opened.map((p) => p.path), ['/dev/cu.usbmodem-forced']);
  assert.ok(s.opened[0].written.length > 6);
  assert.equal(s.scanner.status()[0].state, 'open');

  // unplugged: the node is gone, the port is closed and retried until it is back
  s.opened[0].feed(helloLine() + '\n');
  assert.equal(s.hub.deviceList().devices[0].state, 'ready');
  s.gone.add('/dev/cu.usbmodem-forced');
  s.run(4000);
  assert.equal(s.hub.deviceList().devices.length, 0);
  assert.deepEqual(s.scanner.status().map((p) => [p.state, p.error]), [['open_failed', 'Error: No such file or directory']]);
  s.gone.clear();
  s.run(2500);
  assert.equal(s.scanner.status()[0].state, 'open');
  assert.equal(s.opened.at(-1).written[0], '?\n');
});

test('stop closes every port', () => {
  const s = setup();
  s.present.push(UNO, WIO);
  s.run(2500);
  s.scanner.stop();
  assert.ok(s.opened.every((p) => !p.isOpen));
  assert.equal(s.hub.deviceList().devices.length, 0);
});

test('line splitter: pieces, CRLF, several lines, and a stream with no line ends', () => {
  const lines = [];
  const sp = new LineSplitter((l) => lines.push(l));
  sp.push(Buffer.from('{"a"'));
  sp.push(Buffer.from(':1}\r\n{"b":2}\n{"c"'));
  sp.push(':3}\n');
  assert.deepEqual(lines, ['{"a":1}\r', '{"b":2}', '{"c":3}']); // the hub trims the \r
  sp.push('x'.repeat(10000));
  sp.push('\nok\n');
  assert.deepEqual(lines.slice(3), ['', 'ok']);
  assert.equal(sp.dropped, 1);
});

test('pseudo-terminal paths are recognised; USB serial paths are not', () => {
  for (const p of ['/dev/ttys004', '/dev/ttys012', '/dev/pts/3']) assert.equal(isPseudoTerminal(p), true, p);
  for (const p of ['/dev/cu.usbmodem1101', '/dev/tty.usbmodem1101', '/dev/cu.usbserial-10', '/dev/cu.wchusbserial10', '/dev/ttyACM0', '/dev/ttyUSB0']) assert.equal(isPseudoTerminal(p), false, p);
});
