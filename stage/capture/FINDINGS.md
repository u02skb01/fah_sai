# capture: findings on the final page, WebKit and Chromium

Last pass, 27 Dec 2026, 03:42 to 04:09 ICT, on the page as it stood after `stage/SLACK-READY.txt` (03:42). No page changes are expected after this.
Paths are relative to `stage/capture/`.

| Run | Result | Table |
|---|---|---|
| WebKit 27.2 (Safari's engine), full suite | **119 PASS, 6 INFO, 0 WARN, 0 FAIL** | `out/checks/results.txt` (copied at the end of this file) |
| Chromium 161 headless shell, full suite | **119 PASS, 6 INFO, 0 WARN, 0 FAIL**, the same 125 rows | `out/checks/results-chromium.txt` (copied at the end of this file) |
| Chromium, sans font forced to Arial | 30 PASS, 3 INFO | `out/checks/results-chromium-arial.txt` |
| Chromium, Arial drawn 3% wider | 30 PASS, 3 INFO | `out/checks/results-chromium-arial-plus-3.txt` |
| Chromium, Verdana (about 15% wider, the stress test) | **30 PASS, 3 INFO** (it failed 2 rows before the fix) | `out/checks/results-chromium-verdana.txt` |

The three forced-font runs cover the wording, layout and scene-1-in-every-sensor-state groups.

Pictures: 80 per engine (`out/shots/index.html`, `out/shots-chromium/index.html`), 48 with each forced font (`out/shots-chromium-arial/`, `out/shots-chromium-arial-plus-3/`, `out/shots-chromium-verdana/`). WebKit against Chromium with the differences marked: `out/compare-chromium/index.html`.
Looked at by me in this pass: scenes 2, 3 and 4 in WebKit; scenes 2, 3 and 4 with Verdana; scene 1 with Verdana in the recorded and simulated states; scene 3 in Chromium; and all eight stills of the new recordings. The side-by-side pictures of every details page in the two engines I looked at in the pass before this one; the details were not changed since, and the measured differences are the same.

**Nothing on the page blocks the demo, on the Mac or, as far as this Mac can show, on Windows.**

## The font fix, as measured

The page now keeps its one-line texts on one line and makes a text smaller, 1 px at a time and never below 28 px, only when it would not fit (`js/fit.js`). On scene 3 both cards share one set of rows; on scene 4 the cards cannot grow past the scene area.

| Forced font (Chromium) | Main scenes: lines that wrap | Texts made smaller | Smallest text |
|---|---|---|---|
| none (the Mac's font) | none | none | 28 px |
| Arial (the closest stand-in for Segoe UI here) | none | none | 28 px |
| Arial drawn 3% wider | none | 2, each by 1 px (scene 2's closing line 34 to 33, scene 3's "70% returned to the funder" 60 to 59) | 28 px |
| Verdana, about 15% wider | none | 13 (largest: "94.5%" 248 to 228, "70% returned to the funder" 60 to 49, scene 2's closing line 34 to 29) | 28 px |

With Verdana, scenes 2, 3 and 4 now fit: `out/shots-chromium-verdana/recorded/scene-2.png`, `out/shots-chromium-verdana/recorded/scene-3.png`, `out/shots-chromium-verdana/recorded/scene-4.png`. Village A's and Village B's rows stay level, the cards stop above the disclosure line, 94.5% stays inside the margin. Before the fix the same three pictures showed cards over the disclosure line, a wrapped headline and a number past the margin.

What this does not show: Segoe UI and Consolas themselves. Neither font is on this Mac, so the Windows rendering is inferred from fonts of similar and greater width, not seen.

## Chromium against WebKit: every visible difference

Measured two ways for all 48 pictures at 1920 x 1080: where each piece of text sits (from the page), and pixel by pixel. Same result as in the pass before the fix.

1. **The fixed-width font is a different one.** WebKit draws hashes, addresses and web addresses in SF Mono; Chromium draws them in Menlo, because it does not know the `ui-monospace` name at the head of the stack and SF Mono is not installed as an ordinary font (`out/checks/fonts-used-chromium.json`). In Chromium these strings are 6 to 15 px narrower and look a little heavier.
   - Scene 4: the transaction hash is 9 px narrower and the arrow after it is smaller (`out/shots/recorded/scene-4.png` against `out/shots-chromium/recorded/scene-4.png`).
   - Details of scenes 1, 3 and 4: the long hashes break one character later (`out/compare-chromium/recorded--scene-4-details.png`).
2. **The cross in "not met" is larger in Chromium** and pushes the words 4 px to the right (details of scene 2, page 1: `out/compare-chromium/recorded--scene-2-details.png`).
3. **Text sits 1 px higher or lower in places**, and the rows of the receipt table on scene 4 sit 1 to 2 px lower.
4. **Nothing else.** No line wraps differently, no text is present in one engine and missing in the other. Pixel difference per picture is 0.9% to 4.4%, all of it on the edges of letters and in the fixed-width text.

Behaviour is the same in both: keys, hooks, the 52 s journey, offline start, every sensor state and the switches between them. Both recordings play from start to end in both engines.

## Still open, most important first

### Medium

1. **Nobody has seen the page on the Windows laptop itself.** The checks say it should hold: Chromium passes everything, and the layout now survives a font 15% wider than the Mac's. What stays untried is Windows' own fonts (Segoe UI, Consolas), Chrome or Edge there, and `start-stage.cmd`, which has never been run. One look at the four scenes on that machine settles it. Two notes on the starter: it starts the page server and the browser only, so that laptop shows the recorded state; and the app agent reports that the repository's `.gitattributes` turns its CRLF line endings back to LF on checkout unless a line `*.cmd text eol=crlf` is added there.

2. **`run-demo.sh` still cannot start the bridge by itself in this worktree, and scanning stays off unless asked for in a particular way.** The default folder is `stage/../station/bridge`, which does not exist here (the bridge is in `wt-station/station/bridge`), so after a restart of the Mac no bridge starts unless `FAHSAI_BRIDGE_DIR` is set. With `FAHSAI_BRIDGE_ARGS`, an empty value still gives `--no-scan`; a value of one space, or any other argument, removes it (tried in bash). While the bridge on 8787 is already running the script reuses it and none of this matters. (Not on screen; no picture.)

3. **Replay bridge started seconds ago: the trend is a short straight piece** (`out/shots/replay/scene-1.png`). Labels are right and nothing says "now"; the line simply has few points. After 30 minutes it is a full line (`../../../handoff/video/still-recorded-sensor-scene-1.png`). On stage the no-bridge state is the better fallback, because the bundled recording shows a full trend at once.

### Low

4. **Scene 2 and scene 3 show nearly the same number for two different plots** (94.5% and 93.5%). The caption says "of the example square changed" and the tag says "Not Village A or B"; still worth saying aloud. `out/shots/recorded/scene-2.png`, `out/shots/recorded/scene-3.png`.
5. **Details, scene 2, page 2: "Less than half of it is cropland"** follows "84% tree cover, 16% grassland", which already add up to 100%. Word for word from `data/evidence/example-burn/meta.json`. `out/shots/recorded/scene-2-details-page2.png`.
6. **Scene 4: the transaction link and "Open case 25" open other sites in a new tab**; without a network that tab shows a browser error and the stage stays as it is. `out/shots/recorded/scene-4.png`.
7. **Screens that are not 16:9: the bars are pure black, the stage a very dark blue-grey**, so the edge of the stage shows. `out/checks/other-sizes/scene-3-1024x768.png`, `out/checks/other-sizes/scene-1-2560x1080.png`.
8. **Both recordings open on about half a second of plain dark grey** before the page appears. Left in, nothing trimmed; `ABOUT.txt` in the handoff folder says so.
9. **1280 x 720: the smallest text is 18.7 px**, because the whole stage is scaled down. `out/shots/recorded/scene-4-1280x720.png`.
10. **With Verdana only: on scene 4 the label "Ruling carried out" ends 15 px before its time** (`out/shots-chromium-verdana/recorded/scene-4.png`). Legible; it is the tightest spot left in the stress test.
11. **Simulated state** keeps the place label and "A sensor in this room" beside simulated values (`out/shots/simulated/scene-1.png`). A test state that should never reach the stage.

## Limits of this testing

- Chromium here is Playwright's headless shell on macOS, not Chrome or Edge on Windows. Segoe UI and Consolas could not be tried; Arial and Verdana stand in for width only.
- WebKit here is Playwright's build, not the Safari application. Full screen is checked only as "F asks for full screen"; not tested: in Safari, Escape leaves full screen, so close the details with D on stage.
- The `live` state was reached only through `live-payload-stand-in.mjs` (one captured real response served again). No hardware was attached.
- The Reduce Motion variant of scene 2 was not photographed.

## The final table, WebKit (copy of `out/checks/results.txt`)

```
Fah Sai stage checks, 2026-12-26T20:48:58.799Z
stage http://127.0.0.1:4273/ (stage/serve.mjs --port 4273 (started by capture, stopped at the end)), WebKit 27.2

RESULT CHECK                                                                                   DETAIL
---------------------------------------------------------------------------------------------------------------------------------------
PASS   hooks: body[data-ready] becomes "1"                                                     
PASS   hooks: window.__stage has goto, next, prev, play, stop, state                           also: details, replayReveal, restart
PASS   hooks: state() returns {scene, playing, sensor, details} with sensible values           {"scene":1,"playing":false,"sensor":"recorded","details":false}
PASS   hooks: data-testid present: sensor-status, sensor-pm25, sensor-time, scene-title, disclosure, details, progress {"sensor-status":1,"sensor-pm25":1,"sensor-time":1,"scene-title":1,"disclosure":1,"details":1,"progress":1}
PASS   hooks: __stage.goto / next / prev / play / stop work                                    {"goto3":3,"ds3":"3","next":4,"prev":3,"play":true,"stop":false,"after":1}
PASS   hooks: ?scene=1 starts on scene 1                                                       body[data-scene]="1"
PASS   hooks: ?scene=2 starts on scene 2                                                       body[data-scene]="2"
PASS   hooks: ?scene=3 starts on scene 3                                                       body[data-scene]="3"
PASS   hooks: ?scene=4 starts on scene 4                                                       body[data-scene]="4"
PASS   hooks: ?autoplay=1 starts the timed journey                                             {"scene":1,"playing":true,"sensor":"recorded","details":false,"ds":{"scene":"1","sensor":"recorded","ready":"1","playing":"1"}}
PASS   hooks: ?nosensor=1 never contacts a bridge (5 s watched)                                sensor="recorded", 27 requests, all to the stage
PASS   hooks: without ?capture=1 the tag RECORDED DEMONSTRATION is not shown                   
PASS   hooks: ?capture=1 shows the tag RECORDED DEMONSTRATION on every scene                   scene 1: 28px at 1356,1029; scene 2: 28px at 1356,1029; scene 3: 28px at 1356,1029; scene 4: 28px at 1356,1029
PASS   hooks: ?capture=1 hides the cursor                                                      cursor (body, centre element, html) on scene 1: none, none, auto
INFO   keys: P pressed on scene 4                                                              the journey starts on scene 1 (the app's documented choice: from the last scene at rest it starts from the top)
INFO   keys: R restart: what it does besides going to scene 1                                  after R from scene 4 with details open: playing=false, details="(absent)"
PASS   keys: ArrowRight next, from every scene                                                 4 ok
PASS   keys: Space next, from every scene                                                      4 ok
PASS   keys: PageDown next, from every scene                                                   4 ok
PASS   keys: ArrowLeft previous, from every scene                                              4 ok
PASS   keys: PageUp previous, from every scene                                                 4 ok
PASS   keys: 1 to 4 jump, from every scene                                                     16 ok
PASS   keys: p play or stop, from every scene                                                  4 ok
PASS   keys: P play or stop, from every scene                                                  4 ok
PASS   keys: d details, from every scene                                                       4 ok
PASS   keys: D details, from every scene                                                       4 ok
PASS   keys: Escape closes details, from every scene                                           8 ok
PASS   keys: r restart, from every scene                                                       4 ok
PASS   keys: R restart, from every scene                                                       4 ok
PASS   keys: f full screen, from every scene                                                   4 ok
PASS   keys: F full screen, from every scene                                                   4 ok
INFO   keys: full screen is requested on                                                       html (the request is intercepted here: a headless browser has no full screen)
PASS   keys: no console error or uncaught exception during the keyboard run                    
PASS   offline: page loads with every host but 127.0.0.1 blocked (default address)             
PASS   offline: all four scenes render offline (default address)                               1: "The station" 28 texts, 0 pictures (+0 in details); 2: "What the satellite sees" 22 texts, 3 pictures (+12 in details); 3: "Two villages, two outcomes" 35 texts, 4 pictures (+8 in details); 4: "The receipt" 34 texts, 0 pictures (+0 in details)
PASS   offline: no request to any other host (default address)                                 47 requests, hosts: 127.0.0.1:4273, 127.0.0.1:8787
PASS   offline: no missing file (default address)                                              
PASS   offline: no console error or uncaught exception (default address)                       
PASS   offline: page loads with every host but 127.0.0.1 blocked (?nosensor=1)                 
PASS   offline: all four scenes render offline (?nosensor=1)                                   1: "The station" 28 texts, 0 pictures (+0 in details); 2: "What the satellite sees" 22 texts, 3 pictures (+12 in details); 3: "Two villages, two outcomes" 35 texts, 4 pictures (+8 in details); 4: "The receipt" 34 texts, 0 pictures (+0 in details)
PASS   offline: no request to any other host (?nosensor=1)                                     33 requests, hosts: 127.0.0.1:4273
PASS   offline: no missing file (?nosensor=1)                                                  
PASS   offline: no console error or uncaught exception (?nosensor=1)                           
PASS   sensor: no bridge (bridge unreachable): the page says recorded                          data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: no bridge (bridge unreachable): shows the recording's real date and times, not today's status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: no bridge (bridge unreachable): says "sensor not connected now"                 
PASS   sensor: no bridge (bridge unreachable): the PM2.5 number is a value from the recording  shows "11"; the recording holds 8, 9, 10, 11, 12, 13, 14, 15
PASS   sensor: no bridge (bridge unreachable): no console error or uncaught exception          
PASS   sensor: no bridge (?nosensor=1): the page says recorded                                 data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: no bridge (?nosensor=1): shows the recording's real date and times, not today's status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: no bridge (?nosensor=1): says "sensor not connected now"                        
PASS   sensor: no bridge (?nosensor=1): the PM2.5 number is a value from the recording         shows "11"; the recording holds 8, 9, 10, 11, 12, 13, 14, 15
PASS   sensor: no bridge (?nosensor=1): no console error or uncaught exception                 
PASS   sensor: bridge on 8787 answers "stale": the page says recorded, not live                data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: bridge on 8787 answers "stale": shows the recording's real date and times       status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: with no ?station the page asks 127.0.0.1:8787                                   
PASS   sensor: stale bridge: no console error or uncaught exception                            
PASS   sensor: replay bridge: the page says replay                                             data-sensor="replay" (the bridge sends mode "replay" with fixture true)
PASS   sensor: replay bridge: labelled RECORDED, never live or simulated                       status "RECORDED replayed by the bridge"
PASS   sensor: replay bridge: the sample time or period shows 26 Dec 2026, not today's date or the current time status "RECORDED replayed by the bridge", time "26 Dec 2026, 21:36 to 22:39 ICT": 26 Dec 2026 shown
PASS   sensor: replay bridge: still so after two more readings                                 status "RECORDED replayed by the bridge", time "26 Dec 2026, 21:36 to 22:39 ICT": 26 Dec 2026 shown
PASS   sensor: replay bridge: the number shown is a recorded value                             shows "10", bridge had 10 then 10
PASS   sensor: replay bridge: no console error or uncaught exception                           
PASS   sensor: simulated bridge: the page says simulated                                       data-sensor="simulated"
PASS   sensor: simulated bridge: labelled "SIMULATED, not a measurement"                       status "SIMULATED, not a measurement"
PASS   sensor: simulated bridge: the number is not shown as a reading                          number and unit read "12 µg/m³, simulated" (simulator value 12); drawn differently from a reading: true (rgba(0, 0, 0, 0) | rgba(0, 0, 0, 0) | 4px | 1 against rgb(243, 246, 245) | rgb(243, 246, 245) | 0px | 1); "simulated" beside the number: true; see out/che…
PASS   sensor: simulated bridge: temperature and humidity are not shown as readings either     "Temperature, simulated 20.2 °C Humidity, simulated 40 %" with the word simulated beside it
PASS   sensor: simulated bridge: no console error or uncaught exception                        
PASS   sensor: live-payload stand-in: the page says live                                       data-sensor="live", status "LIVE"
PASS   sensor: live-payload stand-in: shows the payload's PM2.5 (11)                           shows "11"
PASS   sensor: live-payload stand-in: shows the sample time (now)                              time "27 Dec 2026, 03:46:05 ICT", now 03:45/20:45/03:46/20:46/03:47/20:47
PASS   sensor: live-payload stand-in: derived gases are not shown                              
PASS   sensor: live-payload stand-in: no console error or uncaught exception                   
PASS   sensor: live-payload stand-in with quality.ok false: the value is not headlined         data-sensor="live", PM2.5 element "–", status "LIVE reading set aside: stuck"
PASS   sensor: quality.ok false: no console error or uncaught exception                        
PASS   sensor: bridge says "stale" with an age under 6 s (just restarted or unplugged): recorded, not live data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: bridge that accepts the connection and never answers: page ready, recorded, no error ready after 1.8 s, data-sensor="recorded"
PASS   sensor: bridge that answers 500 with text: page ready, recorded, no error               ready after 0.3 s, data-sensor="recorded"
PASS   sensor: bridge that answers 200 with something that is not JSON: page ready, recorded, no error ready after 0.3 s, data-sensor="recorded"
PASS   sensor: bridge that answers with an empty object: page ready, recorded, no error        ready after 0.3 s, data-sensor="recorded"
PASS   sensor: bridge that has no data yet (state "no_data", record null): page ready, recorded, no error ready after 0.3 s, data-sensor="recorded"
PASS   sensor: replay appears mid-run: state changes to replay within 6 s, no reload           was "recorded", became "replay" after 1.9 s
PASS   sensor: replay disappears mid-run: state changes to recorded within 6 s, no reload      became "recorded" after 1.5 s, same page true, status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: replay appears and disappears: no console error or uncaught exception           (0 browser notices of failed fetches to the station address, not counted)
PASS   sensor: live-payload-stand-in appears mid-run: state changes to live within 6 s, no reload was "recorded", became "live" after 1.9 s
PASS   sensor: live-payload-stand-in disappears mid-run: state changes to recorded within 6 s, no reload became "recorded" after 1.5 s, same page true, status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: live-payload-stand-in appears and disappears: no console error or uncaught exception (0 browser notices of failed fetches to the station address, not counted)
PASS   honesty: scene 2: the example plot's tag is present                                     "Example plot"
PASS   honesty: scene 2: the example is labelled as a different plot with no agreement and no payment no agreement said, no payment said, different plot or not a village said
PASS   honesty: scene 4: the own-jurors sentence is on screen without opening details          "Our own test wallet held all three votes"
PASS   honesty: scene 4: the after-the-ruling sentence is on screen without opening details    "Pictures and the AI note were added after the ruling"
PASS   honesty: scene 4: says the money is test money on a test network                        eceipt Fah Sai 4 / 4 Settlement · Village B · agreement 2 7 test USDC from the escrow back to the funder Transaction 0x5080cf37…4
PASS   honesty: the disclosure line is visible on every scene                                  1: 28px, opacity 1; 2: 28px, opacity 1; 3: 28px, opacity 1; 4: 28px, opacity 1
INFO   honesty: the disclosure line: text                                                      "Prototype on a test network · test money · invented villages · real satellite data"
PASS   honesty: the disclosure line names test money and invented villages                     
PASS   honesty: "21 March" never appears in any scene or details layer                         looked at all text and attributes, shown or hidden, in 24 views (every scene and every page of every details layer, twice)
PASS   honesty: "23.5" never appears in any scene or details layer                             looked at all text and attributes, shown or hidden, in 24 views (every scene and every page of every details layer, twice)
PASS   honesty: 21 March in another form never appears                                         
PASS   honesty: 24 March (the mock's second picture) never appears                             
PASS   layout: no text smaller than 28 px on the main scenes at 1920 x 1080                    smallest per scene: 28, 28, 28, 28 px
PASS   layout: no element overflows the 1920 x 1080 stage (scenes and details)                 
PASS   layout: no element overflows at 1280 x 720                                              
PASS   layout: no text cut off by its box on the main scenes                                   
PASS   layout: no text drawn on top of other text, no card over another card (scenes and details, 1920 x 1080) 
PASS   layout: no text runs out of its card, or lies across a card it does not belong to (scenes and details, 1920 x 1080) 
PASS   layout: no text cut off by its box in the details layer                                 
INFO   layout: smallest text in the details layer (as on a 1920 x 1080 stage)                  28 px over 16 details pages (the 28 px rule is for the main scenes)
INFO   layout: smallest text at 1280 x 720                                                     18.7, 18.7, 18.7, 18.7 px per scene
PASS   statelayout: scene 1 and its details fit in the recorded state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the replay state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the simulated state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the live (live-payload stand-in) state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the live with the reading set aside (stand-in, quality not ok) state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   journey: scenes come in the order 1, 2, 3, 4                                            scene start times 0.00, 12.00, 26.02, 39.02 s
PASS   journey: scene durations 12, 14, 13, 13 s (each within 1 s)                             measured 12.00, 14.02, 13.01, 12.98 s
PASS   journey: the journey takes 52 s (within 2 s)                                            measured 52.01 s from play to stop
PASS   journey: it then rests on scene 4                                                       3.5 s after the end: {"scene":4,"playing":false,"sensor":"recorded","details":false,"ds":{"scene":"4","sensor":"recorded","ready":"1"}}
PASS   journey: no console error or uncaught exception during the journey                      
PASS   hooks: body[data-scene] took only documented values                                     seen: "1", "3", "4", "2"
PASS   hooks: body[data-ready] took only documented values                                     seen: "(absent)", "1"
PASS   hooks: body[data-sensor] took only documented values                                    seen: "recorded", "replay", "simulated", "live"
PASS   hooks: body[data-details] took only documented values                                   seen: "(absent)", "1"
PASS   all: no console error or uncaught exception in any scenario                             36 page loads watched
PASS   all: no request to a host other than 127.0.0.1 in any scenario                          1128 requests recorded
PASS   all: no missing or failed file from the stage server                                    

PASS 119   INFO 6
```

## The final table, Chromium (copy of `out/checks/results-chromium.txt`)

```
Fah Sai stage checks, 2026-12-26T20:48:52.909Z
stage http://127.0.0.1:4293/ (stage/serve.mjs --port 4293 (started by capture, stopped at the end)), Chromium 161.0.8219.4

RESULT CHECK                                                                                   DETAIL
---------------------------------------------------------------------------------------------------------------------------------------
PASS   hooks: body[data-ready] becomes "1"                                                     
PASS   hooks: window.__stage has goto, next, prev, play, stop, state                           also: details, replayReveal, restart
PASS   hooks: state() returns {scene, playing, sensor, details} with sensible values           {"scene":1,"playing":false,"sensor":"recorded","details":false}
PASS   hooks: data-testid present: sensor-status, sensor-pm25, sensor-time, scene-title, disclosure, details, progress {"sensor-status":1,"sensor-pm25":1,"sensor-time":1,"scene-title":1,"disclosure":1,"details":1,"progress":1}
PASS   hooks: __stage.goto / next / prev / play / stop work                                    {"goto3":3,"ds3":"3","next":4,"prev":3,"play":true,"stop":false,"after":1}
PASS   hooks: ?scene=1 starts on scene 1                                                       body[data-scene]="1"
PASS   hooks: ?scene=2 starts on scene 2                                                       body[data-scene]="2"
PASS   hooks: ?scene=3 starts on scene 3                                                       body[data-scene]="3"
PASS   hooks: ?scene=4 starts on scene 4                                                       body[data-scene]="4"
PASS   hooks: ?autoplay=1 starts the timed journey                                             {"scene":1,"playing":true,"sensor":"recorded","details":false,"ds":{"scene":"1","sensor":"recorded","ready":"1","playing":"1"}}
PASS   hooks: ?nosensor=1 never contacts a bridge (5 s watched)                                sensor="recorded", 27 requests, all to the stage
PASS   hooks: without ?capture=1 the tag RECORDED DEMONSTRATION is not shown                   
PASS   hooks: ?capture=1 shows the tag RECORDED DEMONSTRATION on every scene                   scene 1: 28px at 1356,1028; scene 2: 28px at 1356,1028; scene 3: 28px at 1356,1028; scene 4: 28px at 1356,1028
PASS   hooks: ?capture=1 hides the cursor                                                      cursor (body, centre element, html) on scene 1: none, none, auto
INFO   keys: P pressed on scene 4                                                              the journey starts on scene 1 (the app's documented choice: from the last scene at rest it starts from the top)
INFO   keys: R restart: what it does besides going to scene 1                                  after R from scene 4 with details open: playing=false, details="(absent)"
PASS   keys: ArrowRight next, from every scene                                                 4 ok
PASS   keys: Space next, from every scene                                                      4 ok
PASS   keys: PageDown next, from every scene                                                   4 ok
PASS   keys: ArrowLeft previous, from every scene                                              4 ok
PASS   keys: PageUp previous, from every scene                                                 4 ok
PASS   keys: 1 to 4 jump, from every scene                                                     16 ok
PASS   keys: p play or stop, from every scene                                                  4 ok
PASS   keys: P play or stop, from every scene                                                  4 ok
PASS   keys: d details, from every scene                                                       4 ok
PASS   keys: D details, from every scene                                                       4 ok
PASS   keys: Escape closes details, from every scene                                           8 ok
PASS   keys: r restart, from every scene                                                       4 ok
PASS   keys: R restart, from every scene                                                       4 ok
PASS   keys: f full screen, from every scene                                                   4 ok
PASS   keys: F full screen, from every scene                                                   4 ok
INFO   keys: full screen is requested on                                                       html (the request is intercepted here: a headless browser has no full screen)
PASS   keys: no console error or uncaught exception during the keyboard run                    
PASS   offline: page loads with every host but 127.0.0.1 blocked (default address)             
PASS   offline: all four scenes render offline (default address)                               1: "The station" 28 texts, 0 pictures (+0 in details); 2: "What the satellite sees" 22 texts, 3 pictures (+12 in details); 3: "Two villages, two outcomes" 35 texts, 4 pictures (+8 in details); 4: "The receipt" 34 texts, 0 pictures (+0 in details)
PASS   offline: no request to any other host (default address)                                 53 requests, hosts: 127.0.0.1:4293, 127.0.0.1:8787
PASS   offline: no missing file (default address)                                              
PASS   offline: no console error or uncaught exception (default address)                       
PASS   offline: page loads with every host but 127.0.0.1 blocked (?nosensor=1)                 
PASS   offline: all four scenes render offline (?nosensor=1)                                   1: "The station" 28 texts, 0 pictures (+0 in details); 2: "What the satellite sees" 22 texts, 3 pictures (+12 in details); 3: "Two villages, two outcomes" 35 texts, 4 pictures (+8 in details); 4: "The receipt" 34 texts, 0 pictures (+0 in details)
PASS   offline: no request to any other host (?nosensor=1)                                     39 requests, hosts: 127.0.0.1:4293
PASS   offline: no missing file (?nosensor=1)                                                  
PASS   offline: no console error or uncaught exception (?nosensor=1)                           
PASS   sensor: no bridge (bridge unreachable): the page says recorded                          data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: no bridge (bridge unreachable): shows the recording's real date and times, not today's status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: no bridge (bridge unreachable): says "sensor not connected now"                 
PASS   sensor: no bridge (bridge unreachable): the PM2.5 number is a value from the recording  shows "11"; the recording holds 8, 9, 10, 11, 12, 13, 14, 15
PASS   sensor: no bridge (bridge unreachable): no console error or uncaught exception          
PASS   sensor: no bridge (?nosensor=1): the page says recorded                                 data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: no bridge (?nosensor=1): shows the recording's real date and times, not today's status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: no bridge (?nosensor=1): says "sensor not connected now"                        
PASS   sensor: no bridge (?nosensor=1): the PM2.5 number is a value from the recording         shows "11"; the recording holds 8, 9, 10, 11, 12, 13, 14, 15
PASS   sensor: no bridge (?nosensor=1): no console error or uncaught exception                 
PASS   sensor: bridge on 8787 answers "stale": the page says recorded, not live                data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: bridge on 8787 answers "stale": shows the recording's real date and times       status "RECORDED 26 Dec 2026 sensor not connected now", time "26 Dec 2026, 22:06:16 ICT": 26 Dec 2026 shown
PASS   sensor: with no ?station the page asks 127.0.0.1:8787                                   
PASS   sensor: stale bridge: no console error or uncaught exception                            
PASS   sensor: replay bridge: the page says replay                                             data-sensor="replay" (the bridge sends mode "replay" with fixture true)
PASS   sensor: replay bridge: labelled RECORDED, never live or simulated                       status "RECORDED replayed by the bridge"
PASS   sensor: replay bridge: the sample time or period shows 26 Dec 2026, not today's date or the current time status "RECORDED replayed by the bridge", time "26 Dec 2026, 21:36 to 22:39 ICT": 26 Dec 2026 shown
PASS   sensor: replay bridge: still so after two more readings                                 status "RECORDED replayed by the bridge", time "26 Dec 2026, 21:36 to 22:39 ICT": 26 Dec 2026 shown
PASS   sensor: replay bridge: the number shown is a recorded value                             shows "10", bridge had 10 then 10
PASS   sensor: replay bridge: no console error or uncaught exception                           
PASS   sensor: simulated bridge: the page says simulated                                       data-sensor="simulated"
PASS   sensor: simulated bridge: labelled "SIMULATED, not a measurement"                       status "SIMULATED, not a measurement"
PASS   sensor: simulated bridge: the number is not shown as a reading                          number and unit read "12 µg/m³, simulated" (simulator value 12); drawn differently from a reading: true (rgba(0, 0, 0, 0) | rgba(0, 0, 0, 0) | 4px | 1 against rgb(243, 246, 245) | rgb(243, 246, 245) | 0px | 1); "simulated" beside the number: true; see out/che…
PASS   sensor: simulated bridge: temperature and humidity are not shown as readings either     "Temperature, simulated 20.2 °C Humidity, simulated 40 %" with the word simulated beside it
PASS   sensor: simulated bridge: no console error or uncaught exception                        
PASS   sensor: live-payload stand-in: the page says live                                       data-sensor="live", status "LIVE"
PASS   sensor: live-payload stand-in: shows the payload's PM2.5 (11)                           shows "11"
PASS   sensor: live-payload stand-in: shows the sample time (now)                              time "27 Dec 2026, 03:46:02 ICT", now 03:45/20:45/03:46/20:46/03:47/20:47
PASS   sensor: live-payload stand-in: derived gases are not shown                              
PASS   sensor: live-payload stand-in: no console error or uncaught exception                   
PASS   sensor: live-payload stand-in with quality.ok false: the value is not headlined         data-sensor="live", PM2.5 element "–", status "LIVE reading set aside: stuck"
PASS   sensor: quality.ok false: no console error or uncaught exception                        
PASS   sensor: bridge says "stale" with an age under 6 s (just restarted or unplugged): recorded, not live data-sensor="recorded", status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: bridge that accepts the connection and never answers: page ready, recorded, no error ready after 1.6 s, data-sensor="recorded"
PASS   sensor: bridge that answers 500 with text: page ready, recorded, no error               ready after 0.1 s, data-sensor="recorded"
PASS   sensor: bridge that answers 200 with something that is not JSON: page ready, recorded, no error ready after 0.1 s, data-sensor="recorded"
PASS   sensor: bridge that answers with an empty object: page ready, recorded, no error        ready after 0.1 s, data-sensor="recorded"
PASS   sensor: bridge that has no data yet (state "no_data", record null): page ready, recorded, no error ready after 0.1 s, data-sensor="recorded"
PASS   sensor: replay appears mid-run: state changes to replay within 6 s, no reload           was "recorded", became "replay" after 1.8 s
PASS   sensor: replay disappears mid-run: state changes to recorded within 6 s, no reload      became "recorded" after 1.5 s, same page true, status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: replay appears and disappears: no console error or uncaught exception           (0 browser notices of failed fetches to the station address, not counted)
PASS   sensor: live-payload-stand-in appears mid-run: state changes to live within 6 s, no reload was "recorded", became "live" after 1.9 s
PASS   sensor: live-payload-stand-in disappears mid-run: state changes to recorded within 6 s, no reload became "recorded" after 1.5 s, same page true, status "RECORDED 26 Dec 2026 sensor not connected now"
PASS   sensor: live-payload-stand-in appears and disappears: no console error or uncaught exception (0 browser notices of failed fetches to the station address, not counted)
PASS   honesty: scene 2: the example plot's tag is present                                     "Example plot"
PASS   honesty: scene 2: the example is labelled as a different plot with no agreement and no payment no agreement said, no payment said, different plot or not a village said
PASS   honesty: scene 4: the own-jurors sentence is on screen without opening details          "Our own test wallet held all three votes"
PASS   honesty: scene 4: the after-the-ruling sentence is on screen without opening details    "Pictures and the AI note were added after the ruling"
PASS   honesty: scene 4: says the money is test money on a test network                        eceipt Fah Sai 4 / 4 Settlement · Village B · agreement 2 7 test USDC from the escrow back to the funder Transaction 0x5080cf37…4
PASS   honesty: the disclosure line is visible on every scene                                  1: 28px, opacity 1; 2: 28px, opacity 1; 3: 28px, opacity 1; 4: 28px, opacity 1
INFO   honesty: the disclosure line: text                                                      "Prototype on a test network · test money · invented villages · real satellite data"
PASS   honesty: the disclosure line names test money and invented villages                     
PASS   honesty: "21 March" never appears in any scene or details layer                         looked at all text and attributes, shown or hidden, in 24 views (every scene and every page of every details layer, twice)
PASS   honesty: "23.5" never appears in any scene or details layer                             looked at all text and attributes, shown or hidden, in 24 views (every scene and every page of every details layer, twice)
PASS   honesty: 21 March in another form never appears                                         
PASS   honesty: 24 March (the mock's second picture) never appears                             
PASS   layout: no text smaller than 28 px on the main scenes at 1920 x 1080                    smallest per scene: 28, 28, 28, 28 px
PASS   layout: no element overflows the 1920 x 1080 stage (scenes and details)                 
PASS   layout: no element overflows at 1280 x 720                                              
PASS   layout: no text cut off by its box on the main scenes                                   
PASS   layout: no text drawn on top of other text, no card over another card (scenes and details, 1920 x 1080) 
PASS   layout: no text runs out of its card, or lies across a card it does not belong to (scenes and details, 1920 x 1080) 
PASS   layout: no text cut off by its box in the details layer                                 
INFO   layout: smallest text in the details layer (as on a 1920 x 1080 stage)                  28 px over 16 details pages (the 28 px rule is for the main scenes)
INFO   layout: smallest text at 1280 x 720                                                     18.7, 18.7, 18.7, 18.7 px per scene
PASS   statelayout: scene 1 and its details fit in the recorded state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the replay state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the simulated state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the live (live-payload stand-in) state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   statelayout: scene 1 and its details fit in the live with the reading set aside (stand-in, quality not ok) state (nothing outside, cut or overlapping, no text under 28 px) 
PASS   journey: scenes come in the order 1, 2, 3, 4                                            scene start times 0.00, 12.00, 26.02, 39.02 s
PASS   journey: scene durations 12, 14, 13, 13 s (each within 1 s)                             measured 12.00, 14.02, 13.00, 13.00 s
PASS   journey: the journey takes 52 s (within 2 s)                                            measured 52.02 s from play to stop
PASS   journey: it then rests on scene 4                                                       3.5 s after the end: {"scene":4,"playing":false,"sensor":"recorded","details":false,"ds":{"scene":"4","sensor":"recorded","ready":"1"}}
PASS   journey: no console error or uncaught exception during the journey                      
PASS   hooks: body[data-scene] took only documented values                                     seen: "1", "3", "4", "2"
PASS   hooks: body[data-ready] took only documented values                                     seen: "(absent)", "1"
PASS   hooks: body[data-sensor] took only documented values                                    seen: "recorded", "replay", "simulated", "live"
PASS   hooks: body[data-details] took only documented values                                   seen: "(absent)", "1"
PASS   all: no console error or uncaught exception in any scenario                             36 page loads watched
PASS   all: no request to a host other than 127.0.0.1 in any scenario                          1140 requests recorded
PASS   all: no missing or failed file from the stage server                                    

PASS 119   INFO 6
```

## The three forced-font tables, last lines

```
results-chromium-arial.txt   stage http://127.0.0.1:4333/ (stage/serve.mjs --port 4333 (started by capture, stopped at the end)), Chromium 161.0.8219.4, sans font forced to arial by the test
                              PASS 30   INFO 3
results-chromium-arial-plus-3.txt   stage http://127.0.0.1:4333/ (stage/serve.mjs --port 4333 (started by capture, stopped at the end)), Chromium 161.0.8219.4, sans font forced to arial+3 by the test
                              PASS 30   INFO 3
results-chromium-verdana.txt   stage http://127.0.0.1:4333/ (stage/serve.mjs --port 4333 (started by capture, stopped at the end)), Chromium 161.0.8219.4, sans font forced to verdana by the test
                              PASS 30   INFO 3
```
