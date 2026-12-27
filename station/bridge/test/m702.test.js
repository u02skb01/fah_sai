// SYNTHETIC TEST VECTORS. Every frame below was built by hand from the frame table in
// src/m702.js. None of these bytes came from a sensor.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFrame, decodeHex, checksum, M702Stream, FRAME_LEN } from '../src/m702.js';
import { frameBytes, hex } from './helpers.js';

const bytesOf = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

// synthetic test vector: eCO2 412, eCH2O 8, TVOC 103, PM2.5 12, PM10 15, 27.4 C, 51.2 %
// 3C 02 | 01 9C | 00 08 | 00 67 | 00 0C | 00 0F | 1B 04 | 33 02 | sum 441 -> B9
const VALID = '3c02019c00080067000c000f1b043302b9';
// synthetic test vector: same, temperature -27.5 C (0x9B = sign flag + 27), sum 570 -> 3A
const NEGATIVE = '3c02019c00080067000c000f9b0533023a';

test('valid frame (synthetic test vector) decodes to the hand-computed fields', () => {
  const r = decodeHex(VALID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.fields, { eco2: 412, ech2o: 8, tvoc: 103, pm25: 12, pm10: 15, tc: 27.4, rh: 51.2 });
  assert.equal(r.raw, VALID);
  assert.equal(checksum(bytesOf(VALID)), 0xb9);
});

test('the helper builds the same bytes as the hand-written vector', () => {
  assert.equal(hex(frameBytes()), VALID);
  assert.equal(hex(frameBytes({ tc: -27.5 })), NEGATIVE);
});

test('upper-case hex is accepted and normalised', () => {
  const r = decodeHex(VALID.toUpperCase());
  assert.equal(r.ok, true);
  assert.equal(r.raw, VALID);
});

test('bad checksum (synthetic test vector) is rejected', () => {
  const r = decodeHex(VALID.slice(0, 32) + 'ba');
  assert.deepEqual({ ok: r.ok, error: r.error, computed: r.computed, received: r.received }, { ok: false, error: 'checksum', computed: 0xb9, received: 0xba });
});

test('checksum off by exactly 0x80 (synthetic test vector) is invalid and reported separately', () => {
  const r = decodeHex(VALID.slice(0, 32) + '39'); // 0xB9 ^ 0x80
  assert.equal(r.ok, false);
  assert.equal(r.error, 'cksum_off80');
  // and the other direction wraps to the same byte
  const b = frameBytes({ cksumDelta: -0x80 });
  assert.equal(decodeFrame(b).error, 'cksum_off80');
});

test('negative temperature (synthetic test vector): bit 7 of the integer byte is the sign', () => {
  const r = decodeHex(NEGATIVE);
  assert.equal(r.ok, true);
  assert.equal(r.fields.tc, -27.5);
  assert.equal(decodeFrame(frameBytes({ tc: -0.3 })).fields.tc, -0.3);
  assert.equal(decodeFrame(frameBytes({ tc: 27 })).fields.tc, 27);
  // 0x80 with fraction 0 is "minus zero": reported as plain 0, never 128
  const z = frameBytes({ tc: 0 });
  z[12] = 0x80; z[16] = (z[16] + 0x80) & 0xff;
  const zr = decodeFrame(z);
  assert.equal(zr.ok, true);
  assert.ok(Object.is(zr.fields.tc, 0));
});

test('wrong length, wrong header, not hex', () => {
  assert.equal(decodeFrame(bytesOf(VALID).slice(0, 16)).error, 'length');
  assert.equal(decodeHex(VALID.slice(0, 32)).error, 'hex');
  assert.equal(decodeHex('zz' + VALID.slice(2)).error, 'hex');
  assert.equal(decodeHex(undefined).error, 'hex');
  const b = bytesOf(VALID); b[1] = 0x03;
  assert.equal(decodeFrame(b).error, 'header');
});

test('16-bit fields are big-endian up to 65535', () => {
  const r = decodeFrame(frameBytes({ eco2: 5000, ech2o: 1000, tvoc: 2000, pm25: 999, pm10: 65535 }));
  assert.deepEqual([r.fields.eco2, r.fields.ech2o, r.fields.tvoc, r.fields.pm25, r.fields.pm10], [5000, 1000, 2000, 999, 65535]);
});

test('stream: garbage, then resync on the header', () => {
  const s = new M702Stream();
  const garbage = [0x00, 0xff, 0x3c, 0x11, 0x02, 0x7e];
  const out = s.push(Uint8Array.from([...garbage, ...bytesOf(VALID), ...bytesOf(NEGATIVE)]));
  assert.deepEqual(out.map((e) => e.type), ['frame', 'frame']);
  assert.equal(out[0].raw, VALID);
  assert.equal(out[1].fields.tc, -27.5);
  assert.equal(s.counters.discarded, garbage.length);
  assert.equal(s.counters.valid, 2);
});

test('stream: a frame split across chunks, down to one byte at a time', () => {
  const s = new M702Stream();
  const b = bytesOf(VALID);
  assert.deepEqual(s.push(b.slice(0, 1)), []); // half a header
  assert.deepEqual(s.push(b.slice(1, 6)), []);
  const out = s.push(b.slice(6));
  assert.equal(out.length, 1);
  assert.equal(out[0].raw, VALID);

  const s2 = new M702Stream();
  let frames = 0;
  for (const byte of [...b, ...b, ...b]) frames += s2.push(Uint8Array.of(byte)).filter((e) => e.type === 'frame').length;
  assert.equal(frames, 3);
  assert.equal(s2.counters.discarded, 0);
});

test('stream: a corrupt frame is reported once and the next good frame still decodes', () => {
  const s = new M702Stream();
  const bad = frameBytes({ pm25: 40, cksumDelta: 1 });
  const out = s.push(Uint8Array.from([...bad, ...bytesOf(VALID)]));
  assert.deepEqual(out.map((e) => e.type), ['error', 'frame']);
  assert.equal(out[0].code, 'checksum');
  assert.equal(out[0].raw, hex(bad));
  assert.equal(out[1].raw, VALID);
  assert.deepEqual([s.counters.checksum, s.counters.valid], [1, 1]);
});

test('stream: joining mid-frame when the payload contains 3C 02 (humidity 60.2 %)', () => {
  const s = new M702Stream();
  const f = frameBytes({ rh: 60.2 });
  assert.deepEqual([f[14], f[15]], [0x3c, 0x02]);
  // start listening 12 bytes into a frame: the first "header" seen is the humidity bytes
  const out = s.push(Uint8Array.from([...f.slice(12), ...f, ...f]));
  const frames = out.filter((e) => e.type === 'frame');
  assert.equal(frames.length, 2);
  assert.equal(frames[0].fields.rh, 60.2);
  assert.equal(out.filter((e) => e.type === 'error').length, 1); // the false start, reported and skipped
});

test('stream: no frame is ever produced from bytes that do not pass the checksum', () => {
  const s = new M702Stream();
  // synthetic noise from a fixed generator
  let x = 12345;
  const noise = new Uint8Array(5000);
  for (let i = 0; i < noise.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; noise[i] = x & 0xff; }
  for (const e of s.push(noise)) {
    if (e.type !== 'frame') continue;
    const b = bytesOf(e.raw);
    assert.equal(b.length, FRAME_LEN);
    assert.equal(checksum(b), b[16]);
  }
});

test('a fraction byte above 9 (synthetic test vector) is read as 9 and flagged, as the firmware does', () => {
  const b = frameBytes({ tc: 27.4, rh: 51.2 });
  assert.equal(decodeFrame(b).frac_gt9, false);
  b[13] = 10;
  b[16] = checksum(b);
  const t = decodeFrame(b);
  assert.deepEqual([t.ok, t.fields.tc, t.fields.rh, t.frac_gt9], [true, 27.9, 51.2, true]);
  b[13] = 4;
  b[15] = 255;
  b[16] = checksum(b);
  const h = decodeFrame(b);
  assert.deepEqual([h.ok, h.fields.tc, h.fields.rh, h.frac_gt9], [true, 27.4, 51.9, true]);
  // negative temperature with a large fraction byte
  b[12] = 0x80 | 3;
  b[13] = 77;
  b[16] = checksum(b);
  assert.equal(decodeFrame(b).fields.tc, -3.9);
  const s = new M702Stream();
  assert.equal(s.push(b)[0].frac_gt9, true);
  assert.equal(s.counters.frac_gt9, 1);
});
