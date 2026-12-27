#!/usr/bin/env node
// Static server for the stage page. Node built-ins only.
//
//   node serve.mjs [--port 4173]
//
// Serves this folder on 127.0.0.1 only, never caches, and sends a
// Content-Security-Policy that lets the page talk to itself and to the station
// bridge (http://127.0.0.1:8787, or the origin given in ?station=) and to
// nothing else.

import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const DEFAULT_BRIDGE = 'http://127.0.0.1:8787';

function portFromArgs() {
  const i = process.argv.indexOf('--port');
  const raw = i > -1 ? process.argv[i + 1] : process.env.STAGE_PORT;
  const n = Number(raw || 4173);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 4173;
}
const PORT = portFromArgs();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
};

function stationUrl(search) {
  try {
    const raw = new URLSearchParams(search).get('station');
    if (!raw) return new URL(DEFAULT_BRIDGE);
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : new URL(DEFAULT_BRIDGE);
  } catch {
    return new URL(DEFAULT_BRIDGE);
  }
}

const stationOrigin = (search) => stationUrl(search).origin;

// Is anything listening where the bridge should be? A bare connection test: nothing is
// sent and nothing is read. It lets the page skip a request that would only fail, so
// a missing bridge leaves the browser console clean.
function listening(u) {
  return new Promise((resolve) => {
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const socket = net.connect({ host, port });
    const done = (up) => { socket.destroy(); resolve(up); };
    socket.setTimeout(700, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function csp(search) {
  return [
    "default-src 'self'",
    `connect-src 'self' ${stationOrigin(search)}`,
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Fahsai-Stage': '1',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...BASE_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, obj, head) {
  const body = JSON.stringify(obj);
  send(res, 200, { 'Content-Type': MIME['.json'], 'Content-Length': Buffer.byteLength(body) }, head ? undefined : body);
}

// Hidden files, dependency folders and anything outside this folder are never served.
function resolveSafe(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return null;
  const file = path.join(ROOT, ...parts);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  return file;
}

async function listAssets() {
  try {
    const entries = await readdir(path.join(ROOT, 'assets'), { withFileTypes: true });
    return entries.filter((e) => e.isFile() && !e.name.startsWith('.') && e.name !== 'index.json').map((e) => e.name).sort();
  } catch {
    return [];
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const head = req.method === 'HEAD';
    if (req.method !== 'GET' && !head) {
      return send(res, 405, { Allow: 'GET, HEAD', 'Content-Type': MIME['.txt'] }, 'Method not allowed\n');
    }
    const url = new URL(req.url, `http://${HOST}:${PORT}`);

    // run-demo.sh uses this to recognise a stage server that is already running.
    if (url.pathname === '/__stage/ping') return sendJson(res, { stage: true, root: ROOT, pid: process.pid }, head);
    if (url.pathname === '/__stage/bridge-up') return sendJson(res, { up: await listening(stationUrl(url.search)) }, head);
    // What is in assets/ right now, so the page never has to guess (and never logs a 404).
    if (url.pathname === '/assets/index.json') return sendJson(res, { files: await listAssets() }, head);

    let file = resolveSafe(url.pathname);
    if (!file) return send(res, 404, { 'Content-Type': MIME['.txt'] }, 'Not found\n');
    let info = await stat(file).catch(() => null);
    if (info && info.isDirectory()) {
      if (!url.pathname.endsWith('/')) return send(res, 301, { Location: `${url.pathname}/${url.search}` }, '');
      file = path.join(file, 'index.html');
      info = await stat(file).catch(() => null);
    }
    if (!info || !info.isFile()) return send(res, 404, { 'Content-Type': MIME['.txt'] }, 'Not found\n');

    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': info.size };
    if (ext === '.html') headers['Content-Security-Policy'] = csp(url.search);
    res.writeHead(200, { ...BASE_HEADERS, ...headers });
    if (head) return res.end();
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch {
    if (!res.headersSent) send(res, 500, { 'Content-Type': MIME['.txt'] }, 'Server error\n');
    else res.destroy();
  }
});

server.on('error', (err) => {
  process.stderr.write(err.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. Is the stage already running? Try ./stop-demo.sh, or pass --port.\n`
    : `${err.message}\n`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Fah Sai stage: http://${HOST}:${PORT}/  (serving ${ROOT})\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
