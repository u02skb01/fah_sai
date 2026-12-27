"use strict";
// Checks an analysis object against the shared contract fahsai.analysis/1 (planning file CODEX_B_SATELLITE.md, section 2).
// Returns a list of problems; an empty list means the object fits.

const RESULTS = ["burned", "clean", "unclear"];
const UNCLEAR = ["fire_no_scar", "scar_no_fire", "too_few_images", "scar_without_matching_fire"];
const EXCLUDED = ["cloud_in_plot", "outside_tile", "read_error"];
const WARNINGS = ["fire_pixel_larger_than_plot", "no_clear_image_within_days_of_fire", "long_gap", "few_clear_images", "scar_share_near_threshold", "picked_as_clear_example", "plot_is_point_not_boundary"];
const KINDS = ["truecolor", "falsecolor", "nbr", "dnbr"];
const RULE_KEYS = ["halfWidthM", "fireRadiusM", "scarDrop", "scarMaxAfter", "scarShare", "minClearShare", "minImages", "maxGapDays", "matchDays"];
// keys that would give a location away
const LOCATION_KEYS = /^(lon|lat|longitude|latitude|lng|bbox|bbox_lonlat|box_utm|utm_zone|geometry|footprint|href|coordinates|centre|center|easting|northing|x|y)$/i;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isHash = (v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function checkAnalysis(a) {
  const bad = [];
  const need = (ok, where) => ok || bad.push(where);
  need(a.schema === "fahsai.analysis/1", "schema");
  need(typeof a.fixture === "boolean", "fixture");
  need(isStr(a.generated_at) && !Number.isNaN(Date.parse(a.generated_at)), "generated_at");
  need(isObj(a.generator) && ["package", "version", "git", "node"].every((k) => isStr(a.generator[k])), "generator");

  const p = a.plot || {};
  need(isStr(p.id) && isStr(p.name) && p.participants === "invented", "plot id, name, participants");
  need(isObj(p.season) && isDate(p.season.start) && isDate(p.season.end), "plot.season");
  need(p.size_m === 400, "plot.size_m");
  need(isObj(p.location) && typeof p.location.public === "boolean", "plot.location.public");
  if (p.location && p.location.public) {
    need(isNum(p.location.lon) && isNum(p.location.lat) && p.location.utm_zone === 47, "plot.location lon, lat, utm_zone");
    need(Array.isArray(p.location.box_utm) && p.location.box_utm.length === 4 && p.location.box_utm.every(isNum), "plot.location.box_utm");
    need(Array.isArray(p.location.bbox_lonlat) && p.location.bbox_lonlat.length === 4 && p.location.bbox_lonlat.every(isNum), "plot.location.bbox_lonlat");
  } else if (p.location) need(Object.keys(p.location).length === 1, "plot.location must be exactly {public: false}");

  const o = a.onchain_evidence;
  if (o !== null) {
    need(isObj(o) && isStr(o.path) && isHash(o.sha256), "onchain_evidence path, sha256");
    need(isObj(o && o.reproduced) && ["match", "mismatch", "not_attempted"].includes(o.reproduced.status) && Array.isArray(o.reproduced.differences), "onchain_evidence.reproduced");
    if (o && o.reproduced) need((o.reproduced.status === "mismatch") === o.reproduced.differences.length > 0, "a mismatch must list its differences, a match must list none");
  }

  const r = a.rule || {};
  need(isObj(r.constants) && RULE_KEYS.every((k) => isNum(r.constants[k])) && Object.keys(r.constants).length === RULE_KEYS.length, "rule.constants");
  need(r.fire_test === "square_max_offset", "rule.fire_test");
  need(RESULTS.includes(r.result), "rule.result");
  need(Array.isArray(r.trace) && r.trace.length >= 3, "rule.trace");
  for (const [i, t] of (r.trace || []).entries()) need(isStr(t.test) && (isNum(t.value) || t.value === null) && isNum(t.threshold) && typeof t.pass === "boolean", `rule.trace[${i}]`);
  need(["enough_images", "scar_share", "fire_point_match"].every((n, i) => r.trace && r.trace[i] && r.trace[i].test === n), "rule.trace: the first three tests and their order");
  need(r.result === "unclear" ? UNCLEAR.includes(r.unclear_reason) : r.unclear_reason === null, "rule.unclear_reason");

  need(Array.isArray(a.scenes), "scenes");
  for (const [i, s] of (a.scenes || []).entries()) {
    need(isStr(s.id) && isDate(s.date) && isNum(s.cloud_cover_pct) && typeof s.used === "boolean", `scenes[${i}] id, date, cloud_cover_pct, used`);
    need(s.clear_share === null || (isNum(s.clear_share) && s.clear_share >= 0 && s.clear_share <= 1), `scenes[${i}].clear_share`);
    need(s.used ? s.excluded_reason === null : EXCLUDED.includes(s.excluded_reason), `scenes[${i}].excluded_reason`);
    need(s.nbr === null || ["mean", "median", "p10", "p90"].every((k) => isNum(s.nbr[k]) && Math.abs(s.nbr[k]) <= 1), `scenes[${i}].nbr`);
    if (s.used) need(s.nbr !== null && s.clear_share >= 0.8, `scenes[${i}]: a used scene has statistics and is 80% clear`);
  }

  if (a.pair !== null) {
    const d = (a.pair || {}).dnbr || {};
    need(isDate(a.pair.before) && isDate(a.pair.after) && isNum(a.pair.gap_days) && a.pair.gap_days <= 35, "pair before, after, gap_days");
    need(isNum(d.mean) && isNum(d.median) && isNum(d.share_rule) && d.share_rule >= 0 && d.share_rule <= 1, "pair.dnbr mean, median, share_rule");
    const h = d.histogram || {};
    need(Array.isArray(h.edges) && Array.isArray(h.counts) && h.counts.length === h.edges.length - 1 && h.edges.every(isNum) && h.counts.every(Number.isInteger), "pair.dnbr.histogram");
    need(Array.isArray(h.edges) && h.edges.every((e, i) => i === 0 || e > h.edges[i - 1]), "pair.dnbr.histogram.edges rise");
  }

  need(Array.isArray(a.fire_points), "fire_points");
  for (const [i, f] of (a.fire_points || []).entries()) {
    need(isStr(f.source) && typeof f.used_by_rule === "boolean" && isDate(f.date) && /^\d{4}$/.test(f.time_utc) && isStr(f.confidence) && isNum(f.frp_mw), `fire_points[${i}] source, used_by_rule, date, time_utc, confidence, frp_mw`);
    need((isNum(f.scan_km) && isNum(f.track_km)) || (f.scan_km === null && f.track_km === null), `fire_points[${i}] scan_km, track_km`);
    if (f.offset_m === null) need(f.distance_m === null && f.offset_withheld === true && a.plot.location.public === false, `fire_points[${i}]: an offset may only be withheld for a private plot, and says so`);
    else {
      need(isObj(f.offset_m) && isNum(f.offset_m.east) && isNum(f.offset_m.north) && isNum(f.distance_m) && isNum(f.rule_offset_m), `fire_points[${i}] offset_m, distance_m, rule_offset_m`);
      // the rule's test is a square: the larger of the two offsets against fireRadiusM, never the straight-line distance
      need(Math.abs(f.rule_offset_m - Math.max(Math.abs(f.offset_m.east), Math.abs(f.offset_m.north))) <= 0.6, `fire_points[${i}].rule_offset_m is the larger of the east and north offsets`);
      if (f.used_by_rule) need(f.rule_offset_m <= 390, `fire_points[${i}] is counted by the rule but its larger offset is over 390 m`);
      else if (f.source === "VIIRS S-NPP") need(f.rule_offset_m > 390, `fire_points[${i}] is an S-NPP point inside the rule's square but is not counted`);
    }
    if (f.offset_m === null) need(f.rule_offset_m === null, `fire_points[${i}].rule_offset_m must be withheld with the offsets`);
  }

  const q = a.quality || {};
  need(["scenes_found", "scenes_used", "excluded_cloud"].every((k) => Number.isInteger(q[k])), "quality counts");
  need(q.max_gap_days === null || isNum(q.max_gap_days), "quality.max_gap_days");
  bad.push(...checkGaps(a));
  need(Array.isArray(a.scenes) && q.scenes_found === a.scenes.length && q.scenes_used === a.scenes.filter((s) => s.used).length, "quality counts agree with scenes");
  need(Array.isArray(q.warnings), "quality.warnings");
  for (const [i, w] of (q.warnings || []).entries()) need(WARNINGS.includes(w.code) && isStr(w.text), `quality.warnings[${i}]`);
  need((q.warnings || []).some((w) => w.code === "plot_is_point_not_boundary"), "quality.warnings always has plot_is_point_not_boundary");

  need(Array.isArray(a.images), "images");
  const checkImage = (m, where) => {
    need(KINDS.includes(m.kind) && isDate(m.date) && (m.date_b === null || isDate(m.date_b)) && isStr(m.file) && isHash(m.sha256), `${where} kind, date, date_b, file, sha256`);
    need(isStr(m.bands) && isNum(m.pixel_m) && isNum(m.scale) && m.extent_m === 1200 && m.plot_outline === true, `${where} bands, pixel_m, scale, extent_m, plot_outline`);
    need(m.kind === "truecolor" ? m.legend === null && m.pixel_m === 10 && m.scale === 4 : isObj(m.legend) && m.pixel_m === 20 && m.scale === 8, `${where} legend, pixel and scale for its kind`);
    need((m.kind === "dnbr") === (m.date_b !== null), `${where} date_b only for dnbr`);
    if (m.kind === "dnbr") need(m.legend && m.legend.threshold === 0.27, `${where} legend marks the 0.27 threshold`);
    if (m.kind === "nbr") need(m.legend && m.legend.min === -0.5 && m.legend.max === 0.9, `${where} ramp from -0.5 to 0.9`);
    if (a.plot.location.public) need(Array.isArray(m.bbox_lonlat) && m.bbox_lonlat.length === 4 && m.bbox_lonlat.every(isNum), `${where} bbox_lonlat`);
    else need(!("bbox_lonlat" in m), `${where} must not carry bbox_lonlat`);
  };
  for (const [i, m] of (a.images || []).entries()) checkImage(m, `images[${i}]`);
  if (a.pair && a.images && a.images.length) need(a.images.map((m) => m.kind).join() === "truecolor,truecolor,falsecolor,falsecolor,nbr,nbr,dnbr", "images: two true colour, two false colour, two burn ratio, one change");
  for (const [i, fp] of (a.fire_point_pairs || []).entries()) for (const [j, m] of (fp.images || []).entries()) checkImage(m, `fire_point_pairs[${i}].images[${j}]`);

  need(Array.isArray(a.sources) && a.sources.length > 0, "sources");
  for (const [i, s] of (a.sources || []).entries()) need(isStr(s.name) && isStr(s.url) && "retrieved_at" in s && "sha256" in s, `sources[${i}]`);
  need(Array.isArray(a.limits) && a.limits.length > 0 && a.limits.every(isStr), "limits");

  // no text may describe the fire test as a circle
  const texts = [...(a.limits || []), ...((a.quality || {}).warnings || []).map((w) => w.text)];
  for (const t of texts) need(!/(within|up to) 390 m/.test(t), `text reads as a circle of 390 m: "${String(t).slice(0, 80)}"`);
  need((a.limits || []).some((t) => /east and north offsets from the plot centre are both 390 m or less \(a square, so up to about 550 m at a corner\)/.test(t)), "limits say that the fire test is a square");

  if (a.plot && a.plot.location && a.plot.location.public === false) bad.push(...locationLeaks(a));
  return bad;
}

/**
 * The gap keys tell one story, and the long_gap warning quotes exactly them:
 *   max_gap_days                    longest gap between two used images (null with fewer than two)
 *   uncovered_at_season_start_days  season start to the first used image (null with none)
 *   uncovered_at_season_end_days    last used image to season end (null with none)
 *   longest_uncovered_days          the largest of the three; the whole season if no image was used
 *   longest_uncovered               {from, to, kind} of that stretch
 * Everything is recomputed here from scenes[] and the season, and compared.
 */
function checkGaps(a) {
  const bad = [];
  const need = (ok, where) => ok || bad.push(where);
  const q = a.quality || {};
  const dayNo = (d) => Date.parse(d + "T00:00:00Z") / 86400000;
  const used = (a.scenes || []).filter((s) => s.used).map((s) => s.date);
  const start = a.plot.season.start, end = a.plot.season.end;
  const between = used.slice(1).map((d, i) => ({ from: used[i], to: d, days: dayNo(d) - dayNo(used[i]), kind: "between_images" }));
  const maxGap = between.length ? between.reduce((x, y) => (y.days > x.days ? y : x)) : null;
  const first = used.length ? { from: start, to: used[0], days: dayNo(used[0]) - dayNo(start), kind: "season_start" } : null;
  const last = used.length ? { from: used[used.length - 1], to: end, days: dayNo(end) - dayNo(used[used.length - 1]), kind: "season_end" } : null;
  const longest = used.length ? [maxGap, first, last].filter(Boolean).reduce((x, y) => (y.days > x.days ? y : x)) : { from: start, to: end, days: dayNo(end) - dayNo(start), kind: "whole_season" };

  need(q.max_gap_days === (maxGap ? maxGap.days : null), `quality.max_gap_days is ${q.max_gap_days}, the used scenes give ${maxGap ? maxGap.days : null}`);
  need(q.uncovered_at_season_start_days === (first ? first.days : null), `quality.uncovered_at_season_start_days is ${q.uncovered_at_season_start_days}, expected ${first ? first.days : null}`);
  need(q.uncovered_at_season_end_days === (last ? last.days : null), `quality.uncovered_at_season_end_days is ${q.uncovered_at_season_end_days}, expected ${last ? last.days : null}`);
  need(q.longest_uncovered_days === longest.days, `quality.longest_uncovered_days is ${q.longest_uncovered_days}, expected ${longest.days}`);
  const three = [q.max_gap_days, q.uncovered_at_season_start_days, q.uncovered_at_season_end_days].filter((v) => v !== null);
  if (three.length) need(q.longest_uncovered_days === Math.max(...three), "quality.longest_uncovered_days is the largest of the three gap keys");
  const lu = q.longest_uncovered || {};
  need(isObj(q.longest_uncovered) && Object.keys(lu).sort().join() === "from,kind,to", "quality.longest_uncovered has exactly from, to, kind");
  need(lu.from === longest.from && lu.to === longest.to && lu.kind === longest.kind, `quality.longest_uncovered is ${JSON.stringify(lu)}, expected ${JSON.stringify({ from: longest.from, to: longest.to, kind: longest.kind })}`);
  need(isDate(lu.from) && isDate(lu.to) && dayNo(lu.to) - dayNo(lu.from) === q.longest_uncovered_days, "quality.longest_uncovered dates span longest_uncovered_days");

  // the warning: present exactly when the longest stretch is over the limit, and it quotes the keys
  const limit = (q.warning_thresholds || {}).long_gap_days;
  const w = (q.warnings || []).filter((x) => x.code === "long_gap");
  need(limit === 15, "quality.warning_thresholds.long_gap_days is 15");
  need(w.length === (q.longest_uncovered_days > limit ? 1 : 0), `long_gap warning ${w.length ? "emitted" : "missing"} with longest_uncovered_days ${q.longest_uncovered_days}`);
  if (w.length) {
    const t = w[0].text;
    need(w[0].days === q.longest_uncovered_days && w[0].kind === lu.kind, "long_gap days and kind equal the quality keys");
    need(t.includes(`is ${q.longest_uncovered_days} days, ${lu.from} to ${lu.to}`), "long_gap text quotes longest_uncovered_days and its dates");
    if (used.length) {
      if (q.max_gap_days !== null) need(t.includes(`Longest gap between two clear images: ${q.max_gap_days} days.`), "long_gap text quotes max_gap_days");
      need(t.includes(`From the start of the season to the first clear image: ${q.uncovered_at_season_start_days} days.`), "long_gap text quotes uncovered_at_season_start_days");
      need(t.includes(`From the last clear image to the end of the season: ${q.uncovered_at_season_end_days} days.`), "long_gap text quotes uncovered_at_season_end_days");
    }
    // no other day count may appear in the text than the keys, the limit and the number of long stretches
    const allowed = new Set([q.longest_uncovered_days, q.max_gap_days, q.uncovered_at_season_start_days, q.uncovered_at_season_end_days, limit].filter((v) => v !== null));
    for (const m of t.matchAll(/(\d+) days/g)) need(allowed.has(+m[1]), `long_gap text says "${m[0]}", which is none of the gap keys`);
    const over = (used.length ? [...between, first, last] : [longest]).filter((g) => g.days > limit).length;
    need(w[0].count === over, `long_gap count is ${w[0].count}, ${over} stretches are over ${limit} days`);
  }
  return bad;
}

/** Anything in a private analysis that could give the location away. */
function locationLeaks(value, where = "") {
  const bad = [];
  if (Array.isArray(value)) value.forEach((v, i) => bad.push(...locationLeaks(v, `${where}[${i}]`)));
  else if (isObj(value))
    for (const [k, v] of Object.entries(value)) {
      if (LOCATION_KEYS.test(k)) bad.push(`${where}.${k}: a location key in a private analysis`);
      if (k === "offset_m" && v !== null && !where.startsWith(".fire_points")) bad.push(`${where}.${k}: offset outside fire_points`);
      bad.push(...locationLeaks(v, `${where}.${k}`));
    }
  else if (typeof value === "number" && Math.abs(value) >= 100000) bad.push(`${where}: ${value} is large enough to be a map coordinate`);
  else if (typeof value === "string" && /fixture:\/\/.|https?:\/\/[^ ]*\/(\d{2})\/[A-Z]\/[A-Z]{2}\//.test(value)) bad.push(`${where}: a file address in a private analysis`);
  return bad;
}

module.exports = { checkAnalysis, checkGaps, locationLeaks, WARNINGS, UNCLEAR, EXCLUDED, KINDS };
