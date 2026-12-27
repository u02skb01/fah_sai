#!/usr/bin/env node
"use strict";
// Pre-registered search for a contestable plot. The selection rule below is fixed before any result is seen
// and is written into the output. The burn rule itself is run unchanged.
//
//   node evidence-lab/src/scan.js                 run the whole sample, write out/scan/scan-summary.json
//   node evidence-lab/src/scan.js --sample-only   list the sample, run nothing
//   node evidence-lab/src/scan.js --half          halve both sample sizes (recorded in the output)
const fs = require("fs");
const path = require("path");
const lib = require("../../verifier/lib");
const cache = require("./cache");
const rule = require("./rule");

const SCHEMA = "fahsai.scan/1";
const BOX = [98.2, 18.3, 98.6, 18.8]; // lon/lat, the box of verifier/find-plots.js
const STEP = 0.004;
const WORLDCOVER = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N18E096_Map.tif";
const SEASON = { start: "2025-01-01", end: "2025-05-31" };
const PLANNED = { fire: 24, none: 12 };
const SELECTION_RULE = [
  "Candidates: the cropland grid of verifier/find-plots.js. Box 98.2 to 98.6 east, 18.3 to 18.8 north, step 0.004 degrees, cells with at least 50% cropland in ESA WorldCover 2021.",
  "Fire points: NASA FIRMS VIIRS S-NPP, 1 January to 31 May 2025, counted with the distance formula of find-plots.js.",
  "Cells are sorted by latitude, south to north, then by longitude, west to east.",
  "Group 'fire': the first 24 cells in that order with 1 or 2 fire points within 300 m of the cell centre.",
  "Group 'none': the first 12 cells in that order with no fire point within 1.5 km.",
  "Sample order: group 'fire' first, then group 'none', each in the sorted order.",
  "Each sampled cell is a 400 m plot at the cell centre and is checked with the unchanged burn rule for the same season.",
  "The contestable demo plot is the first cell in sample order whose result is 'unclear' with at least 6 used images. If no cell is unclear, none is chosen and the rule is not loosened.",
  "If the run would take more than 60 minutes, both group sizes are halved (12 and 6) and that is recorded.",
];
const CAVEATS = [
  "The sample is not random over all cropland and says nothing about the rule's accuracy.",
  "The sample takes the southernmost matching cells first, so neighbouring cells are common and can share the same fire point.",
  "No ground truth exists for any cell. 'burned', 'clean' and 'unclear' are outputs of the rule, not facts about what happened on the ground.",
  "A fire point marks a satellite pixel about 375 m wide or more, not a field.",
];

/** The cropland grid, cell by cell, as verifier/find-plots.js builds it. */
async function candidates() {
  const fires = await cache.fires(+SEASON.start.slice(0, 4));
  const margin = 0.05; // degrees; far more than 1.5 km, so the counts below are the same as with every fire point
  const all = fires.rows.filter(
    (f) => f.date >= SEASON.start && f.date <= SEASON.end && f.lon > BOX[0] - margin && f.lon < BOX[2] + margin && f.lat > BOX[1] - margin && f.lat < BOX[3] + margin
  );
  const info = await cache.imageInfo(WORLDCOVER);
  const [rx, ry] = info.resolution;
  const win = await cache.readBox(WORLDCOVER, BOX); // same window arithmetic as find-plots.js
  if (!win) throw new Error("WorldCover window is outside the file");
  const cover = win.data, width = win.width, height = win.height;
  const n = Math.round(STEP / rx);
  const cells = [];
  for (let y = 0; y + n <= height; y += n) {
    for (let x = 0; x + n <= width; x += n) {
      let crop = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (cover[(y + j) * width + x + i] === 40) crop++;
      if (crop / (n * n) < 0.5) continue;
      const lon = BOX[0] + (x + n / 2) * rx;
      const lat = BOX[3] + (y + n / 2) * ry;
      const km = (f) => Math.hypot((f.lon - lon) * 105.5, (f.lat - lat) * 110.7);
      const inside = all.filter((f) => km(f) < 0.3).length;
      const near = all.filter((f) => km(f) < 1.5).length;
      cells.push({ lon: +lon.toFixed(5), lat: +lat.toFixed(5), crop: +(crop / (n * n)).toFixed(2), inside, near });
    }
  }
  return { cells, worldcover: { url: WORLDCOVER, sha256: win.sha256, retrieved_at: info.retrieved_at || null }, fires: fires.source, fire_points_in_box_margin: all.length };
}

function sample(cells, sizes = PLANNED) {
  const sorted = cells.slice().sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  const tag = (group, letter) => (c, i) => ({ sample_id: `${letter}${String(i + 1).padStart(2, "0")}`, group, ...c });
  return [
    ...sorted.filter((c) => c.inside === 1 || c.inside === 2).slice(0, sizes.fire).map(tag("fire", "f")),
    ...sorted.filter((c) => c.near === 0).slice(0, sizes.none).map(tag("none", "n")),
  ];
}

const plotOf = (cell) => ({ id: `scan-${cell.sample_id}`, lon: cell.lon, lat: cell.lat, seasonStart: SEASON.start, seasonEnd: SEASON.end });

/** Runs the unchanged rule on one cell. The short result is kept in the cache so a stopped scan can go on. */
async function runCell(cell) {
  const file = path.join(cache.CACHE, "scan", `${cell.sample_id}_${cell.lon}_${cell.lat}.json`);
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved.images_used && "scar_share_pct" in saved) return saved;
  }
  const run = await rule.evaluate(plotOf(cell), ruleDeps());
  const readErrors = run.scenes.filter((s) => s.excludedReason === "read_error").length;
  const row = {
    sample_id: cell.sample_id,
    group: cell.group,
    lon: cell.lon,
    lat: cell.lat,
    cropland_share: cell.crop,
    fires_within_300m: cell.inside,
    fires_within_1500m: cell.near,
    result: run.result,
    unclear_reason: run.unclearReason,
    scenes_found: run.scenes.length,
    scenes_used: run.used.length,
    fire_points_in_radius: run.points.length,
    fire_points_matched: run.matched.length,
    largest_scar_share: run.scar ? +run.scar.share.toFixed(4) : null,
    scar_share_pct: run.scar ? +(run.scar.share * 100).toFixed(1) : null, // rounded as verifier/check.js writes it
    pair_before: run.scar ? run.scar.a.date : null,
    pair_after: run.scar ? run.scar.b.date : null,
    read_errors: readErrors,
    images_used: run.used.map((u) => u.date),
  };
  if (!readErrors) cache.writeJson(file, row); // a cell with a failed read is tried again on the next run
  return row;
}

/**
 * Publication safeguard. The plots with a record on chain have private locations, and they may lie on this same grid.
 * If a cell gives exactly the rule output written in a committed evidence file, it is taken to be that plot:
 * its coordinates are not published and it is never chosen as a public plot. Returns the plot id or null.
 */
function sameAsPrivatePlot(row, evidenceDir = path.join(cache.ROOT, "evidence")) {
  if (!fs.existsSync(evidenceDir)) return null;
  for (const id of fs.readdirSync(evidenceDir).sort()) {
    const file = path.join(evidenceDir, id, "evidence.json");
    if (!fs.existsSync(file)) continue;
    const ev = JSON.parse(fs.readFileSync(file, "utf8")); // read only
    const scar = ev.burnScar;
    const sameScar = scar ? scar.before === row.pair_before && scar.after === row.pair_after && scar.sharePct === row.scar_share_pct : row.pair_before === null;
    if (ev.result === row.result && sameScar && ev.firePoints.length === row.fire_points_in_radius && JSON.stringify(ev.imagesUsed) === JSON.stringify(row.images_used)) return id;
  }
  return null;
}

const WORLDCOVER_CLASSES = { 10: "tree_cover", 20: "shrubland", 30: "grassland", 40: "cropland", 50: "built_up", 60: "bare", 80: "water", 90: "wetland" };

/** Share of each ESA WorldCover 2021 class inside the 400 m plot around a point (its lon/lat bounding box). */
async function landCover(lon, lat) {
  const proj4 = require("proj4");
  const utm = "+proj=utm +zone=47 +datum=WGS84 +units=m +no_defs";
  const { box } = rule.plotBox(lon, lat, lib.toUtm);
  const corners = [[box[0], box[1]], [box[0], box[3]], [box[2], box[1]], [box[2], box[3]]].map((c) => proj4(utm, "EPSG:4326", c));
  const [w, e] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))];
  const [so, no] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
  const info = await cache.imageInfo(WORLDCOVER);
  const [rx, ry] = info.resolution;
  const win = await cache.readBox(WORLDCOVER, BOX);
  const x0 = Math.max(0, Math.round((w - BOX[0]) / rx)), x1 = Math.min(win.width, Math.round((e - BOX[0]) / rx));
  const y0 = Math.max(0, Math.round((no - BOX[3]) / ry)), y1 = Math.min(win.height, Math.round((so - BOX[3]) / ry));
  const counts = {};
  let total = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const name = WORLDCOVER_CLASSES[win.data[y * win.width + x]] || "other";
      counts[name] = (counts[name] || 0) + 1;
      total++;
    }
  if (!total) return null;
  return Object.fromEntries(Object.entries(counts).sort((p, q) => q[1] - p[1]).map(([k, v]) => [k, +(v / total).toFixed(2)]));
}

const ruleDeps = () => ({
  toUtm: lib.toUtm,
  fires: async (year) => (await cache.fires(year)).rows,
  scenes: async (...a) => (await cache.scenes(...a)).features,
  readBox: cache.readBox,
});

/**
 * A clear 'burned' case to show, used only when no sampled cell came out 'burned'. It is NOT part of the sample
 * and is picked on purpose: fire points in the box, strongest first, until the rule calls the plot around one 'burned'.
 */
async function clearBurnExample(maxTries = 10) {
  const fires = (await cache.fires(+SEASON.start.slice(0, 4))).rows
    .filter((f) => f.date >= SEASON.start && f.date <= SEASON.end && f.lon > BOX[0] && f.lon < BOX[2] && f.lat > BOX[1] && f.lat < BOX[3])
    .sort((a, b) => b.frp - a.frp || a.date.localeCompare(b.date) || a.lat - b.lat || a.lon - b.lon);
  for (const [i, f] of fires.slice(0, maxTries).entries()) {
    const plot = { id: "clear-try", lon: +f.lon.toFixed(5), lat: +f.lat.toFixed(5), seasonStart: SEASON.start, seasonEnd: SEASON.end };
    const run = await rule.evaluate(plot, ruleDeps());
    const row = { result: run.result, scenes_used: run.used.length, fire_points_in_radius: run.points.length, scar_share_pct: run.scar ? +(run.scar.share * 100).toFixed(1) : null, pair_before: run.scar ? run.scar.a.date : null, pair_after: run.scar ? run.scar.b.date : null, images_used: run.used.map((u) => u.date) };
    if (run.result !== "burned" || sameAsPrivatePlot(row) || run.scenes.some((sc) => sc.excludedReason === "read_error")) continue;
    return { lon: plot.lon, lat: plot.lat, fire: { date: f.date, time_utc: f.time, frp_mw: f.frp }, tried: i + 1, fire_points_in_box: fires.length };
  }
  return null;
}

/**
 * How long the run took. A rerun reads everything from the cache, so the figures of the last run that
 * fetched the sample from the network are kept beside it in the cache and reported as well.
 */
function runtimeRecord(started, cellCount) {
  const file = path.join(cache.CACHE, "scan", "network-run.json");
  const now = { seconds: Math.round((Date.now() - started) / 1000), network_calls: cache.stats.network_calls, retries: cache.stats.retries, cache_hits: cache.stats.cache_hits, cells: cellCount, finished_at: new Date().toISOString().replace(/\.\d+Z$/, "Z") };
  if (now.network_calls > 100) cache.writeJson(file, now);
  const fetched = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  return { this_run: now, run_that_fetched_the_data: fetched, limit_seconds: 3600 };
}

async function inOrder(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

async function main(argv) {
  const flags = new Set(argv);
  const started = Date.now();
  const sizes = flags.has("--half") ? { fire: PLANNED.fire / 2, none: PLANNED.none / 2 } : PLANNED;
  const grid = await candidates();
  const cells = sample(grid.cells, sizes);
  const pool = {
    cropland_cells: grid.cells.length,
    cells_with_1_or_2_fire_points_within_300m: grid.cells.filter((c) => c.inside === 1 || c.inside === 2).length,
    cells_with_no_fire_point_within_1500m: grid.cells.filter((c) => c.near === 0).length,
  };
  if (flags.has("--sample-only")) {
    console.log(JSON.stringify({ pool, sample: cells }, null, 1));
    return;
  }
  let done = 0;
  const rows = await inOrder(cells, +(process.env.FAHSAI_CELLS || 4), async (cell) => {
    const row = await runCell(cell);
    done++;
    console.error(`[${done}/${cells.length}] ${row.sample_id} ${row.result}${row.unclear_reason ? " (" + row.unclear_reason + ")" : ""} used ${row.scenes_used}/${row.scenes_found} ${Math.round((Date.now() - started) / 1000)}s`);
    return row;
  });

  // rows as published: without the list of image dates, and without coordinates if the cell is a private plot
  const withheld = [];
  const published = rows.map((r) => {
    const { images_used, ...row } = r;
    void images_used;
    const id = sameAsPrivatePlot(r);
    if (!id) return row;
    withheld.push(r.sample_id);
    return { ...row, lon: null, lat: null, location_withheld: true, withheld_reason: "This cell gives exactly the rule output of a committed evidence file for a plot whose location is private. Its coordinates are not published here." };
  });
  const open = (r) => !withheld.includes(r.sample_id);

  const tally = (list) => ({ burned: list.filter((r) => r.result === "burned").length, clean: list.filter((r) => r.result === "clean").length, unclear: list.filter((r) => r.result === "unclear").length });
  const reasons = {};
  for (const r of rows) if (r.unclear_reason) reasons[r.unclear_reason] = (reasons[r.unclear_reason] || 0) + 1;
  const pick = rows.find((r) => r.result === "unclear" && r.scenes_used >= rule.RULES.minImages && open(r)) || null;
  const firstOf = (result) => rows.find((r) => r.result === result && open(r)) || null;

  let contestable = null;
  if (pick) {
    const plot = {
      id: "plot-c",
      name: "Plot C (invented)",
      area: "Chiang Mai province",
      lon: pick.lon,
      lat: pick.lat,
      seasonStart: SEASON.start,
      seasonEnd: SEASON.end,
      public: true,
      chosenBy: `evidence-lab scan, sample cell ${pick.sample_id}: first cell in sample order with result 'unclear' and at least ${rule.RULES.minImages} used images`,
    };
    cache.writeJson(path.join(cache.LAB, "plots", "plot-c.json"), plot);
    contestable = { sample_id: pick.sample_id, plot_id: "plot-c", plot_file: "plots/plot-c.json", analysis: "plot-c/analysis.json", unclear_reason: pick.unclear_reason };
  }
  // Two more public plots, so anyone can re-run a 'burned' and a 'clean' result: the first of each in sample order.
  const examples = [];
  for (const result of ["burned", "clean"]) {
    const r = firstOf(result);
    const id = `public-${result}`;
    if (r) {
      cache.writeJson(path.join(cache.LAB, "plots", `${id}.json`), {
        id,
        name: `Public example, ${result} (no village)`,
        area: "Chiang Mai province",
        lon: r.lon,
        lat: r.lat,
        seasonStart: SEASON.start,
        seasonEnd: SEASON.end,
        public: true,
        chosenBy: `evidence-lab scan, sample cell ${r.sample_id}: first cell in sample order with result '${result}'`,
      });
      examples.push({ sample_id: r.sample_id, plot_id: id, plot_file: `plots/${id}.json`, analysis: `${id}/analysis.json`, result, in_sample: true, picked_as_clear_example: false, land_cover_2021: await landCover(r.lon, r.lat) });
    } else if (result === "burned" && !flags.has("--no-clear-example")) {
      // No sampled cell is 'burned'. Show one clear case, picked on purpose and labelled as such.
      const c = await clearBurnExample();
      if (!c) continue;
      const cover = await landCover(c.lon, c.lat);
      const coverText = cover ? Object.entries(cover).slice(0, 3).map(([k, v]) => `${Math.round(v * 100)}% ${k.replace("_", " ")}`).join(", ") : "unknown";
      const how = `Not part of the sample: no sampled cell came out 'burned'. Fire points in the box were tried from the strongest down (radiative power), and the first whose surrounding 400 m plot the rule calls 'burned' was taken: the fire point of ${c.fire.date}, ${c.fire.frp_mw} MW, number ${c.tried} of ${c.fire_points_in_box} tried in that order.`;
      cache.writeJson(path.join(cache.LAB, "plots", `${id}.json`), {
        id,
        name: "Public example, burned (no village; picked as a clear case)",
        area: "Chiang Mai province",
        lon: c.lon,
        lat: c.lat,
        seasonStart: SEASON.start,
        seasonEnd: SEASON.end,
        public: true,
        pickedAsClearExample: true,
        chosenBy: `evidence-lab scan. ${how}`,
        notes: [
          `This plot was picked on purpose as a clear case and is centred on one of the strongest fire points in the area. It says nothing about how often the rule is right.`,
          `ESA WorldCover 2021 classes the plot as ${coverText}.` + (cover && (cover.cropland || 0) < 0.5 ? " Less than half of it is cropland, so the pictures do not show burning of crop residue on a field." : ""),
        ],
      });
      examples.push({ sample_id: null, plot_id: id, plot_file: `plots/${id}.json`, analysis: `${id}/analysis.json`, result, in_sample: false, picked_as_clear_example: true, how, land_cover_2021: cover });
    }
  }
  if (contestable) contestable.land_cover_2021 = await landCover(pick.lon, pick.lat);

  const drawn = { fire: cells.filter((c) => c.group === "fire").length, none: cells.filter((c) => c.group === "none").length };
  const shortfall = [];
  if (drawn.fire < sizes.fire) shortfall.push(`Only ${drawn.fire} cropland cells in the box have 1 or 2 fire points within 300 m, so group 'fire' has ${drawn.fire} cells, not ${sizes.fire}.`);
  if (drawn.none < sizes.none) shortfall.push(`Only ${drawn.none} cropland cells in the box have no fire point within 1.5 km, so group 'none' has ${drawn.none} cells, not ${sizes.none}.`);

  const summary = {
    schema: SCHEMA,
    fixture: false,
    generated_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    generator: { package: "evidence-lab", version: require("./analyse").VERSION, node: process.version },
    box_lonlat: BOX,
    step_deg: STEP,
    season: SEASON,
    selection_rule: SELECTION_RULE,
    sample_size: { planned: PLANNED, used: sizes, halved: sizes !== PLANNED, drawn, shortfall },
    pool,
    rule_constants: { ...rule.RULES },
    rule_fire_test: require("./analyse").FIRE_TEST,
    key_notes: {
      fires_within_300m: "Sample selection only: straight-line distance from the cell centre, with the formula of verifier/find-plots.js (a circle).",
      fires_within_1500m: "Sample selection only: straight-line distance, as above.",
      fire_points_in_radius: `Fire points the rule counts. A point counts when ${require("./analyse").fireTestWords()}. 'radius' is the upstream name of the constant; the test is a square, so this count can be larger than fires_within_300m.`,
    },
    cells: published,
    cells_with_location_withheld: withheld,
    privacy_safeguard: `The plots with a record on chain have private locations and may lie on this same grid. A cell that gives exactly the rule output of a committed evidence file is taken to be such a plot: its coordinates are withheld and it is never chosen as a public plot. ${withheld.length ? `${withheld.length} sampled cell${withheld.length === 1 ? "" : "s"} matched.` : "No sampled cell matched."}`,
    counts: tally(rows),
    counts_by_group: { fire: tally(rows.filter((r) => r.group === "fire")), none: tally(rows.filter((r) => r.group === "none")) },
    unclear_reasons: reasons,
    cells_with_read_errors: rows.filter((r) => r.read_errors).map((r) => r.sample_id),
    contestable,
    contestable_statement: pick
      ? `Cell ${pick.sample_id} is the first cell in sample order whose result is 'unclear' with at least ${rule.RULES.minImages} used images (${pick.unclear_reason}). It is published as Plot C.`
      : `No sampled cell with at least ${rule.RULES.minImages} used images came out 'unclear'. No contestable plot was chosen, and the rule was not loosened to make one.`,
    public_examples: examples,
    caveats: CAVEATS,
    sources: [
      grid.fires,
      { name: "ESA WorldCover 2021 v200, tile N18E096", url: grid.worldcover.url, retrieved_at: grid.worldcover.retrieved_at, sha256: grid.worldcover.sha256, note: "The hash is of the window read for the box." },
      { name: "Copernicus Sentinel-2 L2A, scene list from Element 84 Earth Search v1, band files on AWS", url: "https://earth-search.aws.element84.com/v1/search", retrieved_at: null, sha256: null, note: "One search and up to three band windows per scene for each cell; all kept in evidence-lab/cache/." },
    ],
    runtime: runtimeRecord(started, cells.length),
  };
  cache.writeJson(path.join(cache.OUT, "scan", "scan-summary.json"), summary);

  // the chosen plots are public: analyse them in full, with pictures
  if (!flags.has("--no-analyse")) {
    const { analyse, writeOut, writeIndex } = require("./analyse");
    for (const p of [contestable, ...examples].filter(Boolean)) {
      const { analysis, files } = await analyse(fs.readFileSync(path.join(cache.LAB, p.plot_file)), { public: true });
      writeOut(analysis, files);
      console.error(`analysed ${p.plot_id}: ${analysis.rule.result}`);
    }
    writeIndex();
  }
  console.log(JSON.stringify({ counts: summary.counts, by_group: summary.counts_by_group, unclear_reasons: reasons, contestable, examples, runtime: summary.runtime }));
}

module.exports = { candidates, sample, runCell, plotOf, sameAsPrivatePlot, landCover, clearBurnExample, BOX, STEP, SEASON, PLANNED, SELECTION_RULE, SCHEMA };
if (require.main === module) main(process.argv.slice(2)).catch((e) => (console.error(e.stack || e), process.exit(1)));
