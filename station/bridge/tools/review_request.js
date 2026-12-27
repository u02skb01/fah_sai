#!/usr/bin/env node
// Builds the file a verifier could point to when calling the escrow's flagReview(id, sensorURI).
// flagReview records a flag and never moves money. This tool only writes two local files:
// it makes no network connection and no chain call, and it never decides anything by itself.
//
//   node tools/review_request.js --minutes 10 --reason "text"
//        [--agreement <id>] [--data-dir <dir>] [--out <dir>] [--include-fixtures]
//
// It reads the bridge's own log for the last N minutes and writes, in <out>
// (default <data-dir>/review, that is station/data/review):
//   review-<UTC time>.json             the request (shape below)
//   review-<UTC time>.records.ndjson   the exact log lines it is based on
//
// There is no automatic trigger: `kind` is always "operator_request" and `trigger_rule` is null.
// A person runs this and gives the reason.
// If the window holds a simulated (fixture) record the tool refuses, unless --include-fixtures
// is given; the request then has "fixture": true and its reason starts with "SIMULATED".
// If the window holds no valid record the tool refuses.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readLog, logFilesBetween, summarise } from '../src/store.js';
import { DEFAULT_DATA_DIR } from '../src/cli.js';
import { isMain } from '../src/main.js';

export const SCHEMA = 'fahsai.review-request/1';
export const LIMITS = [
  'This request asks a person to look at the satellite record. It moves no money and proves nothing.',
  'A particle sensor cannot say who burned, and a quiet reading does not prove that nothing burned. Smoke drifts.',
  'The readings were taken at the site named above, which is not a farm plot.',
];
/** Measured channels and TVOC. The two estimates derived from TVOC are left out. */
export const SUMMARY_CHANNELS = ['pm25_ugm3', 'pm10_ugm3', 'temp_c', 'rh_pct', 'tvoc_ugm3'];
const MAX_MINUTES = 7 * 24 * 60;
const MAX_REASON = 500;

export class ReviewError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // usage | no_records | fixtures | mixed_sites | exists
  }
}

const sha256 = (buf) => `0x${crypto.createHash('sha256').update(buf).digest('hex')}`;
const pad = (n) => String(n).padStart(2, '0');
/** 20261226T150000Z: safe in a file name on every system. */
export function utcStamp(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/**
 * @returns {{request: object, requestFile: string, recordsFile: string, requestSha256: string, records: number, skippedLines: number}}
 * @throws {ReviewError}
 */
export function buildReviewRequest({ now = Date.now(), minutes, reason, agreement = null, dataDir = DEFAULT_DATA_DIR, outDir = null, includeFixtures = false }) {
  if (!(typeof minutes === 'number' && minutes > 0 && minutes <= MAX_MINUTES)) throw new ReviewError('usage', `--minutes must be a number between 0 and ${MAX_MINUTES}`);
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) throw new ReviewError('usage', '--reason is required: say in a sentence why a person should look');
  if (text.length > MAX_REASON) throw new ReviewError('usage', `--reason is longer than ${MAX_REASON} characters`);
  if (agreement !== null && !(Number.isSafeInteger(agreement) && agreement >= 0)) throw new ReviewError('usage', '--agreement must be an agreement number');

  const from = now - minutes * 60000;
  const items = []; // { ms, rec, line }
  let skippedLines = 0;
  for (const file of logFilesBetween(dataDir, from, now)) {
    if (!fs.existsSync(file)) continue;
    const log = readLog(file);
    skippedLines += log.skipped;
    log.records.forEach((rec, i) => {
      const ms = Date.parse(rec.host_ts);
      if (ms >= from && ms <= now) items.push({ ms, rec, line: log.lines[i] });
    });
  }
  items.sort((a, b) => a.ms - b.ms);
  if (!items.length) throw new ReviewError('no_records', `no valid record in the last ${minutes} minutes in ${dataDir}: nothing to base a request on`);

  const fixtures = items.filter((e) => e.rec.fixture).length;
  if (fixtures && !includeFixtures) {
    throw new ReviewError('fixtures', `the last ${minutes} minutes hold ${fixtures} simulated (fixture) record${fixtures === 1 ? '' : 's'} out of ${items.length}. A review request is for real readings. For a test only, add --include-fixtures: the request is then marked "fixture": true and SIMULATED.`);
  }
  const fixture = fixtures > 0;

  const sites = [...new Set(items.map((e) => JSON.stringify(e.rec.site)))];
  if (sites.length > 1) throw new ReviewError('mixed_sites', `the window holds records from ${sites.length} different sites; choose a window with one site`);

  const last = items[items.length - 1].rec;
  const recordsText = items.map((e) => e.line).join('\n') + '\n';
  const s = summarise({ items, rejections: [], now, from, minutes, fixture, channels: SUMMARY_CHANNELS });
  const stamp = utcStamp(now);
  const recordsName = `review-${stamp}.records.ndjson`;
  const request = {
    schema: SCHEMA,
    fixture,
    created_at: new Date(now).toISOString(),
    kind: 'operator_request',
    trigger_rule: null,
    reason: fixture ? `SIMULATED: ${text}` : text,
    agreement_hint: agreement,
    site: last.site,
    window: { from: new Date(from).toISOString(), to: new Date(now).toISOString(), minutes },
    source: { board: last.source.board, sensor: last.source.sensor, fw: last.source.fw, boots: [...new Set(items.map((e) => e.rec.source.boot))] },
    summary: {
      stats_over: s.stats_over,
      voc_stats_over: s.voc_stats_over,
      // lines the bridge rejected are not in its log, so they are not counted here
      counts: { valid: s.counts.valid, quality_ok: s.counts.quality_ok, quality_not_ok: s.counts.quality_not_ok },
      flags: s.flags,
      channels: s.channels,
      gaps: s.gaps,
    },
    records_file: recordsName,
    records_sha256: sha256(Buffer.from(recordsText)),
    limits: LIMITS,
  };

  const dir = outDir || path.join(dataDir, 'review');
  const requestFile = path.join(dir, `review-${stamp}.json`);
  const recordsFile = path.join(dir, recordsName);
  const requestText = JSON.stringify(request, null, 2) + '\n';
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(recordsFile, recordsText, { flag: 'wx' }); // never overwrite an earlier request
    fs.writeFileSync(requestFile, requestText, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw new ReviewError('exists', `a request with this time already exists in ${dir}; wait a second and run again`);
    throw err;
  }
  return { request, requestFile, recordsFile, requestSha256: sha256(Buffer.from(requestText)), records: items.length, skippedLines };
}

const USAGE = `Build a review request from the bridge's log (writes two local files; sends nothing).

  node tools/review_request.js --minutes 10 --reason "text"
       [--agreement <id>] [--data-dir <dir>] [--out <dir>] [--include-fixtures]
`;

export function parseArgs(argv) {
  const o = { minutes: null, reason: null, agreement: null, dataDir: DEFAULT_DATA_DIR, outDir: null, includeFixtures: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new ReviewError('usage', `${a} needs a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--include-fixtures') o.includeFixtures = true;
    else if (a === '--minutes') o.minutes = Number(value());
    else if (a === '--reason') o.reason = value();
    else if (a === '--agreement') {
      const v = value();
      if (!/^\d+$/.test(v)) throw new ReviewError('usage', '--agreement must be an agreement number');
      o.agreement = Number(v);
    } else if (a === '--data-dir') o.dataDir = path.resolve(value());
    else if (a === '--out') o.outDir = path.resolve(value());
    else throw new ReviewError('usage', `unknown option "${a}"`);
  }
  return o;
}

function main(argv) {
  try {
    const o = parseArgs(argv);
    if (o.help) { process.stdout.write(USAGE); return; }
    if (o.minutes === null) throw new ReviewError('usage', '--minutes is required');
    const r = buildReviewRequest(o);
    const lines = [
      r.request.fixture ? 'SIMULATED review request written ("fixture": true). It is a test file, not for any real use.' : 'Review request written.',
      'Nothing was sent anywhere. A request moves no money and proves nothing.',
      `  request:        ${r.requestFile}`,
      `  request sha256: ${r.requestSha256}`,
      `  records:        ${r.recordsFile} (${r.records} records)`,
      `  records sha256: ${r.request.records_sha256}`,
    ];
    if (r.skippedLines) lines.push(`  (${r.skippedLines} log lines were not valid records and were left out)`);
    process.stdout.write(lines.join('\n') + '\n');
  } catch (err) {
    if (!(err instanceof ReviewError)) throw err;
    process.stderr.write(`${err.message}\n${err.code === 'usage' ? `\n${USAGE}` : ''}`);
    process.exit(err.code === 'usage' ? 2 : 1);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
