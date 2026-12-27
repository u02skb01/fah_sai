"use strict";
// Figures: a small synthetic analysis marked fixture: true (drawn in memory, nothing written), then one real plot folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { PNG } = require("pngjs");
const fig = require("../src/figures");
const u = require("../src/figures-util");

const count = (svg, cls) => (svg.match(new RegExp(`class="${cls}"`, "g")) || []).length;
const attrs = (svg, cls, name) => [...svg.matchAll(new RegExp(`<[^>]*class="${cls}"[^>]*>`, "g"))].map((m) => (new RegExp(`${name}="([^"]*)"`).exec(m[0]) || [])[1]);
const wellFormed = (svg) => execFileSync("/usr/bin/xmllint", ["--noout", "-"], { input: svg, stdio: ["pipe", "pipe", "pipe"] });
const hasXmllint = fs.existsSync("/usr/bin/xmllint");
/** All visible text of a figure in reading order, so a sentence can be found even where it wraps. */
const words = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(" ");

// a 4 x 4 picture for every chip, so the panel can embed something without touching the disk
const tiny = PNG.sync.write(Object.assign(new PNG({ width: 4, height: 4 }), { data: Buffer.alloc(64, 200) }));
const chipLegend = {
  nbr: { type: "ramp", min: -0.5, max: 0.9, stops: [[-0.5, "#440154"], [0.2, "#26828e"], [0.9, "#fde725"]], no_data: { color: "#808080", pattern: "striped", meaning: "no value" } },
  dnbr: { type: "diverging", min: -0.6, max: 0.6, stops: [[-0.6, "#2d004b"], [0, "#f7f7f7"], [0.6, "#7f3b08"]], threshold: 0.27, threshold_note: "A test note." },
  falsecolor: { type: "linear_stretch", unit: "surface reflectance, 0 to 1", channels: { red: { band: "swir22", min: 0, max: 0.4 }, green: { band: "nir08", min: 0, max: 0.5 }, blue: { band: "red", min: 0, max: 0.25 } } },
};
const image = (kind, date, dateB = null) => ({ kind, date, date_b: dateB, file: `${kind}_${date}${dateB ? `_${dateB}` : ""}.png`, sha256: u.sha256(tiny), pixel_m: 20, scale: 8, extent_m: 1200, plot_outline: true, legend: chipLegend[kind] || null });
const scene = (date, used, median) => ({ id: `T_${date}`, date, cloud_cover_pct: 5, clear_share: used ? 1 : 0.3, used, excluded_reason: used ? null : "cloud_in_plot", nbr: used ? { mean: median, median, p10: median - 0.1, p90: median + 0.1 } : null });

function synthetic(over = {}) {
  return {
    schema: "fahsai.analysis/1",
    fixture: true,
    generated_at: "2026-12-26T00:00:00Z",
    plot: { id: "t", name: "Test plot <A&B>", participants: "invented", season: { start: "2025-01-01", end: "2025-05-31" }, size_m: 400, location: { public: true } },
    onchain_evidence: null,
    rule: {
      constants: { halfWidthM: 200, fireRadiusM: 390, scarDrop: 0.27, scarMaxAfter: 0.1, scarShare: 0.2, minClearShare: 0.8, minImages: 6, maxGapDays: 35, matchDays: 20 },
      result: "unclear",
      trace: [
        { test: "enough_images", value: 6, threshold: 6, pass: true },
        { test: "scar_share", value: 0.1, threshold: 0.2, pass: false },
        { test: "fire_point_match", value: 0, threshold: 1, pass: false },
        { test: "fire_points_in_radius", value: 1, threshold: 1, pass: true },
      ],
      unclear_reason: "fire_no_scar",
    },
    // gaps between used images: 5, 15, 16, 40, 10 days. The 16 and the 40 must not be joined by a line.
    scenes: [scene("2025-01-05", true, 0.4), scene("2025-01-10", true, 0.42), scene("2025-01-12", false), scene("2025-01-25", true, 0.38), scene("2025-02-10", true, 0.3), scene("2025-02-20", false), scene("2025-03-22", true, -0.1), scene("2025-04-01", true, -0.05), scene("2025-04-20", false)],
    pair: { before: "2025-01-25", after: "2025-02-10", gap_days: 16, dnbr: { mean: 0.05, median: 0.04, share_rule: 0.1, rule_pixels: 40, compared_pixels: 400, histogram: { edges: [-2, -0.2, 0, 0.1, 0.27, 0.44, 2], counts: [3, 150, 147, 50, 30, 20] } } },
    fire_points: [
      { source: "VIIRS S-NPP", used_by_rule: true, matched_to_scar: false, date: "2025-02-01", time_utc: "0546", confidence: "n", frp_mw: 3, scan_km: 0.39, track_km: 0.36, offset_m: { east: 120, north: -80 }, distance_m: 144 },
      { source: "VIIRS S-NPP", used_by_rule: false, matched_to_scar: false, date: "2025-03-03", time_utc: "1905", confidence: "l", frp_mw: 1, scan_km: 0.41, track_km: 0.45, offset_m: { east: -900, north: 600 }, distance_m: 1082 },
    ],
    quality: { scenes_found: 9, scenes_used: 6, excluded_cloud: 3, max_gap_days: 40, warning_thresholds: { long_gap_days: 15 }, warnings: [{ code: "long_gap", text: "A warning that must appear in full, word for word, including this tail: XYZZY." }] },
    images: [image("truecolor", "2025-01-25"), image("truecolor", "2025-02-10"), image("falsecolor", "2025-01-25"), image("falsecolor", "2025-02-10"), image("nbr", "2025-01-25"), image("nbr", "2025-02-10"), image("dnbr", "2025-01-25", "2025-02-10")],
    sources: [{ name: "SYNTHETIC TEST DATA, not a satellite measurement", url: "fixture://" }],
    limits: ["A fire point marks the centre of a satellite pixel about 375 m wide or more. It does not show which field burned."],
    ...over,
  };
}
const loadTiny = () => tiny;

test("every plot figure is produced from the fixture, is well formed and carries the fixture mark", { skip: !hasXmllint && "no xmllint" }, () => {
  const a = synthetic();
  const figs = fig.plotFigures(a, loadTiny);
  assert.deepEqual(figs.map((f) => f.file), ["timeseries.svg", "fire-footprint.svg", "change-histogram.svg", "evidence-panel.svg", "rule-trace.svg"]);
  for (const f of figs) {
    wellFormed(f.svg);
    assert.ok(count(f.svg, "fixture-watermark") >= 1 && f.svg.includes(u.WATERMARK), `${f.file} has no fixture mark`);
    assert.ok(f.svg.includes("Test plot &lt;A&amp;B&gt;"), `${f.file}: the plot name is escaped`);
    assert.ok(f.svg.includes("Development fixture") && !f.svg.includes("real satellite data"), `${f.file}: a fixture must not claim real satellite data`);
    assert.ok(Math.min(...[...f.svg.matchAll(/font-size="(\d+)"/g)].map((m) => +m[1])) >= 16, `${f.file}: no text under 16 px`);
    assert.ok(!/NaN|undefined|Infinity/.test(f.svg.replace(/href="data:[^"]*"/g, "")), `${f.file} holds a broken number`);
  }
  const index = fig.indexFor(figs, { sourceFile: "analysis.json", sourceSha: "0xabc", fixture: a.fixture, now: "2026-12-26T00:00:00Z" });
  assert.equal(index.fixture, true);
  for (const e of index.figures) {
    for (const key of ["file", "title", "what_it_shows", "source_analysis_sha256", "generated_at", "fixture"]) assert.ok(key in e, `index entry lacks ${key}`);
    assert.equal(e.fixture, true);
    assert.equal("svg" in e, false);
  }
});

test("a real result carries no fixture mark", () => {
  const svg = fig.renderTimeseries(synthetic({ fixture: false }));
  assert.equal(count(svg, "fixture-watermark"), 0);
  assert.ok(svg.includes("Invented village, real satellite data."));
});

test("time series: one mark per used image, ticks for images left out, no line across more than 15 days", () => {
  const a = synthetic();
  const svg = fig.renderTimeseries(a);
  const used = a.scenes.filter((s) => s.used), left = a.scenes.filter((s) => !s.used);
  assert.equal(count(svg, "mark-used"), used.length);
  assert.deepEqual(attrs(svg, "mark-used", "data-date"), used.map((s) => s.date));
  assert.equal(count(svg, "range"), used.length);
  assert.equal(count(svg, "tick-excluded"), left.length);
  assert.deepEqual(attrs(svg, "tick-excluded", "data-date"), left.map((s) => s.date));

  const gaps = attrs(svg, "series-seg", "data-gap-days").map(Number);
  assert.deepEqual(gaps, [5, 15, 10], "segments only for gaps of 15 days or less");
  const from = attrs(svg, "series-seg", "data-from"), to = attrs(svg, "series-seg", "data-to");
  from.forEach((d, i) => assert.ok(u.daysBetween(d, to[i]) <= fig.MAX_LINE_GAP_DAYS, `${d} to ${to[i]} is joined`));
  assert.ok(!/<(path|polyline)[^>]*class="series/.test(svg), "the series is drawn as separate segments only");
  // every segment joins two neighbouring used images, never skipping one
  const dates = used.map((s) => s.date);
  from.forEach((d, i) => assert.equal(dates.indexOf(to[i]) - dates.indexOf(d), 1));

  // fixed axis, the rule line, the pair and the fire dates
  for (const label of [">\u22120.5<", ">1<", ">0.10<"]) assert.ok(svg.includes(label), `axis label ${label}`);
  assert.equal(count(svg, "rule-line"), 1);
  assert.equal(count(svg, "pair-band"), 1);
  assert.equal(count(svg, "pair-ring"), 2);
  assert.ok(svg.includes("before 25 Jan, after 10 Feb 2025"));
  assert.deepEqual(attrs(svg, "fire-date", "data-date").sort(), ["2025-02-01", "2025-03-03"]);
  assert.deepEqual(attrs(svg, "gap-band", "data-days").map(Number), [16, 40, 60], "stretches without a clear image are shaded, the end of the season included");
});

test("time series: the vertical scale is the same for every plot", () => {
  const y = (svg, date) => +new RegExp(`data-date="${date}" cx="[^"]*" cy="([^"]*)"`).exec(svg)[1];
  const one = fig.renderTimeseries(synthetic({ scenes: [scene("2025-01-05", true, 0), scene("2025-01-10", true, 0.5)], pair: null, fire_points: [] }));
  const two = fig.renderTimeseries(synthetic({ scenes: [scene("2025-01-05", true, 0), scene("2025-01-10", true, -0.5), scene("2025-01-15", true, 1)], pair: null, fire_points: [] }));
  assert.equal(y(one, "2025-01-05"), y(two, "2025-01-05"), "a value sits at the same height whatever else is in the plot");
  const span = y(two, "2025-01-10") - y(two, "2025-01-15"); // -0.5 to 1.0 is the whole axis
  assert.ok(Math.abs((y(two, "2025-01-05") - y(two, "2025-01-15")) / span - 1 / 1.5) < 0.01);
});

test("fire footprint: pixels at their real size and offset, to one scale", () => {
  const a = synthetic();
  const svg = fig.renderFootprint(a);
  assert.ok(svg.includes("A fire detection marks a satellite pixel this size, not a field."));
  const tag = (cls) => [...svg.matchAll(new RegExp(`<rect class="${cls}"[^>]*>`, "g"))].map((m) => Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]])));
  const plot = tag("plot-square")[0], px = tag("fire-px");
  assert.equal(px.length, a.fire_points.length);
  const scale = +plot.width / a.plot.size_m; // px per metre, taken from the plot square
  assert.ok(Math.abs(+plot.width - +plot.height) < 0.2);
  px.forEach((r, i) => {
    const p = a.fire_points[i];
    assert.ok(Math.abs(+r.width - p.scan_km * 1000 * scale) < 0.3, "width is scan_km");
    assert.ok(Math.abs(+r.height - p.track_km * 1000 * scale) < 0.3, "height is track_km");
    const dx = +r.x + +r.width / 2 - (+plot.x + +plot.width / 2), dy = +plot.y + +plot.height / 2 - (+r.y + +r.height / 2);
    assert.ok(Math.abs(dx - p.offset_m.east * scale) < 0.3 && Math.abs(dy - p.offset_m.north * scale) < 0.3, "centre is at offset_m");
    assert.equal(r["data-counted"], String(p.used_by_rule));
  });
  const bar = /class="scale-bar" data-metres="(\d+)"><path d="M[\d.]+ [\d.]+ v14 M[\d.]+ [\d.]+ h([\d.]+)/.exec(svg);
  assert.ok(Math.abs(+bar[2] - +bar[1] * scale) < 0.3, "the scale bar is as long as it says");
  assert.equal(count(svg, "north-arrow"), 1);
  assert.equal(count(svg, "rule-zone"), 1);
});

test("a plot without fire points says so and draws no diagram", { skip: !hasXmllint && "no xmllint" }, () => {
  const a = synthetic({ fire_points: [] });
  const svg = fig.renderFootprint(a);
  wellFormed(svg);
  assert.equal(count(svg, "no-fire"), 1);
  assert.ok(/No fire detection is listed/.test(svg));
  assert.equal(count(svg, "fire-px") + count(svg, "plot-square") + count(svg, "scale-bar"), 0);
  assert.equal(count(fig.renderTimeseries(a), "fire-date"), 0);
});

test("a plot without a pair: histogram and picture panel are skipped with a reason, the rest is drawn", { skip: !hasXmllint && "no xmllint" }, () => {
  const a = synthetic({ pair: null, images: [] });
  const figs = fig.plotFigures(a, loadTiny);
  const skipped = figs.filter((f) => f.skipped);
  assert.deepEqual(skipped.map((f) => f.name), ["change-histogram.svg", "evidence-panel.svg"]);
  for (const f of skipped) assert.ok(f.file === null && f.svg === null && f.reason.length > 20);
  const drawn = figs.filter((f) => !f.skipped);
  assert.deepEqual(drawn.map((f) => f.file), ["timeseries.svg", "fire-footprint.svg", "rule-trace.svg"]);
  drawn.forEach((f) => wellFormed(f.svg));
  assert.equal(count(drawn[0].svg, "pair-band") + count(drawn[0].svg, "pair-ring"), 0);
  const index = fig.indexFor(figs, { sourceFile: "analysis.json", sourceSha: "0xabc", fixture: true, now: "x" });
  assert.equal(index.figures.filter((e) => e.skipped && e.reason).length, 2);
});

test("histogram: the bars are the counts, the threshold sits on its bin edge, the words give both shares", () => {
  const a = synthetic();
  const svg = fig.renderHistogram(a);
  const h = a.pair.dnbr.histogram;
  assert.deepEqual(attrs(svg, "hist-bar", "data-count").map(Number), h.counts.filter((c) => c > 0));
  assert.deepEqual(attrs(svg, "threshold", "data-value"), ["0.27"]);
  assert.ok(svg.includes("50 of 400 compared pixels (12.5%) fell by 0.27 or more"), "share past the threshold, from the counts");
  assert.ok(svg.includes("40 of 400 pixels (10.0%) meet both tests"), "share that meets the rule, from the file");
  assert.ok(svg.includes("does not count as a burn scar"));
  // a threshold that is not a bin edge is not drawn anywhere
  const off = synthetic();
  off.pair.dnbr.histogram = { edges: [-2, 0, 0.3, 2], counts: [10, 20, 30] };
  const svg2 = fig.renderHistogram(off);
  assert.equal(count(svg2, "threshold"), 0);
  assert.ok(svg2.includes("is not a bin edge"));
});

test("picture panel: only listed pictures, embedded; a missing kind or a changed file is left out and named", { skip: !hasXmllint && "no xmllint" }, () => {
  const a = synthetic();
  const full = fig.renderEvidence(a, loadTiny);
  assert.equal(count(full.svg, "chip"), 7);
  assert.equal(full.embedded, 7);
  assert.deepEqual(full.missing, []);
  assert.ok(!/href="(?!data:image\/png;base64,)/.test(full.svg), "every picture is embedded, none is linked");
  assert.equal(count(full.svg, "ramp"), 2);

  const b = synthetic();
  b.images = b.images.filter((i) => !(i.kind === "falsecolor" && i.date === "2025-02-10"));
  const asked = [];
  const part = fig.renderEvidence(b, (f) => (asked.push(f), f.startsWith("nbr_2025-01-25") ? Buffer.from("changed") : f.startsWith("truecolor_2025-01-25") ? null : tiny));
  wellFormed(part.svg);
  assert.equal(count(part.svg, "chip"), 4);
  assert.equal(part.missing.length, 3);
  assert.ok(part.missing.some((m) => /False colour.*10 Feb 2025: not listed/.test(m)));
  assert.ok(part.missing.some((m) => /True colour.*not found/.test(m)));
  assert.ok(part.missing.some((m) => /Burn ratio.*does not match the hash/.test(m)));
  for (const m of part.missing) assert.ok(words(part.svg).includes(u.esc(m)), `named in the figure: ${m}`);
  assert.deepEqual([...asked].sort(), b.images.map((i) => i.file).sort(), "only files listed in images are opened");
});

test("extra panel: a fire-date pair that is not the rule's pair gets its own panel from its own picture list", { skip: !hasXmllint && "no xmllint" }, () => {
  const pairImages = [image("truecolor", "2025-03-22"), image("truecolor", "2025-04-01"), image("dnbr", "2025-03-22", "2025-04-01")];
  const fp = { fire_dates: ["2025-03-03"], before: "2025-03-22", after: "2025-04-01", gap_days: 10, tested_by_rule: true, share_rule: 0, rule_pixels: 0, compared_pixels: 388, same_as_rule_pair: false, images: pairImages };
  const asked = [];
  const figs = fig.plotFigures(synthetic({ fire_point_pairs: [fp] }), (f) => (asked.push(f), tiny));
  const extra = figs.find((f) => f.file === "evidence-panel-fire-1.svg");
  assert.ok(extra && extra.extra === true);
  wellFormed(extra.svg);
  assert.equal(count(extra.svg, "chip"), 3);
  assert.deepEqual(attrs(extra.svg, "chip", "data-date").sort(), ["2025-03-22", "2025-03-22", "2025-04-01"]);
  for (const s of ["fire detection of 3 Mar 2025", "0.0% (0 of 388 pixels)", "This is not the pair the rule used."]) assert.ok(words(extra.svg).includes(s), s);
  assert.equal(extra.not_shown.length, 4, "kinds the pair does not list are named, not drawn");
  assert.ok(count(extra.svg, "fixture-watermark") >= 1);
  for (const f of pairImages) assert.ok(asked.includes(f.file));
  // the rule's own pair listed again gets no second panel
  const same = fig.plotFigures(synthetic({ fire_point_pairs: [{ ...fp, same_as_rule_pair: true }] }), loadTiny);
  assert.equal(same.some((f) => /fire-\d/.test(f.file || "")), false);
});

test("rule trace: one row per test with its pass or fail, the result, and every warning in full", () => {
  const a = synthetic();
  const svg = fig.renderRuleTrace(a);
  assert.deepEqual(attrs(svg, "trace-row", "data-test"), a.rule.trace.map((t) => t.test));
  assert.deepEqual(attrs(svg, "trace-row", "data-pass"), a.rule.trace.map((t) => String(t.pass)));
  assert.ok(svg.includes("Result: unclear"));
  assert.ok(svg.includes("10.0%") && svg.includes("at least 20.0%"));
  const words = [...svg.matchAll(/<text[^>]*class="warning"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(" ");
  assert.equal(words, a.quality.warnings[0].text);
});

test("region figures from a small fixture: every detection drawn at its scaled place, bars equal the weekly counts", { skip: !hasXmllint && "no xmllint" }, () => {
  const g = {
    schema: "fahsai.region/1", fixture: true, area_label: "Test area",
    basemap: { file: "basemap.png", width: 400, height: 600, scene_date: "2025-02-02", metres_per_pixel: 100, covers_requested_box: false, requested_box_share_shown_pct: 88.6, note: "Context picture only. It is one date and shows no fires." },
    fire_points: {
      source: "NASA FIRMS VIIRS S-NPP", period: { start: "2025-01-01", end: "2025-05-31" }, count: 3, count_in_requested_bbox_outside_picture: 1,
      pixel_note: "Each detection marks a satellite pixel of roughly 375 m or more, not a field.",
      points: [{ x: 0, y: 0, date: "2025-01-02", scan_km: 0.4, track_km: 0.4 }, { x: 200, y: 300, date: "2025-03-11", scan_km: 0.4, track_km: 0.5 }, { x: 400, y: 600, date: "2025-03-12", scan_km: 0.4, track_km: 0.4 }],
      per_week: [{ week_start: "2024-12-30", count: 1 }, { week_start: "2025-01-06", count: 0 }, { week_start: "2025-03-10", count: 2 }],
    },
    sources: [{ name: "SYNTHETIC TEST DATA" }],
  };
  const map = fig.renderRegionMap(g, { uri: u.dataUri(tiny) });
  wellFormed(map);
  assert.ok(count(map, "fixture-watermark") >= 1);
  const rects = [...map.matchAll(/<rect class="fire-px" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1).map(Number));
  assert.equal(rects.length, 3);
  const img = /<image class="basemap" x="(\d+)" y="([\d.]+)" width="(\d+)" height="([\d.]+)"/.exec(map).slice(1).map(Number);
  const sc = img[2] / g.basemap.width;
  rects.forEach(([x, y, w, h], i) => {
    const p = g.fire_points.points[i];
    assert.ok(Math.abs(x + w / 2 - (img[0] + p.x * sc)) < 0.2 && Math.abs(y + h / 2 - (img[1] + p.y * sc)) < 0.2, "centre at x, y scaled");
    assert.ok(Math.abs(w - ((p.scan_km * 1000) / g.basemap.metres_per_pixel) * sc) < 0.2, "drawn at the size of its pixel");
  });
  for (const s of ["88.6% of the requested area", "1 more detection falls", "roughly 375 m or more", "It is one date and shows no fires", "2 Feb 2025"]) assert.ok(words(map).includes(s), s);
  const bar = /class="scale-bar" data-metres="(\d+)"><path d="M[\d.]+ [\d.]+ v14 M[\d.]+ [\d.]+ h([\d.]+)/.exec(map);
  assert.ok(Math.abs(+bar[2] - (+bar[1] / g.basemap.metres_per_pixel) * sc) < 0.3, "the scale bar follows metres_per_pixel");

  const weeks = fig.renderFiresPerWeek(g);
  wellFormed(weeks);
  assert.deepEqual(attrs(weeks, "week-bar", "data-count").map(Number), [1, 2]);
  assert.equal(count(weeks, "week-count"), 3, "a week with no detection still shows its 0");
  assert.ok(weeks.includes("3 in total"));
});

test("writing is refused anywhere but out/<folder>/figures/", () => {
  for (const bad of [path.join(u.OUT, "plot-c", "analysis.json"), path.join(u.OUT, "plot-c", "x.png"), path.join(u.OUT, "index.json"), path.join(u.OUT, "..", "figures", "a.svg"), path.join(u.OUT, "plot-c", "figures", "..", "analysis.json"), path.join(u.LAB, "..", "evidence", "village-a", "figures", "a.svg")])
    assert.throws(() => u.assertFigurePath(bad), /Refusing to write/, bad);
});

// ---- the real files ----
const plots = fig.listPlots();
test("a real plot folder: figures are written, well formed, and its analysis and pictures are untouched", { skip: (!plots.length && "no out/<plot>/analysis.json yet") || (!hasXmllint && "no xmllint") }, () => {
  const id = plots.includes("plot-c") ? "plot-c" : plots[0];
  const dir = path.join(u.OUT, id);
  const before = fs.readdirSync(dir).filter((f) => f !== "figures").map((f) => [f, u.sha256(fs.readFileSync(path.join(dir, f)))]);
  const r = fig.buildPlot(id);
  const after = fs.readdirSync(dir).filter((f) => f !== "figures").map((f) => [f, u.sha256(fs.readFileSync(path.join(dir, f)))]);
  assert.deepEqual(after, before, "nothing outside figures/ changed");
  const a = JSON.parse(fs.readFileSync(path.join(dir, "analysis.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(dir, "figures", "index.json"), "utf8"));
  assert.equal(index.fixture, a.fixture);
  assert.equal(index.source_analysis_sha256, u.sha256(fs.readFileSync(path.join(dir, "analysis.json"))));
  assert.equal(index.figures.filter((e) => !e.extra).length, 5);
  for (const e of index.figures) {
    if (e.skipped) continue;
    const file = path.join(dir, "figures", e.file);
    assert.ok(fs.statSync(file).size > 1000, `${e.file} exists`);
    execFileSync("/usr/bin/xmllint", ["--noout", file], { stdio: "pipe" });
    assert.equal(count(fs.readFileSync(file, "utf8"), "fixture-watermark") > 0, a.fixture === true);
  }
  const ts = fs.readFileSync(path.join(dir, "figures", "timeseries.svg"), "utf8");
  assert.equal(count(ts, "mark-used"), a.scenes.filter((s) => s.used).length);
  assert.equal(count(ts, "tick-excluded"), a.scenes.filter((s) => !s.used).length);
  for (const g of attrs(ts, "series-seg", "data-gap-days")) assert.ok(+g <= 15);
  assert.deepEqual(fs.readdirSync(path.join(dir, "figures")).filter((f) => f.endsWith(".tmp")), [], "no temporary file is left behind");
  assert.equal(r.index.figures.length, index.figures.length);
});

test("the real region folder: both figures are written and well formed", { skip: (!fs.existsSync(path.join(u.OUT, "region", "region.json")) && "no region.json yet") || (!hasXmllint && "no xmllint") }, () => {
  const dir = path.join(u.OUT, "region");
  const keep = ["region.json", "basemap.png"].map((f) => u.sha256(fs.readFileSync(path.join(dir, f))));
  fig.buildRegion();
  assert.deepEqual(["region.json", "basemap.png"].map((f) => u.sha256(fs.readFileSync(path.join(dir, f)))), keep);
  const g = JSON.parse(fs.readFileSync(path.join(dir, "region.json"), "utf8"));
  const map = fs.readFileSync(path.join(dir, "figures", "region-map.svg"), "utf8");
  execFileSync("/usr/bin/xmllint", ["--noout", path.join(dir, "figures", "region-map.svg")], { stdio: "pipe" });
  execFileSync("/usr/bin/xmllint", ["--noout", path.join(dir, "figures", "fires-per-week.svg")], { stdio: "pipe" });
  assert.equal(count(map, "fire-px"), g.fire_points.points.length);
  assert.ok(/href="data:image\/(jpeg|png);base64,/.test(map));
  const weeks = fs.readFileSync(path.join(dir, "figures", "fires-per-week.svg"), "utf8");
  assert.equal(attrs(weeks, "week-bar", "data-count").reduce((p, c) => p + +c, 0), g.fire_points.count);
  assert.deepEqual(fs.readdirSync(path.join(dir, "figures")).filter((f) => f.endsWith(".tmp")), []);
});

// ---- private plots: positions withheld ----
/** Every number a reader of the figure, or of its markup, can read: text, title, desc and data-* attributes. Embedded pictures are left out; "1,096" reads as 1096. */
const readable = (svg) => {
  const s = svg.replace(/href="data:[^"]*"/g, "");
  return [...s.matchAll(/<(?:text|title|desc)[^>]*>([^<]*)</g)].map((m) => m[1]).concat([...s.matchAll(/\sdata-[\w-]+="([^"]*)"/g)].map((m) => m[1])).join(" ");
};
const numbersIn = (s) => new Set((String(s).replace(/(\d),(?=\d{3}(?!\d))/g, "$1").match(/\d+(?:\.\d+)?/g) || []).map(Number));
const MAP_PARTS = ["fire-px", "plot-square", "rule-zone", "scale-bar", "north-arrow"];

/** A public analysis as analyse.js would write it for a private plot: no coordinates anywhere, every offset and distance withheld. */
function toPrivate(a, id) {
  const b = JSON.parse(JSON.stringify(a));
  b.plot.id = id;
  b.plot.location = { public: false };
  for (const f of b.fire_points) Object.assign(f, { offset_m: null, distance_m: null, rule_offset_m: null, offset_withheld: true });
  for (const list of [b.images, ...(b.fire_point_pairs || []).map((p) => p.images)]) for (const i of list || []) delete i.bbox_lonlat;
  return b;
}

const burnedFile = path.join(u.OUT, "public-burned", "analysis.json");
test("a private plot: the real public-burned analysis with its positions withheld builds every figure, and none gives a position", { skip: (!fs.existsSync(burnedFile) && "no out/public-burned yet") || (!hasXmllint && "no xmllint") }, (t) => {
  const orig = JSON.parse(fs.readFileSync(burnedFile, "utf8"));
  const priv = toPrivate(orig, "private-test");
  // nothing position-like is left in the private file
  const left = [];
  (function walk(v, key) {
    if (/^(lon|lat|lonlat|.*bbox.*|.*utm.*|.*corner.*)$/i.test(key) || (/^(offset_m|distance_m|rule_offset_m)$/.test(key) && v !== null)) left.push(key);
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? key : k);
  })(priv, "");
  assert.deepEqual(left, []);
  assert.ok(priv.fire_points.length >= 2 && priv.fire_points.every((f) => f.offset_withheld === true));

  // the numbers that would be a leak: offsets, distances and coordinates of the original that the private file itself no longer holds
  const pos = new Set();
  for (const f of orig.fire_points) for (const v of [f.offset_m.east, f.offset_m.north, f.distance_m, f.rule_offset_m]) pos.add(Math.abs(v));
  const loc = orig.plot.location;
  for (const v of [loc.lon, loc.lat, ...(loc.box_utm || []), ...(loc.bbox_lonlat || []), ...orig.images.flatMap((i) => i.bbox_lonlat || [])]) pos.add(Math.abs(v));
  const stillInFile = numbersIn(JSON.stringify(priv).replace(/0x[0-9a-f]{64}/g, ""));
  // a small whole number such as 9 or 46 cannot be told from an ordinary count or date, so the check uses the rest
  const leak = [...pos].filter((v) => (v >= 100 || !Number.isInteger(v)) && !stillInFile.has(v));
  assert.ok(leak.length >= 40, `only ${leak.length} telling numbers to look for`);
  const publicFootprint = numbersIn(readable(fig.renderFootprint(orig)));
  assert.ok(leak.filter((v) => publicFootprint.has(v)).length >= 5, "the check does see such numbers in the public figure");

  // build into a temporary folder outside out/, with the pictures the analysis lists
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fahsai-figures-private-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "private-test");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(priv, null, 2));
  for (const i of [...priv.images, ...(priv.fire_point_pairs || []).flatMap((p) => p.images || [])]) fs.copyFileSync(path.join(u.OUT, "public-burned", i.file), path.join(dir, i.file));
  const r = fig.buildPlot("private-test", { outRoot: tmp });
  assert.equal(fs.existsSync(path.join(u.OUT, "private-test")), false, "nothing was written into out/");
  assert.equal(r.failed, 0);

  const index = JSON.parse(fs.readFileSync(path.join(dir, "figures", "index.json"), "utf8"));
  assert.deepEqual(index.figures.map((e) => e.file), ["timeseries.svg", "fire-footprint.svg", "change-histogram.svg", "evidence-panel.svg", "rule-trace.svg"], "every figure was drawn, none skipped or failed");
  for (const e of index.figures) {
    const file = path.join(dir, "figures", e.file);
    execFileSync("/usr/bin/xmllint", ["--noout", file], { stdio: "pipe" });
    const svg = fs.readFileSync(file, "utf8");
    const seen = numbersIn(readable(svg));
    assert.deepEqual(leak.filter((v) => seen.has(v)), [], `${e.file} shows an offset, a distance or a coordinate of the plot`);
    for (const part of ["scale-bar", "north-arrow"]) assert.equal(count(svg, part), 0, `${e.file} has a ${part}`);
    assert.ok(!/North is up/.test(svg), `${e.file} gives a bearing`);
  }
  assert.equal(index.figures[1].positions_withheld, true);

  // the footprint: the sentence, the plot and the counted pixels by size only, and no part of a map
  const foot = fs.readFileSync(path.join(dir, "figures", "fire-footprint.svg"), "utf8");
  assert.ok(words(foot).includes("Positions are withheld to keep the plot's location private. Sizes are to scale."));
  assert.ok(words(foot).includes("A fire detection marks a satellite pixel this size, not a field."));
  assert.ok(/not a map/.test(words(foot)));
  for (const part of MAP_PARTS) assert.equal(count(foot, part), 0, `the private footprint has a ${part}`);
  const countedPts = priv.fire_points.filter((f) => f.used_by_rule);
  assert.equal(count(foot, "size-plot"), 1);
  assert.equal(count(foot, "size-px"), Math.min(5, countedPts.length));
  assert.ok(!/\b(east|west|north|south|bearing|offset|distance|metres from|m from|lon|lat|latitude|longitude)\b/i.test(readable(foot)), "no word of position in the private footprint");
  // the time series still shows every used image and the fire dates
  const ts = fs.readFileSync(path.join(dir, "figures", "timeseries.svg"), "utf8");
  assert.equal(count(ts, "mark-used"), priv.scenes.filter((s) => s.used).length);
  assert.equal(count(ts, "fire-date"), new Set(priv.fire_points.map((f) => f.date)).size);
});

test("withheld offsets: boxes stand side by side on one line at one scale, in the file's order", { skip: !hasXmllint && "no xmllint" }, () => {
  const point = (scan, track, used, date) => ({ source: "VIIRS S-NPP", used_by_rule: used, matched_to_scar: false, date, time_utc: "0600", confidence: "n", frp_mw: 2, scan_km: scan, track_km: track, offset_m: null, distance_m: null, rule_offset_m: null, offset_withheld: true });
  const a = synthetic({ fire_points: [point(0.39, 0.36, true, "2025-02-01"), point(0.75, 0.6, true, "2025-02-02"), point(0.41, 0.45, false, "2025-02-03"), point(0.5, 0.41, true, "2025-02-04")] });
  a.plot.location = { public: false };
  assert.equal(fig.positionsShown(a), false);
  const svg = fig.renderFootprint(a);
  wellFormed(svg);
  assert.ok(count(svg, "fixture-watermark") >= 1);
  for (const part of MAP_PARTS) assert.equal(count(svg, part), 0);
  const tag = (cls) => [...svg.matchAll(new RegExp(`<rect class="${cls}"[^>]*>`, "g"))].map((m) => Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]])));
  const plot = tag("size-plot")[0], px = tag("size-px");
  const usedPts = a.fire_points.filter((f) => f.used_by_rule);
  assert.equal(px.length, usedPts.length, "only counted detections are drawn");
  const scale = +plot.width / a.plot.size_m, foot = +plot.y + +plot.height;
  let right = +plot.x + +plot.width;
  px.forEach((r, i) => {
    assert.ok(Math.abs(+r.width - usedPts[i].scan_km * 1000 * scale) < 0.3 && Math.abs(+r.height - usedPts[i].track_km * 1000 * scale) < 0.3, "the size is scan_km by track_km at the plot's scale");
    assert.ok(Math.abs(+r.y + +r.height - foot) < 0.2, "every box stands on the same line as the plot");
    assert.ok(+r.x > right + 10, "boxes stand apart, left to right in the file's order");
    right = +r.x + +r.width;
    assert.equal(r["data-n"], String(i + 1));
  });
  assert.ok(words(svg).includes(fig.WITHHELD));
  assert.ok(words(svg).includes("1 more detection is listed in the analysis and not counted by the rule"));

  // a private plot whose file does carry offsets still gets no map, and the offsets appear in no figure
  const withOffsets = synthetic();
  withOffsets.plot.location = { public: false };
  withOffsets.fire_points.forEach((f, i) => Object.assign(f, { offset_m: { east: 613 + i, north: -827 - i }, distance_m: 1029 + i, rule_offset_m: 827.5 + i }));
  assert.equal(fig.positionsShown(withOffsets), false);
  for (const f of fig.plotFigures(withOffsets, loadTiny)) {
    assert.ok(f.svg, `${f.file || f.name} was drawn`);
    const seen = numbersIn(readable(f.svg));
    for (const v of [613, 614, 827, 828, 1029, 1030, 827.5, 828.5]) assert.ok(!seen.has(v), `${f.file} shows ${v}`);
    for (const part of MAP_PARTS) assert.equal(count(f.svg, part), 0);
  }
  // a public plot with one offset missing is drawn by size too, instead of failing
  const partial = synthetic();
  partial.fire_points[1].offset_m = null;
  assert.equal(fig.positionsShown(partial), false);
  assert.equal(count(fig.renderFootprint(partial), "size-plot"), 1);
  // and a public plot with every offset keeps its map
  assert.equal(fig.positionsShown(synthetic()), true);
});

test("a figure that cannot be drawn does not stop the others: the index says why and the run ends non-zero", { skip: !hasXmllint && "no xmllint" }, (t) => {
  const broken = synthetic();
  broken.plot.id = "broken";
  broken.pair.dnbr.histogram = { edges: null, counts: null };
  const figs = fig.plotFigures(broken, loadTiny);
  const bad = figs.filter((f) => f.failed);
  assert.deepEqual(bad.map((f) => f.name), ["change-histogram.svg"]);
  assert.ok(bad[0].file === null && bad[0].svg === null && /^Could not be drawn: /.test(bad[0].reason));
  assert.deepEqual(figs.filter((f) => f.svg).map((f) => f.file), ["timeseries.svg", "fire-footprint.svg", "evidence-panel.svg", "rule-trace.svg"]);
  // an analysis with nothing in it: every figure is recorded as failed or skipped, nothing throws
  const empty = fig.plotFigures({}, loadTiny);
  assert.equal(empty.length, 5);
  assert.ok(empty.every((f) => f.svg === null && (f.failed || f.skipped) && f.reason));

  // through the command, in a temporary folder: the broken plot first, a sound one after it
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fahsai-figures-fail-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sound = synthetic();
  sound.plot.id = "sound";
  for (const a of [broken, sound]) {
    const dir = path.join(tmp, a.plot.id);
    fs.mkdirSync(path.join(dir, "figures"), { recursive: true });
    fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(a));
    for (const i of a.images) fs.writeFileSync(path.join(dir, i.file), tiny);
  }
  fs.writeFileSync(path.join(tmp, "broken", "figures", "change-histogram.svg"), "<svg>left from an earlier run</svg>");
  const run = spawnSync(process.execPath, ["-e", "require(process.argv[1]).main([], process.argv[2])", path.join(__dirname, "..", "src", "figures.js"), tmp], { encoding: "utf8" });
  assert.equal(run.status, 1, "non-zero at the end");
  assert.match(run.stderr, /broken: FAILED change-histogram\.svg: Could not be drawn/);
  assert.match(run.stdout, /sound: figures\/change-histogram\.svg/, "the plot after the broken one was built in full");
  const index = JSON.parse(fs.readFileSync(path.join(tmp, "broken", "figures", "index.json"), "utf8"));
  const entry = index.figures.find((e) => e.name === "change-histogram.svg");
  assert.ok(entry.failed === true && /^Could not be drawn: /.test(entry.reason) && entry.file === null);
  assert.equal(fs.existsSync(path.join(tmp, "broken", "figures", "change-histogram.svg")), false, "the figure of an earlier run is not left standing as if it were current");
  for (const f of ["timeseries.svg", "fire-footprint.svg", "evidence-panel.svg", "rule-trace.svg"]) execFileSync("/usr/bin/xmllint", ["--noout", path.join(tmp, "broken", "figures", f)], { stdio: "pipe" });
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "sound", "figures", "index.json"), "utf8")).figures.filter((e) => e.failed || e.skipped).length, 0);
  // a sound folder alone ends with zero
  const ok = spawnSync(process.execPath, ["-e", "require(process.argv[1]).main(['sound'], process.argv[2])", path.join(__dirname, "..", "src", "figures.js"), tmp], { encoding: "utf8" });
  assert.equal(ok.status, 0);
});
