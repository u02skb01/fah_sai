"use strict";
// Faithful copy of the burn rule in verifier/check.js (upstream main at 1b1f6f8).
// Same constants, same loops, same comparisons. It returns everything it computed and writes nothing.
// The thresholds also appear in docs/dispute-policy.md, which jurors read; the two agree.

const RULES = {
  halfWidthM: 200, // plot is a 400 m square
  fireRadiusM: 390, // half the plot plus half a 375 m fire pixel; applied to the east and north offsets separately (a square)
  scarDrop: 0.27, // fall in Normalised Burn Ratio between two clear images
  scarMaxAfter: 0.1, // and a low value afterwards, so ripening crops are less likely to count
  scarShare: 0.2, // share of the plot that must show a scar
  minClearShare: 0.8, // share of cloud-free pixels for an image to be used
  minImages: 6,
  maxGapDays: 35,
  matchDays: 20, // fire point must fall within the scar's image pair, plus or minus this many days
};
const CLEAR = new Set([4, 5, 6, 7]); // vegetation, bare soil, water, unclassified
const days = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000;

/** NBR = (nir08 - swir22) / (nir08 + swir22) on clear pixels; NaN elsewhere. Copy of nbr() upstream. */
function nbrFromBands(nir, swir, scl, boaOffsetApplied) {
  const offset = boaOffsetApplied ? 0 : -1000;
  const out = new Float32Array(nir.length).fill(NaN);
  let clear = 0;
  for (let i = 0; i < out.length; i++) {
    if (!CLEAR.has(scl[i]) || nir[i] === 0 || swir[i] === 0) continue;
    const n = Math.max(nir[i] + offset, 1);
    const s = Math.max(swir[i] + offset, 1);
    out[i] = (n - s) / (n + s);
    clear++;
  }
  return { nbr: out, clearShare: clear / out.length };
}

/** Plot centre snapped to the 20 m grid and its 400 m box [minX, minY, maxX, maxY], in UTM metres. */
function plotBox(lon, lat, toUtm) {
  const [cx, cy] = toUtm(lon, lat).map((v) => Math.round(v / 20) * 20);
  const h = RULES.halfWidthM;
  return { cx, cy, box: [cx - h, cy - h, cx + h, cy + h] };
}

/**
 * Fire points in season that the rule counts. The test is a square, not a circle: a point counts when the larger of
 * its east and north offsets from the plot centre is fireRadiusM or less, so a counted point can be up to about
 * 550 m away at a corner. This is what upstream does; "radius" is upstream's name for the constant.
 */
function firePointsInRadius(all, plot, cx, cy, toUtm) {
  return all.filter((f) => {
    if (f.date < plot.seasonStart || f.date > plot.seasonEnd) return false;
    const [x, y] = toUtm(f.lon, f.lat);
    return Math.max(Math.abs(x - cx), Math.abs(y - cy)) <= RULES.fireRadiusM;
  });
}

/** Scar share of one image pair: pixels where NBR fell by scarDrop or more and ended at scarMaxAfter or lower. */
function pairShare(a, b) {
  let hit = 0, both = 0;
  for (let p = 0; p < a.nbr.length; p++) {
    if (Number.isNaN(a.nbr[p]) || Number.isNaN(b.nbr[p])) continue;
    both++;
    if (a.nbr[p] - b.nbr[p] >= RULES.scarDrop && b.nbr[p] <= RULES.scarMaxAfter) hit++;
  }
  return { share: both ? hit / both : 0, hit, both };
}

/**
 * The decision, given the used images (in date order, each {date, nbr}) and the fire points in radius.
 * `pairs` lists every consecutive pair, tested or skipped; upstream keeps only the largest share.
 */
function decide(used, points) {
  let scar = null;
  const pairs = [];
  for (let i = 1; i < used.length; i++) {
    const a = used[i - 1], b = used[i];
    const gap = days(a.date, b.date);
    if (gap > RULES.maxGapDays) {
      pairs.push({ before: a.date, after: b.date, gapDays: gap, tested: false, share: null, hit: null, both: null });
      continue;
    }
    const { share, hit, both } = pairShare(a, b);
    pairs.push({ before: a.date, after: b.date, gapDays: gap, tested: true, share, hit, both });
    if (!scar || share > scar.share) scar = { share, hit, both, a, b };
  }

  const hasScar = !!scar && scar.share >= RULES.scarShare;
  const matched = hasScar
    ? points.filter((f) => f.date >= scar.a.date && f.date <= scar.b.date || Math.min(days(f.date, scar.a.date), days(f.date, scar.b.date)) <= RULES.matchDays)
    : [];
  const enough = used.length >= RULES.minImages;
  const result = hasScar && matched.length ? "burned" : enough && !hasScar && !points.length ? "clean" : "unclear";

  // Why a result is unclear. This naming is ours; upstream only says "unclear".
  let unclearReason = null;
  if (result === "unclear") {
    if (hasScar) unclearReason = points.length ? "scar_without_matching_fire" : "scar_no_fire";
    else if (!enough) unclearReason = "too_few_images";
    else unclearReason = "fire_no_scar";
  }
  return { scar, hasScar, matched, enough, result, unclearReason, pairs };
}

/**
 * Runs the rule for one plot. `deps` supplies the data, so nothing here touches the disk or the network:
 *   fires(year) -> [{lat, lon, date, time, confidence, frp, ...}]
 *   scenes(lon, lat, start, end) -> Sentinel-2 items in date order, one per day
 *   readBox(url, box) -> {data, width, height} or null when the box is not inside the tile
 *   toUtm(lon, lat) -> [x, y]
 * Upstream stops on a failed read. Here a read that still fails after the retries is recorded as
 * `read_error` and the scene is left out; the caller must show that.
 */
async function evaluate(plot, deps) {
  const { cx, cy, box } = plotBox(plot.lon, plot.lat, deps.toUtm);
  const points = firePointsInRadius(await deps.fires(+plot.seasonStart.slice(0, 4)), plot, cx, cy, deps.toUtm);

  const found = await deps.scenes(plot.lon, plot.lat, plot.seasonStart, plot.seasonEnd);
  const scenes = await Promise.all(
    found.map(async (scene) => {
      const row = { scene, date: scene.properties.datetime.slice(0, 10), nbr: null, clearShare: null, used: false, excludedReason: null, error: null, bands: null };
      let bands;
      try {
        bands = await Promise.all(["nir08", "swir22", "scl"].map((k) => deps.readBox(scene.assets[k].href, box)));
      } catch (e) {
        return { ...row, excludedReason: "read_error", error: String(e.message || e) };
      }
      const [nir, swir, scl] = bands;
      if (!nir || !swir || !scl) return { ...row, excludedReason: "outside_tile" };
      const r = nbrFromBands(nir.data, swir.data, scl.data, scene.properties["earthsearch:boa_offset_applied"]);
      const used = r.clearShare >= RULES.minClearShare;
      return { ...row, ...r, bands: { nir, swir, scl }, used, excludedReason: used ? null : "cloud_in_plot" };
    })
  );
  const used = scenes.filter((s) => s.used);
  return { rules: RULES, cx, cy, box, points, scenes, used, ...decide(used, points) };
}

/** The same four fields that verifier/check.js writes to evidence.json, for a field-by-field comparison. */
function asEvidenceFields(run) {
  return {
    result: run.result,
    firePoints: run.points.map((f) => ({ date: f.date, time: f.time, confidence: f.confidence, frp: f.frp })),
    burnScar: run.scar && { sharePct: +(run.scar.share * 100).toFixed(1), before: run.scar.a.date, after: run.scar.b.date, found: run.hasScar },
    imagesUsed: run.used.map((u) => u.date),
  };
}

module.exports = { RULES, CLEAR, days, nbrFromBands, plotBox, firePointsInRadius, pairShare, decide, evaluate, asEvidenceFields };
