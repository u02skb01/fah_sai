// HTTP API on 127.0.0.1. Read-only (GET and OPTIONS). CORS is open for reading from any origin.
// A provider (the hub, or the replay tool) supplies: health(), latest(), history(q), summary(q),
// deviceList(), and the events `reading`, `status`, `problem`.

import http from 'node:http';

export const ROUTES = [
  'GET /api/health',
  'GET /api/telemetry/latest',
  'GET /api/telemetry/history?minutes=60&step_s=10',
  'GET /api/telemetry/summary?minutes=60',
  'GET /api/telemetry/stream (server-sent events: reading, status, problem)',
  'GET /api/devices',
];

// CORS: these routes are read-only and carry air readings, so any page may read them: one opened
// from a file (Origin "null"), a local dev server on any port, or an https site such as GitHub
// Pages. The answer names the request's own Origin ("*" when there is none). No credentials
// header is ever sent. The server still listens on 127.0.0.1 only.
function cors(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true'); // an https page calling 127.0.0.1
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

export function createApi(provider) {
  const streams = new Set();

  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return json(res, 400, { error: 'bad url' }); }
    cors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'GET') return json(res, 405, { error: 'read-only API: GET only' });
    const q = Object.fromEntries(url.searchParams);
    try {
      switch (url.pathname.replace(/\/+$/, '') || '/') {
        case '/':
        case '/api':
          return json(res, 200, { service: 'fahsai-station-bridge', mode: provider.health().mode, routes: ROUTES });
        case '/api/health': return json(res, 200, provider.health());
        case '/api/telemetry/latest': return json(res, 200, provider.latest());
        case '/api/telemetry/history': return json(res, 200, provider.history(q));
        case '/api/telemetry/summary': return json(res, 200, provider.summary(q));
        case '/api/devices': return json(res, 200, provider.deviceList());
        case '/api/telemetry/stream': return stream(req, res);
        default: return json(res, 404, { error: 'not found', routes: ROUTES });
      }
    } catch (err) {
      return json(res, 500, { error: err.message });
    }
  });

  function stream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.write('retry: 2000\n\n');
    // The current status only. The last reading is NOT re-sent here: a `reading` event always
    // means a record that has just arrived. Ask /api/telemetry/latest for the newest one.
    send('status', provider.health());
    const onReading = (r) => send('reading', r);
    const onStatus = (s) => send('status', s);
    const onProblem = (p) => send('problem', p);
    provider.on('reading', onReading);
    provider.on('status', onStatus);
    provider.on('problem', onProblem);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    const done = () => {
      clearInterval(ping);
      provider.off('reading', onReading);
      provider.off('status', onStatus);
      provider.off('problem', onProblem);
      streams.delete(res);
    };
    streams.add(res);
    req.on('close', done);
    res.on('error', done);
  }

  server.closeStreams = () => { for (const res of streams) res.end(); };
  return server;
}

/** Listen on 127.0.0.1 only. Resolves with the port actually bound. */
export function listen(server, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}
