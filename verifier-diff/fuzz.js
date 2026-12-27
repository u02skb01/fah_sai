#!/usr/bin/env node
"use strict";
// Offline differential test. Runs the teammate's REAL check() (loaded from the throwaway copy, so it writes into
// <testcopy>/evidence/fuzz-tmp/ only) and our evidence-lab/src/rule.js on identical made-up inputs, and compares
// the four rule outputs. No network: his three data helpers (fires, scenes, readBox) are replaced in memory by
// stubs that serve the same made-up data to both sides. Neither side's code is edited.
//
//   node fuzz.js [trials=3000] [seed=1]
//
// The made-up inputs aim at the places where two copies of the rule could drift: fire points at 389/390/391 m,
// fire dates 19/20/21 days from the pair, image gaps of 34/35/36 days, 5/6 images, clear share 319/320/321 of 400,
// scar share 79/80/81 of 400, equal shares in two pairs (tie), both values of the reflectance offset flag,
// zero and sub-1000 band values, a band outside the tile.
const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const T = fs.realpathSync(process.env.TESTCOPY || "/tmp/fahsai-scratch/testcopy");
const LAB = process.env.LAB || "/path/to/fahsai-build/wt-evidence/evidence-lab";
if (/\/fahsai-build\/(wt-|upstream)/.test(T)) throw new Error(`refusing: ${T} is a working tree, not the throwaway copy`);

const lib = require(path.join(T, "verifier", "lib.js"));
const proj4 = require(path.join(T, "node_modules", "proj4"));
const UTM47 = "+proj=utm +zone=47 +datum=WGS84 +units=m +no_defs";
const toLonLat = (x, y) => proj4(UTM47, "EPSG:4326", [x, y]);

// ---- the stubs: one made-up world at a time, served to both sides ----
let world = null;
const stub = {
  fires: async () => world.fires,
  scenes: async () => world.scenes,
  readBox: async (url) => {
    const b = world.bands.get(url);
    return b === undefined ? null : b; // null = "box not inside the tile", as his readBox returns
  },
};
Object.assign(lib, stub); // before check.js is loaded: it takes these three from ./lib when it loads
const { check } = require(path.join(T, "verifier", "check.js"));
const ours = require(path.join(LAB, "src", "rule.js")); // pure: no file or network access

// ---- seeded random numbers ----
let seed = +(process.argv[3] || 1) >>> 0;
const rnd = () => ((seed = (seed + 0x6d2b79f5) >>> 0), ((t) => ((t = Math.imul(t ^ (t >>> 15), t | 1)), (t ^= t + Math.imul(t ^ (t >>> 7), t | 61)), ((t ^ (t >>> 14)) >>> 0) / 4294967296))(seed));
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (list) => list[int(0, list.length - 1)];
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const SEASON = { start: "2025-01-01", end: "2025-05-31" };
// (nir, swir) pairs as stored in the file, before the offset
const HEALTHY = [[4200, 1900], [3900, 1700], [5000, 2100]];
const BURNED = [[1900, 2600], [1700, 2400], [2200, 2300]];
const ODD = [[0, 2000], [2000, 0], [900, 950], [1000, 1000], [1001, 1000], [2500, 2100], [2100, 2000], [3000, 2400]];

function makeWorld(i) {
  const lon = 98.2 + rnd() * 0.4, lat = 18.3 + rnd() * 0.5;
  const plot = { id: "fuzz-tmp", name: `fuzz ${i}`, area: "made up", lon: +lon.toFixed(5), lat: +lat.toFixed(5), seasonStart: SEASON.start, seasonEnd: SEASON.end };
  const [cx, cy] = lib.toUtm(plot.lon, plot.lat).map((v) => Math.round(v / 20) * 20);

  // "exact" worlds have no cloud and no odd pixels, so a burn of k pixels gives a share of exactly k/400
  const exact = rnd() < 0.5;
  // scenes: dates with steps that straddle the 35-day limit
  const n = pick([0, 1, 2, 4, 5, 6, 7, 9, 12]);
  const scenes = [], bands = new Map();
  let date = addDays(SEASON.start, int(0, 40));
  let state = new Uint8Array(400); // 0 healthy, 1 burned
  let lastK = null, burnedNow = false;
  for (let s = 0; s < n; s++) {
    if (s) date = addDays(date, pick([1, 2, 3, 5, 5, 10, 20, 34, 35, 36, 40]));
    if (date > SEASON.end) break;
    // burn an exact number of pixels, or let them regrow: 79, 80 and 81 of 400 straddle the 20% threshold,
    // and burning the same number again after a regrowth gives two pairs with equal shares (a tie)
    if (burnedNow && rnd() < 0.6) {
      state = new Uint8Array(400);
      burnedNow = false;
    } else if (!burnedNow && s > 0 && rnd() < 0.6) {
      const k = rnd() < 0.5 && lastK !== null ? lastK : pick([1, 40, 79, 80, 81, 120, 400]);
      lastK = k;
      const start = int(0, 399);
      for (let j = 0; j < k; j++) state[(start + j) % 400] = 1;
      burnedNow = true;
    }
    const nir = new Uint16Array(400), swir = new Uint16Array(400), scl = new Uint8Array(400);
    const boa = pick([true, false, undefined]);
    const shift = boa ? 0 : 1000; // stored values carry +1000 when the offset has not been applied
    const cloudy = exact ? 0 : pick([0, 0, 0, 0, 40, 79, 80, 81, 200]); // 80 cloudy of 400 = clear share exactly 0.8
    const cloudStart = int(0, 399);
    for (let p = 0; p < 400; p++) {
      const odd = !exact && rnd() < 0.03;
      const [a, b] = odd ? pick(ODD) : state[p] ? pick(BURNED) : pick(HEALTHY);
      // odd pairs are stored as they are: with the offset not applied they fall to 0 or below and hit the floor of 1
      nir[p] = odd ? a : a + shift;
      swir[p] = odd ? b : b + shift;
      scl[p] = pick([4, 4, 4, 5, 5, 6, 7]);
    }
    for (let j = 0; j < cloudy; j++) scl[(cloudStart + j) % 400] = pick([0, 1, 2, 3, 8, 9, 10, 11]);
    const href = (k) => `stub://${i}/${s}/${k}`;
    const scene = { id: `S2_${i}_${s}`, properties: { datetime: `${date}T03:5${int(0, 9)}:00Z`, "earthsearch:boa_offset_applied": boa, "eo:cloud_cover": int(0, 39) }, assets: { nir08: { href: href("nir08") }, swir22: { href: href("swir22") }, scl: { href: href("scl") }, visual: { href: href("visual") } } };
    if (boa === undefined) delete scene.properties["earthsearch:boa_offset_applied"];
    scenes.push(scene);
    const outside = !exact && rnd() < 0.04 ? pick(["nir08", "swir22", "scl"]) : null; // one band outside the tile
    if (outside !== "nir08") bands.set(href("nir08"), { data: nir, width: 20, height: 20 });
    if (outside !== "swir22") bands.set(href("swir22"), { data: swir, width: 20, height: 20 });
    if (outside !== "scl") bands.set(href("scl"), { data: scl, width: 20, height: 20 });
    const vis = new Uint8Array(120 * 120 * 3);
    for (let p = 0; p < vis.length; p += 97) vis[p] = int(0, 255);
    bands.set(href("visual"), { data: vis, width: 120, height: 120 });
  }

  // fire points: distances that straddle 390 m, dates that straddle the season and the 20-day window
  const sceneDates = scenes.map((s) => s.properties.datetime.slice(0, 10));
  const fires = [];
  const m = pick([0, 0, 1, 1, 2, 3, 5]);
  for (let f = 0; f < m; f++) {
    const off = () => pick([0, 100, 250, 389, 389.9, 390, 390.1, 391, 450, 800]) * pick([1, -1]);
    const [flon, flat] = toLonLat(cx + off(), cy + off());
    const base = sceneDates.length && rnd() < 0.8 ? pick(sceneDates) : pick([SEASON.start, SEASON.end, "2024-12-31", "2025-06-01", "2025-03-15"]);
    const fdate = addDays(base, pick([0, 0, 1, -1, 19, 20, 21, -19, -20, -21, 30, -30]));
    fires.push({ lat: flat, lon: flon, date: fdate, time: String(int(0, 2359)).padStart(4, "0"), confidence: pick(["l", "n", "h"]), frp: +(rnd() * 30).toFixed(2), scan: 0.4, track: 0.4 });
  }
  return { plot, scenes, bands, fires };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const trials = +(process.argv[2] || 3000);
  const plotFile = path.join(T, "diff-plots", "fuzz-tmp.json");
  fs.mkdirSync(path.dirname(plotFile), { recursive: true });
  const tally = { trials: 0, match: 0, mismatch: 0, his_threw: 0, results: { burned: 0, clean: 0, unclear: 0 }, covered: {} };
  const cover = (k) => (tally.covered[k] = (tally.covered[k] || 0) + 1);
  const mismatches = [];
  // sensitivity check: the same comparison against deliberately wrong copies of our rule (changed in memory only)
  const MUTANTS = { fireRadiusM: 391, matchDays: 21, maxGapDays: 34, minImages: 5, scarShare: 0.2025, minClearShare: 0.8025, scarDrop: 0.3, scarMaxAfter: 0.05 };
  const caught = Object.fromEntries(Object.keys(MUTANTS).map((k) => [k, 0]));

  for (let i = 0; i < trials; i++) {
    world = makeWorld(i);
    fs.writeFileSync(plotFile, JSON.stringify(world.plot));
    let his;
    try {
      his = await check(plotFile);
    } catch (e) {
      tally.his_threw++;
      mismatches.push({ trial: i, his_threw: String(e.stack || e).slice(0, 300) });
      continue;
    }
    const run = await ours.evaluate(world.plot, { ...stub, toUtm: lib.toUtm });
    const mine = ours.asEvidenceFields(run);
    const hisFields = { result: his.result, firePoints: his.firePoints, burnScar: his.burnScar, imagesUsed: his.imagesUsed };
    const picturesOk = same(his.images.map((x) => x.date), run.scar ? [run.scar.a.date, run.scar.b.date] : []);
    const ok = same(hisFields, mine) && same(his.rules, ours.RULES) && picturesOk;
    tally.trials++;
    tally.results[his.result]++;
    if (ok) tally.match++;
    else {
      tally.mismatch++;
      if (mismatches.length < 20) mismatches.push({ trial: i, his: hisFields, ours: mine, his_pictures: his.images.map((x) => x.date) });
    }
    // what this trial exercised
    if (run.pairs.some((p) => !p.tested)) cover("pair skipped, gap over 35 days");
    if (run.pairs.some((p) => p.gapDays === 35)) cover("pair with gap of exactly 35 days");
    const best = run.scar ? run.pairs.filter((p) => p.tested && p.share === run.scar.share).length : 0;
    if (best > 1 && run.scar.share > 0) cover("tie: largest share in two or more pairs");
    if (run.scar && run.scar.hit / run.scar.both === 0.2) cover("scar share exactly 0.2");
    if (run.hasScar) cover("scar found");
    if (run.hasScar && run.points.length && !run.matched.length) cover("scar with fire points, none matched");
    if (run.hasScar && run.matched.length < run.points.length && run.matched.length) cover("scar, some fire points matched and some not");
    if (run.used.length === 5 || run.used.length === 6) cover("5 or 6 images used");
    if (run.scenes.some((s) => s.clearShare === 0.8)) cover("clear share exactly 0.8");
    if (run.scenes.some((s) => s.excludedReason === "outside_tile")) cover("band outside tile");
    if (run.scenes.some((s) => s.excludedReason === "cloud_in_plot")) cover("image excluded for cloud");
    if (world.scenes.some((s) => s.properties["earthsearch:boa_offset_applied"] === true) && world.scenes.some((s) => !s.properties["earthsearch:boa_offset_applied"])) cover("both values of the offset flag");
    if (world.fires.length !== run.points.length) cover("fire point rejected (distance or season)");
    if (run.points.length) cover("fire point in radius");

    for (const [k, v] of Object.entries(MUTANTS)) {
      const keep = ours.RULES[k];
      ours.RULES[k] = v;
      try {
        const wrong = ours.asEvidenceFields(await ours.evaluate(world.plot, { ...stub, toUtm: lib.toUtm }));
        if (!same(hisFields, wrong)) caught[k]++;
      } finally {
        ours.RULES[k] = keep;
      }
    }
  }
  const out = { seed: +(process.argv[3] || 1), ...tally, wrong_copies_caught_in_trials: caught, first_mismatches: mismatches, finished_at: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, "fuzz-result.json"), JSON.stringify(out, null, 2) + "\n");
  fs.rmSync(path.join(T, "evidence", "fuzz-tmp"), { recursive: true, force: true }); // his output for the made-up plot, in the throwaway copy
  fs.rmSync(plotFile, { force: true });
  console.log(JSON.stringify({ ...out, first_mismatches: mismatches.slice(0, 3) }, null, 1));
})();
