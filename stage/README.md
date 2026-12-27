# Fah Sai stage

A 16:9 presentation view for the live demo: four scenes, driven from the keyboard, in Safari, from local files, with no internet. It shows saved real data and, when the station is connected, the live air reading. It sends no transaction and needs no wallet.

## Start

```
cd stage
./run-demo.sh
```

This starts the page server on `http://127.0.0.1:4173/` (or reuses one that is running), starts the station bridge if nothing answers on port 8787 and `../station/bridge` exists, and opens the page in the default browser. `./run-demo.sh '?autoplay=1'` opens with URL parameters; `./run-demo.sh --no-open` starts the servers only. `./stop-demo.sh` stops only what `run-demo.sh` started.

Needs Node 20 and nothing else: no install step, no dependencies. `FAHSAI_BRIDGE_DIR` points at another bridge folder; `FAHSAI_BRIDGE_ARGS` sets the bridge's arguments (default `--no-scan`); `STAGE_PORT` changes the page port.

**Windows:** `start-stage.cmd` starts `node serve.mjs --port 4173` and opens `http://127.0.0.1:4173/` in the default browser. It has not been run on Windows yet, and it does not start the station bridge (without one the stage shows the recording).

For the projector, press `F` (or use Safari's own full screen, Ctrl-Cmd-F, and hide the toolbar). The stage is a fixed 1920 x 1080 canvas scaled to the window with black bars, so it looks the same on any screen.

## Keys

| Key | Does |
|---|---|
| Right, Space, PageDown | Next scene |
| Left, PageUp | Previous scene |
| 1 to 4 | Jump to a scene (the scene's own number replays its entrance) |
| P | Play or stop the timed journey: 12, 14, 13, 13 seconds, then it rests on scene 4 |
| D | Open or close the details for the scene on screen |
| Up, Down | Turn the page inside the details |
| B | Scene 2: play the before-to-after wipe again |
| R | Back to scene 1, journey stopped, details closed, recording back to its start |
| F | Full screen |
| Escape | Close the details (in full screen Safari uses Escape to leave full screen; use D) |

Any manual move stops the timed journey. P on scene 4 at rest starts again from scene 1. A clicker that sends PageDown and PageUp works.

## URL parameters

| Parameter | Does |
|---|---|
| `?scene=2` | Start on a scene |
| `?autoplay=1` | Start the timed journey at once |
| `?station=http://host:port` | Another address for the station bridge (default `http://127.0.0.1:8787`) |
| `?nosensor=1` | Never contact the bridge; show the bundled recording |
| `?capture=1` | For screen recordings: no pointer, and the tag `RECORDED DEMONSTRATION` |

## The four scenes and where their data comes from

Everything is read from `stage/data/` (built by `stage/tools`, hashes in `data/manifest.json`). A missing file shows as missing; nothing is filled in.

1. **The station.** PM2.5 from the venue sensor, its half-hour trend, sample time, temperature and humidity. Live from the bridge when it has a current reading; otherwise the genuine recording in `data/sensor-recorded.json`, played at its own pace with its own date and times. The sensor is context only and cannot say who burned.
2. **What the satellite sees.** Infrared before and after pictures of a public example plot from `data/evidence/example-burn/`. It is not Village A or B and has no agreement and no payment; the villages' locations are private, so they have no infrared pictures.
3. **Two villages, two outcomes.** `data/chain.json` (agreements 1 and 2) and the on-chain evidence files in `data/evidence/village-a/` and `village-b/`.
4. **The receipt.** The Village B settlement transaction and Kleros case 25, from `data/chain.json`.

The details (D) add the full hashes and addresses, the rule and its trace, the step-by-step timeline with links, the recording's provenance, Plot C (the plot the rule calls unclear) and the list of what is real, invented and not done.

## The sensor label

| On screen | When |
|---|---|
| `LIVE` and the sample time | The bridge answers with a current reading from the real device |
| `RECORDED 26 Dec 2026`, `sensor not connected now` | No current reading: bridge unreachable, no data yet, or the last reading is stale |
| `RECORDED` and the recording's own period | The bridge is replaying a recording; the trend's axis reads "replay started" to "latest replayed", never "now" |
| `SIMULATED, not a measurement` | The bridge serves test data; the number is drawn hollow |

The page checks every 2 seconds and switches by itself. A reading that fails a quality check is never the headline number. The derived gas values are never shown.

A photo of the physical station replaces the drawn diagram when it is saved as `stage/assets/station.jpg`.

## Files

`index.html`, `css/stage.css`, `js/` (plain modules, no build step), `serve.mjs` (static server, Node built-ins only), `run-demo.sh`, `stop-demo.sh`. `data/`, `tools/` and `capture/` belong to the data and capture work; `DATA_CONTRACT.md` fixes the data shapes, keys and test hooks.

`serve.mjs` listens on 127.0.0.1 only, never caches, and sends a Content-Security-Policy that lets the page reach its own files and the station bridge and nothing else. Links to the block explorer and the Kleros case open in a new tab; nothing on stage depends on them.

## Limits

- Checked in WebKit 27.2 through Playwright, the same engine version as the Safari on the presenting Mac. It has not been driven in the Safari application itself.
- For the Windows laptop (Chrome or Edge) the capture suite can run the same checks in Chromium (`--engine chromium`); when that run has been made its table is `capture/out/checks/results-chromium.txt`. Nothing has been run on Windows itself.
- With a page server other than `serve.mjs`, an unreachable bridge makes the browser log one failed request per check. `serve.mjs` avoids that by telling the page whether the bridge port is open.
- The details are sized for 1920 x 1080 like the scenes; in a small window the text shrinks with everything else.
- Wider system fonts (Windows): `js/fit.js` makes a line smaller only when it would not fit, never below 28 px, so the main scenes keep their layout with a font up to 15% wider than San Francisco (checked with Arial and Verdana in Chromium). With Safari's own font it changes nothing.
