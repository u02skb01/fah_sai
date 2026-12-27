#!/usr/bin/env node
"use strict";
// Analyses one plot with the unchanged burn rule and writes evidence-lab/out/<plot id>/analysis.json and PNG chips.
//
//   node evidence-lab/src/analyse.js <plot.json> [--public] [--with-fire-offsets]
//
// Without --public the output holds no coordinates, boxes or footprints.
// If evidence/<id>/evidence.json exists, the result is compared with it field by field. A difference is reported,
// never smoothed over, and the committed evidence file is never written.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const proj4 = require("proj4");
const { PNG } = require("pngjs");
const lib = require("../../verifier/lib"); // helpers only. verifier/check.js is never loaded: it writes into evidence/.
const cache = require("./cache");
const rule = require("./rule");
const render = require("./render");

const VERSION = "0.1.0";
const SCHEMA = "fahsai.analysis/1";
const UTM47 = "+proj=utm +zone=47 +datum=WGS84 +units=m +no_defs";
const toLonLat = (x, y) => proj4(UTM47, "EPSG:4326", [x, y]);
const MARGIN_M = 400; // chips show the plot plus this margin on each side
const HIST_EDGES = [-2.0, -0.2, -0.1, 0.0, 0.1, 0.27, 0.44, 0.66, 2.0];
// Thresholds for the quality warnings. They are this package's own and are not part of the burn rule.
const QUALITY = { longGapDays: 15, fewClearImages: 10, nearThreshold: 0.1, fireImageDays: 10, contextRadiusM: 1500 };

// The rule's fire test is a square, not a circle: verifier/check.js compares the larger of the east and north offsets with fireRadiusM.
const FIRE_TEST = "square_max_offset";
const fireTestWords = (r = rule.RULES.fireRadiusM) =>
  `its east and north offsets from the plot centre are both ${r} m or less (a square, so up to about ${Math.round((r * Math.SQRT2) / 10) * 10} m at a corner)`;

const round = (v, d = 4) => (v == null || Number.isNaN(v) ? null : +v.toFixed(d));
const dayNumber = (d) => Date.parse(d + "T00:00:00Z") / 86400000;

/** Mean, median, 10th and 90th percentile of the values that are not NaN (linear interpolation between ranks). */
function summary(values) {
  const v = Array.from(values).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => {
    const x = p * (v.length - 1), i = Math.floor(x);
    return v[i] + (v[Math.min(i + 1, v.length - 1)] - v[i]) * (x - i);
  };
  return { mean: round(v.reduce((a, b) => a + b, 0) / v.length), median: round(q(0.5)), p10: round(q(0.1)), p90: round(q(0.9)), n: v.length };
}

function histogram(values, edges) {
  const counts = new Array(edges.length - 1).fill(0);
  for (const x of values) {
    if (Number.isNaN(x)) continue;
    let i = edges.length - 2;
    while (i > 0 && x < edges[i]) i--;
    counts[i]++;
  }
  return { edges, counts };
}

function gitState() {
  try {
    const opt = { cwd: cache.ROOT, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, stdio: ["ignore", "pipe", "ignore"] };
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], opt).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "evidence-lab/src"], opt).trim();
    return dirty ? `uncommitted (base ${head})` : head;
  } catch {
    return "unknown";
  }
}

/** Notes about how a plot was chosen, kept beside the plot files because the private plot files cannot be edited. */
function selectionNote(plot) {
  if (plot.pickedAsClearExample === true || plot.picked_as_clear_example === true) return { source: "the plot file" };
  const file = path.join(cache.LAB, "plots", "selection-notes.json");
  if (!fs.existsSync(file)) return null;
  const note = JSON.parse(fs.readFileSync(file, "utf8"))[plot.id];
  return note && note.picked_as_clear_example ? note : null;
}

function compareWithCommitted(run, ev, plotHash) {
  const mine = rule.asEvidenceFields(run);
  const differences = [];
  if (ev.plot.plotHash !== plotHash)
    differences.push({ field: "plotHash", committed: ev.plot.plotHash, recomputed: plotHash, note: "This plot file is not the file the committed evidence was made from." });
  if (JSON.stringify(ev.rules) !== JSON.stringify(rule.RULES)) differences.push({ field: "rules", committed: ev.rules, recomputed: rule.RULES });
  for (const field of ["result", "firePoints", "burnScar"])
    if (JSON.stringify(ev[field]) !== JSON.stringify(mine[field])) differences.push({ field, committed: ev[field], recomputed: mine[field] });
  if (JSON.stringify(ev.imagesUsed) !== JSON.stringify(mine.imagesUsed)) {
    const a = new Set(ev.imagesUsed), b = new Set(mine.imagesUsed);
    differences.push({
      field: "imagesUsed",
      committed_count: ev.imagesUsed.length,
      recomputed_count: mine.imagesUsed.length,
      only_in_committed: ev.imagesUsed.filter((d) => !b.has(d)),
      only_in_recomputed: mine.imagesUsed.filter((d) => !a.has(d)),
    });
  }
  return differences;
}

/**
 * Runs the rule and builds the analysis. Returns {analysis, files}: `files` maps a file name to PNG bytes.
 * Nothing is written here. opts: public, withFireOffsets, fixture, deps (for tests), evidenceDir, now.
 */
async function analyse(raw, opts = {}) {
  const plot = JSON.parse(raw);
  for (const k of ["id", "name", "lon", "lat", "seasonStart", "seasonEnd"]) if (plot[k] === undefined) throw new Error(`plot file has no "${k}"`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(plot.id)) throw new Error(`plot id must be lower-case letters, digits and dashes: ${plot.id}`);
  const isPublic = !!opts.public;
  const evidenceFile = path.join(opts.evidenceDir || path.join(cache.ROOT, "evidence"), plot.id, "evidence.json");
  const hasChainRecord = fs.existsSync(evidenceFile);
  if (isPublic && hasChainRecord) throw new Error(`${plot.id} has a record on chain and its location is private. Run it without --public.`);
  if (isPublic && plot.public !== true) throw new Error(`--public needs "public": true in the plot file, so a private plot cannot be published by mistake.`);
  const showOffsets = isPublic || !!opts.withFireOffsets;

  // data sources, recorded as they are used
  const used = { search: null, fires: null, windows: new Map(), others: [] };
  const deps = opts.deps || {
    toUtm: lib.toUtm,
    fires: async (year) => {
      const f = await cache.fires(year);
      used.fires = f.source;
      return f.rows;
    },
    scenes: async (...a) => {
      const s = await cache.scenes(...a);
      used.search = s;
      return s.features;
    },
    readBox: async (url, box) => {
      const r = await cache.readBox(url, box);
      if (r) used.windows.set(`${url}|${box.join(",")}`, r.sha256);
      return r;
    },
    otherFires: (year) => cache.otherFires(year),
  };

  const run = await rule.evaluate(plot, deps);
  const { cx, cy, box } = run;
  const size = 2 * rule.RULES.halfWidthM;
  const allFires = await deps.fires(+plot.seasonStart.slice(0, 4));

  // A public plot must not be one of the private plots under another name: if this run gives exactly the
  // rule output of a committed evidence file, stop before anything is written.
  if (isPublic && !opts.fixture) {
    const dir = path.join(cache.ROOT, "evidence");
    const mine = JSON.stringify(rule.asEvidenceFields(run));
    for (const id of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const file = path.join(dir, id, "evidence.json");
      if (!fs.existsSync(file)) continue;
      const ev = JSON.parse(fs.readFileSync(file, "utf8"));
      if (JSON.stringify({ result: ev.result, firePoints: ev.firePoints, burnScar: ev.burnScar, imagesUsed: ev.imagesUsed }) === mine)
        throw new Error(`This plot gives exactly the rule output of evidence/${id}/evidence.json, whose location is private. It will not be published.`);
    }
  }

  // ---- comparison with the evidence file on chain ----
  let onchain = null;
  if (hasChainRecord) {
    const evRaw = fs.readFileSync(evidenceFile);
    const ev = JSON.parse(evRaw);
    const differences = compareWithCommitted(run, ev, lib.sha256(raw));
    onchain = { path: `evidence/${plot.id}/evidence.json`, sha256: lib.sha256(evRaw), reproduced: { status: differences.length ? "mismatch" : "match", differences } };
  }

  // ---- scenes ----
  const scenes = run.scenes.map((s) => {
    const st = s.nbr ? summary(s.nbr) : null;
    const row = {
      id: s.scene.id,
      date: s.date,
      cloud_cover_pct: round(s.scene.properties["eo:cloud_cover"], 2),
      clear_share: round(s.clearShare),
      used: s.used,
      excluded_reason: s.excludedReason,
      nbr: st && { mean: st.mean, median: st.median, p10: st.p10, p90: st.p90 },
    };
    if (s.error) row.error = s.error;
    return row;
  });

  // ---- the pair the rule kept ----
  let pair = null;
  if (run.scar) {
    const { a, b } = run.scar;
    const d = new Float32Array(a.nbr.length);
    for (let p = 0; p < d.length; p++) d[p] = Number.isNaN(a.nbr[p]) || Number.isNaN(b.nbr[p]) ? NaN : a.nbr[p] - b.nbr[p];
    const st = summary(d);
    pair = {
      before: a.date,
      after: b.date,
      gap_days: rule.days(a.date, b.date),
      dnbr: { mean: st && st.mean, median: st && st.median, share_rule: round(run.scar.share), rule_pixels: run.scar.hit, compared_pixels: run.scar.both, histogram: histogram(d, HIST_EDGES) },
    };
  }
  const pairSeries = run.pairs.map((p) => ({ before: p.before, after: p.after, gap_days: p.gapDays, tested: p.tested, share_rule: round(p.share) }));

  // ---- fire points ----
  const inRule = new Set(run.points), matched = new Set(run.matched);
  const firePoint = (f) => {
    const [x, y] = deps.toUtm(f.lon, f.lat);
    const east = Math.round(x - cx), north = Math.round(y - cy);
    const row = {
      source: f.sensor || "VIIRS S-NPP",
      used_by_rule: inRule.has(f),
      matched_to_scar: matched.has(f),
      date: f.date,
      time_utc: f.time,
      confidence: f.confidence,
      frp_mw: f.frp,
      scan_km: f.scan ?? null,
      track_km: f.track ?? null,
      offset_m: showOffsets ? { east, north } : null,
      distance_m: showOffsets ? Math.round(Math.hypot(east, north)) : null, // straight-line distance; the rule does not use it
      rule_offset_m: showOffsets ? +Math.max(Math.abs(x - cx), Math.abs(y - cy)).toFixed(1) : null, // the larger of the two offsets: what the rule compares with fireRadiusM
    };
    if (!showOffsets) row.offset_withheld = true;
    return { row, east, north, f };
  };
  const rulePoints = run.points.map(firePoint);
  // Detections near the plot that the rule did not count, as context. Only for public plots:
  // a list of nearby detections would help to locate a private one.
  const context = !isPublic
    ? []
    : allFires
        .filter((f) => f.date >= plot.seasonStart && f.date <= plot.seasonEnd && !inRule.has(f))
        .map(firePoint)
        .filter((p) => Math.hypot(p.east, p.north) <= QUALITY.contextRadiusM);
  // Detections by other satellites near the plot, for context. The rule does not count them. Public plots only.
  const others = [];
  let othersNote = null;
  if (isPublic && deps.otherFires) {
    try {
      for (const sensor of await deps.otherFires(+plot.seasonStart.slice(0, 4))) {
        used.others.push(sensor.source);
        others.push(
          ...sensor.rows
            .filter((f) => f.date >= plot.seasonStart && f.date <= plot.seasonEnd && Math.abs(f.lon - plot.lon) < 0.03 && Math.abs(f.lat - plot.lat) < 0.03)
            .map(firePoint)
            .filter((p) => Math.hypot(p.east, p.north) <= QUALITY.contextRadiusM)
        );
      }
    } catch (err) {
      othersNote = `Fire points of other satellites could not be loaded (${err.message || err}). Only VIIRS S-NPP is listed.`;
    }
  }
  const firePoints = [...rulePoints, ...context, ...others].map((p) => p.row);

  // ---- quality ----
  const usedDates = run.used.map((u) => u.date);
  // Three stretches without a clear image, each counted as the difference between two dates:
  //   between two used images; from the start of the season to the first used image; from the last used image to its end.
  const gaps = [];
  for (let i = 1; i < usedDates.length; i++) gaps.push({ from: usedDates[i - 1], to: usedDates[i], days: dayNumber(usedDates[i]) - dayNumber(usedDates[i - 1]), kind: "between_images" });
  const lastUsed = usedDates[usedDates.length - 1];
  const maxGap = gaps.length ? gaps.reduce((a, b) => (b.days > a.days ? b : a)) : null; // the first of equal gaps
  const startGap = usedDates.length ? { from: plot.seasonStart, to: usedDates[0], days: dayNumber(usedDates[0]) - dayNumber(plot.seasonStart), kind: "season_start" } : null;
  const endGap = usedDates.length ? { from: lastUsed, to: plot.seasonEnd, days: dayNumber(plot.seasonEnd) - dayNumber(lastUsed), kind: "season_end" } : null;
  const wholeSeason = { from: plot.seasonStart, to: plot.seasonEnd, days: dayNumber(plot.seasonEnd) - dayNumber(plot.seasonStart), kind: "whole_season" };
  // the longest of the three; with equal lengths the order is: between images, start, end. With no used image, the whole season.
  const longest = usedDates.length ? [maxGap, startGap, endGap].filter(Boolean).reduce((a, b) => (b.days > a.days ? b : a)) : wholeSeason;
  const stretches = usedDates.length ? [...gaps, startGap, endGap] : [wholeSeason];
  const overLimit = stretches.filter((g) => g.days > QUALITY.longGapDays).length;

  const warnings = [];
  for (const p of rulePoints) {
    const w = Math.round(p.f.scan * 1000), h = Math.round(p.f.track * 1000);
    if (!(w >= size / 2 || h >= size / 2)) continue; // only when the file gives a pixel size at least half the plot's width
    let text = `The fire point of ${p.f.date} marks a satellite pixel of about ${w} m by ${h} m. The plot is ${size} m across. The rule counts a fire point when ${fireTestWords()}. The fire may have been next to the plot.`;
    if (showOffsets) {
      // share of the pixel's footprint that lies on the plot, taking the pixel as a box aligned east and north (an approximation)
      const overlap = (c, half, lim) => Math.max(0, Math.min(c + half, lim) - Math.max(c - half, -lim));
      const share = (overlap(p.east, w / 2, size / 2) * overlap(p.north, h / 2, size / 2)) / (w * h);
      text += ` Taken as a box around its centre, about ${Math.round(share * 100)}% of that pixel lies on the plot.`;
    }
    warnings.push({ code: "fire_pixel_larger_than_plot", text });
  }
  for (const p of rulePoints) {
    const before = usedDates.filter((d) => d <= p.f.date).pop() || null;
    const after = usedDates.find((d) => d > p.f.date) || null;
    const wait = after ? dayNumber(after) - dayNumber(p.f.date) : null;
    const span = before && after ? dayNumber(after) - dayNumber(before) : null;
    if (wait !== null && wait <= QUALITY.fireImageDays && span !== null && span <= rule.RULES.maxGapDays) continue;
    let text;
    if (wait === null) text = `No clear image exists after the fire point of ${p.f.date}, so no image pair covers it.`;
    else if (before === null) text = `No clear image exists before the fire point of ${p.f.date}; the first clear image after it came ${wait} days later.`;
    else if (span > rule.RULES.maxGapDays) text = `The clear images around the fire point of ${p.f.date} are ${span} days apart (${before} and ${after}). The rule only compares images up to ${rule.RULES.maxGapDays} days apart, so no scar test covers this fire point.`;
    else text = `The first clear image after the fire point of ${p.f.date} came ${wait} days later (${after}). A scar on a crop field can fade or be ploughed in within that time.`;
    warnings.push({ code: "no_clear_image_within_days_of_fire", text, days: wait, limit_days: QUALITY.fireImageDays });
  }
  if (longest.days > QUALITY.longGapDays) {
    const kindWords = { between_images: "between two clear images", season_start: "from the start of the season to the first clear image", season_end: "from the last clear image to the end of the season", whole_season: "the whole season, which has no clear image" }[longest.kind];
    const parts = usedDates.length
      ? [
          maxGap ? `Longest gap between two clear images: ${maxGap.days} days.` : "No gap between two clear images: there is only one.",
          `From the start of the season to the first clear image: ${startGap.days} days.`,
          `From the last clear image to the end of the season: ${endGap.days} days.`,
        ]
      : [];
    warnings.push({
      code: "long_gap",
      text: [
        `The longest stretch without a clear image is ${longest.days} days, ${longest.from} to ${longest.to} (${kindWords}).`,
        ...parts,
        `${overLimit} stretch${overLimit === 1 ? " is" : "es are"} longer than ${QUALITY.longGapDays} days. A burn in such a stretch could go unseen.`,
      ].join(" "),
      days: longest.days, // equals quality.longest_uncovered_days
      kind: longest.kind,
      count: overLimit,
    });
  }
  if (usedDates.length < QUALITY.fewClearImages)
    warnings.push({ code: "few_clear_images", text: `Only ${usedDates.length} clear image${usedDates.length === 1 ? "" : "s"} of the plot in the season (${scenes.length} scenes were found). The rule needs ${rule.RULES.minImages} before it can call a plot clean.`, count: usedDates.length });
  if (run.scar && Math.abs(run.scar.share - rule.RULES.scarShare) <= QUALITY.nearThreshold) {
    const { hit, both, share } = run.scar;
    const needed = Math.ceil(rule.RULES.scarShare * both - 1e-9) - hit; // pixels short of the threshold; zero or less means it is reached
    const margin = needed > 0 ? `${needed} more pixel${needed === 1 ? "" : "s"} would reach it` : `${1 - needed} fewer pixel${needed === 0 ? "" : "s"} would fall below it`;
    warnings.push({
      code: "scar_share_near_threshold",
      text: `The largest scar share is ${(share * 100).toFixed(1)}% (${hit} of ${both} pixels). The threshold is ${rule.RULES.scarShare * 100}%: ${margin}. Each pixel is 20 m by 20 m.`,
      share: round(share),
      pixels_from_threshold: needed,
    });
  }
  const note = selectionNote(plot);
  if (note)
    warnings.push({
      code: "picked_as_clear_example",
      text:
        note.confirmed === false
          ? `This plot was probably picked as a clear example, so it says nothing about how often the rule is right. Not confirmed. Basis: ${note.source}.`
          : `This plot was picked as a clear example, so it says nothing about how often the rule is right. Source: ${note.source}.`,
    });
  warnings.push({ code: "plot_is_point_not_boundary", text: `The plot is a ${size} m square around one point, not a surveyed field boundary. Land that belongs to someone else may lie inside the square.` });

  const count = (reason) => run.scenes.filter((s) => s.excludedReason === reason).length;
  const quality = {
    scenes_found: scenes.length,
    scenes_used: usedDates.length,
    excluded_cloud: count("cloud_in_plot"),
    excluded_outside_tile: count("outside_tile"),
    excluded_read_error: count("read_error"),
    max_gap_days: maxGap ? maxGap.days : null, // longest gap between two used images
    uncovered_at_season_start_days: startGap ? startGap.days : null, // season start to the first used image
    uncovered_at_season_end_days: endGap ? endGap.days : null, // last used image to season end
    longest_uncovered_days: longest.days, // the largest of the three; the whole season if no image was used
    longest_uncovered: { from: longest.from, to: longest.to, kind: longest.kind },
    warning_thresholds: { long_gap_days: QUALITY.longGapDays, few_clear_images: QUALITY.fewClearImages, scar_share_near_threshold: QUALITY.nearThreshold, clear_image_after_fire_days: QUALITY.fireImageDays },
    warnings,
  };

  // ---- rule trace ----
  // "pass" only means that the value reaches the threshold. It does not mean good or bad for the village.
  const trace = [
    { test: "enough_images", value: usedDates.length, threshold: rule.RULES.minImages, pass: run.enough },
    { test: "scar_share", value: run.scar ? round(run.scar.share) : null, threshold: rule.RULES.scarShare, pass: run.hasScar },
    { test: "fire_point_match", value: run.matched.length, threshold: 1, pass: run.matched.length >= 1 },
    { test: "fire_points_in_radius", value: run.points.length, threshold: 1, pass: run.points.length >= 1 },
  ];

  // ---- pictures ----
  const files = {};
  let imagesNote = null;
  const wide = [box[0] - MARGIN_M, box[1] - MARGIN_M, box[2] + MARGIN_M, box[3] + MARGIN_M];
  const extent = size + 2 * MARGIN_M;
  const lonLatBox = (b) => {
    const c = [toLonLat(b[0], b[1]), toLonLat(b[0], b[3]), toLonLat(b[2], b[1]), toLonLat(b[2], b[3])];
    return [Math.min(...c.map((v) => v[0])), Math.min(...c.map((v) => v[1])), Math.max(...c.map((v) => v[0])), Math.max(...c.map((v) => v[1]))].map((v) => round(v, 6));
  };
  const plotCells = { x0: MARGIN_M / 20, y0: MARGIN_M / 20, x1: (MARGIN_M + size) / 20, y1: (MARGIN_M + size) / 20 };
  /** The seven pictures of one image pair: true colour, false colour and burn ratio for each date, and the change. */
  const renderPair = async (a, b) => {
    const rows = [];
    const add = (kind, date, dateB, file, buf, bands, pixel, scale, legend) => {
      files[file] = buf;
      const row = { kind, date, date_b: dateB, file, sha256: lib.sha256(buf), bands, pixel_m: pixel, scale, extent_m: extent, plot_outline: true, legend };
      if (isPublic) row.bbox_lonlat = lonLatBox(wide);
      rows.push(row);
    };
    const wideNbr = {};
    try {
      for (const side of [a, b]) {
        const href = (k) => side.scene.assets[k].href;
        const [visual, nir, swir, scl, red] = await Promise.all(["visual", "nir08", "swir22", "scl", "red"].map((k) => deps.readBox(href(k), wide)));
        if (!visual || !nir || !swir || !scl || !red) throw new Error("the plot is too close to the edge of the satellite tile for the wider pictures");
        const boa = side.scene.properties["earthsearch:boa_offset_applied"];
        add("truecolor", side.date, null, `truecolor_${side.date}.png`, render.truecolor(visual, size), "visual (red,green,blue, 8-bit)", 10, 4, null);
        add("falsecolor", side.date, null, `falsecolor_${side.date}.png`, render.falsecolor({ swir, nir, red10: red, boaOffsetApplied: boa, plot: plotCells }), "swir22,nir08,red", 20, 8, render.LEGENDS.falsecolor);
        const nbr = rule.nbrFromBands(nir.data, swir.data, scl.data, boa).nbr;
        wideNbr[side.date] = { nbr, width: nir.width, height: nir.height };
        add("nbr", side.date, null, `nbr_${side.date}.png`, render.nbrChip({ nbr, width: nir.width, height: nir.height, plot: plotCells }), "nir08,swir22 (scl for the clear mask)", 20, 8, render.LEGENDS.nbr);
      }
      const x = wideNbr[a.date], y = wideNbr[b.date];
      add("dnbr", a.date, b.date, `dnbr_${a.date}_${b.date}.png`, render.dnbrChip({ before: x.nbr, after: y.nbr, width: x.width, height: x.height, plot: plotCells }), "nir08,swir22 (scl for the clear mask), both dates", 20, 8, render.LEGENDS.dnbr(rule.RULES));
    } catch (err) {
      // no half sets: drop what this pair added
      for (const row of rows) delete files[row.file];
      rows.length = 0;
      imagesNote = `Pictures of ${a.date} and ${b.date} are missing: ${err.message || err}`;
    }
    // order: both true colour, both false colour, both burn ratio, then the change
    const order = ["truecolor", "falsecolor", "nbr", "dnbr"];
    return rows.sort((p, q) => order.indexOf(p.kind) - order.indexOf(q.kind) || p.date.localeCompare(q.date));
  };

  // the pair the rule kept
  const images = run.scar ? await renderPair(run.scar.a, run.scar.b) : [];

  // The true-colour pictures use the same loop as upstream, so compare them with the committed ones.
  if (onchain && run.scar) {
    const ev = JSON.parse(fs.readFileSync(evidenceFile, "utf8"));
    onchain.reproduced.images = (ev.images || []).map((ci) => {
      const mine = images.find((i) => i.kind === "truecolor" && i.date === ci.date);
      if (!mine) return { file: ci.file, date: ci.date, compared: false };
      const row = { file: ci.file, date: ci.date, compared: true, file_hash_equal: mine.sha256 === ci.sha256, pixels_equal: null };
      const committed = path.join(path.dirname(evidenceFile), ci.file);
      if (fs.existsSync(committed)) {
        const x = PNG.sync.read(fs.readFileSync(committed)), y = PNG.sync.read(files[mine.file]);
        row.pixels_equal = x.width === y.width && x.height === y.height && Buffer.compare(x.data, y.data) === 0;
      }
      if (row.pixels_equal === false) {
        onchain.reproduced.status = "mismatch";
        onchain.reproduced.differences.push({ field: `images/${ci.file}`, note: "The recomputed true-colour picture has different pixels from the committed one." });
      }
      return row;
    });
  }

  // The clear images just before and just after each fire point the rule counted. When the rule's pair is
  // somewhere else in the season, these show what the satellite saw around the fire point itself.
  const firePointPairs = [];
  for (const p of rulePoints) {
    const a = run.used.filter((u) => u.date <= p.f.date).pop(), b = run.used.find((u) => u.date > p.f.date);
    // A Sentinel-2 image of the same date is taken in the morning, before either VIIRS pass of that date (UTC).
    const known = firePointPairs.find((fp) => fp.before === (a ? a.date : null) && fp.after === (b ? b.date : null));
    if (known) {
      if (!known.fire_dates.includes(p.f.date)) known.fire_dates.push(p.f.date);
      continue;
    }
    const row = { fire_dates: [p.f.date], before: a ? a.date : null, after: b ? b.date : null, gap_days: null, tested_by_rule: false, share_rule: null, rule_pixels: null, compared_pixels: null, same_as_rule_pair: false, images: [] };
    if (a && b) {
      const sh = rule.pairShare(a, b);
      row.gap_days = rule.days(a.date, b.date);
      row.tested_by_rule = row.gap_days <= rule.RULES.maxGapDays;
      Object.assign(row, { share_rule: round(sh.share), rule_pixels: sh.hit, compared_pixels: sh.both });
      row.same_as_rule_pair = !!run.scar && run.scar.a === a && run.scar.b === b;
      if (!row.same_as_rule_pair && firePointPairs.filter((fp) => fp.images.length).length < 3) row.images = await renderPair(a, b);
    }
    firePointPairs.push(row);
  }

  // ---- sources ----
  const sources = [];
  if (used.fires) sources.push(used.fires);
  sources.push(...used.others);
  if (used.search)
    sources.push({
      name: "Copernicus Sentinel-2 L2A scene list, from Element 84 Earth Search v1",
      url: "https://earth-search.aws.element84.com/v1/search",
      retrieved_at: used.search.retrieved_at,
      sha256: used.search.sha256,
      note: "Scenes with less than 40% cloud over the whole scene, one per day. The hash is of the saved scene list.",
    });
  if (used.windows.size)
    sources.push({
      name: "Copernicus Sentinel-2 L2A band files on AWS (sentinel-cogs)",
      url: "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/",
      retrieved_at: used.search ? used.search.retrieved_at : null,
      sha256: lib.sha256([...used.windows.values()].sort().join("\n")),
      note: `The hash is of the sorted list of hashes of the ${used.windows.size} band windows read for this plot.`,
    });

  if (opts.fixture) sources.push({ name: "SYNTHETIC TEST DATA, not a satellite measurement", url: "fixture://", retrieved_at: null, sha256: null });

  const limits = [
    `The satellite data is from the ${plot.seasonStart.slice(0, 4)} season (${plot.seasonStart} to ${plot.seasonEnd}). It has nothing to do with the live air sensor at the venue.`,
    "The village and its participants are invented. The satellite data is real.",
    `The plot is a ${size} m square around one point, not a surveyed field boundary.`,
    "A fire point marks the centre of a satellite pixel about 375 m wide or more. It does not show which field burned.",
    `The rule counts a fire point when ${fireTestWords()}. A counted fire point can therefore lie outside the plot, and further away than ${rule.RULES.fireRadiusM} m in a straight line.`,
    "The rule can miss small or cool fires, and fires that happen under cloud or between satellite passes.",
    "Ploughing, harvest, flooding and cloud shadow can lower the burn ratio and look like a burn scar.",
    "Only scenes with less than 40% cloud over the whole scene are requested, one per day. Days without a clear image of the plot are not checked.",
    "The cloud mask is the Sentinel-2 scene classification. It can miss thin cloud and cloud shadow.",
    "The thresholds were set by the team for this prototype and have not been tested against ground truth. No accuracy figure exists.",
  ];
  if (Array.isArray(plot.notes)) limits.push(...plot.notes.filter((n) => typeof n === "string" && n));
  if (!isPublic) limits.push("Coordinates are withheld. The pictures and numbers still come from public satellite data, so a determined person could match them to a place.");
  if (count("read_error")) limits.push(`${count("read_error")} scene${count("read_error") === 1 ? "" : "s"} could not be read and were left out. The upstream verifier would have stopped instead.`);
  if (imagesNote) limits.push(imagesNote);
  if (othersNote) limits.push(othersNote);
  if (others.length || used.others.length) limits.push("Only VIIRS S-NPP fire points count under the rule. Fire points of NOAA-20 and MODIS are listed for context; a MODIS pixel is about 1 km wide or more.");

  const location = { public: false };
  if (isPublic) {
    const corners = [toLonLat(box[0], box[1]), toLonLat(box[0], box[3]), toLonLat(box[2], box[1]), toLonLat(box[2], box[3])];
    Object.assign(location, {
      public: true,
      lon: plot.lon,
      lat: plot.lat,
      utm_zone: 47,
      box_utm: box,
      bbox_lonlat: [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))].map((v) => round(v, 6)),
    });
  }

  const analysis = {
    schema: SCHEMA,
    fixture: !!opts.fixture,
    generated_at: (opts.now || new Date()).toISOString().replace(/\.\d+Z$/, "Z"),
    generator: { package: "evidence-lab", version: VERSION, git: opts.fixture ? "test" : gitState(), node: process.version },
    plot: {
      id: plot.id,
      name: plot.name,
      participants: "invented",
      season: { start: plot.seasonStart, end: plot.seasonEnd },
      size_m: size,
      location,
    },
    onchain_evidence: onchain,
    rule: {
      constants: { ...rule.RULES },
      fire_test: FIRE_TEST, // how fireRadiusM is applied: max(|east|, |north|) <= fireRadiusM
      result: run.result,
      trace,
      unclear_reason: run.unclearReason,
    },
    scenes,
    pair,
    pair_series: pairSeries,
    fire_points: firePoints,
    fire_point_pairs: firePointPairs,
    quality,
    images,
    sources,
    limits,
  };
  return { analysis, files, run };
}

const OWN_CHIP = /^(truecolor|falsecolor|nbr|dnbr)_\d{4}-\d{2}-\d{2}(_\d{4}-\d{2}-\d{2})?\.png$/;

/** Writes the analysis and its pictures to evidence-lab/out/<id>/ and removes pictures of an earlier run. */
function writeOut(analysis, files, outRoot = cache.OUT) {
  const dir = path.join(outRoot, analysis.plot.id);
  cache.assertInsideLab(path.join(dir, "analysis.json"));
  // chips of an earlier run that this run no longer makes; other files and folders in the plot folder are left alone
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (OWN_CHIP.test(f) && !(f in files)) fs.unlinkSync(cache.assertInsideLab(path.join(dir, f)));
  for (const [name, buf] of Object.entries(files)) cache.writeFile(path.join(dir, name), buf);
  cache.writeJson(path.join(dir, "analysis.json"), analysis);
  return dir;
}

/** out/index.json: the list of everything that is in out/ right now. */
function writeIndex(outRoot = cache.OUT) {
  const plots = [];
  if (fs.existsSync(outRoot))
    for (const dir of fs.readdirSync(outRoot).sort()) {
      const file = path.join(outRoot, dir, "analysis.json");
      if (!fs.existsSync(file)) continue;
      const a = JSON.parse(fs.readFileSync(file, "utf8"));
      plots.push({ id: a.plot.id, dir, analysis: `${dir}/analysis.json`, location_public: a.plot.location.public === true, result: a.rule.result, fixture: a.fixture });
    }
  const has = (rel) => (fs.existsSync(path.join(outRoot, rel)) ? rel : null);
  const index = {
    schema: "fahsai.evidence-index/1",
    fixture: plots.some((p) => p.fixture === true), // true if any listed analysis is a fixture
    generated_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    plots,
    region: has("region/region.json"),
    scan: has("scan/scan-summary.json"),
  };
  cache.writeJson(path.join(outRoot, "index.json"), index);
  return index;
}

async function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const [plotFile] = argv.filter((a) => !a.startsWith("--"));
  if (flags.has("--index")) {
    console.log(JSON.stringify(writeIndex()));
    return;
  }
  if (!plotFile) {
    console.error("Usage: node evidence-lab/src/analyse.js <plot.json> [--public] [--with-fire-offsets]\n       node evidence-lab/src/analyse.js --index");
    process.exit(2);
  }
  const { analysis, files } = await analyse(fs.readFileSync(plotFile), { public: flags.has("--public"), withFireOffsets: flags.has("--with-fire-offsets") });
  const dir = writeOut(analysis, files);
  writeIndex();
  const r = analysis.onchain_evidence ? analysis.onchain_evidence.reproduced : null;
  console.log(
    JSON.stringify({
      id: analysis.plot.id,
      result: analysis.rule.result,
      unclear_reason: analysis.rule.unclear_reason,
      scenes_used: analysis.quality.scenes_used,
      scenes_found: analysis.quality.scenes_found,
      pair: analysis.pair && [analysis.pair.before, analysis.pair.after, analysis.pair.dnbr.share_rule],
      fire_points: analysis.fire_points.filter((f) => f.used_by_rule).length,
      warnings: analysis.quality.warnings.map((w) => w.code),
      reproduced: r ? r.status : "no chain record",
      differences: r ? r.differences : [],
      out: path.relative(cache.ROOT, dir),
      network: cache.stats,
    })
  );
}

module.exports = { analyse, writeOut, writeIndex, OWN_CHIP, FIRE_TEST, fireTestWords, summary, histogram, SCHEMA, VERSION, QUALITY, HIST_EDGES };
if (require.main === module) main(process.argv.slice(2)).catch((e) => (console.error(e.message || e), process.exit(1)));
