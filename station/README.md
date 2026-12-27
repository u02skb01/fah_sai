# Fah Sai air station

A YYS M702-UART sensor on a microcontroller, and a laptop service ("bridge") that turns its serial output into a local read-only API. The sensor sits in the hackathon venue, indoors. It is not at any farm plot and is not part of the 2025 satellite evidence.

- `firmware/`: the board sketches (probe and station). See `firmware/STATUS.md`.
- `bridge/`: the laptop service, this document.
- `data/`: the telemetry log, written by the bridge, not in git.

## Bridge: run it

```
source ~/.nvm/nvm.sh && nvm use 20
cd station/bridge
npm ci
node src/server.js
```

It prints its address (`http://127.0.0.1:8787`), looks for `/dev/cu.usbmodem*` every 2 s, and needs no restart when a board is unplugged, replugged or reset. Stop it with Ctrl-C.

| Flag | Meaning |
|---|---|
| `--port <path>` | Open only this serial path (repeatable). Without it every `/dev/cu.usbmodem*` is tried. A pseudo-terminal works, for tests, and its data is marked fixture. |
| `--station <host[:port]>` | A station to read over Wi-Fi (repeatable; default port 8788). Live data. Not needed once a station was paired over USB. See Wireless. |
| `--no-serial` | Open no USB serial port. |
| `--no-scan` | Do not look for a paired station that stopped answering (the search is on by default). See Wireless. |
| `--listen-beacons` | Off by default. One inbound UDP socket for the paired station's beacon. See Wireless. |
| `--tcp <host:port>` | Test transport: the bridge connects out to `host:port` and speaks the same line protocol (repeatable, one connection is one device). Everything from it is marked fixture. Turns off serial auto-discovery. |
| `--http-port <n>` | HTTP port on 127.0.0.1. Default 8787. `0` picks a free one (printed at start). |
| `--data-dir <dir>` | Log folder. Default `station/data`. |
| `--no-display` | Send no `D` lines to display devices. |
| `--config <file>` | Site description file. Default `bridge/config.json`. |

No hardware? `npm run mock` serves the same API from bundled artificial data (see Tools).

**Close the Arduino serial monitor while the bridge runs, and stop the bridge before uploading a sketch.** Two programs reading one port split the bytes between them; the bridge then counts broken lines (`json_errors` in `/api/health`). If the monitor had the port first, the bridge cannot open it and says so in `/api/devices` (`ports[].error`). A second bridge on the same port is refused.

## Devices

Default wiring (relay): M702 → UNO R4 (sensor node) → USB → bridge → USB → Wio Terminal (display only). The bridge opens every candidate port at 115200 (never 1200), sends `?`, and classifies each device by its `hello` line (`role`, `display`, `board`, optional `sim`). It asks up to six times over about 8 s, because a board may restart when its port is opened. A port that never answers is closed and tried again after 30 s.

- One sensor source at a time. With several, a real device with fresh readings wins.
- Every device with `display: true` that is not the source gets one `D <json>` line a second: `state` (`live`, `stale`, `no_data`), the last real values with their true `age_ms`, and `"fixture":true` when the data is simulated.
- A device that says nothing for 10 s is asked `?` again; after 45 s its port is closed and reopened.

## Wireless

The UNO R4 WiFi serves the same line protocol on TCP port 8788 that it sends over USB. The bridge connects **out** to it; by default it opens no inbound network socket, so the Mac's firewall needs no change. The API, the records and the log are the same whichever link carries a reading.

- **Pairing over USB (the normal way).** Start the bridge with the cable in. When the board says its Wi-Fi is up and where (`hello` or `net` line with `dev`, `ip`, `port`, `wifi: "up"` or `"ap"`), the bridge saves `{dev, ip, port, ssid, learned_at}` to `station/data/station-net.json` (no password, not in git) and connects. Later starts read that file, so the cable is not needed again.
- **Both links at once.** USB and Wi-Fi from the same board (same `dev`) are one station. USB is preferred. Every reading is stored once, from whichever link delivers it first (same `boot` and `seq`). Pull the cable and Wi-Fi carries on without a restart; plug it in and USB is the source again. `/api/health` shows `link`, and `/api/devices` lists both links.
- **Only a named or USB-paired station is live data.** `--tcp` remains the test transport and stays fixture-marked whatever it claims; a test transport cannot pair a station. A station whose `hello` says `sim: true` is fixture-marked on any link. The paired address is accepted only if it answers with the paired device id.
- **Reconnecting.** While the Wi-Fi link is down the bridge tries again every 2 s (each try gives up after 4 s). A silent link is asked `?` after 10 s and reconnected after 45 s.

**When the address changes** (the board was power-cycled, or rejoined the network, and got another address) the bridge finds it again by itself, with no cable and nobody at the keyboard:
- After 20 s without the paired station, it looks for it with outbound connections to port 8788: at most one round a minute, at most 1,024 addresses a round, about 64 at a time, 400 ms each, stopping as soon as the station answers.
- A station that stays away does not keep the shared network busy: the first 3 fruitless rounds are a minute apart, the next 6 five minutes apart, then one every 15 minutes. Between rounds only the few likely addresses (neighbour table, `--station`, last known, gateways) are tried, every 20 s. The fast pace returns when the station is found, when it appears on USB, or when the Mac's network changes (another address or gateway). It accepts only a peer whose `hello` carries the paired device id; anything else that answers on the port is noted as not ours and left alone.
- Order: an address the system's neighbour table (`arp -an`, read only) gives for the board's MAC; any `--station` address; the last known address; the default gateway of each active interface (in access-point mode the board is the gateway, usually 192.168.4.1); the rest of the last known /24; then the rest of the interface's real subnet (the venue network is a /22). It never looks outside the private networks the Mac is attached to.
- The new address is saved to `station-net.json` and logged in one line. `/api/health` shows it under `station.search`: `{state: "idle" | "searching" | "found", last_round_at, tried, found_at, next_round_at, rounds_without_result}`. `/api/devices` lists the search and the addresses that answered but were not ours.
- `--no-scan` turns the search off. A `--tcp` test run never searches.
- Manual override, for when you know the address: `node src/server.js --station <ip>`. Or plug the cable in once: the address is learned over USB.
- `--listen-beacons` (off by default) is one more way: an inbound UDP socket (8789) for the board's own beacon. macOS may ask to allow incoming connections for `node`.

If `/api/devices` shows `net://<ip>:8788` with "connect timed out" while the board says its Wi-Fi is up, the network does not let devices talk to each other: use the board's access-point fallback or a phone hotspot.

Limit: over Wi-Fi a line that the network delays is stamped when it arrives, not when it was measured. The board discards what it buffered during a long network stall, but a short delay inside the network is not visible to the bridge.

## API

`http://127.0.0.1:8787`, GET only, JSON. Any page may read it (CORS open, no credentials); it listens on 127.0.0.1 only.

| Route | Returns |
|---|---|
| `/api/telemetry/latest` | `{state, age_ms, record, fixture, mode}`. `state` is `live`, `stale` or `no_data` (`record: null`). `live` needs a record at most 6 s old, received by this run, and a sensor connected now; otherwise the newest record is `stale`. |
| `/api/telemetry/history?minutes=60&step_s=10` | `{mode, fixture, minutes, step_s, from, to, count, records}`. The last record of each step; a step with no record has no entry. `step_s=0` gives every record. Up to 6 hours. |
| `/api/telemetry/summary?minutes=60` | Per channel `n`, `min`, `mean`, `max` over records with `quality.ok` (TVOC, eCO2 and eCH2O also leave out `warmup` and `voc_range` records); counts of valid and rejected; gaps. |
| `/api/telemetry/stream` | Server-sent events: `reading` (a record that has just arrived), `status` (the health object, on connect and on change), `problem` (a rejected line or a device error). |
| `/api/health` | `{ok, mode, fixture, state, serial, port, transport, link, station, source, last_frame_age_ms, displays, devices, site, counters, ...}`. `mode` is `live`, `simulated` or `replay`. `serial` is `connected` whenever a sensor is connected, over either link. `link` is `usb`, `wifi` or null; `transport` is `serial` or `net`; `station` is `{dev, ip, port, ssid, rssi, search}` or null. |
| `/api/devices` | Connected devices with role, board and state, and the ports being tried. |

A record follows `bridge/schema/telemetry.schema.json` (a copy of the shared contract; a test checks it is identical). Units: PM2.5 and PM10 in µg/m³, temperature in °C, humidity in % RH, TVOC in µg/m³ (`indicative`), eCO2 in ppm and eCH2O in µg/m³ (`estimated`). `host_ts` is the laptop's UTC time when the line arrived; the device has no clock.

Quality flags that leave `quality.ok` true: `warmup`, `voc_range` (TVOC, eCO2 or eCH2O outside its stated range, checked only after warm-up), `rh_high` (above 85 %), `gap_before` (more than 6 s since the previous record), `moved`. The two that make `quality.ok` false: `range` (PM2.5, PM10, temperature or humidity outside its stated range) and `stuck` (the same frame 60 times in a row). The firmware passes on every frame with a valid checksum; judging the values happens only here.

### What is never done

- No record is created, interpolated, repeated or re-stamped. A missing reading stays missing. A stale reading keeps its original time.
- A line is accepted only after the device's `hello`, only if its 17-byte `raw` frame passes the checksum, and only if every field on the line agrees with the bridge's own decode of `raw`. Otherwise it is rejected and counted (`/api/health` → `counters.rejected`).
- Simulated data is never served as live. Anything from `--tcp`, from a pseudo-terminal, from a device whose `hello` says `sim: true`, or from the replay tool has `fixture: true` and `source.kind: "dev_fixture"` in every record; `mode` is `simulated` or `replay`; the `D` lines carry `"fixture":true`. Live and fixture records are separate series, and one response never mixes them.
- After a restart the bridge loads the last 6 hours of its own log back as history. Those records keep their time and marks, and are never `live`, however recent.
- If the bridge itself was paused (laptop sleep: its clock jumps by more than 6 s), readings that were waiting in the port are dropped for one second and counted (`untimed_after_pause`), because nobody knows when they were sent. The next reading carries `gap_before`.

## Tools

- `npm run mock` (or `node tools/mock.js [--http-port 8787] [--speed 1] [--no-loop]`): the full API with no hardware and no installed packages (plain Node, nothing specific to one operating system; run by us on macOS only). It replays the bundled `samples/sample-telemetry.ndjson` in a loop: 15 minutes of obviously artificial ramps with a warm-up start, a humid stretch, one gap, one `range` and one `voc_range` record. `mode` is `replay`, every record is marked fixture, and the site label says "SIMULATED, not a measurement". `node tools/make_sample.js` regenerates the log.
- `samples/api/`: responses captured from the real server in simulated mode (`latest-live.json`, `latest-stale.json`, `latest-no_data.json`, `health.json`, `history.json`, `summary.json`, `devices.json`, `stream.txt`). `node tools/capture_samples.js` regenerates them (about 35 s).
- `node tools/replay.js <log.ndjson> [--http-port 8787] [--speed 1] [--loop]`: serves the same API from a recorded log, for development. Every record is marked fixture, the site label starts with "REPLAY of a recording", and `mode` is `replay`. Pauses longer than 10 s are shortened to 10 s.
- `node tools/derived_check.js <log.ndjson> [--json]`: correlation and best-fit line for eCO2 vs TVOC, eCH2O vs TVOC and PM10 vs PM2.5, with a plain verdict. Needs 300 real records in which TVOC takes at least 5 values. Fixture records are left out.
- `node tools/review_request.js --minutes 10 --reason "text" [--agreement <id>] [--data-dir <dir>] [--out <dir>]`: writes `review-<UTC time>.json` and the exact log lines it rests on (`.records.ndjson`, with its SHA-256) into `station/data/review/`, and prints the SHA-256 of the request. This is the file a verifier could point to when calling the escrow's `flagReview(id, sensorURI)`, which records a flag and never moves money.
  A person runs it and gives the reason: there is no automatic trigger (`kind` is always `operator_request`, `trigger_rule` is null). It refuses when the window has no valid record, and refuses simulated records unless `--include-fixtures` is given (the request is then `fixture: true` and its reason starts with "SIMULATED").
  It makes no network connection and no chain call; it only writes the two files.
- `node --test test/`: all test vectors are synthetic.

## What is assumed about the sensor

Nothing below has been checked on this unit yet. Sources: the builder's notes, the ESPHome driver for the sibling module SM300D2, and a project page that quotes the module's specification. No datasheet is in hand.

- Frame: 17 bytes every 2 s at 9600 8N1, header `3C 02`, big-endian eCO2, eCH2O, TVOC, PM2.5, PM10, then temperature integer and fraction, humidity integer and fraction, and a checksum equal to the low 8 bits of the sum of the first 16 bytes.
- Negative temperature: bit 7 of the temperature integer byte is the sign. The scale of the two fraction bytes is not stated; they are read as tenths. A fraction byte above 9 does not fit that reading: firmware and bridge both read it as 9 and count it (`frac_gt9` in `/api/health`). If that counter ever moves on the real sensor, the tenths assumption is wrong.
- A checksum off by exactly 0x80 (seen on the sibling module) is treated as invalid and counted separately.
- Stated ranges. For `range`: PM2.5 0 to 999, PM10 0 to 1000 µg/m³, temperature −40 to 100 °C, humidity 0 to 100 %. For `voc_range`: TVOC 0 to 2000, eCH2O 0 to 1000 µg/m³, eCO2 400 to 5000 ppm.
- Warm-up is 2 minutes and concerns only TVOC, eCO2 and eCH2O. Particles, temperature and humidity are valid from power-on, so `warmup` leaves `quality.ok` true, and the three VOC channels are not range-checked while it is set.
- eCO2 and eCH2O are equivalent values the module derives from TVOC, not measured gases. `derived_check` tests this on a real log.

## Limits

- One indoor sensor in a room says nothing about any field. It cannot say who burned or prove burning, and a quiet reading does not prove no burning. Nothing here scores, accuses or triggers a payment.
- Low-cost optical particle sensors read high in humid air and are not calibrated against a reference instrument.
- The laptop clock stamps every record; a wrong laptop clock gives wrong times.
- `stuck` can also fire in a very still room: sixty identical frames is two minutes without any channel changing.
- macOS port names only (`/dev/cu.usbmodem*`). A board on a USB-serial chip with another name needs `--port`.
