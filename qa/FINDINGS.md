# QA findings, round two

Independent test of the station bridge, the firmware logic, the mock, and the evidence files.
Re-run everything with `wt-integration/qa/run-all.sh` (about 5 minutes; `--quick` about 3).
Last full run: 26 Dec 2026, 21:53 ICT. Table at the end.

"Observed" means I ran something and saw it. "By reading" means I only read the code or the document.
Simulator and virtual-device traffic is fixture-marked test data, never a measurement. The only real
sensor data mentioned here is what the live bridge on port 8787 and its log returned to read-only requests.

## Open, by severity

### A. Medium: the figure code crashes on a non-public plot that has a fire point (Village B's case)
- Where: `wt-evidence/evidence-lab/src/figures.js` line 237, `renderFootprint`: it reads `p.offset_m.east`. For a non-public plot `src/analyse.js` lines 212 to 216 now write `offset_m: null`.
- Observed: `python3 qa/contract/check_evidence_out.py <out>` runs `qa/contract/figures_private_probe.js`. The probe takes the real `public-burned` analysis, withholds exactly what `analyse.js` withholds for a non-public plot, marks the copy `fixture: true` and calls `plotFigures()` in memory (nothing is written). Result: `TypeError: Cannot read properties of null (reading 'east')` at `figures.js:237`, called from `plotFigures` line 706. No figure is produced, not even the ones that need no offset.
- Expected: for a non-public plot the footprint figure is skipped with a reason (the index already supports `skipped` entries) or drawn without positions, and the other figures are built.
- Why it matters: Village B is the burned plot, and its infrared before-and-after is the picture the hand-over document calls the strongest visual. When the private plot file arrives, `analyse.js` will work and `figures.js` will not.

### B. Low to medium, latent: what still locates a non-public plot (round-one finding 2, re-assessed)
- Fixed part, by reading and by self-test: for a non-public plot `analyse.js` writes `offset_m`, `distance_m` and `rule_offset_m` as `null` with `offset_withheld: true`, lists no context detections, and leaves the pixel-overlap sentence out of the warning text. My checker now fails if any of the three is published, or if a detection the rule did not count is listed, while `location.public` is false (4 planted cases, all caught). No non-public file exists yet, so this is not observed on real output.
- Residual route: the file still gives each counted fire point's date, time, confidence and radiative power, plus `scan_km` and `track_km`. A match in the public fire list gives that detection's position (179 of the 241 detections in the current `region.json` are unique by date and power alone). The rule only counts detections inside its 390 m square, so the plot centre is then known to within 390 m east-west and north-south: a window of about 780 m. Inside that window the picture chips can be matched against public Sentinel-2 images.
- Does it exceed the upstream file? In precision, no. `evidence/village-b/evidence.json` already publishes `firePoints[]` with `date`, `time`, `confidence` and `frp` (by reading its keys), and `before.png` and `after.png` are 480 by 480 pixels, the same 1,200 m framing as the new chips. In quantity, yes: pixel size (`scan_km`, `track_km`, which makes a match slightly surer but adds no position), infrared and burn-ratio versions of the same ground, a second image pair around the fire date, and per-image statistics.
- I did not look up any detection or compute any position. `qa/contract/check_evidence_out.py` reports only how many fire points match exactly one public row.

### C. Low: small differences that remain
| Where | What | Observed or read | Side to change |
|---|---|---|---|
| Firmware `station.cpp` line 125 against handoff "Timestamps" | The first reading after a start has `seq` 1; the document says `seq` "restarts at 0 after a reset". A page that detects a reset by `seq === 0` never sees it; `source.boot` is the reliable sign | Observed (virtual device: first seq 1, and 1 again after reset) | document wording, or count from 0 |
| Mock `/api/health` | `port`, `transport` and `source` are `null` in replay. The document's example shows values and section 5 lists other nullable keys but not these. `health.source.board` throws against the mock | Observed (`check_mock.py`) | document: add the three to the nullable list |
| `shared/fixtures/telemetry-record.dev-fixture.json` | Schema-valid, but eCO2 is 0 with no `warmup` and no `voc_range`, so it is not a record the bridge can produce under the new flag rules | Observed (`validate_telemetry.py`) | the fixture (coordinator's file) |
| Reset with the `hello` lost | One reading (0.5 to 0.7 s) is refused as `boot_mismatch` until the bridge has asked again. By design | Observed, both transports | none |
| Bridge suspended for 7.5 s | Lines that piled up are refused as `untimed_after_pause` (9 over tcp, 3 over the pseudo-terminal), and it is live again 1.8 s after resuming. By design; a laptop that sleeps loses those seconds | Observed | none |

## Fixed, confirmed by re-run

1. **Fraction byte above 9 (round-one finding 1).** Both sides now read it as 9 and count it.
   - Decoder diff: firmware, bridge and reference agree on all 5,402 synthetic frames, including the 500 with a fraction byte above 9 and the 1,004 with random payloads, and on the `frac_gt9` flag; "every reading the firmware would emit re-verifies in the bridge decoder" passes.
   - Virtual device: a frame with fraction byte 45 leaves the real firmware code as a reading ending in `.9`, the bridge accepts it, serves the same values, `counters.frac_gt9` rises by one, nothing is rejected, and the firmware's next `hello` says `frac_gt9: 1`.
   - Simulator: the same frame with fields that claim the unclamped value is rejected.
   - Real sensor, read-only: in the 425 records of `station/data/telemetry-20261226.ndjson` (read at 21:51) both fraction bytes take the values 0 to 9 only, and the live bridge's `frac_gt9` counter is 0. On this unit the case has not occurred.
2. **Out-of-range frames (round-one finding 3).** The firmware now sends a reading for every checksum-valid frame and never an `e` line with code `range`.
   - Decoder diff: all 1,337 frames with out-of-range values produce a reading in the firmware parser.
   - Virtual device: eCO2 300 during warm-up is served with `warmup` only; after warm-up with `voc_range` and `ok` true; PM2.5 1200 with `range` and `ok` false; no `e` line in any of these.
   - Bridge e2e: PM, temperature and humidity out of range give `range` with `ok` false; TVOC, eCO2 and eCH2O give `voc_range` with `ok` true; the summary's VOC statistics leave out `warmup` and `voc_range` records (TVOC max 143 against 2600 over all records) and `voc_stats_over` says so.
3. **Two figures for the longest gap (round-one finding 4).** `max_gap_days` is the longest gap between two used images, and `uncovered_at_season_start_days`, `uncovered_at_season_end_days`, `longest_uncovered_days` and `longest_uncovered` cover the edges. The checker recomputes all of them from the scene list and requires the `long_gap` warning to quote `longest_uncovered_days`: all three analyses pass (plot-c: 11 between images, 0 at the start, 23 at the end).
4. **Hand-over document against the payloads (round-one finding 5).** Section 5 now lists the nullable values and the reason names; `planning/05_SHARED_INTERFACES.md` lists `simulated` and `none`; `index.json` has a top-level `fixture`. `check_handoff.py`: every key the document shows is present with the documented type in the no-data, live and stale cases and in the evidence files, with no warning left; the same holds for the real payloads of the live bridge.
5. **Not-ok values on the display (round-one finding 6).** In the virtual Wio the record flagged `range` reaches the firmware's screen model as `quality_bad`. The drawing itself (`display_wio.cpp`) is not tested.
6. **`live` with no device attached (round-one finding 8).** `live` now needs a connected sensor: after an unplug the state is `stale` at once (observed with `age_ms` 610), and a bridge restarted on a data directory with seconds-old records reports `stale`, never `live`.

## New checks and what they found

- **Virtual device** (`qa/vdev/`): `station.cpp`, `proto.cpp` and `m702.cpp` compiled unchanged with ASan and UBSan and driven the way `fahsai_station.ino` drives them; the M702 is replaced by bytes on stdin, USB by a TCP connection, `millis()` by the host clock. A virtual UNO R4 (sensor) and a virtual Wio Terminal (display) run against the real bridge. All of it passes: `hello` keys and types, one `r` line per frame with fields equal to the reference decode, eCO2 300, fraction byte 45, negative temperature (byte `0x9B`, minus 27.4 on both sides), bad checksum and off-by-0x80 (`e` lines with the raw frame, nothing served, both counted), 8 s of silence (`e` code `timeout` about 6 s after the last frame with no `raw` key; bridge live until 6 s, then stale), reset (new boot id, `warm` true again), link drop and reconnect, and the Wio switching to role sensor when frames arrive on its own header. The Wio's screen model shows NO_SENSOR_DATA, then LIVE marked simulated, then STALE during the silence.
  - It does not cover: the sketch glue (UART at 9600 baud, USB CDC, the dropped-line logic, boot-id generation), the screen drawing, the bridge's serial transport, or real timing. The 120 s warm-up was passed by stepping the device clock (63 frames, 2 s of device time apart); the firmware restarts its warm-up after 6 s of silence, so a plain clock jump does not end it.
  - The firmware has no option to say `"sim": true` without editing its files, so the virtual device's `fw` text is `fahsai-station 0.1.0 qa-virtual` and the fixture marking comes from the bridge's `--tcp` rule.
- **Mock, samples, review request** (`qa/contract/check_mock.py`): from a copy of the package without `node_modules`, `node tools/mock.js --http-port <n>` and `npm run mock -- --http-port <n>` start and serve every documented route; `mode` is `replay` in every answer, every record is schema-valid, `fixture: true`, `dev_fixture`, with a site label that says simulated; `serial` is `none`. Each file in `samples/api/` has exactly the keys the real server returns in the same situation (no-data, live, stale, health, history, summary, devices). `tools/review_request.js` refuses a window of simulated records and writes nothing; with `--include-fixtures` the request has `fixture: true`, a reason that starts with `SIMULATED`, `kind` `operator_request`, no trigger rule; with no records it refuses. Port 8787 was never used.
- **Figures** (`check_evidence_out.py`): all 18 figures listed in the four `figures/index.json` files exist, are well-formed self-contained SVG (no external reference, no script), carry the hash of the current `analysis.json` or `region.json`, and none drawn from a real result contains the fixture watermark. The crash in finding A is the one defect.
- **Live bridge, read-only** (`check_live_bridge.py`, 21:53:22): every route answered. `latest`: state `live`, `fixture` false, `mode` `live`, `source.kind` `live_device`, board `uno_r4`, fw `fahsai-station 0.1.0`, port `/dev/cu.usbmodem48CA435B6A642`; the record validates against the schema and its raw frame encodes its values. The history records all validate. Payload keys match the hand-over document. A review request that the operator (not QA) built from the real log at 21:48 sits in `station/data/review/`: read-only, it is marked `fixture: false` and its 299 records are all `live_device`. Counters at that moment: 466 valid records, 0 rejected, no device errors, `frac_gt9` 0; 104 records in the 30-minute history, 9 of them flagged `warmup`, none with `ok` false.

## Checked and found correct (observed), unchanged from round one
- Everything from the simulator is `fixture: true`, `dev_fixture` in every route, the stream and the log; health says `simulated`, never `live`; over `--tcp` this holds even when the `hello` does not say `sim`; readings with no `hello` are refused.
- Bad-checksum, off-by-0x80 and field-mismatch lines are never served and are counted.
- `stale` within 6 s of silence with no synthetic or re-stamped record; live again without restart; `gap_before`; history leaves gaps empty.
- `tools/replay.js` re-marks a recording that claims to be live.
- Display simulator: `D` lines once a second with `"fixture":true`; `no_data` with no value keys; `stale` with the last real values and their age.
- No bridge started by QA held a `/dev/cu.*` device open (lsof during and after each run). This time a real device was plugged in (`/dev/cu.usbmodem48CA435B6A642`), so the check had something to catch. Nothing of any QA run is in the real `station/data` log (read-only scan for QA boot ids and the QA firmware name).
- Frozen upstream paths are identical to `origin/main` (`1b1f6f8`) in all four worktrees.

## Not tested
- The firmware on a board: the `.ino` glue, the 9600 baud UART, USB behaviour, the Wio screen drawing, the `moved` flag. QA never opens a real serial device; the live bridge's answers are the only hardware evidence here.
- A real non-public `analysis.json` and its figures: the private plot files have not arrived. The privacy checks run on planted cases and on an in-memory probe only.
- A real device next to a simulator on one bridge, and `/api/health` with nothing attached over serial.
- `tools/derived_check.js`; whether `evidence-lab/src/rule.js` equals `verifier/check.js`; what the pictures and figures actually show (only that they exist, hash correctly and are well-formed).
- The figures in a browser.

## Last full run (21:53 ICT, 26 Dec)

| Target | PASS | FAIL | WARN | SKIP | Result |
|---|---|---|---|---|---|
| qa-selftest (the checkers catch 44 planted defects) | 48 | 0 | 0 | 0 | pass |
| repo-guard (four worktrees against `origin/main`) | 8 | 0 | 0 | 0 | pass |
| telemetry-contract (sample log 440 records, real log 425 at 21:51, shared fixture) | 1 | 0 | 1 | 0 | pass; the warning is the shared fixture (C) |
| decoder-diff (firmware, bridge, reference) | 43 | 0 | 0 | 0 | pass |
| bridge-e2e (pty, tcp, restart, no-hello, replay) | 143 | 0 | 0 | 0 | pass |
| virtual-device (real firmware logic against the bridge) | 37 | 0 | 1 | 0 | pass; the warning is `seq` starting at 1 (C) |
| mock-and-samples (mock, `samples/api`, review request) | 30 | 0 | 1 | 0 | pass; the warning is the mock's null health keys (C) |
| handoff-bridge (document against real responses, CORS) | 25 | 0 | 0 | 0 | pass |
| evidence-out (index, three analyses, region, scan, figures) | 10 | 1 | 0 | 1 | FAIL: finding A |
| handoff-evidence (document against the files) | 5 | 0 | 0 | 1 | pass |
| live-bridge (read-only, port 8787) | 8 | 0 | 0 | 0 | pass |

Both skips are the same thing: no non-public analysis exists to check.

