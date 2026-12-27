"use strict";
// Tests of the copied rule. Every array below is SYNTHETIC TEST DATA, not a satellite measurement.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const rule = require("../src/rule");
const { PLOT, day, makeDeps } = require("./fixture");

const img = (date, values) => ({ date, nbr: Float32Array.from(values) });
const fire = (date) => ({ date, time: "0630", confidence: "n", frp: 1, fixture: true });
/** Six clear images five days apart with a steady burn ratio; `change` replaces values from image index `at` on. */
const season = (n = 6, at = null, after = null) => Array.from({ length: n }, (_, i) => img(day(i * 5), at !== null && i >= at ? after : [0.5, 0.5, 0.5, 0.5, 0.5]));

test("constants are the ones in verifier/check.js and in the juror policy", () => {
  const upstream = fs.readFileSync(path.join(__dirname, "..", "..", "verifier", "check.js"), "utf8"); // read as text; never loaded
  for (const [k, v] of Object.entries(rule.RULES)) assert.match(upstream, new RegExp(`\\b${k}: ${String(v).replace(".", "\\.")},`), `${k} differs from upstream`);
  assert.equal(Object.keys(rule.RULES).length, 9);
  assert.match(upstream, /new Set\(\[4, 5, 6, 7\]\)/);
  assert.deepEqual([...rule.CLEAR], [4, 5, 6, 7]);
});

test("burned: a scar on the whole plot and a fire point between the two images", () => {
  const r = rule.decide(season(6, 3, [-0.2, -0.2, -0.2, -0.2, -0.2]), [fire(day(12))]);
  assert.equal(r.result, "burned");
  assert.equal(r.unclearReason, null);
  assert.equal(r.scar.share, 1);
  assert.deepEqual([r.scar.a.date, r.scar.b.date], [day(10), day(15)]);
});

test("clean: six images, no scar, no fire point", () => {
  const r = rule.decide(season(6), []);
  assert.equal(r.result, "clean");
  assert.equal(r.hasScar, false);
});

test("unclear, too_few_images: five images cannot be called clean", () => {
  const r = rule.decide(season(5), []);
  assert.equal(r.result, "unclear");
  assert.equal(r.unclearReason, "too_few_images");
});

test("unclear, fire_no_scar: a fire point but no scar", () => {
  const r = rule.decide(season(6), [fire(day(12))]);
  assert.equal(r.result, "unclear");
  assert.equal(r.unclearReason, "fire_no_scar");
});

test("unclear, scar_no_fire: a scar but no fire point at all", () => {
  const r = rule.decide(season(6, 3, [-0.2, -0.2, -0.2, -0.2, -0.2]), []);
  assert.equal(r.result, "unclear");
  assert.equal(r.unclearReason, "scar_no_fire");
});

test("the 20-day fire match: 20 days after the pair counts, 21 days does not", () => {
  const images = season(6, 3, [-0.2, -0.2, -0.2, -0.2, -0.2]); // pair is day 10 to day 15
  assert.equal(rule.decide(images, [fire(day(35))]).result, "burned"); // 20 days after day 15
  const late = rule.decide(images, [fire(day(36))]);
  assert.equal(late.result, "unclear");
  assert.equal(late.unclearReason, "scar_without_matching_fire");
  assert.equal(late.matched.length, 0);
});

test("the 35-day gap: a pair 35 days apart is compared, 36 days apart is skipped", () => {
  const low = [-0.2, -0.2, -0.2, -0.2, -0.2], high = [0.5, 0.5, 0.5, 0.5, 0.5];
  const at35 = rule.decide([img(day(0), high), img(day(35), low)], [fire(day(20))]);
  assert.equal(at35.pairs[0].tested, true);
  assert.equal(at35.result, "burned");
  const at36 = rule.decide([img(day(0), high), img(day(36), low)], [fire(day(20))]);
  assert.equal(at36.pairs[0].tested, false);
  assert.equal(at36.scar, null);
  assert.equal(at36.result, "unclear");
});

test("scar share: 20% of the plot is a scar, 19% is not; the largest pair is kept", () => {
  const before = new Array(100).fill(0.5);
  const after = (n) => before.map((v, i) => (i < n ? -0.2 : v));
  const at20 = rule.decide([img(day(0), before), img(day(5), after(20))], []);
  assert.equal(at20.scar.share, 0.2);
  assert.equal(at20.hasScar, true);
  const at19 = rule.decide([img(day(0), before), img(day(5), after(19))], []);
  assert.equal(at19.hasScar, false);
  // three images: the first pair has the larger share and is the one reported
  const three = rule.decide([img(day(0), before), img(day(5), after(10)), img(day(10), after(15))], []);
  assert.deepEqual([three.scar.a.date, three.scar.b.date, three.scar.share], [day(0), day(5), 0.1]);
});

test("a pixel must fall by 0.27 or more and end at 0.1 or lower; pixels unclear on either date are not compared", () => {
  const share = (a, b) => rule.pairShare(img(day(0), a), img(day(5), b));
  assert.equal(share([0.5], [0.05]).hit, 1); // fell 0.45, ends low
  assert.equal(share([0.5], [0.2]).hit, 0); // fell 0.3 but ends above 0.1: ripening crop, not a scar
  assert.equal(share([0.3], [0.05]).hit, 0); // ends low but fell only 0.25
  assert.deepEqual(share([0.5, NaN, 0.5], [0.0, 0.0, NaN]), { share: 1, hit: 1, both: 1 });
  assert.deepEqual(share([NaN], [NaN]), { share: 0, hit: 0, both: 0 });
});

test("burn ratio arithmetic, with and without the offset already applied", () => {
  const nir = Uint16Array.from([3000, 3000, 0, 3000, 1000]);
  const swir = Uint16Array.from([1000, 1000, 1000, 0, 1000]);
  const scl = Uint8Array.from([4, 9, 4, 4, 5]);
  // offset already applied by the data provider: values are used as they are
  const a = rule.nbrFromBands(nir, swir, scl, true);
  assert.ok(Math.abs(a.nbr[0] - 0.5) < 1e-6); // (3000 - 1000) / (3000 + 1000)
  assert.ok(Number.isNaN(a.nbr[1])); // cloud class
  assert.ok(Number.isNaN(a.nbr[2]) && Number.isNaN(a.nbr[3])); // 0 means no data
  assert.equal(a.nbr[4], 0); // (1000 - 1000) / 2000
  assert.equal(a.clearShare, 2 / 5);
  // offset not applied: 1000 is subtracted first, and a value is never allowed below 1
  const b = rule.nbrFromBands(nir, swir, scl, false);
  assert.ok(Math.abs(b.nbr[0] - (2000 - 1) / (2000 + 1)) < 1e-6);
  assert.equal(b.nbr[4], 0); // max(0, 1) on both sides
  assert.equal(b.clearShare, 2 / 5);
  assert.ok(a.nbr instanceof Float32Array);
});

test("fire points: the larger of the east and north distances must be 390 m or less, inside the season", () => {
  const toUtm = (lon, lat) => [lon, lat]; // identity: the test gives metres directly
  const plot = { seasonStart: "2025-01-01", seasonEnd: "2025-05-31" };
  const at = (x, y, date = "2025-03-01") => ({ lon: x, lat: y, date });
  const all = [at(390, 0), at(391, 0), at(389, 389), at(0, -390.5), at(10, 10, "2024-12-31"), at(10, 10, "2025-06-01"), at(10, 10, "2025-05-31")];
  const got = rule.firePointsInRadius(all, plot, 0, 0, toUtm);
  assert.deepEqual(got, [all[0], all[2], all[6]]);
});

test("the plot is a 400 m box snapped to the 20 m grid", () => {
  const { cx, cy, box } = rule.plotBox(0, 0, () => [432809.9, 2025270.1]);
  assert.deepEqual([cx, cy], [432800, 2025280]);
  assert.deepEqual(box, [432600, 2025080, 433000, 2025480]);
});

test("evaluate: the whole loop on synthetic scenes, including cloud, tile edge and failed reads", async () => {
  const dates = [0, 5, 10, 15, 20, 25, 30, 35].map(day);
  const deps = makeDeps({ dates, burnFrom: day(20), burnWidthM: 200, cloudy: [day(5)], outsideTile: [day(30)], failing: [day(35)], firePoints: [{ date: day(18), east: 50, north: -60 }] });
  const run = await rule.evaluate(PLOT, deps);
  assert.equal(run.result, "burned");
  assert.equal(run.scar.share, 0.5);
  assert.deepEqual([run.scar.a.date, run.scar.b.date], [day(15), day(20)]);
  assert.deepEqual(run.scenes.map((s) => s.excludedReason), [null, "cloud_in_plot", null, null, null, null, "outside_tile", "read_error"]);
  assert.equal(run.used.length, 5);
  assert.equal(run.points.length, 1);
  assert.deepEqual(rule.asEvidenceFields(run), {
    result: "burned",
    firePoints: [{ date: day(18), time: "0630", confidence: "n", frp: 5.5 }],
    burnScar: { sharePct: 50, before: day(15), after: day(20), found: true },
    imagesUsed: [day(0), day(10), day(15), day(20), day(25)],
  });
});

test("evaluate gives the same answer whether or not the offset was already applied", async () => {
  const dates = [0, 5, 10, 15, 20, 25].map(day);
  const opts = { dates, burnFrom: day(15), burnWidthM: 120 };
  const a = await rule.evaluate(PLOT, makeDeps({ ...opts, boaOffsetApplied: true }));
  const b = await rule.evaluate(PLOT, makeDeps({ ...opts, boaOffsetApplied: false }));
  assert.equal(a.scar.share, 0.3);
  assert.equal(b.scar.share, 0.3);
  assert.equal(a.result, "unclear");
  assert.equal(a.unclearReason, "scar_no_fire");
});

test("the juror policy states the same thresholds (docs/dispute-policy.md, read only)", () => {
  const policy = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "dispute-policy.md"), "utf8");
  const R = rule.RULES;
  for (const [what, pattern] of [
    ["scarDrop", new RegExp(`falls by at least ${R.scarDrop}\\b`)],
    ["scarMaxAfter", new RegExp(`ends at ${R.scarMaxAfter.toFixed(2)} or lower`)],
    ["scarShare", new RegExp(`At least ${R.scarShare * 100}%`)],
    ["maxGapDays", new RegExp(`No more than ${R.maxGapDays} days apart`)],
    ["minClearShare", new RegExp(`at least ${R.minClearShare * 100}% cloud-free`)],
    // The number agrees. The wording reads as a circle, while the code tests a square (see README): reported, not changed.
    ["fireRadiusM", new RegExp(`within ${R.fireRadiusM} m of the plot centre`)],
    ["matchDays", new RegExp(`within ${R.matchDays} days of either`)],
    ["minImages", new RegExp(`At least ${R.minImages} usable images`)],
  ])
    assert.match(policy, pattern, `${what}: the policy and the rule differ. Report it; change neither file.`);
});
