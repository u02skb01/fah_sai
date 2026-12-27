# evidence-lab

Re-runs the Fah Sai burn rule on real satellite data and shows what the rule saw: infrared pictures, the numbers behind the result, and the gaps in the data.

- The satellite data is from the **2025 season** (1 January to 31 May 2025). Nothing here relates to the live air sensor at the venue.
- Villages and participants are invented. The satellite data is real.
- The rule is a copy of `verifier/check.js` (upstream `1b1f6f8`). This package never loads that file and never writes outside `evidence-lab/`.

## Run

```sh
source ~/.nvm/nvm.sh && nvm use 26
npm ci --omit=dev                                    # at the repository root; geotiff, pngjs, proj4

node evidence-lab/src/scan.js                        # the pre-registered sample, Plot C, the public examples, out/index.json
node evidence-lab/src/analyse.js evidence-lab/plots/plot-c.json --public     # one public plot
node evidence-lab/src/analyse.js data/private/village-b.json                 # a private plot: never with --public
node evidence-lab/src/analyse.js --index             # rewrite out/index.json only
node --test "evidence-lab/test/*.test.js"            # tests; no network needed
```

`FAHSAI_OFFLINE=1` in front of any command forbids the network: everything must come from the cache. A rerun from the cache gives the same picture bytes. `scan.js --half` halves both sample sizes and records that; `--sample-only` lists the sample and runs nothing.

The region products in `out/region/` come from `src/region.js`, which another session owns.

## What is in `out/`

| Path | What it is |
|---|---|
| `plot-c/` | The contestable plot: the first cell in sample order that the rule calls `unclear`. Public coordinates. |
| `public-clean/` | The first cell in sample order that the rule calls `clean`. Public. |
| `public-burned/` | **Not part of the sample.** No sampled cell came out `burned`, so one clear case was picked on purpose (strongest fire points first) and is labelled as such. It is mostly tree cover, not a crop field. |
| `scan/scan-summary.json` | The selection rule in words, every sampled cell with its result, and the counts. |
| `index.json` | List of the above. |

Each plot folder holds `analysis.json` (schema `fahsai.analysis/1`) and pictures of the image pair the rule kept:

| Picture | Meaning |
|---|---|
| `truecolor_<date>.png` | What the eye would see. Same loop as the upstream pictures. A burn is hard to see here. |
| `falsecolor_<date>.png` | Red = short-wave infrared, green = near infrared, blue = red light. One fixed stretch for all dates and plots. Plants look green, a fresh burn dark red-brown, flames bright orange. |
| `nbr_<date>.png` | Normalised Burn Ratio on a fixed ramp from −0.5 to 0.9. Striped grey = cloud, shadow or no data. |
| `dnbr_<before>_<after>.png` | Burn ratio before minus after. Orange-brown = it fell. The legend marks the rule's 0.27. No severity classes. |

Pictures are 1,200 m across; the yellow square is the 400 m plot. All are computed from band values.

## Result of the scan (26 Dec 2026)

- 148 cropland cells in the box. Only 11 have 1 or 2 fire points within 300 m, so the `fire` group has 11 cells, not 24. The `none` group has 12.
- `fire` group: 0 burned, 0 clean, **11 unclear**, all for the reason `fire_no_scar`. `none` group: **12 clean**.
- Plot C is sample cell `f01`: two fire points that the rule counts, both on 29 March, and a scar on 10% of the plot (one field) three weeks earlier. The rule needs 20%. One of the two fire points is 448 m from the plot centre in a straight line; it counts because the rule's fire test is a square (see below).
- The sample is not random over all cropland and says nothing about the rule's accuracy. No ground truth exists for any cell.

## Village A and B

Their plot files are private and were not available. When `data/private/village-a.json` and `village-b.json` exist, run `analyse.js` on each **without** `--public`. The output then:

- checks that the file's SHA-256 equals `plotHash` in `evidence/<id>/evidence.json`, recomputes the rule, and compares `result`, `firePoints`, `burnScar`, `imagesUsed` and the pictures' pixels. `onchain_evidence.reproduced` says `match`, or `mismatch` with each difference. The committed evidence is only read.
- holds no coordinates, boxes, footprints or file addresses. `--public` is refused for these plots.
- **withholds fire-point offsets** (`offset_m` and `distance_m` are `null`, `offset_withheld` is `true`). The fire file is public, so an offset from a fire point would give the plot centre away. `--with-fire-offsets` adds them if the owner of the plot decides so.

Coordinates being withheld does not make a plot impossible to find: pictures and statistics come from public data and could be matched to a place.

## Fields beyond the shared contract

`fire_points` also lists, for public plots only and with `used_by_rule: false`, the detections within 1.5 km (straight line) that the rule does not count: VIIRS S-NPP outside the rule's square, VIIRS NOAA-20, MODIS Terra and Aqua. A private analysis lists only the rule's own fire points.

Further additions: `rule.fire_test`, `rule.trace[3]` (`fire_points_in_radius`, the number of fire points the rule counts), `fire_points[].rule_offset_m`, `pair.dnbr.rule_pixels` and `compared_pixels`, `pair_series` (every consecutive pair and its share), `fire_points[].matched_to_scar`, `fire_point_pairs` (the clear images just before and after each fire point, with their own pictures), `quality.excluded_outside_tile`, `excluded_read_error`, `warning_thresholds`, and the gap keys below. Histogram edges run from −2 to 2 so that no pixel is dropped. In `rule.trace`, `pass` only means the value reaches the threshold.

Statistics: median and percentiles use linear interpolation between ranks, over clear pixels of the plot.

### The fire test is a square, not a circle

The rule counts a fire point when its east and north offsets from the plot centre are **both** 390 m or less. That is a square 780 m across, so a counted fire point can be up to about 550 m from the centre at a corner. This is what `verifier/check.js` does and it is copied unchanged; `fireRadiusM` and `fire_points_in_radius` keep upstream's word "radius".

- `rule.fire_test` is `"square_max_offset"`: the machine-readable form of the sentence above.
- `fire_points[].rule_offset_m` is the larger of the two offsets, the figure the rule compares with 390. `used_by_rule` is true for a VIIRS S-NPP point in season when it is 390 or less.
- `fire_points[].distance_m` is the straight-line distance. The rule does not use it.

The juror policy (`docs/dispute-policy.md`, fixed on IPFS) words the same threshold as "within 390 m of the plot centre", which reads as a circle. The number agrees, the shape does not. This is reported and nothing was changed.

### Gaps without a clear image (`quality`)

Each figure is the difference between two dates, in days. A "used image" is a scene with `used: true`.

| Key | Meaning |
|---|---|
| `max_gap_days` | Longest gap between two used images. `null` with fewer than two. |
| `uncovered_at_season_start_days` | From the season start to the first used image. `null` with none. |
| `uncovered_at_season_end_days` | From the last used image to the season end. `null` with none. |
| `longest_uncovered_days` | The largest of the three. With no used image: the whole season. |
| `longest_uncovered` | `{from, to, kind}` of that stretch. `kind` is `between_images`, `season_start`, `season_end` or `whole_season`. With equal lengths, in that order. |

The `long_gap` warning appears exactly when `longest_uncovered_days` is over 15. Its `days` and `kind` equal `longest_uncovered_days` and `longest_uncovered.kind`, its text quotes the four figures above and no other, and `count` is the number of stretches over 15 days.

### Keys that can be `null`

| Key | When |
|---|---|
| `onchain_evidence` | The plot has no record on chain (every public plot). |
| `rule.unclear_reason` | The result is `burned` or `clean`. |
| `rule.trace[1].value` (`scar_share`) | No image pair could be compared. |
| `pair` | No image pair could be compared: fewer than two used images, or none within 35 days of each other. `images` is then empty. |
| `scenes[].excluded_reason` | The scene was used. |
| `scenes[].nbr` | The scene has no clear pixel on the plot, lies outside the tile, or could not be read. |
| `scenes[].clear_share` | The scene lies outside the tile or could not be read. |
| `fire_points[].offset_m`, `distance_m`, `rule_offset_m` | Withheld for a private plot (`offset_withheld: true`). |
| `fire_points[].scan_km`, `track_km` | The fire file gives no pixel size. Does not occur with FIRMS files. |
| `quality.max_gap_days`, `uncovered_at_season_start_days`, `uncovered_at_season_end_days` | See the table above. |
| `images[].date_b`, `images[].legend` | `date_b` is set only for `dnbr`; `legend` is `null` only for `truecolor`. |
| `fire_point_pairs[].before`, `after`, `gap_days`, `share_rule`, `rule_pixels`, `compared_pixels` | No used image before or after the fire point. |
| `pair_series[].share_rule` | The two images are more than 35 days apart, so the rule does not compare them (`tested: false`). |
| `pair.dnbr.mean`, `median` | No pixel is clear on both dates. |
| `quality.warnings[].days` of `no_clear_image_within_days_of_fire` | No used image after the fire point. |
| `sources[].retrieved_at`, `sha256` | In an analysis: never in `out/`, only in test fixtures. |

In `scan/scan-summary.json`: `contestable` is `null` if no cell is unclear; a cell's `unclear_reason` is `null` unless its result is `unclear`; `largest_scar_share`, `scar_share_pct`, `pair_before` and `pair_after` are `null` if no pair could be compared; `lon` and `lat` are `null` only for a cell whose location is withheld; `public_examples[].sample_id` is `null` for a plot that is not from the sample; the Sentinel-2 entry in `sources` has no single retrieval time or hash.

`out/index.json` carries `fixture` at the top level: `false`, or `true` if any listed analysis is a fixture. Its `region` and `scan` are `null` when those files do not exist.

## Cache

`evidence-lab/cache/` (ignored by git): every band window (`bands/`), every scene list (`search/`), the land-cover window, and the short result of each scanned cell (`scan/`). The S-NPP fire file is in `data/raw/`, where the upstream verifier keeps it; the NOAA-20 and MODIS files are in `cache/firms/`. Network reads are retried with backoff; a scan that stops can be started again and goes on where it was.

## Limits

- A fire point marks a satellite pixel of about 375 m or more, not a field.
- The rule can miss small or cool fires and fires under cloud. Ploughing, harvest and cloud shadow can look like a scar.
- Only scenes with less than 40% cloud over the whole scene are requested, one per day.
- The plot is a square around a point, not a surveyed boundary.
- The thresholds have not been tested against ground truth. No accuracy figure exists.
- A read that fails after six tries is recorded as `read_error` and the scene is left out; upstream would stop instead.
