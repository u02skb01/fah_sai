#!/usr/bin/env node
"use strict";
// Compares what the teammate's verifier/check.js wrote (verifier-diff/his/<id>/evidence.json, made in the throwaway copy)
// with what our evidence-lab recorded for the same input. Reads only; writes verifier-diff/compare.json.
//
//   node compare.js            compare every input that has a his/<id>/evidence.json
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HERE = __dirname;
const LAB = process.env.LAB || "/path/to/fahsai-build/wt-evidence/evidence-lab";
const T = process.env.TESTCOPY || "/tmp/fahsai-scratch/testcopy";
const { PNG } = require(path.join(T, "node_modules", "pngjs"));

const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const sha = (buf) => "0x" + crypto.createHash("sha256").update(buf).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const PLOTS = ["plot-c", "public-clean", "public-burned"];
// The five cells asked for (first three of group 'fire', first two of group 'none'), then two extra cells
// whose recorded share is not a multiple of 1/400, so fewer than 400 pixels were compared in the kept pair.
const CELLS = ["f01", "f02", "f03", "n01", "n02", "f08", "n05"];

/** The reason our rule.js would name, derived from his evidence file alone. */
function reasonFromHis(ev) {
  if (ev.result !== "unclear") return null;
  const hasScar = !!ev.burnScar && ev.burnScar.found;
  if (hasScar) return ev.firePoints.length ? "scar_without_matching_fire" : "scar_no_fire";
  if (ev.imagesUsed.length < ev.rules.minImages) return "too_few_images";
  return "fire_no_scar";
}

function row(id, kind, checks, extra = {}) {
  const diffs = checks.filter((c) => !same(c.his, c.ours));
  return { id, kind, ...extra, fields_compared: checks.map((c) => c.field), match: diffs.length === 0, differences: diffs };
}

function comparePlot(id) {
  const hisFile = path.join(HERE, "his", id, "evidence.json");
  if (!fs.existsSync(hisFile)) return { id, kind: "plot", not_run: true };
  const his = json(hisFile);
  const ours = json(path.join(LAB, "out", id, "analysis.json"));
  const plotFile = path.join(LAB, "plots", `${id}.json`);
  const oursFires = ours.fire_points.filter((f) => f.used_by_rule).map((f) => ({ date: f.date, time: f.time_utc, confidence: f.confidence, frp: f.frp_mw }));
  const d = ours.pair && ours.pair.dnbr;
  // his sharePct is the unrounded share times 100, to one decimal. Ours keeps the two pixel counts, so the same figure can be rebuilt exactly.
  const oursScar = ours.pair && {
    sharePct: +((d.rule_pixels / d.compared_pixels) * 100).toFixed(1),
    before: ours.pair.before,
    after: ours.pair.after,
    found: ours.rule.trace.find((t) => t.test === "scar_share").pass,
  };
  const checks = [
    { field: "result", his: his.result, ours: ours.rule.result },
    { field: "firePoints (date, time, confidence, frp; in order)", his: his.firePoints, ours: oursFires },
    { field: "burnScar (sharePct, before, after, found)", his: his.burnScar, ours: oursScar },
    { field: "burnScar.sharePct vs our rounded share_rule", his: his.burnScar && his.burnScar.sharePct, ours: ours.pair && +(d.share_rule * 100).toFixed(1) },
    { field: "imagesUsed (dates, in order)", his: his.imagesUsed, ours: ours.scenes.filter((s) => s.used).map((s) => s.date) },
    { field: "rules (constants, with key order)", his: his.rules, ours: ours.rule.constants },
    { field: "picture dates (before, after)", his: his.images.map((i) => i.date), ours: ours.pair ? [ours.pair.before, ours.pair.after] : [] },
    { field: "plot (id, name, season)", his: { id: his.plot.id, name: his.plot.name, seasonStart: his.plot.seasonStart, seasonEnd: his.plot.seasonEnd }, ours: { id: ours.plot.id, name: ours.plot.name, seasonStart: ours.plot.season.start, seasonEnd: ours.plot.season.end } },
    { field: "plotHash vs sha256 of our plot file", his: his.plot.plotHash, ours: sha(fs.readFileSync(plotFile)) },
    { field: "unclear reason (ours) vs reason implied by his file", his: reasonFromHis(his), ours: ours.rule.unclear_reason },
  ];
  // His two pictures against our true-colour pictures of the same dates (ours claims the same drawing loop).
  const pictures = his.images.map((img) => {
    const hisPng = path.join(HERE, "his", id, img.file);
    const oursPng = path.join(LAB, "out", id, `truecolor_${img.date}.png`);
    if (!fs.existsSync(hisPng) || !fs.existsSync(oursPng)) return { file: img.file, date: img.date, compared: false };
    const a = fs.readFileSync(hisPng), b = fs.readFileSync(oursPng);
    const x = PNG.sync.read(a), y = PNG.sync.read(b);
    return { file: img.file, date: img.date, compared: true, his_sha256_in_evidence_is_file_sha256: img.sha256 === sha(a), file_bytes_equal: a.equals(b), size: [x.width, x.height], pixels_equal: x.width === y.width && x.height === y.height && Buffer.compare(x.data, y.data) === 0 };
  });
  for (const p of pictures) checks.push({ field: `picture ${p.file} pixels equal to our truecolor_${p.date}.png`, his: true, ours: p.compared ? p.pixels_equal : "not compared" });
  return row(id, "plot", checks, { his_result: his.result, ours_result: ours.rule.result, ours_reason: ours.rule.unclear_reason, ours_file: `out/${id}/analysis.json`, ours_generated_at: ours.generated_at, ours_generator: ours.generator, ours_sha256: sha(fs.readFileSync(path.join(LAB, "out", id, "analysis.json"))), his_sha256: sha(fs.readFileSync(hisFile)), pictures });
}

function compareCell(sampleId) {
  const id = `scan-${sampleId}`;
  const hisFile = path.join(HERE, "his", id, "evidence.json");
  if (!fs.existsSync(hisFile)) return { id, kind: "scan cell", not_run: true };
  const his = json(hisFile);
  const scan = json(path.join(LAB, "out", "scan", "scan-summary.json"));
  const cell = scan.cells.find((c) => c.sample_id === sampleId);
  // out/scan/scan-summary.json leaves out the list of image dates; the scan's own cache row has it.
  const cacheRow = path.join(LAB, "cache", "scan", `${sampleId}_${cell.lon}_${cell.lat}.json`);
  const cached = fs.existsSync(cacheRow) ? json(cacheRow) : null;
  const checks = [
    { field: "result", his: his.result, ours: cell.result },
    { field: "unclear reason (scan) vs reason implied by his file", his: reasonFromHis(his), ours: cell.unclear_reason },
    { field: "number of fire points in radius", his: his.firePoints.length, ours: cell.fire_points_in_radius },
    { field: "burnScar.sharePct", his: his.burnScar ? his.burnScar.sharePct : null, ours: cell.scar_share_pct },
    { field: "burnScar before, after", his: his.burnScar ? [his.burnScar.before, his.burnScar.after] : [null, null], ours: [cell.pair_before, cell.pair_after] },
    { field: "burnScar.found vs largest_scar_share >= scarShare", his: his.burnScar ? his.burnScar.found : false, ours: cell.largest_scar_share !== null && cell.largest_scar_share >= scan.rule_constants.scarShare },
    { field: "number of images used", his: his.imagesUsed.length, ours: cell.scenes_used },
    { field: "imagesUsed (dates, in order; ours from cache/scan)", his: his.imagesUsed, ours: cached ? cached.images_used : "no cache row" },
    { field: "rules (constants, with key order)", his: his.rules, ours: scan.rule_constants },
    { field: "picture dates (before, after)", his: his.images.map((i) => i.date), ours: cell.pair_before ? [cell.pair_before, cell.pair_after] : [] },
  ];
  return row(id, "scan cell", checks, { his_result: his.result, ours_result: cell.result, ours_reason: cell.unclear_reason, ours_file: "out/scan/scan-summary.json", ours_generated_at: scan.generated_at, ours_sha256: sha(fs.readFileSync(path.join(LAB, "out", "scan", "scan-summary.json"))), his_sha256: sha(fs.readFileSync(hisFile)), lon: cell.lon, lat: cell.lat, his_fire_points: his.firePoints, his_scar: his.burnScar, his_images_used: his.imagesUsed.length });
}

const rows = [...PLOTS.map(comparePlot), ...CELLS.map(compareCell)];
const srcSha = Object.fromEntries(["src/rule.js", "src/analyse.js", "src/cache.js", "src/scan.js"].map((f) => [f, sha(fs.readFileSync(path.join(LAB, f)))]));
const hisSha = Object.fromEntries(["verifier/check.js", "verifier/lib.js"].map((f) => [f, sha(fs.readFileSync(path.join(T, f)))]));
const out = { compared_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), lab: LAB, testcopy: T, our_source_sha256: srcSha, his_source_sha256: hisSha, rows };
fs.writeFileSync(path.join(HERE, "compare.json"), JSON.stringify(out, null, 2) + "\n");
// the table for RESULT.md, built from what was compared
const cellText = (r) => (r.kind === "plot" ? `plot \`${r.id}\`` : `scan cell \`${r.id.replace("scan-", "")}\` (${r.lon}, ${r.lat})`);
const scarText = (b) => (b ? `${b.sharePct}% ${b.before} to ${b.after}, found ${b.found}` : "none");
const table = ["| Input | His result | Ours (result, reason) | Fire points, scar pair and images in his file | Fields compared | Match | Differing fields (his / ours) |", "|---|---|---|---|---|---|---|"];
for (const r of rows) {
  if (r.not_run) {
    table.push(`| ${r.id} | not run | | | | | |`);
    continue;
  }
  const his = json(path.join(HERE, "his", r.id, "evidence.json"));
  const diff = r.differences.map((d) => `${d.field}: ${JSON.stringify(d.his)} / ${JSON.stringify(d.ours)}`).join("; ") || "none";
  table.push(`| ${cellText(r)} | ${r.his_result} | ${r.ours_result}${r.ours_reason ? ` (${r.ours_reason})` : ""} | ${his.firePoints.length} fire point${his.firePoints.length === 1 ? "" : "s"}; scar ${scarText(his.burnScar)}; ${his.imagesUsed.length} images | ${r.fields_compared.length} | ${r.match ? "yes" : "NO"} | ${diff} |`);
}
fs.writeFileSync(path.join(HERE, "table.md"), table.join("\n") + "\n");
for (const r of rows) {
  if (r.not_run) console.log(`${r.id}: NOT RUN`);
  else console.log(`${r.id}: his=${r.his_result} ours=${r.ours_result} ${r.match ? "MATCH" : "MISMATCH"} (${r.fields_compared.length} fields)${r.match ? "" : " " + JSON.stringify(r.differences)}`);
}
