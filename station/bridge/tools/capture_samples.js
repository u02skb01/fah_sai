#!/usr/bin/env node
// Regenerates samples/api/: responses captured from the real server process, run in simulated
// mode. Nothing in those files is written by hand, and nothing in them is a measurement.
//
//   node tools/capture_samples.js        (takes about 35 s: readings arrive every 2 s, and
//                                         "stale" needs 6 s of silence)
//
// How: this script plays two devices over the test transport (--tcp), a sensor node and a
// display, both announcing `sim: true`, with artificial ramp values. The server therefore
// marks everything fixture: mode "simulated", "fixture": true, source.kind "dev_fixture".
// The site label is set to say SIMULATED through a temporary --config file.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodeFrame, toHex } from '../src/m702.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.join(here, '..');
const OUT = path.join(BRIDGE, 'samples', 'api');
const SITE = { id: 'simulated', label: 'SIMULATED, not a measurement (captured sample)', indoor: true };
const SENSOR_BOOT = '51a70001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, what, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

/** One simulated device: a socket the bridge connects to. */
async function device() {
  const dev = { lines: [], sock: null };
  const server = net.createServer((sock) => {
    dev.sock = sock;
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
  dev.send = (obj) => dev.sock.write(JSON.stringify(obj) + '\n');
  dev.close = () => { if (dev.sock) dev.sock.destroy(); server.close(); };
  return dev;
}

/** Artificial values: straight ramps, one humid reading. */
function reading(seq) {
  const f = { eco2: 500 + seq * 10, ech2o: 10 + seq, tvoc: 100 + seq * 10, pm25: 10 + seq * 2, pm10: 15 + seq * 2, tc: 25 + seq / 10, rh: seq === 6 ? 90 : 50 + seq };
  f.tc = Math.round(f.tc * 10) / 10;
  const up = 112000 + seq * 2000; // the first few are still inside the 2-minute warm-up
  return { t: 'r', v: 1, boot: SENSOR_BOOT, seq, up_ms: up, raw: toHex(encodeFrame(f)), pm25: f.pm25, pm10: f.pm10, tc: f.tc, rh: f.rh, tvoc: f.tvoc, eco2: f.eco2, ech2o: f.ech2o, warm: up < 120000 };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fahsai-capture-'));
  const config = path.join(tmp, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ site: SITE }));
  const sensor = await device();
  const display = await device();
  const args = [path.join(BRIDGE, 'src', 'server.js'), '--tcp', `127.0.0.1:${sensor.port}`, '--tcp', `127.0.0.1:${display.port}`, '--http-port', '0', '--data-dir', path.join(tmp, 'data'), '--config', config];
  const child = spawn(process.execPath, args, { cwd: BRIDGE });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => process.stderr.write(d));
  let streamReq = null;
  try {
    const port = await until(() => { const m = /bridge on http:\/\/127\.0\.0\.1:(\d+)/.exec(out); return m && Number(m[1]); }, 'the server to start');
    const base = `http://127.0.0.1:${port}`;
    const get = async (p) => (await fetch(base + p)).json();
    const files = {};
    const save = (name, body) => { files[name] = typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n'; };

    save('latest-no_data.json', await get('/api/telemetry/latest'));

    await until(() => sensor.lines.includes('?') && display.lines.includes('?'), 'the "?" probes');
    sensor.send({ t: 'hello', v: 1, fw: 'capture-sim 1', board: 'uno_r4', role: 'sensor', display: false, sensor: 'M702-UART', boot: SENSOR_BOOT, warmup_s: 120, sim: true });
    display.send({ t: 'hello', v: 1, fw: 'capture-sim 1', board: 'wio_terminal', role: 'display', display: true, sensor: 'M702-UART', boot: '51a70002', warmup_s: 120, sim: true });
    await until(async () => (await get('/api/devices')).devices.filter((d) => d.state === 'ready').length === 2, 'both devices ready');

    // the event stream, as raw text
    let streamText = '';
    streamReq = http.get(`${base}/api/telemetry/stream`, (res) => { res.setEncoding('utf8'); res.on('data', (d) => { streamText += d; }); });
    streamReq.on('error', () => {});
    await until(() => streamText.includes('event: status'), 'the stream to open');

    for (let seq = 0; seq < 10; seq++) {
      sensor.send(reading(seq));
      if (seq === 1) {
        // a line that disagrees with its own raw frame: rejected, counted, reported as a problem
        sensor.send({ ...reading(1), seq: 100, up_ms: 115000, pm25: 7 });
      }
      if (seq === 2) {
        // a frame the device itself threw away for a bad checksum
        const bad = encodeFrame({ eco2: 500, ech2o: 10, tvoc: 100, pm25: 10, pm10: 15, tc: 25, rh: 50 });
        bad[16] = (bad[16] + 1) & 0xff;
        sensor.send({ t: 'e', v: 1, boot: SENSOR_BOOT, up_ms: 117000, code: 'checksum', raw: toHex(bad) });
      }
      await sleep(seq === 9 ? 700 : 2000);
    }

    save('latest-live.json', await get('/api/telemetry/latest'));
    save('health.json', await get('/api/health'));
    save('history.json', await get('/api/telemetry/history?minutes=5&step_s=10'));
    save('summary.json', await get('/api/telemetry/summary?minutes=5'));
    save('devices.json', await get('/api/devices'));

    // the first six events of the stream, exactly as sent
    const blocks = streamText.split('\n\n').filter((b) => b.trim());
    save('stream.txt', blocks.slice(0, 7).join('\n\n') + '\n\n');

    save('latest-stale.json', await until(async () => { const l = await get('/api/telemetry/latest'); return l.state === 'stale' && l; }, 'the reading to go stale'));

    save('capture-info.json', {
      note: 'Everything in this folder is SIMULATED (fixture: true). These are real responses of the bridge code, captured by tools/capture_samples.js from a server run on the test transport.',
      captured_at: new Date().toISOString(),
      node: process.version,
      server_command: 'node src/server.js --tcp <sensor socket> --tcp <display socket> --http-port 0 --data-dir <tmp> --config <tmp config with a SIMULATED site>',
      requests: {
        'latest-no_data.json': 'GET /api/telemetry/latest (before any reading)',
        'latest-live.json': 'GET /api/telemetry/latest',
        'latest-stale.json': 'GET /api/telemetry/latest (more than 6 s after the last reading)',
        'health.json': 'GET /api/health',
        'history.json': 'GET /api/telemetry/history?minutes=5&step_s=10',
        'summary.json': 'GET /api/telemetry/summary?minutes=5',
        'devices.json': 'GET /api/devices',
        'stream.txt': 'GET /api/telemetry/stream (first events, raw)',
      },
    });

    // every file must be fixture-marked before anything is written
    for (const [name, text] of Object.entries(files)) {
      if (name === 'capture-info.json') continue;
      if (!/"fixture": ?true/.test(text) || /"fixture": ?false/.test(text) || /"mode": ?"live"/.test(text)) throw new Error(`${name} is not fixture-marked; nothing written`);
    }
    fs.mkdirSync(OUT, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), text);
    process.stdout.write(`wrote ${Object.keys(files).length} files to ${OUT} (all simulated, fixture: true)\n`);
  } finally {
    if (streamReq) streamReq.destroy();
    child.kill();
    sensor.close();
    display.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
