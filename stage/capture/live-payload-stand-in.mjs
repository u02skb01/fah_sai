#!/usr/bin/env node
// LIVE-PAYLOAD STAND-IN. Not a sensor, not a bridge, not a demo source.
//
// The `live` state cannot be produced without the hardware. This serves ONE
// captured real response of the bridge (a genuine reading taken on 26 Dec 2026)
// again and again with a fresh `age_ms` and `host_ts`, only so that the page's
// `live` rendering path can be checked by checks.mjs. Nothing recorded from it
// is ever used as a screenshot or video for showing to anyone.
//
//   node live-payload-stand-in.mjs [--http-port 8803] [--payload <file>] [--variant live|stale|stale-young|not-ok]
//   stale-young: what the real bridge answers right after a restart or an unplug: state "stale" with an age under 6 s.
import http from 'node:http';
import fs from 'node:fs';

const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const port = Number(arg('--http-port', '8803'));
const file = arg('--payload', '/tmp/fahsai-scratch/latest-real.json');
const variant = arg('--variant', 'live');
const captured = JSON.parse(fs.readFileSync(file, 'utf8'));
const started = Date.now();

function latest() {
  const now = Date.now();
  const age = variant === 'stale' ? 60000 : 400 + (now % 1500);
  const stale = variant === 'stale' || variant === 'stale-young';
  const record = { ...captured.record, host_ts: new Date(now - age).toISOString() };
  if (variant === 'not-ok') record.quality = { ok: false, flags: ['stuck'] };
  return { ...captured, state: stale ? 'stale' : 'live', age_ms: age, record };
}
function body(url) {
  const l = latest();
  if (url.pathname === '/api/telemetry/latest') return l;
  if (url.pathname === '/api/telemetry/history') {
    // one real record only: no history is made up
    return { mode: 'live', fixture: false, minutes: Number(url.searchParams.get('minutes') || 60), step_s: Number(url.searchParams.get('step_s') || 10),
      from: l.record.host_ts, to: new Date().toISOString(), count: 1, records: [l.record] };
  }
  if (url.pathname === '/api/health') {
    return { ok: true, mode: 'live', fixture: false, state: l.state, serial: 'connected', port: 'live-payload-stand-in', transport: 'serial',
      source: { board: l.record.source.board, fw: l.record.source.fw, boot: l.record.source.boot, sim: false, fixture: false },
      last_frame_age_ms: l.age_ms, displays: 0, devices: 1, site: l.record.site,
      started_at: new Date(started).toISOString(), uptime_s: Math.round((Date.now() - started) / 1000), problems: [], counters: {},
      stand_in: 'live-payload-stand-in: one captured real response served again; test use only' };
  }
  return null;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.writeHead(204); return res.end();
  }
  const out = req.method === 'GET' ? body(new URL(req.url, 'http://127.0.0.1')) : null;
  res.writeHead(out ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(out || { error: 'not found (live-payload-stand-in)' }));
});
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`live-payload-stand-in (NOT a sensor; test use only) http://127.0.0.1:${port} variant=${variant}\n`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.closeAllConnections?.(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 300).unref(); });
