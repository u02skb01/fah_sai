#!/usr/bin/env node
// Development tool: serve the bridge API from a recorded log, with no device.
//
//   node tools/replay.js <telemetry-YYYYMMDD.ndjson> [--http-port 8787] [--speed 1] [--loop]
//
// Replay output cannot look live:
//   - every record served has "fixture": true and source.kind "dev_fixture";
//   - its site label starts with "REPLAY of a recording from <time of the first record>, not live";
//   - /api/health says mode "replay";
//   - host_ts is the time the record is served again, not the time it was measured
//     (the recording's own time span is in /api/health under `replay`).
// It opens no serial port and sends nothing to any display.

import { EventEmitter } from 'node:events';
import path from 'node:path';
import { isMain } from '../src/main.js';
import { Store, readLog } from '../src/store.js';
import { createApi, listen } from '../src/api.js';
import { validateRecord } from '../src/schema.js';
import { DEFAULT_HTTP_PORT } from '../src/cli.js';

export const MAX_GAP_MS = 10000; // longer pauses in the recording are shortened to this
const LOOP_PAUSE_MS = 2000;

/**
 * The only way a recorded record leaves this tool. `recordedFrom` is the time of the first
 * record in the recording, so that the label is the same for every record of one replay.
 */
export function asReplay(record, hostMs, recordedFrom = record.host_ts) {
  const label = record.site.label.startsWith('REPLAY of a recording')
    ? record.site.label
    : `REPLAY of a recording from ${recordedFrom}, not live: ${record.site.label}`;
  return {
    ...record,
    fixture: true,
    source: { ...record.source, kind: 'dev_fixture' },
    site: { ...record.site, label },
    host_ts: new Date(hostMs).toISOString(),
  };
}

export class Replay extends EventEmitter {
  constructor({ records, file = null, skipped = 0, speed = 1, loop = false, clock = { now: () => Date.now() } }) {
    super();
    this.setMaxListeners(0);
    this.records = records;
    this.recordedFrom = records.length ? records[0].host_ts : null;
    this.recordedTo = records.length ? records[records.length - 1].host_ts : null;
    this.file = file;
    this.speed = speed > 0 ? speed : 1;
    this.loop = loop;
    this.clock = clock;
    this.store = new Store({ clock, dataDir: null }); // replay never writes a log
    this.position = 0;
    this.finished = records.length === 0;
    this.startedMs = clock.now();
    this.counters = { records_in_file: records.length, skipped_invalid: skipped, records_served: 0, loops: 0 };
    this.lastState = null;
    this.timer = null;
    this.statusTimer = null;
  }

  /** Serve the next record now. Returns the delay in ms before the one after it, or null at the end. */
  step() {
    if (this.finished) return null;
    const now = this.clock.now();
    const out = asReplay(this.records[this.position], now, this.recordedFrom);
    if (validateRecord(out).length === 0) {
      this.store.add(out, now);
      this.counters.records_served += 1;
      this.emit('reading', out);
    } else {
      this.counters.skipped_invalid += 1;
    }
    const i = this.position;
    this.position += 1;
    this._status();
    if (this.position >= this.records.length) {
      if (!this.loop) { this.finished = true; return null; }
      this.position = 0;
      this.counters.loops += 1;
      return LOOP_PAUSE_MS;
    }
    const delta = Date.parse(this.records[i + 1].host_ts) - Date.parse(this.records[i].host_ts);
    return Math.min(MAX_GAP_MS, Math.max(0, delta)) / this.speed;
  }

  start() {
    const next = () => {
      const delay = this.step();
      if (delay !== null) this.timer = setTimeout(next, delay);
    };
    next();
    this.statusTimer = setInterval(() => this._status(), 500);
  }

  stop() {
    clearTimeout(this.timer);
    clearInterval(this.statusTimer);
  }

  _status() {
    const state = this.store.latest(true).state;
    if (state !== this.lastState) {
      this.lastState = state;
      this.emit('status', this.health());
    }
  }

  health() {
    const l = this.store.latest(true);
    return {
      ok: true,
      mode: 'replay',
      fixture: true,
      state: l.state,
      serial: 'none', // no device: this is a recording
      port: null,
      transport: null,
      source: null,
      last_frame_age_ms: l.age_ms,
      displays: 0,
      devices: 0,
      // the recording's own site, with the replay label, so health has the same keys as the bridge
      site: l.record ? l.record.site : (this.records.length ? asReplay(this.records[0], this.clock.now(), this.recordedFrom).site : null),
      replay: { file: this.file, records: this.records.length, recorded_from: this.recordedFrom, recorded_to: this.recordedTo, position: this.position, loop: this.loop, speed: this.speed, finished: this.finished },
      started_at: new Date(this.startedMs).toISOString(),
      uptime_s: Math.round((this.clock.now() - this.startedMs) / 1000),
      problems: [],
      counters: this.counters,
    };
  }

  latest() { return { ...this.store.latest(true), fixture: true, mode: 'replay' }; }
  history(q) { return { mode: 'replay', ...this.store.history(q, true) }; }
  summary(q) { return { mode: 'replay', ...this.store.summary(q, true) }; }
  deviceList() { return { mode: 'replay', devices: [], ports: [] }; }
}

const USAGE = `Replay a recorded telemetry log through the bridge API (development only).

  node tools/replay.js <log.ndjson> [--http-port ${DEFAULT_HTTP_PORT}] [--speed 1] [--loop]

Every record is served with "fixture": true; /api/health says mode "replay".
`;

/**
 * Load a log and serve it. Used by the command line below and by tools/mock.js.
 * Throws when the file cannot be read, holds no valid record, or the port is taken.
 */
export async function runReplay({ file, httpPort = DEFAULT_HTTP_PORT, speed = 1, loop = false }) {
  const parsed = readLog(file);
  if (!parsed.records.length) throw new Error(`${file}: no valid telemetry records (${parsed.skipped} lines skipped)`);
  // file name only: the API is readable by any page
  const replay = new Replay({ records: parsed.records, file: path.basename(file), skipped: parsed.skipped, speed, loop });
  const server = createApi(replay);
  const port = await listen(server, httpPort);
  replay.start();
  const stop = () => {
    replay.stop();
    server.closeStreams();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  return { replay, server, port, stop, records: parsed.records.length };
}

/** Shared by replay.js and mock.js: --http-port <n>, --speed <n>. Returns null on a usage error. */
export function parseReplayArgs(argv, { loop = false, needFile = true } = {}) {
  const o = { file: null, httpPort: DEFAULT_HTTP_PORT, speed: 1, loop, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--loop') o.loop = true;
    else if (a === '--no-loop') o.loop = false;
    else if (a === '--http-port') o.httpPort = Number(argv[++i]);
    else if (a === '--speed') o.speed = Number(argv[++i]);
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a.startsWith('--')) return null;
    else o.file = a;
  }
  if (o.help) return o;
  if ((needFile && !o.file) || !Number.isInteger(o.httpPort) || o.httpPort < 0 || o.httpPort > 65535 || !(o.speed > 0)) return null;
  return o;
}

async function main(argv) {
  const o = parseReplayArgs(argv);
  if (!o) { process.stderr.write(USAGE); process.exit(2); }
  if (o.help) { process.stdout.write(USAGE); return; }
  let run;
  try {
    run = await runReplay(o);
  } catch (err) {
    process.stderr.write(err.code === 'EADDRINUSE' ? `port ${o.httpPort} is already in use (another bridge, replay or mock?)\n` : `${err.message}\n`);
    process.exit(1);
  }
  process.stdout.write(`REPLAY (not live) of ${run.records} records from ${o.file}\n`);
  process.stdout.write(`http://127.0.0.1:${run.port}  mode "replay", every record "fixture": true${o.loop ? ', looping' : ''}\n`);
  process.on('SIGINT', run.stop);
  process.on('SIGTERM', run.stop);
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2));
}
