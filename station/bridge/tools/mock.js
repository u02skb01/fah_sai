#!/usr/bin/env node
// A stand-in for the bridge, for building a dashboard with no hardware. Plain Node, with
// nothing specific to one operating system; it needs no installed package (not even `npm ci`).
//
//   npm run mock                      (or: node tools/mock.js)
//   node tools/mock.js --http-port 8790 --speed 4 --no-loop
//
// It serves the same API as the bridge on http://127.0.0.1:8787 from the bundled artificial log
// samples/sample-telemetry.ndjson, looping. It is the replay tool: /api/health says
// mode "replay", every record has "fixture": true and source.kind "dev_fixture", and the site
// label says "SIMULATED, not a measurement". No serial port is opened; the serial library is
// not loaded.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReplay, parseReplayArgs } from './replay.js';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'sample-telemetry.ndjson');
const USAGE = 'usage: node tools/mock.js [--http-port 8787] [--speed 1] [--no-loop]\n';

const o = parseReplayArgs(process.argv.slice(2), { loop: true, needFile: false });
if (!o || o.file) {
  process.stderr.write(USAGE);
  process.exit(2);
}
if (o.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

try {
  const run = await runReplay({ file: SAMPLE, httpPort: o.httpPort, speed: o.speed, loop: o.loop });
  process.stdout.write(`MOCK air station: ${run.records} SIMULATED records, not measurements${o.loop ? ', looping' : ''}\n`);
  process.stdout.write(`http://127.0.0.1:${run.port}  mode "replay", every record "fixture": true\n`);
  process.stdout.write('Try /api/telemetry/latest, /api/health, /api/telemetry/history?minutes=10&step_s=10. Ctrl-C stops it.\n');
  process.on('SIGINT', run.stop);
  process.on('SIGTERM', run.stop);
} catch (err) {
  const listenError = ['EADDRINUSE', 'EACCES'].includes(err.code);
  process.stderr.write(listenError
    ? `cannot use port ${o.httpPort} (${err.code}): another bridge or mock may be running, or the system reserves the port.\nTry another one: node tools/mock.js --http-port 8790\n`
    : `${err.message}\n`);
  process.exit(1);
}
