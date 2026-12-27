// Command-line flags for the bridge.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BRIDGE_DIR = path.resolve(here, '..');
export const DEFAULT_DATA_DIR = path.resolve(BRIDGE_DIR, '..', 'data');
export const DEFAULT_HTTP_PORT = 8787;
export const DEFAULT_STATION_PORT = 8788;
export const DEFAULT_SITE = { id: 'venue-4seas', label: 'Hackathon venue, Nimman, Chiang Mai (indoors)', indoor: true };

export const USAGE = `Fah Sai station bridge

  node src/server.js [options]

  --port <path>        Open only this serial path (may be repeated). A pseudo-terminal works.
                       Without it, every /dev/cu.usbmodem* is tried.
  --station <host[:port]>  A station to read over Wi-Fi (default port ${DEFAULT_STATION_PORT}; may be repeated).
                       Live data. Not needed once a station was paired over USB: its address
                       is kept in <data-dir>/station-net.json and used on later starts.
  --no-serial          Do not open any USB serial port.
  --no-scan            Do not look for a paired station that stopped answering. By default,
                       after 20 s without it, the bridge tries its port on the local network:
                       outbound connections only, one round a minute, at most 1,024 addresses,
                       and only the paired device is accepted.
  --listen-beacons     Off by default. Opens one INBOUND socket (UDP 8789) for the paired
                       station's beacon, to follow it to a new address. Never pairs a new one.
  --tcp <host:port>    TEST transport: connect to host:port and speak the same line protocol
                       (may be repeated; one connection is one device). Everything that arrives
                       this way is marked fixture. Turns off serial auto-discovery.
  --http-port <n>      HTTP port on 127.0.0.1 (default ${DEFAULT_HTTP_PORT}; 0 picks a free one).
  --data-dir <dir>     Where telemetry-YYYYMMDD.ndjson is written (default station/data).
  --no-display         Do not send "D" lines to display devices.
  --config <file>      Site description file (default station/bridge/config.json).
  --help
`;

export function parseArgs(argv) {
  const opts = { ports: [], tcp: [], stations: [], noSerial: false, listenBeacons: false, scan: true, httpPort: DEFAULT_HTTP_PORT, dataDir: DEFAULT_DATA_DIR, noDisplay: false, config: null, help: false };
  const args = [];
  for (const a of argv) {
    const m = /^(--[a-z-]+)=(.*)$/.exec(a);
    if (m) args.push(m[1], m[2]); else args.push(a);
  }
  const value = (i, flag) => {
    if (i + 1 >= args.length || args[i + 1].startsWith('--')) throw new Error(`${flag} needs a value`);
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--no-display') opts.noDisplay = true;
    else if (a === '--no-serial') opts.noSerial = true;
    else if (a === '--listen-beacons') opts.listenBeacons = true;
    else if (a === '--scan') opts.scan = true; // the default; kept so an older command line still works
    else if (a === '--no-scan') opts.scan = false;
    else if (a === '--station') {
      const v = value(i++, a);
      const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(v);
      const port = m && m[2] ? Number(m[2]) : DEFAULT_STATION_PORT;
      if (!m || port < 1 || port > 65535) throw new Error(`--station wants host or host:port, got "${v}"`);
      opts.stations.push({ host: m[1], port });
    }
    else if (a === '--port') opts.ports.push(value(i++, a));
    else if (a === '--tcp') {
      const v = value(i++, a);
      const m = /^(.+):(\d{1,5})$/.exec(v);
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) throw new Error(`--tcp wants host:port, got "${v}"`);
      opts.tcp.push({ host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) });
    } else if (a === '--http-port') {
      const v = value(i++, a);
      if (!/^\d{1,5}$/.test(v) || Number(v) > 65535) throw new Error(`--http-port wants a port number, got "${v}"`);
      opts.httpPort = Number(v);
    } else if (a === '--data-dir') opts.dataDir = path.resolve(value(i++, a));
    else if (a === '--config') opts.config = path.resolve(value(i++, a));
    else throw new Error(`unknown option "${a}"`);
  }
  return opts;
}

/** Site description from config.json; missing or broken parts fall back to the default. */
export function loadSite(file = path.join(BRIDGE_DIR, 'config.json')) {
  let site = {};
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    site = cfg.site && typeof cfg.site === 'object' ? cfg.site : cfg;
  } catch { /* default below */ }
  return {
    id: typeof site.id === 'string' && site.id ? site.id : DEFAULT_SITE.id,
    label: typeof site.label === 'string' && site.label ? site.label : DEFAULT_SITE.label,
    indoor: typeof site.indoor === 'boolean' ? site.indoor : DEFAULT_SITE.indoor,
  };
}
