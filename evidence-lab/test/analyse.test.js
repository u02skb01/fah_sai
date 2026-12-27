"use strict";
// analyse.js on SYNTHETIC TEST DATA (see fixture.js). No network, nothing written to evidence-lab/out/.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const lib = require("../../verifier/lib");
const cache = require("../src/cache");
const rule = require("../src/rule");
const { analyse, summary, histogram } = require("../src/analyse");
const { checkAnalysis, locationLeaks } = require("./shape");
const { PLOT, day, makeDeps } = require("./fixture");

const TMP = path.join(cache.CACHE, "test-tmp");
const dates = [0, 5, 10, 15, 20, 25, 30, 40].map(day);
const burnedDeps = () => makeDeps({ dates, burnFrom: day(20), burnWidthM: 200, cloudy: [day(5)], firePoints: [{ date: day(18), east: 120, north: -80 }] });
const raw = (plot) => Buffer.from(JSON.stringify(plot));
const emptyEvidenceDir = path.join(TMP, "no-evidence");

test("private analysis fits the shared shape and holds no coordinates", async () => {
  const { analysis, files } = await analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, evidenceDir: emptyEvidenceDir });
  assert.deepEqual(checkAnalysis(analysis), []);
  assert.equal(analysis.fixture, true);
  assert.deepEqual(analysis.plot.location, { public: false });
  assert.equal(analysis.rule.result, "burned");
  assert.equal(analysis.pair.dnbr.share_rule, 0.5);
  assert.equal(analysis.images.length, 7);
  assert.deepEqual(Object.keys(files).sort(), analysis.images.map((i) => i.file).sort());

  // no coordinate anywhere: not as a key, not as a number, not inside a string
  const text = JSON.stringify(analysis);
  const { cx, cy, box } = rule.plotBox(PLOT.lon, PLOT.lat, lib.toUtm);
  for (const secret of [PLOT.lon, PLOT.lat, cx, cy, ...box, String(PLOT.lon).slice(0, 6), String(PLOT.lat).slice(0, 6)]) assert.ok(!text.includes(String(secret)), `the private output contains ${secret}`);
  assert.deepEqual(locationLeaks(analysis), []);
  const numbers = [];
  JSON.stringify(analysis, (k, v) => (typeof v === "number" && numbers.push(v), v));
  for (const v of numbers) assert.ok(Math.abs(v - PLOT.lon) > 0.05 && Math.abs(v - PLOT.lat) > 0.05, `the number ${v} is close to the plot's longitude or latitude`);
  // offsets from the plot centre are withheld too: with the public fire file they would give the centre away
  for (const f of analysis.fire_points) assert.deepEqual([f.offset_m, f.distance_m, f.offset_withheld], [null, null, true]);
  assert.ok(analysis.fire_points.every((f) => f.used_by_rule), "a private analysis lists no nearby detections beyond the rule's own");
});

test("private analysis gives fire offsets only when asked", async () => {
  const { analysis } = await analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, withFireOffsets: true, evidenceDir: emptyEvidenceDir });
  assert.deepEqual(checkAnalysis(analysis), []);
  const f = analysis.fire_points[0];
  // the fixture places the point about 120 m east and 80 m south; the plot centre snaps to the 20 m grid
  assert.ok(Math.abs(f.offset_m.east - 120) <= 15 && Math.abs(f.offset_m.north + 80) <= 15, JSON.stringify(f.offset_m));
  assert.deepEqual(analysis.plot.location, { public: false });
});

test("public analysis carries the location and a box for every picture", async () => {
  const { analysis } = await analyse(raw({ ...PLOT, public: true }), { deps: burnedDeps(), fixture: true, public: true, evidenceDir: emptyEvidenceDir });
  assert.deepEqual(checkAnalysis(analysis), []);
  const loc = analysis.plot.location;
  assert.equal(loc.public, true);
  assert.deepEqual([loc.lon, loc.lat, loc.utm_zone], [PLOT.lon, PLOT.lat, 47]);
  assert.equal(loc.box_utm[2] - loc.box_utm[0], 400);
  assert.ok(loc.bbox_lonlat[0] < PLOT.lon && PLOT.lon < loc.bbox_lonlat[2] && loc.bbox_lonlat[1] < PLOT.lat && PLOT.lat < loc.bbox_lonlat[3]);
  assert.ok(analysis.images.every((i) => i.bbox_lonlat[0] < loc.bbox_lonlat[0] && i.bbox_lonlat[3] > loc.bbox_lonlat[3]), "the picture is wider than the plot");
  assert.equal(analysis.fire_points[0].distance_m, Math.round(Math.hypot(analysis.fire_points[0].offset_m.east, analysis.fire_points[0].offset_m.north)));
});

test("fire points of other satellites are context only, and only for a public plot", async () => {
  // SYNTHETIC detections: one 500 m east of the plot centre, one far away
  const other = () => [{ name: "MODIS", source: { name: "SYNTHETIC other sensor", url: "fixture://", retrieved_at: null, sha256: null }, rows: [
    { lat: PLOT.lat, lon: PLOT.lon + 500 / 105500, date: day(18), time: "0700", confidence: "60", frp: 9, scan: 1.2, track: 1.1, sensor: "MODIS Aqua", fixture: true },
    { lat: PLOT.lat + 0.02, lon: PLOT.lon, date: day(18), time: "0700", confidence: "60", frp: 9, scan: 1.2, track: 1.1, sensor: "MODIS Aqua", fixture: true },
  ] }];
  const pub = (await analyse(raw({ ...PLOT, public: true }), { deps: { ...burnedDeps(), otherFires: async () => other() }, fixture: true, public: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.deepEqual(checkAnalysis(pub), []);
  assert.deepEqual(pub.fire_points.map((f) => [f.source, f.used_by_rule]), [["VIIRS S-NPP", true], ["MODIS Aqua", false]]);
  assert.ok(Math.abs(pub.fire_points[1].distance_m - 500) < 20);
  assert.equal(pub.rule.trace[3].value, 1, "the rule still counts one fire point");
  const priv = (await analyse(raw(PLOT), { deps: { ...burnedDeps(), otherFires: async () => other() }, fixture: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.deepEqual(priv.fire_points.map((f) => f.source), ["VIIRS S-NPP"]);
  // a failed download of the other sensors is reported, not fatal
  const failed = (await analyse(raw({ ...PLOT, public: true }), { deps: { ...burnedDeps(), otherFires: async () => { throw new Error("synthetic failure"); } }, fixture: true, public: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.equal(failed.rule.result, "burned");
  assert.ok(failed.limits.some((l) => /other satellites could not be loaded/.test(l)));
});

test("the fire test is a square: a point 448 m away in a straight line counts, one 400 m due east does not", async () => {
  // SYNTHETIC points. 307 m east and 326 m south is 448 m from the centre, yet both offsets are under 390 m.
  const deps = makeDeps({ dates, firePoints: [{ date: day(12), east: 307, north: -326 }, { date: day(12), east: 400, north: 0 }] });
  const a = (await analyse(raw({ ...PLOT, public: true }), { deps, fixture: true, public: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.deepEqual(checkAnalysis(a), []);
  const [corner, east] = a.fire_points;
  assert.equal(corner.used_by_rule, true);
  assert.ok(corner.distance_m > 430 && corner.rule_offset_m < 345, JSON.stringify(corner));
  assert.equal(east.used_by_rule, false);
  assert.ok(east.rule_offset_m > 390 && east.distance_m < corner.distance_m, JSON.stringify(east));
  assert.equal(a.rule.trace[3].value, 1);
  // withheld together with the offsets for a private plot
  const priv = (await analyse(raw(PLOT), { deps, fixture: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.deepEqual(priv.fire_points.map((f) => [f.offset_m, f.distance_m, f.rule_offset_m]), [[null, null, null]]);
});

test("--public is refused for a plot file that is not marked public, and for a plot with a record on chain", async () => {
  await assert.rejects(analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, public: true, evidenceDir: emptyEvidenceDir }), /"public": true/);
  // village-b has evidence/village-b/evidence.json in the repository: its location is private
  await assert.rejects(analyse(raw({ ...PLOT, id: "village-b", public: true }), { deps: burnedDeps(), fixture: true, public: true }), /without --public/);
});

test("trace, warnings and quality counts are computed from the data", async () => {
  const { analysis } = await analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, evidenceDir: emptyEvidenceDir });
  assert.deepEqual(analysis.rule.trace.map((t) => [t.test, t.value, t.threshold, t.pass]), [
    ["enough_images", 7, 6, true],
    ["scar_share", 0.5, 0.2, true],
    ["fire_point_match", 1, 1, true],
    ["fire_points_in_radius", 1, 1, true],
  ]);
  assert.deepEqual([analysis.quality.scenes_found, analysis.quality.scenes_used, analysis.quality.excluded_cloud, analysis.quality.max_gap_days], [8, 7, 1, 10]);
  // one story for the gaps: 10 days between two images, 0 at the start, 110 from the last image (10 February) to 31 May
  const q = analysis.quality;
  assert.deepEqual([q.max_gap_days, q.uncovered_at_season_start_days, q.uncovered_at_season_end_days, q.longest_uncovered_days], [10, 0, 110, 110]);
  assert.deepEqual(q.longest_uncovered, { from: day(40), to: "2025-05-31", kind: "season_end" });
  const gapWarning = q.warnings.find((w) => w.code === "long_gap");
  assert.deepEqual([gapWarning.days, gapWarning.kind, gapWarning.count], [110, "season_end", 1]);
  assert.equal(
    gapWarning.text,
    `The longest stretch without a clear image is 110 days, ${day(40)} to 2025-05-31 (from the last clear image to the end of the season). Longest gap between two clear images: 10 days. From the start of the season to the first clear image: 0 days. From the last clear image to the end of the season: 110 days. 1 stretch is longer than 15 days. A burn in such a stretch could go unseen.`
  );
  const codes = analysis.quality.warnings.map((w) => w.code);
  // 7 clear images (< 10), a 110-day stretch to the end of the season, a fire pixel of 390 m by 360 m
  assert.deepEqual(codes, ["fire_pixel_larger_than_plot", "long_gap", "few_clear_images", "plot_is_point_not_boundary"]);
  assert.match(analysis.quality.warnings[0].text, /390 m by 360 m/);
  assert.match(analysis.quality.warnings[0].text, /when its east and north offsets from the plot centre are both 390 m or less \(a square, so up to about 550 m at a corner\)/);
  assert.equal(analysis.rule.fire_test, "square_max_offset");
  assert.ok(!/% of that pixel/.test(analysis.quality.warnings[0].text), "a private analysis does not say how much of the fire pixel lies on the plot");
  assert.equal(analysis.scenes[1].excluded_reason, "cloud_in_plot");
  assert.equal(analysis.scenes[1].nbr, null);
  assert.equal(analysis.pair.dnbr.histogram.counts.reduce((a, b) => a + b, 0), 400);
  assert.equal(analysis.fire_point_pairs[0].same_as_rule_pair, true);
});

test("warnings appear only when their condition holds", async () => {
  // a share of 0.25 is within 0.1 of the threshold; the next clear image after the fire point comes 15 days later
  const near = makeDeps({ dates: [0, 5, 10, 15, 30, 35, 40].map(day), burnFrom: day(30), burnWidthM: 100, firePoints: [{ date: day(15), east: 0, north: 0 }] });
  const a = (await analyse(raw({ ...PLOT, pickedAsClearExample: true }), { deps: near, fixture: true, evidenceDir: emptyEvidenceDir })).analysis;
  const codes = a.quality.warnings.map((w) => w.code);
  assert.ok(codes.includes("scar_share_near_threshold") && codes.includes("no_clear_image_within_days_of_fire") && codes.includes("picked_as_clear_example"), codes.join());
  assert.equal(a.quality.warnings.find((w) => w.code === "no_clear_image_within_days_of_fire").days, 15);
  // a clean season with images every five days to the end: only the warning that always applies
  const all = Array.from({ length: 31 }, (_, i) => day(i * 5));
  const b = (await analyse(raw(PLOT), { deps: makeDeps({ dates: all }), fixture: true, evidenceDir: emptyEvidenceDir })).analysis;
  assert.equal(b.rule.result, "clean");
  assert.deepEqual(b.quality.warnings.map((w) => w.code), ["plot_is_point_not_boundary"]);
  assert.deepEqual(checkAnalysis(b), []);
});

test("gap keys: between images, at the season start, at the season end, and the longest of the three", async () => {
  const q = async (dates, cloudy = []) => (await analyse(raw(PLOT), { deps: makeDeps({ dates: dates.map(day), cloudy: cloudy.map(day) }), fixture: true, evidenceDir: emptyEvidenceDir })).analysis.quality;
  const keys = (x) => [x.max_gap_days, x.uncovered_at_season_start_days, x.uncovered_at_season_end_days, x.longest_uncovered_days, x.longest_uncovered.kind, x.longest_uncovered.from, x.longest_uncovered.to];
  // images every 10 days from day 20 to day 140, one 30-day hole in the middle: the hole is the longest stretch
  let x = await q([20, 30, 40, 70, 80, 90, 100, 110, 120, 130, 140]);
  assert.deepEqual(keys(x), [30, 20, 10, 30, "between_images", day(40), day(70)]);
  assert.deepEqual([x.warnings.find((w) => w.code === "long_gap").days, x.warnings.find((w) => w.code === "long_gap").count], [30, 2]); // the hole and the 20 days at the start
  // the first image comes late: the start of the season is the longest stretch
  x = await q([60, 70, 80, 90, 100, 110, 120, 130, 140, 150]);
  assert.deepEqual(keys(x), [10, 60, 0, 60, "season_start", "2025-01-01", day(60)]);
  // equal lengths: a gap between images is named before the season edges
  x = await q([20, 40, 60, 80, 100, 120, 130]);
  assert.deepEqual(keys(x), [20, 20, 20, 20, "between_images", day(20), day(40)]);
  // nothing over 15 days: no long_gap warning, and the keys are still there
  x = await q(Array.from({ length: 31 }, (_, i) => i * 5));
  assert.deepEqual(keys(x), [5, 0, 0, 5, "between_images", "2025-01-01", day(5)]);
  assert.ok(!x.warnings.some((w) => w.code === "long_gap"));
  // one used image: no gap between images, only the two season edges
  x = await q([50]);
  assert.deepEqual(keys(x), [null, 50, 100, 100, "season_end", day(50), "2025-05-31"]);
  assert.match(x.warnings.find((w) => w.code === "long_gap").text, /No gap between two clear images: there is only one\./);
  // no used image: the whole season is uncovered
  x = await q([50], [50]);
  assert.deepEqual(keys(x), [null, null, null, 150, "whole_season", "2025-01-01", "2025-05-31"]);
  assert.equal(x.warnings.find((w) => w.code === "long_gap").text, "The longest stretch without a clear image is 150 days, 2025-01-01 to 2025-05-31 (the whole season, which has no clear image). 1 stretch is longer than 15 days. A burn in such a stretch could go unseen.");
});

test("no images at all: unclear, no pair, no pictures, still a valid file", async () => {
  const { analysis, files } = await analyse(raw(PLOT), { deps: makeDeps({ dates: [day(3)], cloudy: [day(3)] }), fixture: true, evidenceDir: emptyEvidenceDir });
  assert.deepEqual(checkAnalysis(analysis), []);
  assert.deepEqual([analysis.rule.result, analysis.rule.unclear_reason, analysis.pair, analysis.images.length, Object.keys(files).length], ["unclear", "too_few_images", null, 0, 0]);
  assert.equal(analysis.rule.trace[1].value, null);
});

test("comparison with a committed evidence file: a match is a match, a difference is reported and never smoothed over", async () => {
  // a stand-in evidence folder (synthetic), written under evidence-lab/cache/. The real evidence/ folder is never written.
  const plot = { ...PLOT, id: "fixture-chain" };
  const run = await rule.evaluate(plot, burnedDeps());
  const dir = path.join(TMP, "evidence");
  const write = (fields) => cache.writeJson(path.join(dir, plot.id, "evidence.json"), { fixture: true, plot: { id: plot.id, plotHash: lib.sha256(raw(plot)) }, ...rule.asEvidenceFields(run), rules: rule.RULES, images: [], ...fields });

  write({});
  let a = (await analyse(raw(plot), { deps: burnedDeps(), fixture: true, evidenceDir: dir })).analysis;
  assert.deepEqual(a.onchain_evidence.reproduced.status, "match");
  assert.deepEqual(a.onchain_evidence.reproduced.differences, []);
  assert.equal(a.onchain_evidence.path, "evidence/fixture-chain/evidence.json");
  assert.deepEqual(checkAnalysis(a), []);

  const mine = rule.asEvidenceFields(run);
  write({ result: "clean", imagesUsed: [...mine.imagesUsed.slice(1), "2025-05-30"], burnScar: { ...mine.burnScar, sharePct: 49.9 } });
  a = (await analyse(raw(plot), { deps: burnedDeps(), fixture: true, evidenceDir: dir })).analysis;
  assert.equal(a.onchain_evidence.reproduced.status, "mismatch");
  assert.deepEqual(a.onchain_evidence.reproduced.differences.map((d) => d.field), ["result", "burnScar", "imagesUsed"]);
  const used = a.onchain_evidence.reproduced.differences[2];
  assert.deepEqual([used.only_in_committed, used.only_in_recomputed], [["2025-05-30"], [mine.imagesUsed[0]]]);
  assert.equal(a.rule.result, "burned", "the recomputed result is reported as computed, not replaced by the committed one");
  assert.deepEqual(checkAnalysis(a), []);

  // a different plot file than the one the evidence was made from
  write({});
  a = (await analyse(raw({ ...plot, salt: "another" }), { deps: burnedDeps(), fixture: true, evidenceDir: dir })).analysis;
  assert.deepEqual(a.onchain_evidence.reproduced.differences.map((d) => d.field), ["plotHash"]);
});

test("the village flow: a private plot file with a record on chain is compared with the committed evidence, which is only read", async () => {
  // SYNTHETIC stand-in for data/private/village-b.json. The real file is not in the repository.
  const evidenceFile = path.join(cache.ROOT, "evidence", "village-b", "evidence.json");
  const before = fs.readFileSync(evidenceFile);
  const committed = JSON.parse(before);
  const plot = { ...PLOT, id: "village-b", name: "Village B (invented)", salt: "synthetic" };
  // synthetic images on the committed pair's dates, so the picture comparison runs too
  const deps = makeDeps({ plot, dates: ["2025-02-22", "2025-02-27", committed.burnScar.before, committed.burnScar.after, "2025-03-24", "2025-03-29"], burnFrom: committed.burnScar.after, firePoints: [{ date: "2025-03-12", east: 10, north: 10 }] });
  const { analysis } = await analyse(raw(plot), { deps, fixture: true });
  assert.deepEqual(checkAnalysis(analysis), []);
  assert.deepEqual(analysis.plot.location, { public: false });
  const o = analysis.onchain_evidence;
  assert.equal(o.path, "evidence/village-b/evidence.json");
  assert.equal(o.sha256, lib.sha256(before));
  // synthetic data cannot reproduce the real evidence: the differences are listed one by one
  assert.equal(o.reproduced.status, "mismatch");
  const fields = o.reproduced.differences.map((d) => d.field);
  for (const f of ["plotHash", "firePoints", "burnScar", "imagesUsed", "images/before.png", "images/after.png"]) assert.ok(fields.includes(f), `${f} not reported: ${fields}`);
  assert.ok(!fields.includes("rules"), "the copied constants equal the committed ones");
  assert.ok(!fields.includes("result"), "both say burned, so result is not listed as a difference");
  assert.deepEqual(o.reproduced.images.map((i) => [i.file, i.compared, i.file_hash_equal, i.pixels_equal]), [["before.png", true, false, false], ["after.png", true, false, false]]);
  assert.ok(analysis.quality.warnings.some((w) => w.code === "picked_as_clear_example" && /README/.test(w.text)));
  assert.ok(before.equals(fs.readFileSync(evidenceFile)), "the committed evidence file is unchanged");
});

test("pictures: fixed size, outline drawn, computed from band values", async () => {
  const { analysis, files } = await analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, evidenceDir: emptyEvidenceDir });
  for (const img of analysis.images) {
    const png = PNG.sync.read(files[img.file]);
    assert.deepEqual([png.width, png.height], [480, 480], img.file);
    assert.equal(img.sha256, lib.sha256(files[img.file]));
  }
  const px = (file, x, y) => [...PNG.sync.read(files[file]).data.subarray((y * 480 + x) * 4, (y * 480 + x) * 4 + 3)];
  const change = analysis.images.find((i) => i.kind === "dnbr").file;
  assert.deepEqual(px(change, 400, 400), [247, 247, 247], "no change outside the plot: the middle of the ramp");
  assert.deepEqual(px(change, 200, 240), [127, 59, 8], "the burned strip: the end of the ramp");
  assert.deepEqual(px(change, 300, 240), [247, 247, 247], "the unburned half of the plot");
  assert.deepEqual(px(change, 158, 240), [255, 220, 0], "plot outline, just outside the plot");
  // the same stretch on both dates: an unchanged pixel has the same colour before and after
  const [f1, f2] = analysis.images.filter((i) => i.kind === "falsecolor").map((i) => i.file);
  assert.deepEqual(px(f1, 400, 400), px(f2, 400, 400));
  assert.notDeepEqual(px(f1, 200, 240), px(f2, 200, 240));
  assert.deepEqual(px(f2, 200, 240), [Math.round((255 * 0.24) / 0.4), Math.round((255 * 0.14) / 0.5), Math.round((255 * 0.09) / 0.25)]);
});

test("writeOut replaces only its own chips; the index carries a top-level fixture key", async () => {
  const { writeOut, writeIndex } = require("../src/analyse");
  const outRoot = path.join(TMP, "out"); // a stand-in for out/, under evidence-lab/cache/
  const dir = path.join(outRoot, PLOT.id);
  // files that are not this package's: another session's folder and files, and a stale chip of an earlier run
  cache.writeFile(path.join(dir, "figures", "panel.png"), "theirs");
  cache.writeFile(path.join(dir, "note.json"), "{}");
  cache.writeFile(path.join(dir, "overview.png"), "theirs");
  cache.writeFile(path.join(dir, "nbr_2024-01-01.png"), "stale");
  cache.writeFile(path.join(dir, "dnbr_2024-01-01_2024-01-06.png"), "stale");

  const { analysis, files } = await analyse(raw(PLOT), { deps: burnedDeps(), fixture: true, evidenceDir: emptyEvidenceDir });
  writeOut(analysis, files, outRoot);
  const now = fs.readdirSync(dir).sort();
  assert.deepEqual(now, [...Object.keys(files), "analysis.json", "figures", "note.json", "overview.png"].sort(), "stale chips are gone, everything else stays");
  assert.equal(fs.readFileSync(path.join(dir, "figures", "panel.png"), "utf8"), "theirs");
  assert.equal(fs.readFileSync(path.join(dir, "overview.png"), "utf8"), "theirs");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "analysis.json"), "utf8")), analysis);

  const idx = writeIndex(outRoot);
  assert.deepEqual(Object.keys(idx), ["schema", "fixture", "generated_at", "plots", "region", "scan"]);
  assert.equal(idx.fixture, true, "a fixture analysis in the list makes the whole index a fixture");
  assert.deepEqual(idx.plots, [{ id: PLOT.id, dir: PLOT.id, analysis: `${PLOT.id}/analysis.json`, location_public: false, result: "burned", fixture: true }]);
  assert.deepEqual([idx.region, idx.scan], [null, null]);
});

test("statistics helpers", () => {
  assert.deepEqual(summary(Float32Array.from([NaN, 0, 0.5, 1, NaN])), { mean: 0.5, median: 0.5, p10: 0.1, p90: 0.9, n: 3 });
  assert.equal(summary(Float32Array.from([NaN])), null);
  assert.deepEqual(histogram([-1, -0.2, 0.26, 0.27, 0.7, 2, NaN], [-2, -0.2, 0.27, 2]).counts, [1, 2, 3]);
});

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
