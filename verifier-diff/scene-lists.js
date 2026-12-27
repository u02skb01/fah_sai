#!/usr/bin/env node
"use strict";
// Did the satellite catalogue give the same scenes now as when our pipeline ran?
// Calls the teammate's scenes() from the throwaway copy (one search request per plot, nothing is written by it)
// and compares scene ids, dates and the band file addresses with the scene list our pipeline saved in its cache.
// Reads only; writes verifier-diff/scene-lists.json.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HERE = __dirname;
const LAB = process.env.LAB || "/path/to/fahsai-build/wt-evidence/evidence-lab";
const T = process.env.TESTCOPY || "/tmp/fahsai-scratch/testcopy";
const lib = require(path.join(T, "verifier", "lib.js"));
const hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const rows = [];
  for (const file of fs.readdirSync(path.join(HERE, "plots-used")).sort()) {
    const plot = JSON.parse(fs.readFileSync(path.join(HERE, "plots-used", file), "utf8"));
    const cacheFile = path.join(LAB, "cache", "search", `${hex(`point|${plot.lon}|${plot.lat}|${plot.seasonStart}|${plot.seasonEnd}`)}.json`);
    const ours = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : null;
    let now = null, error = null;
    for (let i = 0; i < 5 && !now; i++) {
      try {
        now = await lib.scenes(plot.lon, plot.lat, plot.seasonStart, plot.seasonEnd);
      } catch (e) {
        error = String(e.message || e);
        await sleep(3000 * (i + 1));
      }
    }
    if (!now) {
      rows.push({ id: plot.id, error });
      continue;
    }
    const key = (f) => [f.id, f.properties.datetime, !!f.properties["earthsearch:boa_offset_applied"], ...["nir08", "swir22", "scl", "visual"].map((k) => f.assets[k] && f.assets[k].href)].join("|");
    const a = now.map(key), b = ours ? ours.features.map(key) : null;
    rows.push({
      id: plot.id,
      scenes_now: a.length,
      scenes_in_our_cache: b ? b.length : null,
      our_cache_retrieved_at: ours ? ours.retrieved_at : null,
      checked_at: new Date().toISOString(),
      identical: b ? JSON.stringify(a) === JSON.stringify(b) : null,
      only_now: b ? a.filter((k) => !b.includes(k)).map((k) => k.split("|")[0]) : null,
      only_in_our_cache: b ? b.filter((k) => !a.includes(k)).map((k) => k.split("|")[0]) : null,
      dates_now: now.map((f) => f.properties.datetime.slice(0, 10)),
      boa_offset_applied_values: [...new Set(now.map((f) => String(f.properties["earthsearch:boa_offset_applied"])))],
      proj_fields: [...new Set(now.map((f) => `code=${f.properties["proj:code"]},epsg=${f.properties["proj:epsg"]}`))],
    });
  }
  fs.writeFileSync(path.join(HERE, "scene-lists.json"), JSON.stringify(rows, null, 2) + "\n");
  for (const r of rows) console.log(r.error ? `${r.id}: ERROR ${r.error}` : `${r.id}: now ${r.scenes_now}, our cache ${r.scenes_in_our_cache}, identical=${r.identical}, boa=${r.boa_offset_applied_values}, ${r.proj_fields}`);
})();
