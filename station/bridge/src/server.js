#!/usr/bin/env node
// Fah Sai station bridge: serial devices in, local HTTP API out, display lines back.

import { parseArgs, loadSite, USAGE } from './cli.js';
import { Store } from './store.js';
import { Hub } from './hub.js';
import { SerialScanner, TcpLink } from './transports.js';
import { StationManager } from './station.js';
import { createApi, listen } from './api.js';

const TICK_MS = 250;

function stamp() {
  return new Date().toTimeString().slice(0, 8);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const log = (msg) => process.stdout.write(`[${stamp()}] ${msg}\n`);
  const clock = { now: () => Date.now() };
  const site = opts.config ? loadSite(opts.config) : loadSite();
  const store = new Store({ clock, dataDir: opts.dataDir });
  store.restore();

  // Serial auto-discovery runs unless a transport was named explicitly.
  const useSerial = !opts.noSerial && (opts.ports.length > 0 || opts.tcp.length === 0);
  const hub = new Hub({ clock, store, site, noDisplay: opts.noDisplay, log });

  const transports = [];
  if (useSerial) transports.push(new SerialScanner({ hub, forced: opts.ports, clock }));
  for (const t of opts.tcp) transports.push(new TcpLink({ hub, host: t.host, port: t.port }));
  // Stations over Wi-Fi: named with --station, or paired over USB and remembered in the data
  // folder. A test run (--tcp) neither reads nor writes that pairing and never searches the
  // network, so it can never reach, or take the place of, the real station by accident.
  const stations = new StationManager({ hub, dataDir: opts.tcp.length ? null : opts.dataDir, named: opts.stations, clock, log, listenBeacons: opts.listenBeacons, scan: opts.scan });
  transports.push(stations);
  hub.viewFixture = !useSerial && !stations.hasStations(); // only test transports: "simulated" from the start
  hub.portStatus = () => transports.flatMap((t) => t.status());

  const server = createApi(hub);
  let httpPort;
  try {
    httpPort = await listen(server, opts.httpPort);
  } catch (err) {
    process.stderr.write(err.code === 'EADDRINUSE'
      ? `Port ${opts.httpPort} is already in use. Is another bridge or replay running? Stop it, or pass --http-port.\n`
      : `Cannot listen on 127.0.0.1:${opts.httpPort}: ${err.message}\n`);
    process.exit(1);
  }

  log(`Fah Sai station bridge on http://127.0.0.1:${httpPort}`);
  log(`site: ${site.label} [${site.id}]`);
  log(`log: ${opts.dataDir}/telemetry-YYYYMMDD.ndjson${store.counters.restored ? ` (${store.counters.restored} records of the last 6 h loaded back as history)` : ''}`);
  if (opts.tcp.length) log(`TEST transport in use (${opts.tcp.map((t) => `${t.host}:${t.port}`).join(', ')}): everything from it is marked fixture`);
  if (useSerial) log(opts.ports.length ? `serial: ${opts.ports.join(', ')}` : 'serial: looking for /dev/cu.usbmodem* every 2 s');
  if (opts.stations.length) log(`stations over Wi-Fi: ${opts.stations.map((t) => `${t.host}:${t.port}`).join(', ')}`);
  if (opts.noDisplay) log('display forwarding is off');

  for (const t of transports) t.start();
  const timer = setInterval(() => hub.tick(), TICK_MS);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log('stopping');
    clearInterval(timer);
    for (const t of transports) t.stop();
    server.closeStreams();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
