#!/usr/bin/env node
"use strict";
// Minimal experiment for the one behaviour that differs by reading: a band read that fails.
// His check() has no try/catch, so it stops and writes no evidence file. Our rule.evaluate() records the scene as
// `read_error`, leaves it out and still returns a result. Made-up data, no network; his code runs from the throwaway copy.
//
//   node read-failure.js
const fs = require("fs");
const path = require("path");
const T = fs.realpathSync(process.env.TESTCOPY || "/tmp/fahsai-scratch/testcopy");
const LAB = process.env.LAB || "/path/to/fahsai-build/wt-evidence/evidence-lab";
if (/\/fahsai-build\/(wt-|upstream)/.test(T)) throw new Error("refusing: not the throwaway copy");
const lib = require(path.join(T, "verifier", "lib.js"));

const plot = { id: "readfail-tmp", name: "read failure experiment", area: "made up", lon: 98.4, lat: 18.4, seasonStart: "2025-01-01", seasonEnd: "2025-05-31" };
const dates = ["2025-01-05", "2025-01-25", "2025-02-14", "2025-03-06", "2025-03-26", "2025-04-15", "2025-05-05"]; // 20 days apart
const burnedFrom = 3; // the plot is burned from the image of 2025-03-06 on
const scenes = dates.map((d, i) => ({ id: `s${i}`, properties: { datetime: `${d}T03:50:00Z`, "earthsearch:boa_offset_applied": true }, assets: Object.fromEntries(["nir08", "swir22", "scl", "visual"].map((k) => [k, { href: `stub://${i}/${k}` }])) }));
let failing = null;
const stub = {
  fires: async () => [{ lat: plot.lat, lon: plot.lon, date: "2025-03-01", time: "0630", confidence: "n", frp: 12.5 }],
  scenes: async () => scenes,
  readBox: async (url) => {
    if (url === failing) throw new Error("made-up network failure");
    const [, i, k] = url.match(/stub:\/\/(\d+)\/(\w+)/);
    if (k === "visual") return { data: new Uint8Array(120 * 120 * 3), width: 120, height: 120 };
    if (k === "scl") return { data: new Uint8Array(400).fill(4), width: 20, height: 20 };
    const burned = +i >= burnedFrom;
    return { data: new Uint16Array(400).fill(k === "nir08" ? (burned ? 1900 : 4200) : burned ? 2600 : 1900), width: 20, height: 20 };
  },
};
Object.assign(lib, stub);
const { check } = require(path.join(T, "verifier", "check.js"));
const ours = require(path.join(LAB, "src", "rule.js"));

(async () => {
  const plotFile = path.join(T, "diff-plots", "readfail-tmp.json");
  fs.writeFileSync(plotFile, JSON.stringify(plot));
  const out = {};
  for (const [label, url] of [["all reads succeed", null], ["the 2025-02-14 nir08 read fails (the image just before the burn)", "stub://2/nir08"]]) {
    failing = url;
    const hisFile = path.join(T, "evidence", "readfail-tmp", "evidence.json");
    fs.rmSync(path.dirname(hisFile), { recursive: true, force: true }); // so that "written" below is observed, not assumed
    let his;
    try {
      const e = await check(plotFile);
      his = { result: e.result, burnScar: e.burnScar, imagesUsed: e.imagesUsed.length, evidence_file_written: fs.existsSync(hisFile) };
    } catch (e) {
      his = { threw: String(e.message || e), evidence_file_written: fs.existsSync(hisFile) };
    }
    const run = await ours.evaluate(plot, { ...stub, toUtm: lib.toUtm });
    out[label] = { his, ours: { result: run.result, unclear_reason: run.unclearReason, burnScar: ours.asEvidenceFields(run).burnScar, imagesUsed: run.used.length, read_errors: run.scenes.filter((s) => s.excludedReason === "read_error").length } };
  }
  fs.rmSync(path.join(T, "evidence", "readfail-tmp"), { recursive: true, force: true });
  fs.rmSync(plotFile, { force: true });
  fs.writeFileSync(path.join(__dirname, "read-failure-result.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 1));
})();
