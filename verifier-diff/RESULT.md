# Verifier diff: his `verifier/check.js` against our `evidence-lab/src/rule.js`

Run on 26 Dec 2026, about 21:13 to 21:30 ICT (14:13 to 14:30 UTC). Everything below was observed by running, unless it says "by reading".

## Result

**10 of 10 live inputs match on every compared field. 5,000 of 5,000 made-up inputs match. No mismatch was found.**

- The 8 inputs asked for (3 public plots, 5 scan cells) and 2 extra scan cells: his real `check.js` gave the same result, fire points, scar pair, scar share, `found`, list of image dates and rule constants as our recorded output.
- For the 3 public plots, his `before.png` and `after.png` are byte-for-byte the same files as our `truecolor_<date>.png`.
- The satellite catalogue returned the same scene list during this run as the one in our cache, for all 10 inputs, so the comparison was on the same scenes.
- All 10 runs of his code finished on the first try. Nothing failed and nothing was left out.

One behaviour differs by design and is not a mismatch here: a failed band read (see "Things to know", item 1).

## Table

"Ours" for a plot is `evidence-lab/out/<id>/analysis.json`. "Ours" for a scan cell is its row in `evidence-lab/out/scan/scan-summary.json`, plus the list of image dates in `evidence-lab/cache/scan/<cell>_<lon>_<lat>.json`.

| Input | His result | Ours (result, reason) | Fire points, scar pair and images in his file | Fields compared | Match | Differing fields (his / ours) |
|---|---|---|---|---|---|---|
| plot `plot-c` | unclear | unclear (fire_no_scar) | 2 fire points; scar 10% 2025-03-04 to 2025-03-07, found false; 37 images | 12 | yes | none |
| plot `public-clean` | clean | clean | 0 fire points; scar 0.3% 2025-02-07 to 2025-02-12, found false; 19 images | 12 | yes | none |
| plot `public-burned` | burned | burned | 1 fire point; scar 94.5% 2025-02-22 to 2025-02-27, found true; 39 images | 12 | yes | none |
| scan cell `f01` (98.366, 18.318) | unclear | unclear (fire_no_scar) | 2 fire points; scar 10% 2025-03-04 to 2025-03-07, found false; 37 images | 10 | yes | none |
| scan cell `f02` (98.322, 18.346) | unclear | unclear (fire_no_scar) | 1 fire point; scar 0.3% 2025-05-03 to 2025-05-06, found false; 38 images | 10 | yes | none |
| scan cell `f03` (98.326, 18.35) | unclear | unclear (fire_no_scar) | 2 fire points; scar 4.8% 2025-02-27 to 2025-03-02, found false; 36 images | 10 | yes | none |
| scan cell `n01` (98.478, 18.314) | clean | clean | 0 fire points; scar 0.3% 2025-02-07 to 2025-02-12, found false; 19 images | 10 | yes | none |
| scan cell `n02` (98.37, 18.33) | clean | clean | 0 fire points; scar 12.3% 2025-02-05 to 2025-02-07, found false; 35 images | 10 | yes | none |
| extra: scan cell `f08` (98.342, 18.706) | unclear | unclear (fire_no_scar) | 1 fire point; scar 3.8% 2025-04-01 to 2025-04-06, found false; 40 images | 10 | yes | none |
| extra: scan cell `n05` (98.378, 18.358) | clean | clean | 0 fire points; scar 7.8% 2025-02-10 to 2025-02-12, found false; 37 images | 10 | yes | none |

Fields compared for a plot (12): result; fire points (date, time, confidence, radiative power, in order); scar (`sharePct`, before, after, `found`); `sharePct` against our rounded `share_rule`; image dates in order; rule constants with key order; picture dates; plot id, name and season; `plotHash` against the sha256 of our plot file; our unclear reason against the reason his file implies; pixels of `before.png`; pixels of `after.png`.

Fields compared for a scan cell (10): result; unclear reason; number of fire points; `sharePct`; pair dates; `found`; number of images; image dates in order; rule constants; picture dates.

Notes on the inputs:

- `f01` is the same point as `plot-c`, and `n01` is the same point as `public-clean` (the scan chose those plots from those cells). So the 10 inputs are 8 different places. That is why two extra cells were added. `f08` and `n05` were picked because their recorded share is not a multiple of 1/400, so fewer than 400 pixels were compared in the kept pair.
- Plot files: the three public plot files already have every field his code reads (`id`, `name`, `area`, `lon`, `lat`, `seasonStart`, `seasonEnd`). They were copied unchanged; his `plotHash` equals the sha256 of our file. The scan's own plot object has no `name` and no `area`, so **I added `name` and `area` to the scan-cell plot files** (`plots-used/scan-*.json`). His code only copies those two into the evidence file; they do not enter the rule.
- The ids `village-a` and `village-b` were never used. No private plot was run, located or compared.
- Live results covered: burned 1, clean 4 runs (3 places), unclear 5 runs (4 places). Every live "unclear" is the same kind (fire point, no scar). The other kinds of "unclear", ties and the exact-threshold cases appear only in the made-up inputs below.

## Our side changed while this ran

Another session regenerated our outputs three times and edited `src/rule.js`, `src/analyse.js` and `src/scan.js` during this run. The comparison was repeated after each change, and every pass matched:

| Pass (UTC) | Our outputs generated at | Inputs compared | Result |
|---|---|---|---|
| 14:21:27 (`compare-first-pass.json`) | plots 14:13:10 to 14:13:12, scan 14:13:09 | 3 plots, f01 | all match |
| about 14:23:30 (screen output only) | plots 14:22:02 to 14:22:04, scan 14:13:09 | 3 plots, f01, f02, f03 | all match |
| 14:25:30 (screen output only) | plots 14:24:52 to 14:24:54, scan 14:24:51 | 3 plots, 5 cells | all match |
| 14:27:14 (`compare-pass-1427.json`) and again 14:29:39 (`compare.json`, final) | plots 14:25:32 to 14:25:33, scan 14:25:30 | 3 plots, 7 cells | all match |

Files the final pass used (sha256):

- his `verifier/check.js` `0x4ca01834…a532c`, `verifier/lib.js` `0xe8ea4f84…fa33` (commit `1b1f6f8b0965ea2ff5c0862d2231ba5f4d610096`; the same hashes as `wt-evidence/verifier/`)
- our `src/rule.js` `0x5851d9ee…f1b6`, `src/analyse.js` `0x2a98e2a7…c2ca`, `src/cache.js` `0xd9b3ce85…57fa`, `src/scan.js` `0xd5b289eb…67ec`
- our `out/plot-c/analysis.json` `0xc7549a72…7b06`, `out/public-clean/analysis.json` `0x0962a7c4…b75a`, `out/public-burned/analysis.json` `0x907c88b6…2d5f`, `out/scan/scan-summary.json` `0xf6540bc0…c078`
- FIRMS file `viirs-snpp_2025_Thailand.csv` `8230e325…a41f`, the same on both sides

`src/rule.js` changed at 21:24:30 ICT (from sha256 `f17a37eb…744f`, 142 lines, to `5851d9ee…f1b6`, 146 lines). I read both versions in full: the change is two comments about the fire-point distance test; I saw no changed code line. The made-up-input test was run once against each version, with the same outcome. If our files change again after 14:29:39 UTC, re-run `node compare.js` (2 seconds, no network).

## Made-up inputs: his real `check()` against our `rule.js`, no network

`fuzz.js` loads his unchanged `check.js` from the throwaway copy and replaces, in memory only, the three data helpers it takes from `lib.js` (`fires`, `scenes`, `readBox`) with stubs. The stubs give the same made-up fire points, scene list and band values to his `check()` and to our `rule.evaluate()`. Neither side's code is edited. His `check()` still writes its evidence file, into `<throwaway copy>/evidence/fuzz-tmp/`.

- **5,000 trials, 5,000 match, 0 mismatch, his code never threw** (seed 1; results: 302 burned, 258 clean, 4,440 unclear). Compared per trial: result, fire points, scar, image dates, rule constants, picture dates.
- Number of trials that exercised each edge:

| Edge | Trials |
|---|---|
| pair skipped because the gap is over 35 days | 2,107 |
| pair with a gap of exactly 35 days | 870 |
| tie: the largest share occurs in two or more pairs | 416 |
| scar share exactly 0.2 (80 of 400 pixels) | 240 |
| scar found | 1,559 |
| scar and fire points, none matched | 221 |
| scar, some fire points matched and some not | 72 |
| 5 or 6 images used | 1,035 |
| clear share exactly 0.8 | 318 |
| image left out for cloud | 1,853 |
| a band outside the tile (`readBox` gives null) | 401 |
| both values of the reflectance offset flag in one trial | 3,211 |
| fire point rejected (distance or season) | 3,165 |
| fire point counted | 1,691 |

- Does the test notice a wrong copy? Each trial was repeated with one constant of our rule changed in memory. Every wrong copy was caught: fire distance 391 m in 1,456 trials, clear share 0.8025 in 318, maximum gap 34 days in 333, scar after-value 0.05 in 363, scar share 0.2025 in 252, scar drop 0.30 in 206, minimum images 5 in 184, match window 21 days in 18.

## Step 1: places where the two could differ, by reading

His code: `verifier/check.js` (136 lines) and `verifier/lib.js` (73 lines). Ours: `evidence-lab/src/rule.js`, `src/cache.js`, `src/analyse.js`, `src/scan.js`.

| # | Place | His | Ours | Same? |
|---|---|---|---|---|
| 1 | Rule constants | `RULES`, check.js lines 13 to 23 | `RULES`, rule.js lines 6 to 16: same 9 keys, order and values | same (also compared in every run) |
| 2 | Clear-pixel classes | `{4,5,6,7}`, line 24 | `{4,5,6,7}`, rule.js line 17 | same |
| 3 | Reflectance offset branch | `boa_offset_applied ? 0 : -1000`, floor of 1, zero values skipped, lines 32 to 41 | same expressions, rule.js lines 22 to 31 | same. The live scene lists hold both values of the flag, so both branches ran on real data |
| 4 | Plot centre and box | snap to 20 m, 200 m each side, lines 70 to 72 | `plotBox`, rule.js lines 36 to 40 | same |
| 5 | Fire test | season by text comparison of dates; larger of east and north offset from the snapped centre at most 390 m (a square, so up to about 550 m at a corner), lines 74 to 78 | `firePointsInRadius`, rule.js lines 47 to 53 | same. For `plot-c` both sides count the same two fire points; our file gives the distance of one of them as 448 m |
| 6 | Fire file and year | year of `seasonStart` only; columns latitude, longitude, acq_date, acq_time, confidence, frp | calls his `fires()` and adds `scan`, `track`, `satellite`, `daynight` to each row (cache.js lines 168 to 196) | same rows, same order |
| 7 | Scene filter | his `scenes()`: under 40% cloud, limit 200, UTM zone 47 only, sorted by time, first scene of each day | calls his `scenes()` and keeps the answer on disk, keyed by point and season (cache.js lines 145 to 157) | same function. A stale cache could differ from the live catalogue; checked here, identical for all 10 inputs |
| 8 | Band read | his `readBox()`, live each time | calls his `readBox()` and keeps the bytes on disk with a sha256 (cache.js lines 94 to 119) | same function. A stale cache could differ; the live runs here show it does not for these inputs |
| 9 | Image used or not | clear share at least 0.8, in scene order, one after another, lines 81 to 84 | same test; reads run in parallel but the order of the list is kept (rule.js lines 116 to 132) | same |
| 10 | Pair loop and gap | consecutive used images, skipped when more than 35 days apart, lines 87 to 98 | `decide`, rule.js lines 73 to 83 | same |
| 11 | Best pair on ties | `share > scar.share`: the earliest pair with the largest share is kept, line 97 | same comparison, rule.js line 82 | same (416 made-up trials had a tie) |
| 12 | Scar, match, result | lines 100 to 105 | rule.js lines 85 to 90 | same expressions |
| 13 | Rounding | `sharePct = +(share * 100).toFixed(1)`, line 120 | scan: `scar_share_pct`, the same formula. `analysis.json`: no percent; `share_rule` rounded to 4 decimals, plus `rule_pixels` and `compared_pixels` | same value when rebuilt from the two pixel counts. See "Things to know", item 2 |
| 14 | Date handling | `days()` on date text; pair dates and fire dates compared as text | same `days()`; `dayNumber()` in analyse.js is used only for our quality warnings | same |
| 15 | Order of fire points in the output | file order | rule points first, in file order, then context points marked `used_by_rule: false` | same for the points the rule used |
| 16 | **A failed read, or a scene without one of the bands** | no try/catch: the run stops and no evidence file is written | recorded as `read_error`, the scene is left out, a result is still returned (rule.js lines 120 to 124) | **differs**, by design and documented in rule.js. See "Things to know", item 1 |
| 17 | Pictures | true colour of the kept pair, 400 m margin, zoom 4, yellow outline, lines 45 to 65 | `render.truecolor` | same: 6 of 6 pictures byte-identical |
| 18 | Plot file checks | none | needs `id`, `name`, `lon`, `lat`, season; id pattern; `--public` needs `"public": true`; does not need `area` | ours is stricter; no effect on the rule |
| 19 | Libraries and Node | geotiff 3.0.5, proj4 2.23.0, pngjs 7.0.0, Node v26.5.1 | the same versions, Node v26.5.1 | same |

## Things to know (not mismatches)

1. **Failed read.** Experiment `read-failure.js` (made-up data, 7 images 20 days apart, a full burn and one fire point): with all reads working, both sides say `burned`. With one read of the image just before the burn failing, his `check()` throws and writes no file; ours returns `unclear (fire_no_scar)` with 6 images and `read_errors: 1`. So a read error on our side can turn a result into a different one. In the outputs compared here the count is zero everywhere: `excluded_read_error` is 0 in all three `analysis.json` files and `cells_with_read_errors` is empty in the scan. Anything that shows our result should also show that count.
2. **Percent from `share_rule`.** `analysis.json` has no `sharePct`. Rebuilding it from `share_rule` (4 decimals) is a double rounding. Counted over every possible pair of pixel counts with 240 to 400 compared pixels: 2,401 of 51,681 combinations give a percent that is 0.1 away from his. With all 400 pixels compared (the three plots here) it never happens. A consumer should use `rule_pixels / compared_pixels`, or `analysis.json` should carry the percent as the scan does.
3. The check covers one Sentinel-2 zone, one season and one FIRMS year (Chiang Mai box, 1 January to 31 May 2025).

## What I could not run

- Nothing failed. Not run on purpose: the private plots (forbidden), and our own `analyse.js` and `scan.js` (read-only for me). The live comparison is therefore against our recorded outputs, as regenerated by the other session, and the made-up-input test calls our `rule.js` directly.

## Files here

- `run-his.sh` runs his `check.js` in the throwaway copy with up to 6 tries; `his/<id>/` holds his `evidence.json`, `before.png`, `after.png`; `logs/` holds his screen output and `runs.log`
- `plots-used/` the 10 plot files given to his code
- `compare.js` writes `compare.json` and `table.md`; `compare-first-pass.json` and `compare-pass-1427.json` are earlier passes
- `scene-lists.js` writes `scene-lists.json`
- `fuzz.js` writes `fuzz-result.json`; `read-failure.js` writes `read-failure-result.json`

## Commands to re-run

```sh
source ~/.nvm/nvm.sh && nvm use 26
T=/tmp/fahsai-scratch/testcopy
R=/path/to/fahsai-build/wt-integration/verifier-diff
B=/path/to/fahsai-build

# only if the throwaway copy is gone
git clone $B/upstream $T && (cd $T && npm ci --omit=dev)

# FIRMS file and plot files into the throwaway copy
mkdir -p $T/data/raw $T/diff-plots
cp $B/wt-evidence/data/raw/viirs-snpp_2025_Thailand.csv $T/data/raw/
cp $R/plots-used/*.json $T/diff-plots/

# his check.js, inside the throwaway copy only, two at a time (about 1 to 2 minutes per plot, network needed)
cd $R
for pair in "plot-c public-clean" "public-burned scan-f01" "scan-f02 scan-f03" "scan-n01 scan-n02" "scan-f08 scan-n05"; do
  set -- $pair; ./run-his.sh $1 & ./run-his.sh $2 & wait
done

node compare.js          # field-by-field comparison, no network, 2 seconds
node scene-lists.js      # live scene list against our cached scene list, 10 search requests
node fuzz.js 5000 1      # made-up inputs, no network, about 90 seconds
node read-failure.js     # the failed-read experiment, no network
```

`run-his.sh` refuses the ids `village-a` and `village-b` and refuses to run if the copy's path is one of our working trees or `upstream/`.
