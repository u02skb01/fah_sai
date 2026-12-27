"use strict";
// Ready-made SVG figures from the evidence files, for a plain <img> tag.
//   node evidence-lab/src/figures.js            every out/<plot>/analysis.json, plus out/region/region.json
//   node evidence-lab/src/figures.js plot-c     one plot ("region" for the region figures)
// Reads analysis.json, region.json and the pictures they list. Writes only out/<folder>/figures/.
// Every number drawn is a number in the JSON: no smoothing, no trend line, no filled-in gap.
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const u = require("./figures-util");
const { W, C, text, block, r1, esc, num, trim, pct, thousands, dayNum, daysBetween, dayShort, dayLong, dayRange } = u;

const MAX_LINE_GAP_DAYS = 15; // no line is drawn between two images further apart than this
const Y_MIN = -0.5, Y_MAX = 1.0; // fixed burn-ratio axis, the same for every plot

// ---- words ----
const REASON = {
  fire_no_scar: "a fire detection near the plot, but no burn scar large enough",
  scar_no_fire: "a burn scar, but no fire detection near the plot",
  scar_without_matching_fire: "a burn scar, but no fire detection close to it in time",
  too_few_images: "too few clear images to decide",
};
function resultWords(a) {
  const r = a.rule.result;
  if (r === "burned") return "the rule says burned (a burn scar with a matching fire detection)";
  if (r === "clean") return "the rule says clean (no burn scar large enough, no fire detection counted)";
  if (r === "unclear") return `the rule says unclear (${REASON[a.rule.unclear_reason] || a.rule.unclear_reason || "no reason given"})`;
  return `rule result: ${r}`;
}
function plotFooter(a) {
  const s = a.plot.season;
  const src = (a.sources || []).map((x) => x.name).join("; ") || "not listed";
  const who = a.fixture ? "Development fixture: not a satellite measurement." : a.plot.participants === "invented" ? "Invented village, real satellite data." : `Participants: ${a.plot.participants}. Real satellite data.`;
  return `Sources: ${src}. Season ${s.start} to ${s.end}. ${who}`;
}
const byDate = (p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0);

// =====================================================================================
// 1. Burn ratio over the season
// =====================================================================================
function renderTimeseries(a) {
  const { start, end } = a.plot.season;
  const d0 = dayNum(start), d1 = dayNum(end);
  const PX0 = 86, PX1 = 1128;
  const X = (d) => PX0 + ((dayNum(d) - d0) / (d1 - d0)) * (PX1 - PX0);
  const k = a.rule.constants;
  const inSeason = (s) => s.date >= start && s.date <= end;
  const used = a.scenes.filter((s) => s.used && s.nbr && inSeason(s)).sort(byDate);
  const excluded = a.scenes.filter((s) => !s.used && inSeason(s)).sort(byDate);
  const cloud = excluded.filter((s) => s.excluded_reason === "cloud_in_plot");
  const other = excluded.filter((s) => s.excluded_reason !== "cloud_in_plot");
  const longGap = (a.quality && a.quality.warning_thresholds && a.quality.warning_thresholds.long_gap_days) || MAX_LINE_GAP_DAYS;

  const fires = new Map(); // date -> {n, counted}
  for (const f of a.fire_points || []) {
    if (f.date < start || f.date > end) continue;
    const e = fires.get(f.date) || { n: 0, counted: false };
    e.n++;
    e.counted = e.counted || !!f.used_by_rule;
    fires.set(f.date, e);
  }
  const fireDates = [...fires.keys()].sort();
  const anyCounted = fireDates.some((d) => fires.get(d).counted), anyNotCounted = fireDates.some((d) => !fires.get(d).counted);

  const bounds = [start, ...used.map((s) => s.date), end];
  const gaps = [];
  for (let i = 1; i < bounds.length; i++) {
    const days = daysBetween(bounds[i - 1], bounds[i]);
    if (days > longGap) gaps.push({ from: bounds[i - 1], to: bounds[i], days });
  }

  const title = `${a.plot.name}: ${resultWords(a)}`;
  const head = u.header(title, `Burn ratio (NBR) inside the ${a.plot.size_m} m plot, one mark per clear Sentinel-2 image, ${dayRange(start, end)}. The burn ratio drops sharply after a burn.`);
  const o = [head.svg];

  const vline = (stroke, dash, w = 2.5) => (x, y) => `<line x1="${x + 12}" x2="${x + 12}" y1="${y - 11}" y2="${y + 11}" stroke="${stroke}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
  const items = [
    {
      w: 24,
      label: `Clear image (${used.length}): median in the plot; the bar spans the middle 80% of its pixels (p10 to p90)`,
      icon: (x, y) => `<line x1="${x + 12}" x2="${x + 12}" y1="${y - 11}" y2="${y + 11}" stroke="${C.blueLight}" stroke-width="4" stroke-linecap="round"/><circle cx="${x + 12}" cy="${y}" r="5" fill="${C.blue}" stroke="${C.surface}" stroke-width="2"/>`,
    },
    { w: 24, label: `Image left out, cloud over the plot (${cloud.length}): tick on the time axis`, icon: (x, y) => `<line x1="${x + 12}" x2="${x + 12}" y1="${y - 7}" y2="${y + 7}" stroke="${C.muted}" stroke-width="3"/>` },
  ];
  if (other.length) items.push({ w: 24, label: `Image left out, ${[...new Set(other.map((s) => String(s.excluded_reason).replace(/_/g, " ")))].join(" or ")} (${other.length}): open tick`, icon: (x, y) => `<rect x="${x + 9}" y="${y - 7}" width="6" height="14" fill="${C.surface}" stroke="${C.muted}" stroke-width="2"/>` });
  if (anyCounted) items.push({ w: 24, label: "Fire detection the rule counted: date (detections listed that day)", icon: vline(C.orangeDark, null, 3) });
  if (anyNotCounted) items.push({ w: 24, label: "Fire detection nearby, not counted", icon: vline(C.orangeDark, "3 5", 2) });
  items.push({ w: 34, label: `Rule: a scar pixel must end at or below ${num(k.scarMaxAfter)}`, icon: (x, y) => `<line x1="${x}" x2="${x + 34}" y1="${y}" y2="${y}" stroke="${C.ink}" stroke-width="1.5" stroke-dasharray="7 5"/>` });
  if (a.pair) items.push({ w: 24, label: "Before/after pair the rule used", icon: (x, y) => `<rect x="${x}" y="${y - 10}" width="24" height="20" fill="${C.bluePale}"/><circle cx="${x + 12}" cy="${y}" r="8" fill="none" stroke="${C.ink}" stroke-width="2"/>` });
  if (gaps.length) items.push({ w: 24, label: `No clear image for more than ${longGap} days`, icon: (x, y) => `<rect x="${x}" y="${y - 10}" width="24" height="20" fill="${C.gap}" stroke="${C.axis}" stroke-width="1"/>` });
  const legend = u.legendFlow(items, 40, head.y + 30, W - 80);
  o.push(legend.svg);

  const Y0 = Math.max(352, legend.y + 108), Y1 = Y0 + 340;
  const Y = (v) => Y1 - ((Math.min(Y_MAX, Math.max(Y_MIN, v)) - Y_MIN) / (Y_MAX - Y_MIN)) * (Y1 - Y0);

  // stretches without a clear image, then the pair, behind everything else
  for (const g of gaps) {
    const x0 = X(g.from), x1 = X(g.to);
    o.push(`<rect class="gap-band" data-days="${g.days}" x="${r1(x0)}" y="${Y0}" width="${r1(x1 - x0)}" height="${Y1 - Y0}" fill="${C.gap}"/>`);
    if (x1 - x0 >= 124) {
      o.push(text((x0 + x1) / 2, Y1 - 38, "No clear image", { size: 16, fill: C.ink2, anchor: "middle" }));
      o.push(text((x0 + x1) / 2, Y1 - 16, `${g.days} days`, { size: 16, fill: C.ink2, anchor: "middle" }));
    }
  }
  if (a.pair) {
    const x0 = X(a.pair.before), x1 = Math.max(X(a.pair.after), x0 + 6);
    o.push(`<rect class="pair-band" x="${r1(x0)}" y="${Y0}" width="${r1(x1 - x0)}" height="${Y1 - Y0}" fill="${C.bluePale}"/>`);
  }

  // grid, months, axis
  for (const v of [-0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
    o.push(`<line x1="${PX0}" x2="${PX1}" y1="${r1(Y(v))}" y2="${r1(Y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    o.push(text(PX0 - 10, Y(v) + 6, trim(v), { size: 16, fill: C.ink2, anchor: "end" }));
  }
  const months = u.monthStarts(start, end);
  months.forEach((m, i) => {
    const x0 = X(m), x1 = i + 1 < months.length ? X(months[i + 1]) : PX1;
    if (m !== start) o.push(`<line x1="${r1(x0)}" x2="${r1(x0)}" y1="${Y0}" y2="${Y1}" stroke="${C.grid}" stroke-width="1"/>`);
    const label = u.dayShort(m).split(" ")[1] + (i === 0 || m.slice(5, 7) === "01" ? ` ${m.slice(0, 4)}` : "");
    if (x1 - x0 > 60) o.push(text((x0 + x1) / 2, Y1 + 44, label, { size: 16, fill: C.ink2, anchor: "middle" }));
  });
  o.push(`<line x1="${PX0}" x2="${PX1}" y1="${Y1}" y2="${Y1}" stroke="${C.axis}" stroke-width="1.5"/>`);
  o.push(text(30, (Y0 + Y1) / 2, "Burn ratio", { size: 16, fill: C.ink2, anchor: "middle", rotate: -90 }));

  // the rule's "ends at or below" value
  const yRef = Y(k.scarMaxAfter);
  o.push(`<line class="rule-line" x1="${PX0}" x2="${PX1}" y1="${r1(yRef)}" y2="${r1(yRef)}" stroke="${C.ink}" stroke-width="1.5" stroke-dasharray="7 5"/>`);
  o.push(text(PX1 + 8, yRef + 6, num(k.scarMaxAfter), { size: 16, bold: true }));

  // fire-detection dates: a vertical line each, its label above the plot to the right of the line.
  // Placed from the last date backwards, each on the lowest of four rows where it meets no other label or line.
  const placed = [];
  let unlabelled = 0;
  for (const d of [...fireDates].reverse()) {
    const f = fires.get(d), x = X(d);
    const label = `${dayShort(d)} (${f.n})`;
    const w = u.textWidth(label, 16) + 4;
    const flip = x + 6 + w > W - 12; // no room on the right: put the label on the left of its line
    const lo = flip ? x - 6 - w : x - 2, hi = flip ? x + 2 : x + 6 + w;
    let row = -1;
    for (let r = 0; r < 4 && row < 0; r++) {
      const clash = placed.some((p) => (p.row === r && p.lo < hi + 6 && p.hi > lo - 6) || (p.row > r && p.x > lo - 4 && p.x < hi + 4) || (p.row >= 0 && p.row < r && x > p.lo - 4 && x < p.hi + 4));
      if (!clash) row = r;
    }
    placed.push({ x, lo, hi, row });
    const yTop = row < 0 ? Y0 : Y0 - 26 - row * 22;
    if (row >= 0) o.push(text(flip ? x - 6 : x + 6, Y0 - 12 - row * 22, label, { size: 16, anchor: flip ? "end" : "start", cls: "fire-label" }));
    else unlabelled++;
    o.push(`<line class="fire-date" data-date="${d}" data-count="${f.n}" data-counted="${f.counted}" x1="${r1(x)}" x2="${r1(x)}" y1="${yTop}" y2="${Y1}" stroke="${C.orangeDark}" stroke-width="${f.counted ? 3 : 2}"${f.counted ? "" : ' stroke-dasharray="3 5"'}/>`);
  }

  // ranges, then the connecting line (never across more than 15 days), then the marks on top
  let clipped = 0;
  for (const s of used) {
    const x = r1(X(s.date));
    o.push(`<line class="range" x1="${x}" x2="${x}" y1="${r1(Y(s.nbr.p90))}" y2="${r1(Y(s.nbr.p10))}" stroke="${C.blueLight}" stroke-width="3" stroke-linecap="round"/>`);
    if (s.nbr.p10 < Y_MIN || s.nbr.p90 > Y_MAX || s.nbr.median < Y_MIN || s.nbr.median > Y_MAX) {
      clipped++;
      const top = s.nbr.p90 > Y_MAX;
      o.push(`<path class="clipped" d="M${x - 6} ${top ? Y0 + 8 : Y1 - 8} h12 l-6 ${top ? -8 : 8} z" fill="${C.ink}"/>`);
    }
  }
  for (let i = 1; i < used.length; i++) {
    const p = used[i - 1], q = used[i], gap = daysBetween(p.date, q.date);
    if (gap > MAX_LINE_GAP_DAYS) continue;
    o.push(`<line class="series-seg" data-from="${p.date}" data-to="${q.date}" data-gap-days="${gap}" x1="${r1(X(p.date))}" y1="${r1(Y(p.nbr.median))}" x2="${r1(X(q.date))}" y2="${r1(Y(q.nbr.median))}" stroke="${C.blue}" stroke-width="2"/>`);
  }
  for (const s of used) o.push(`<circle class="mark-used" data-date="${s.date}" cx="${r1(X(s.date))}" cy="${r1(Y(s.nbr.median))}" r="5" fill="${C.blue}" stroke="${C.surface}" stroke-width="2"/>`);

  // images left out: ticks on the time axis
  for (const s of cloud) o.push(`<line class="tick-excluded" data-date="${s.date}" data-reason="${esc(s.excluded_reason)}" x1="${r1(X(s.date))}" x2="${r1(X(s.date))}" y1="${Y1 + 3}" y2="${Y1 + 19}" stroke="${C.muted}" stroke-width="3"/>`);
  for (const s of other) o.push(`<rect class="tick-excluded" data-date="${s.date}" data-reason="${esc(s.excluded_reason)}" x="${r1(X(s.date) - 3)}" y="${Y1 + 4}" width="6" height="14" fill="${C.surface}" stroke="${C.muted}" stroke-width="2"/>`);

  // the pair: ring the two marks, name the dates
  if (a.pair) {
    for (const d of [a.pair.before, a.pair.after]) {
      const s = used.find((sc) => sc.date === d);
      if (s) o.push(`<circle class="pair-ring" cx="${r1(X(d))}" cy="${r1(Y(s.nbr.median))}" r="10" fill="none" stroke="${C.ink}" stroke-width="2.5"/>`);
    }
    const label = `Pair the rule used: before ${dayShort(a.pair.before)}, after ${dayLong(a.pair.after)}`;
    const half = u.textWidth(label, 16, true) / 2;
    const cx = Math.min(Math.max((X(a.pair.before) + X(a.pair.after)) / 2, PX0 + half + 6), PX1 - half - 6);
    o.push(`<rect x="${r1(cx - half - 10)}" y="${Y0 + 6}" width="${r1(2 * half + 20)}" height="28" rx="4" fill="${C.surface}" stroke="${C.ink}" stroke-width="1.5"/>`);
    o.push(text(cx, Y0 + 26, label, { size: 16, bold: true, anchor: "middle", cls: "pair-label" }));
  }

  let y = Y1 + 62;
  const notes = [];
  if (clipped) notes.push(`A black triangle marks ${clipped} image${clipped > 1 ? "s" : ""} whose range runs past the fixed axis.`);
  if (unlabelled) notes.push(`${unlabelled} fire date${unlabelled > 1 ? "s have" : " has"} no label for lack of room; every date has its line.`);
  if (!used.length) notes.push("No clear image of the plot in the season: nothing to plot.");
  if (notes.length) {
    const b = block(40, y + 12, notes.join(" "), { size: 16, fill: C.ink });
    o.push(b.svg);
    y = b.y + 4;
  }
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: "Burn ratio of each clear satellite image over the season, with images left out for cloud, fire-detection dates and the image pair the rule used.", body: o.join("\n"), fixture: a.fixture });
}

// =====================================================================================
// 2. Fire-detection pixels against the plot, to scale
// =====================================================================================
const WITHHELD = "Positions are withheld to keep the plot's location private. Sizes are to scale.";

/**
 * Positions of fire detections are drawn only for a plot whose location is public and whose file gives every offset.
 * A private plot never gets a map, even if its file carries offsets: with the public fire list they would give its place away.
 */
function positionsShown(a) {
  const pts = a.fire_points || [];
  const isPublic = !!(a.plot && a.plot.location && a.plot.location.public === true);
  return isPublic && pts.every((p) => !p.offset_withheld && p.offset_m && Number.isFinite(p.offset_m.east) && Number.isFinite(p.offset_m.north));
}

/**
 * The footprint figure of a plot whose position is private: the plot square and the pixel of each counted detection,
 * standing side by side on one line at one scale. It reads no offset, distance or coordinate, and it is not a map.
 */
function renderFootprintSizes(a, SENTENCE) {
  const pts = a.fire_points || [];
  const size = a.plot.size_m;
  const counted = pts.filter((p) => p.used_by_rule);
  const sized = counted.filter((p) => Number.isFinite(p.scan_km) && Number.isFinite(p.track_km));
  const MAX = 5;
  const shown = sized.slice(0, MAX);
  const title = `${a.plot.name}: ${pts.length} fire detection${pts.length > 1 ? "s" : ""} listed, ${counted.length} counted by the rule`;
  const head = u.header(title, [SENTENCE], { subSize: 20 });
  const o = [head.svg];
  let y = head.y + 28;
  o.push(`<rect x="40" y="${y}" width="${W - 80}" height="92" rx="6" fill="${C.panel}"/>`);
  o.push(text(64, y + 40, WITHHELD, { size: 22, bold: true, cls: "withheld" }));
  o.push(text(64, y + 72, "This is a size comparison, not a map. Where a box stands in the row says nothing about where the fire was.", { size: 18, fill: C.ink2 }));
  y += 92 + 34;

  // one scale for every box: the largest that keeps the row inside the figure
  const items = [{ plot: true, w: size, h: size }, ...shown.map((p, i) => ({ n: i + 1, p, w: p.scan_km * 1000, h: p.track_km * 1000 }))];
  const SLOT = 160, GAP = 44, tall = Math.max(...items.map((it) => it.h));
  const rowWidth = (k) => items.reduce((sum, it) => sum + Math.max(it.w * k, SLOT), 0) + GAP * (items.length - 1);
  let pxm = 0.42;
  while (pxm > 0.08 && (rowWidth(pxm) > W - 80 || tall * pxm > 280)) pxm -= 0.01;
  const base = y + tall * pxm + 6;
  let x = 40;
  for (const it of items) {
    const w = it.w * pxm, h = it.h * pxm;
    if (it.plot) o.push(`<rect class="size-plot" data-size-m="${size}" x="${r1(x + 2)}" y="${r1(base - h)}" width="${r1(w)}" height="${r1(h)}" fill="none" stroke="${C.ink}" stroke-width="3.5"/>`);
    else o.push(`<rect class="size-px" data-n="${it.n}" data-width-m="${Math.round(it.w)}" data-height-m="${Math.round(it.h)}" x="${r1(x + 2)}" y="${r1(base - h)}" width="${r1(w)}" height="${r1(h)}" fill="${C.orange}" fill-opacity="0.34" stroke="${C.orangeDark}" stroke-width="3"/>`);
    // size only: no date, time or satellite here, which together would point to one row of the public fire list
    const lines = it.plot ? ["The plot", `${thousands(size)} m by ${thousands(size)} m`] : [`Fire pixel ${it.n}`, `${thousands(Math.round(it.w))} m by ${thousands(Math.round(it.h))} m`];
    lines.forEach((l, i) => o.push(text(x, base + 34 + i * 23, l, { size: i ? 16 : 17, bold: i === 0 })));
    x += Math.max(w, SLOT) + GAP;
  }
  o.push(`<line class="size-line" x1="40" x2="${W - 40}" y1="${r1(base + 4)}" y2="${r1(base + 4)}" stroke="${C.axis}" stroke-width="1.5"/>`);
  y = base + 34 + 2 * 23 + 22;

  const notes = [];
  if (shown.length) notes.push(`Orange box: the satellite pixel of a fire detection the rule counted, at its reported size (width across the scan by height along the track).`);
  else notes.push(counted.length ? "The file gives no pixel size for the counted detections, so only the plot is drawn." : "The rule counted no fire detection, so only the plot is drawn.");
  if (sized.length > shown.length) notes.push(`${sized.length - shown.length} more counted detection${sized.length - shown.length > 1 ? "s are" : " is"} not drawn for lack of room.`);
  const rest = pts.length - counted.length;
  if (rest) notes.push(`${rest} more detection${rest > 1 ? "s are" : " is"} listed in the analysis and not counted by the rule; ${rest > 1 ? "they are" : "it is"} not drawn.`);
  for (const n of notes) {
    const b = block(40, y, n, { size: 17, lineH: 24 });
    o.push(b.svg);
    y = b.y + 6;
  }
  y += 14;
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: `The ${size} m plot square and the satellite pixel of each fire detection the rule counted, side by side at one scale. ${WITHHELD} ${SENTENCE}`, body: o.join("\n"), fixture: a.fixture });
}

function renderFootprint(a) {
  const pts = a.fire_points || [];
  const size = a.plot.size_m, R = a.rule.constants.fireRadiusM, s = a.plot.season;
  const counted = pts.filter((p) => p.used_by_rule).length;
  const SENTENCE = "A fire detection marks a satellite pixel this size, not a field.";

  if (!pts.length) {
    const title = `${a.plot.name}: no fire detection listed near the plot`;
    const head = u.header(title, []);
    const o = [head.svg];
    let y = head.y + 30;
    o.push(`<rect x="40" y="${y}" width="${W - 80}" height="92" rx="6" fill="${C.panel}"/>`);
    o.push(text(64, y + 40, `No fire detection is listed for this plot in the season (${dayRange(s.start, s.end)}).`, { size: 22, bold: true, cls: "no-fire" }));
    o.push(text(64, y + 72, "There is no fire pixel to draw, so no diagram is shown.", { size: 18, fill: C.ink2 }));
    y += 92 + 34;
    const lines = (a.limits || []).filter((l) => /fire point marks|miss small|pixel about/i.test(l));
    for (const l of lines) {
      const b = block(40, y, l, { size: 18 });
      o.push(b.svg);
      y = b.y + 6;
    }
    const foot = u.footer(y, plotFooter(a));
    o.push(foot.svg);
    return u.doc({ height: y + foot.height + 10, title, desc: "States that the analysis lists no fire detection for this plot.", body: o.join("\n"), fixture: a.fixture });
  }

  if (!positionsShown(a)) return renderFootprintSizes(a, SENTENCE);

  const title = `${a.plot.name}: ${pts.length} fire detection${pts.length > 1 ? "s" : ""} near the plot, ${counted} counted by the rule`;
  const head = u.header(title, [SENTENCE + " Plot and fire pixels are drawn to scale. North is up."], { subSize: 20 });
  const o = [head.svg];
  const M = 580, mx = 40, my = head.y + 26;
  let half = Math.max(size / 2 + 100, R + 60);
  for (const p of pts) half = Math.max(half, Math.abs(p.offset_m.east) + p.scan_km * 500, Math.abs(p.offset_m.north) + p.track_km * 500);
  half = Math.ceil((half * 1.05) / 100) * 100;
  const pxm = M / (2 * half), cx = mx + M / 2, cy = my + M / 2;
  const X = (e) => cx + e * pxm, Y = (n) => cy - n * pxm;
  // the rule's test is on the larger of the east and north distances, so its zone is a square; draw it only if the file agrees
  // Only some satellites count under the rule: those of the counted points, or the one the file's limits name.
  const onlyLine = (a.limits || []).find((l) => /count under the rule/i.test(l)) || null;
  const ruleSources = new Set(pts.filter((p) => p.used_by_rule).map((p) => p.source));
  const named = onlyLine && /^Only (.+?) fire points count/.exec(onlyLine);
  if (!ruleSources.size && named) ruleSources.add(named[1]);
  const inZone = (p) => Math.max(Math.abs(p.offset_m.east), Math.abs(p.offset_m.north)) <= R;
  const zoneAgrees = pts.every((p) => !!p.used_by_rule === (inZone(p) && (!ruleSources.size || ruleSources.has(p.source))));
  const otherInZone = pts.filter((p) => !p.used_by_rule && inZone(p)).length;

  o.push(`<rect x="${mx}" y="${my}" width="${M}" height="${M}" fill="${C.panel}" stroke="${C.axis}" stroke-width="1"/>`);
  if (zoneAgrees) o.push(`<rect class="rule-zone" x="${r1(X(-R))}" y="${r1(Y(R))}" width="${r1(2 * R * pxm)}" height="${r1(2 * R * pxm)}" fill="none" stroke="${C.ink2}" stroke-width="1.5" stroke-dasharray="7 5"/>`);
  pts.forEach((p, i) => {
    const w = p.scan_km * 1000, h = p.track_km * 1000;
    o.push(`<rect class="fire-px" data-n="${i + 1}" data-width-m="${w}" data-height-m="${h}" data-counted="${!!p.used_by_rule}" x="${r1(X(p.offset_m.east - w / 2))}" y="${r1(Y(p.offset_m.north + h / 2))}" width="${r1(w * pxm)}" height="${r1(h * pxm)}" fill="${C.orange}" fill-opacity="${p.used_by_rule ? 0.34 : 0.12}" stroke="${C.orangeDark}" stroke-width="${p.used_by_rule ? 3 : 2}"${p.used_by_rule ? "" : ' stroke-dasharray="6 5"'}/>`);
  });
  o.push(`<rect class="plot-square" data-size-m="${size}" x="${r1(X(-size / 2))}" y="${r1(Y(size / 2))}" width="${r1(size * pxm)}" height="${r1(size * pxm)}" fill="none" stroke="${C.ink}" stroke-width="3.5"/>`);
  pts.forEach((p, i) => {
    const x = X(p.offset_m.east), y = Y(p.offset_m.north);
    o.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="3.5" fill="${C.ink}"/>`);
    o.push(text(x + 7, y - 6, String(i + 1), { size: 18, bold: true, halo: true }));
  });
  o.push(u.scaleBar(mx + 2, my + M + 34, pxm, M * 0.3).svg);
  o.push(u.northArrow(mx + M - 12, my + M + 10));

  // key and table on the right
  const kx = 660, kw = W - 40 - kx;
  let y = my + 20;
  const key = (icon, label) => {
    const b = block(kx + 44, y, label, { size: 16, maxW: kw - 44, lineH: 22 });
    o.push(icon(kx, y - 6), b.svg);
    y = b.y + 8;
  };
  key((x, yy) => `<rect x="${x + 6}" y="${yy - 10}" width="22" height="22" fill="none" stroke="${C.ink}" stroke-width="3.5"/>`, `The plot: a ${size} m square around one point`);
  if (counted) key((x, yy) => `<rect x="${x + 2}" y="${yy - 10}" width="30" height="22" fill="${C.orange}" fill-opacity="0.34" stroke="${C.orangeDark}" stroke-width="3"/>`, `Fire pixel the rule counted (${counted}), solid outline`);
  if (pts.length - counted) key((x, yy) => `<rect x="${x + 2}" y="${yy - 10}" width="30" height="22" fill="${C.orange}" fill-opacity="0.12" stroke="${C.orangeDark}" stroke-width="2" stroke-dasharray="6 5"/>`, `Fire pixel nearby, not counted (${pts.length - counted}), dashed outline`);
  if (zoneAgrees) key((x, yy) => `<rect x="${x + 4}" y="${yy - 11}" width="26" height="24" fill="none" stroke="${C.ink2}" stroke-width="1.5" stroke-dasharray="7 5"/>`, `The rule counts a detection whose centre is inside this square: up to ${R} m east or west and ${R} m north or south of the plot centre${ruleSources.size && otherInZone ? `. It counts ${[...ruleSources].join(", ")} only` : ""}`);
  key((x, yy) => `<circle cx="${x + 12}" cy="${yy + 2}" r="3.5" fill="${C.ink}"/>${text(x + 19, yy + 4, "1", { size: 16, bold: true })}`, "Dot: centre of the pixel. Number: its row below");
  y += 10;

  const cols = [0, 30, 130, 246, 352, 436];
  const heads = ["No.", "Date", "Satellite", "Pixel, m", "Distance", "Counted"];
  heads.forEach((h, i) => o.push(text(kx + cols[i], y, h, { size: 16, bold: true, fill: C.ink2 })));
  o.push(`<line x1="${kx}" x2="${kx + kw}" y1="${y + 8}" y2="${y + 8}" stroke="${C.axis}" stroke-width="1"/>`);
  y += 32;
  const room = Math.max(1, Math.floor((my + M - 70 - y) / 28) + 1);
  const shown = pts.length <= room ? pts.length : room - 1;
  pts.slice(0, shown).forEach((p, i) => {
    const cells = [String(i + 1), dayLong(p.date), p.source || "", `${Math.round(p.scan_km * 1000)} \u00d7 ${Math.round(p.track_km * 1000)}`, `${thousands(Math.round(p.distance_m))} m`, p.used_by_rule ? "yes" : "no"];
    cells.forEach((c, j) => o.push(text(kx + cols[j], y, c, { size: 16, bold: j === 5 && !!p.used_by_rule })));
    y += 28;
  });
  if (shown < pts.length) {
    o.push(text(kx, y, `and ${pts.length - shown} more, drawn on the left and listed in analysis.json`, { size: 16, fill: C.ink2 }));
    y += 28;
  }
  const note = block(kx, Math.max(y + 8, my + M - (onlyLine ? 116 : 50)), `Each pixel is drawn as an upright box of its reported size (width across the scan by height along the track) around its centre.${onlyLine ? ` ${onlyLine}` : ""}`, { size: 16, fill: C.ink2, maxW: kw, lineH: 22 });
  o.push(note.svg);
  y = Math.max(my + M + 46, note.y - 10) + 26;
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: `The ${size} m plot square and each fire detection's satellite pixel drawn to scale at its offset from the plot centre. ${SENTENCE}`, body: o.join("\n"), fixture: a.fixture });
}

// =====================================================================================
// 3. Distribution of the change in burn ratio inside the plot
// =====================================================================================
function renderHistogram(a) {
  if (!a.pair || !a.pair.dnbr || !a.pair.dnbr.histogram) return null;
  const d = a.pair.dnbr, { edges, counts } = d.histogram, k = a.rule.constants;
  const n = counts.length, total = counts.reduce((p, c) => p + c, 0);
  const compared = d.compared_pixels != null ? d.compared_pixels : total;
  const ti = edges.findIndex((e) => Math.abs(e - k.scarDrop) < 1e-9); // the threshold is drawn only where it is a bin edge
  const fell = ti >= 0 ? counts.slice(ti).reduce((p, c) => p + c, 0) : null;
  const meets = d.share_rule >= k.scarShare;

  const title = `${a.plot.name}: ${pct(d.share_rule)} of the plot meets the scar rule; the rule needs ${pct(k.scarShare)}`;
  const head = u.header(title, `Change in burn ratio (NBR) inside the plot between ${dayLong(a.pair.before)} (before) and ${dayLong(a.pair.after)} (after): number of pixels in each range.`);
  const o = [head.svg];
  const PX0 = 96, PX1 = 1130, Y0 = head.y + 76, Y1 = Y0 + 300, bw = (PX1 - PX0) / n;
  const yMax = u.niceCeil(Math.max(...counts, 1));
  const Y = (c) => Y1 - (c / yMax) * (Y1 - Y0);
  const steps = yMax % 4 === 0 ? 4 : yMax % 5 === 0 ? 5 : 2;
  for (let i = 0; i <= steps; i++) {
    const v = (yMax * i) / steps;
    o.push(`<line x1="${PX0}" x2="${PX1}" y1="${r1(Y(v))}" y2="${r1(Y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    o.push(text(PX0 - 10, Y(v) + 6, thousands(v), { size: 16, fill: C.ink2, anchor: "end" }));
  }
  o.push(text(30, (Y0 + Y1) / 2, "Pixels", { size: 16, fill: C.ink2, anchor: "middle", rotate: -90 }));
  counts.forEach((c, i) => {
    const x = PX0 + i * bw + 16, w = bw - 32, y = Y(c), over = ti >= 0 && i >= ti;
    if (c > 0) {
      const rr = Math.min(4, Y1 - y);
      o.push(`<path class="hist-bar" data-count="${c}" data-from="${edges[i]}" data-to="${edges[i + 1]}" d="M${r1(x)} ${Y1} V${r1(y + rr)} q0 ${-rr} ${rr} ${-rr} H${r1(x + w - rr)} q${rr} 0 ${rr} ${rr} V${Y1} z" fill="${over ? C.blue : C.greyBar}"/>`);
    }
    o.push(text(x + w / 2, y - 8, thousands(c), { size: 16, bold: over, anchor: "middle" }));
    const lo = edges[i], hi = edges[i + 1];
    const label = i === 0 && lo <= -2 ? `below ${trim(hi)}` : i === n - 1 && hi >= 2 ? `${trim(lo)} or more` : `${trim(lo)} to ${trim(hi)}`;
    o.push(text(x + w / 2, Y1 + 26, label, { size: 16, anchor: "middle" }));
  });
  o.push(`<line x1="${PX0}" x2="${PX1}" y1="${Y1}" y2="${Y1}" stroke="${C.axis}" stroke-width="1.5"/>`);
  if (ti >= 0) {
    const x = PX0 + ti * bw;
    o.push(`<line class="threshold" data-value="${k.scarDrop}" x1="${r1(x)}" x2="${r1(x)}" y1="${Y0 - 34}" y2="${Y1 + 34}" stroke="${C.ink}" stroke-width="2" stroke-dasharray="7 5"/>`);
    const right = ti < n * 0.7;
    o.push(text(x + (right ? 10 : -10), Y0 - 20, `First test of the rule: fell by ${num(k.scarDrop)} or more${right ? " (blue bars)" : ""}`, { size: 16, bold: true, anchor: right ? "start" : "end" }));
  }
  o.push(text((PX0 + PX1) / 2, Y1 + 58, "Fall in burn ratio from the before image to the after image (before minus after). Below 0 means it rose.", { size: 16, fill: C.ink2, anchor: "middle" }));

  let y = Y1 + 96;
  const say = [];
  if (fell !== null) say.push(`${thousands(fell)} of ${thousands(total)} compared pixels (${pct(total ? fell / total : 0)}) fell by ${num(k.scarDrop)} or more (blue bars).`);
  else say.push(`The rule threshold (${num(k.scarDrop)}) is not a bin edge in this file, so it is not drawn.`);
  say.push(
    d.rule_pixels != null
      ? `Second test: the pixel must also end at or below ${num(k.scarMaxAfter)}. ${thousands(d.rule_pixels)} of ${thousands(compared)} pixels (${pct(d.share_rule)}) meet both tests.`
      : `Second test: the pixel must also end at or below ${num(k.scarMaxAfter)}. ${pct(d.share_rule)} of the plot meets both tests.`
  );
  say.push(`The rule needs at least ${pct(k.scarShare)} of the plot, so this pair ${meets ? "counts" : "does not count"} as a burn scar.`);
  o.push(`<rect x="40" y="${y - 26}" width="${W - 80}" height="${say.length * 28 + 20}" rx="6" fill="${C.panel}"/>`);
  say.forEach((line, i) => o.push(text(60, y + 2 + i * 28, line, { size: 18, bold: i === 1, cls: "hist-words" })));
  y += say.length * 28 + 6;
  o.push(text(40, y + 14, "The ranges are not equally wide; each bar is labelled with its range.", { size: 16, fill: C.ink2 }));
  y += 34;
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: "Number of plot pixels in each range of burn-ratio change between the before and after images, with the rule's threshold marked.", body: o.join("\n"), fixture: a.fixture });
}

// =====================================================================================
// 4. Before and after pictures
// =====================================================================================
const KIND = { truecolor: "True colour", falsecolor: "False colour (infrared)", nbr: "Burn ratio", dnbr: "Change in burn ratio" };
const BAND = { swir22: "short-wave infrared (swir22)", nir08: "near infrared (nir08)", red: "red light", green: "green light", blue: "blue light" };

function rampBar(id, legend, x, y, w, marks) {
  const span = legend.max - legend.min, at = (v) => x + ((v - legend.min) / span) * w;
  const stops = legend.stops.map(([v, c]) => `<stop offset="${r1(((v - legend.min) / span) * 100)}%" stop-color="${c}"/>`).join("");
  const o = [`<defs><linearGradient id="${id}" x1="0" x2="1" y1="0" y2="0">${stops}</linearGradient></defs>`, `<rect class="ramp" x="${x}" y="${y}" width="${w}" height="20" fill="url(#${id})" stroke="${C.axis}" stroke-width="1"/>`];
  for (const m of marks) {
    const mx = at(m.v);
    o.push(`<line x1="${r1(mx)}" x2="${r1(mx)}" y1="${m.strong ? y - 7 : y + 20}" y2="${y + 27}" stroke="${C.ink}" stroke-width="${m.strong ? 2.5 : 1.5}"/>`);
    o.push(text(mx, y + 46, m.label, { size: 16, bold: !!m.strong, anchor: m.anchor || "middle" }));
  }
  return o.join("\n");
}

/**
 * loadChip(file) returns the picture's bytes, or null when the file is not there.
 * Without `other`, the pair is the rule's and the pictures are those of `images`.
 * With other = {before, after, images, title, subtitle} the same panel is drawn for another listed pair.
 */
function renderEvidence(a, loadChip, other = null) {
  const imgs = other ? other.images || [] : a.images || [];
  let before = other ? other.before : a.pair && a.pair.before, after = other ? other.after : a.pair && a.pair.after;
  if (!before && !other) {
    const dn = imgs.find((i) => i.kind === "dnbr");
    if (dn) (before = dn.date), (after = dn.date_b);
  }
  if (!before || !after) return null;
  const missing = [];
  const chip = (kind, date, dateB = null) => {
    const what = `${KIND[kind]}, ${dateB ? `${dayLong(date)} to ${dayLong(dateB)}` : dayLong(date)}`;
    const im = imgs.find((i) => i.kind === kind && i.date === date && (i.date_b || null) === dateB);
    if (!im) return missing.push(`${what}: not listed in the analysis file`), null;
    const buf = loadChip(im.file);
    if (!buf) return missing.push(`${what}: file ${im.file} not found`), null;
    if (im.sha256 && u.sha256(buf) !== im.sha256) return missing.push(`${what}: file ${im.file} does not match the hash in the analysis file`), null;
    return { im, uri: u.dataUri(buf) };
  };
  const rows = ["truecolor", "falsecolor", "nbr"].map((kind) => ({ kind, cells: [chip(kind, before), chip(kind, after)] }));
  const change = chip("dnbr", before, after);
  const all = [...rows.flatMap((r) => r.cells), change].filter(Boolean);
  if (!all.length) return imgs.length ? { svg: null, skip: `None of the listed pictures could be used. ${missing.join(". ")}.`, missing, embedded: 0 } : null;
  const legendOf = (kind) => (all.find((c) => c.im.kind === kind && c.im.legend) || { im: {} }).im.legend;

  const title = other ? other.title : `${a.plot.name}: before and after pictures of the image pair the rule used`;
  const head = u.header(title, other ? other.subtitle : `Before: ${dayLong(before)}. After: ${dayLong(after)}. Sentinel-2 pictures; the burn ratio (NBR) and its change are computed from the infrared bands.`);
  const o = [head.svg];
  const S = 220, xs = [40, 40 + S + 16], top = head.y + 30, pitch = 22 + S + 26 + 14;
  let embedded = 0;
  rows.forEach((row, i) => {
    const y = top + i * pitch;
    if (!row.cells.some(Boolean)) return;
    o.push(text(40, y, KIND[row.kind], { size: 17, bold: true }));
    row.cells.forEach((c, j) => {
      if (!c) return;
      embedded++;
      o.push(`<image class="chip" data-kind="${row.kind}" data-date="${c.im.date}" x="${xs[j]}" y="${y + 10}" width="${S}" height="${S}" preserveAspectRatio="none" href="${c.uri}"/>`);
      o.push(`<rect x="${xs[j]}" y="${y + 10}" width="${S}" height="${S}" fill="none" stroke="${C.axis}" stroke-width="1"/>`);
      o.push(text(xs[j], y + 10 + S + 20, `${j ? "After" : "Before"}, ${dayLong(c.im.date)}`, { size: 16 }));
    });
  });
  const leftBottom = top + 3 * pitch - 14;

  // right: the change picture and the colour scales
  const rx = 40 + 2 * S + 16 + 40, rw = W - 40 - rx;
  let y = top;
  if (change) {
    embedded++;
    o.push(text(rx, y, `${KIND.dnbr}: before minus after`, { size: 17, bold: true }));
    o.push(`<image class="chip" data-kind="dnbr" data-date="${change.im.date}" x="${rx}" y="${y + 10}" width="${S}" height="${S}" preserveAspectRatio="none" href="${change.uri}"/>`);
    o.push(`<rect x="${rx}" y="${y + 10}" width="${S}" height="${S}" fill="none" stroke="${C.axis}" stroke-width="1"/>`);
    o.push(text(rx, y + 10 + S + 20, `${dayLong(change.im.date)} to ${dayLong(change.im.date_b)}`, { size: 16 }));
    const lg = change.im.legend;
    if (lg && lg.stops) {
      const lx = rx + S + 28, lw = W - 40 - lx - 8;
      const marks = [
        { v: lg.min, label: `${trim(lg.min)} rose`, anchor: "start" },
        { v: 0, label: "0" },
        { v: lg.max, label: `fell ${trim(lg.max)}`, anchor: "end" },
      ];
      o.push(text(lx, y + 28, "Change scale", { size: 16, bold: true }));
      o.push(rampBar("ramp-change", lg, lx, y + 44, lw, marks));
      let ty = y + 124;
      if (lg.threshold != null) {
        const tx = lx + ((lg.threshold - lg.min) / (lg.max - lg.min)) * lw;
        o.push(`<line x1="${r1(tx)}" x2="${r1(tx)}" y1="${y + 36}" y2="${y + 72}" stroke="${C.ink}" stroke-width="2.5" stroke-dasharray="4 3"/>`);
        o.push(text(lx, ty, `Dashed mark: rule threshold, fell by ${num(lg.threshold)}`, { size: 16, bold: true }));
        ty += 26;
      }
      if (lg.threshold_note) {
        const b = block(lx, ty, lg.threshold_note, { size: 16, fill: C.ink2, maxW: lw + 8, lineH: 22 });
        o.push(b.svg);
      }
    }
    y += 10 + S + 20 + 44;
  }
  o.push(text(rx, y, "How to read the colours", { size: 17, bold: true }));
  y += 30;
  const say = (s, opt = {}) => {
    const b = block(rx, y, s, { size: 16, maxW: rw, lineH: 22, ...opt });
    o.push(b.svg);
    y = b.y + 10;
  };
  if (rows[0].cells.some(Boolean)) say("True colour: what the eye would see. No colour scale.");
  const fc = legendOf("falsecolor");
  if (fc && fc.channels) {
    const ch = ["red", "green", "blue"].filter((c) => fc.channels[c]).map((c) => `${c} shows ${BAND[fc.channels[c].band] || fc.channels[c].band}, ${trim(fc.channels[c].min)} to ${trim(fc.channels[c].max)}`);
    say(`False colour (infrared): ${ch.join("; ")}${fc.unit ? ` (${fc.unit})` : ""}.${fc.note ? ` ${fc.note}` : ""}`);
  }
  const nb = legendOf("nbr");
  if (nb && nb.stops) {
    o.push(text(rx, y + 4, "Burn ratio scale, the same for before and after", { size: 16, bold: true }));
    o.push(rampBar("ramp-nbr", nb, rx, y + 18, Math.min(rw, 420), [
      { v: nb.min, label: trim(nb.min), anchor: "start" },
      { v: 0, label: "0" },
      { v: nb.max, label: trim(nb.max), anchor: "end" },
    ]));
    y += 18 + 46 + 30;
  }
  const nd = (nb && nb.no_data) || (change && change.im.legend && change.im.legend.no_data);
  if (nd) {
    o.push(`<defs><pattern id="no-data" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="${nd.color}"/><rect width="4" height="8" fill="#ffffff" fill-opacity="0.45"/></pattern></defs>`);
    o.push(`<rect x="${rx}" y="${y - 15}" width="34" height="20" fill="url(#no-data)" stroke="${C.axis}" stroke-width="1"/>`);
    o.push(text(rx + 44, y, `${nd.pattern ? nd.pattern[0].toUpperCase() + nd.pattern.slice(1) + " grey" : "Grey"}: ${nd.meaning}`, { size: 16 }));
    y += 32;
  }
  const first = all[0].im;
  const isPublic = !!(a.plot.location && a.plot.location.public === true);
  if (first.extent_m) say(`Each picture is ${thousands(first.extent_m)} m across${first.plot_outline ? `; the outlined square is the ${a.plot.size_m} m plot` : ""}.${isPublic ? " North is up." : ""}`, { fill: C.ink2 });
  if (missing.length) {
    o.push(text(rx, y + 4, "Not shown", { size: 16, bold: true, cls: "missing-head" }));
    y += 28;
    for (const m of missing) say(m, { cls: "missing" });
  }
  y = Math.max(y, leftBottom) + 26;
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return {
    svg: u.doc({ height: y + foot.height + 10, title, desc: "Before and after satellite pictures of the plot in true colour, false colour and burn ratio, with the change picture and the colour scales.", body: o.join("\n"), fixture: a.fixture }),
    missing,
    embedded,
  };
}

// =====================================================================================
// 5. The rule, test by test
// =====================================================================================
const TESTS = {
  enough_images: { label: "Clear images of the plot in the season", fmt: (v) => thousands(v), need: (t) => `at least ${thousands(t)}` },
  scar_share: { label: "Largest share of the plot with a burn scar, in one image pair", fmt: pct, need: (t) => `at least ${pct(t)}` },
  fire_point_match: { label: "Fire detections that match that scar in time", fmt: (v) => thousands(v), need: (t) => `at least ${thousands(t)}` },
  fire_points_in_radius: { label: "Fire detections counted near the plot", fmt: (v) => thousands(v), need: (t) => `at least ${thousands(t)}` },
};

function renderRuleTrace(a) {
  const title = `${a.plot.name}: ${resultWords(a)}`;
  const head = u.header(title, "The rule's tests, each with the value found and the value needed. The same thresholds apply to every plot.");
  const o = [head.svg];
  let y = head.y + 44;
  const cols = [40, 700, 880, 1040];
  ["Test", "Found", "Needed", "Test met?"].forEach((h, i) => o.push(text(cols[i], y, h, { size: 16, bold: true, fill: C.ink2 })));
  o.push(`<line x1="40" x2="${W - 40}" y1="${y + 10}" y2="${y + 10}" stroke="${C.axis}" stroke-width="1.5"/>`);
  y += 44;
  for (const t of a.rule.trace || []) {
    const def = TESTS[t.test] || { label: String(t.test).replace(/_/g, " "), fmt: (v) => String(v), need: (th) => String(th) };
    o.push(`<g class="trace-row" data-test="${esc(t.test)}" data-pass="${!!t.pass}">`);
    o.push(text(cols[0], y, def.label, { size: 19 }));
    o.push(text(cols[1], y, def.fmt(t.value), { size: 19, bold: true }));
    o.push(text(cols[2], y, def.need(t.threshold), { size: 19 }));
    o.push((t.pass ? u.tick : u.cross)(cols[3], y - 6));
    o.push(text(cols[3] + 24, y, t.pass ? "yes (pass)" : "no (fail)", { size: 19, bold: !!t.pass }));
    o.push("</g>");
    o.push(`<line x1="40" x2="${W - 40}" y1="${y + 16}" y2="${y + 16}" stroke="${C.grid}" stroke-width="1"/>`);
    y += 46;
  }
  y += 6;
  const r = a.rule.result;
  const why = r === "unclear" ? REASON[a.rule.unclear_reason] || a.rule.unclear_reason || "" : r === "burned" ? "a burn scar with a fire detection that matches it in time" : r === "clean" ? "enough clear images, no burn scar large enough, no fire detection counted" : "";
  o.push(`<rect x="40" y="${y}" width="${W - 80}" height="104" rx="6" fill="${C.panel}" stroke="${C.ink}" stroke-width="2"/>`);
  o.push(text(64, y + 42, `Result: ${r}`, { size: 28, bold: true, cls: "result" }));
  if (why) o.push(text(64 + u.textWidth(`Result: ${r}`, 28, true) + 22, y + 42, why, { size: 20 }));
  o.push(text(64, y + 80, "Burned: a scar and a matching fire detection. Clean: enough images, no scar, no fire detection counted. Anything else: unclear.", { size: 16, fill: C.ink2 }));
  y += 104 + 44;

  const warns = (a.quality && a.quality.warnings) || [];
  o.push(text(40, y, warns.length ? `Data-quality warnings (${warns.length})` : "Data-quality warnings: none in the analysis file", { size: 20, bold: true }));
  y += 34;
  for (const w of warns) {
    o.push(`<rect x="42" y="${y - 12}" width="10" height="10" fill="${C.ink}"/>`);
    const b = block(66, y, w.text, { size: 17, maxW: W - 66 - 44, lineH: 24, cls: "warning" });
    o.push(b.svg);
    y = b.y + 12;
  }
  y += 10;
  const foot = u.footer(y, plotFooter(a));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: "The rule's tests with the value found, the value needed and whether each was met, the result in words, and every data-quality warning in full.", body: o.join("\n"), fixture: a.fixture });
}

// =====================================================================================
// 6. Region map   7. Fire detections per week
// =====================================================================================
const regionFooter = (g) => `Sources: ${(g.sources || []).map((x) => x.name).join("; ") || g.fire_points.source}. Period ${g.fire_points.period.start} to ${g.fire_points.period.end}.${g.fixture ? " Development fixture: not a satellite measurement." : ""}`;

/** embed = {uri, width, height}: the basemap, already downscaled. Detections keep their own x, y, only scaled. */
function renderRegionMap(g, embed) {
  const b = g.basemap, fp = g.fire_points, per = fp.period;
  const title = `${g.area_label}: ${thousands(fp.count)} fire detections`;
  const head = u.header(title, `${dayRange(per.start, per.end)}, ${fp.source}, drawn on one Sentinel-2 picture of ${dayLong(b.scene_date)}.`);
  const o = [head.svg];
  const mw = 580, mh = (mw * b.height) / b.width, mx = 40, my = head.y + 22, sc = mw / b.width;
  o.push(`<image class="basemap" x="${mx}" y="${my}" width="${mw}" height="${r1(mh)}" preserveAspectRatio="none" href="${embed.uri}"/>`);
  o.push(`<clipPath id="map-clip"><rect x="${mx}" y="${my}" width="${mw}" height="${r1(mh)}"/></clipPath>`);
  const dots = [];
  for (const p of fp.points) {
    // each detection at the reported size of its pixel; where the file gives no size, the 375 m of its own note
    const wm = p.scan_km ? p.scan_km * 1000 : 375, hm = p.track_km ? p.track_km * 1000 : 375;
    const w = (wm / b.metres_per_pixel) * sc, h = (hm / b.metres_per_pixel) * sc;
    dots.push(`<rect class="fire-px" x="${r1(mx + p.x * sc - w / 2)}" y="${r1(my + p.y * sc - h / 2)}" width="${r1(w)}" height="${r1(h)}"/>`);
  }
  o.push(`<g clip-path="url(#map-clip)" fill="${C.mapDot}" stroke="${C.ink}" stroke-width="1">${dots.join("")}</g>`);
  o.push(`<rect x="${mx}" y="${my}" width="${mw}" height="${r1(mh)}" fill="none" stroke="${C.ink2}" stroke-width="1"/>`);
  o.push(u.scaleBar(mx + 2, my + mh + 34, sc / b.metres_per_pixel, 190).svg);
  o.push(u.northArrow(mx + mw - 12, my + mh + 10));

  const kx = mx + mw + 40, kw = W - 40 - kx;
  let y = my + 44;
  o.push(text(kx, y, thousands(fp.count), { size: 52, bold: true, cls: "count" }));
  o.push(text(kx + u.textWidth(thousands(fp.count), 52, true) + 14, y, "fire detections", { size: 24, bold: true }));
  y += 34;
  const say = (s, opt = {}) => {
    const bl = block(kx, y, s, { size: 17, maxW: kw, lineH: 24, ...opt });
    o.push(bl.svg);
    y = bl.y + 14;
  };
  say(`${dayRange(per.start, per.end)}.`);
  o.push(`<rect x="${kx}" y="${y - 14}" width="16" height="16" fill="${C.mapDot}" stroke="${C.ink}" stroke-width="1.5"/>`);
  const lb = block(kx + 28, y, "One detection, drawn at the reported size of its satellite pixel.", { size: 17, maxW: kw - 28, lineH: 24 });
  o.push(lb.svg);
  y = lb.y + 14;
  if (fp.pixel_note) say(fp.pixel_note, { bold: true });
  say(`Background picture: one Sentinel-2 scene of ${dayLong(b.scene_date)}.${b.note ? ` ${b.note}` : ""}`, { bold: true });
  if (b.covers_requested_box === false) {
    let s = `The picture shows ${b.requested_box_share_shown_pct}% of the requested area.`;
    if (fp.count_in_requested_bbox_outside_picture != null) s += ` ${thousands(fp.count_in_requested_bbox_outside_picture)} more detection${fp.count_in_requested_bbox_outside_picture === 1 ? " falls" : "s fall"} in the part that is not shown.`;
    say(s, { cls: "coverage" });
    if (b.extent_note) say(b.extent_note, { size: 16, fill: C.ink2, lineH: 22 });
  }
  if (fp.selection) say(fp.selection, { size: 16, fill: C.ink2, lineH: 22 });
  y = Math.max(y, my + mh + 46) + 28;
  const foot = u.footer(y, regionFooter(g));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: `Every fire detection of the period drawn on one satellite picture of the area. ${fp.pixel_note || ""} ${b.note || ""}`, body: o.join("\n"), fixture: g.fixture });
}

function renderFiresPerWeek(g) {
  const fp = g.fire_points, per = fp.period, weeks = [...fp.per_week].sort((p, q) => (p.week_start < q.week_start ? -1 : 1));
  const sum = weeks.reduce((p, w) => p + w.count, 0);
  const title = `${g.area_label}: fire detections per week, ${thousands(sum)} in total`;
  const head = u.header(title, `${fp.source}, ${dayRange(per.start, per.end)}. Each bar is one week, Monday to Sunday, labelled with its count.`);
  const o = [head.svg];
  const PX0 = 86, PX1 = 1140, Y0 = head.y + 56, Y1 = Y0 + 330;
  const d0 = dayNum(weeks[0].week_start), d1 = dayNum(weeks[weeks.length - 1].week_start) + 7;
  const X = (n) => PX0 + ((n - d0) / (d1 - d0)) * (PX1 - PX0);
  const yMax = u.niceCeil(Math.max(...weeks.map((w) => w.count), 1));
  const Y = (c) => Y1 - (c / yMax) * (Y1 - Y0);
  const steps = yMax % 4 === 0 ? 4 : yMax % 5 === 0 ? 5 : 2;
  for (let i = 0; i <= steps; i++) {
    const v = (yMax * i) / steps;
    o.push(`<line x1="${PX0}" x2="${PX1}" y1="${r1(Y(v))}" y2="${r1(Y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    o.push(text(PX0 - 10, Y(v) + 6, thousands(v), { size: 16, fill: C.ink2, anchor: "end" }));
  }
  o.push(text(30, (Y0 + Y1) / 2, "Detections in the week", { size: 16, fill: C.ink2, anchor: "middle", rotate: -90 }));
  const peak = Math.max(...weeks.map((w) => w.count));
  let part = 0;
  for (const w of weeks) {
    const n = dayNum(w.week_start), x = X(n) + 2, bw = X(n + 7) - X(n) - 4, y = Y(w.count);
    const isPart = w.week_start < per.start || u.isoDay(n + 6) > per.end;
    if (isPart) part++;
    if (w.count > 0) {
      const rr = Math.min(4, Y1 - y);
      o.push(`<path class="week-bar" data-week="${w.week_start}" data-count="${w.count}" d="M${r1(x)} ${Y1} V${r1(y + rr)} q0 ${-rr} ${rr} ${-rr} H${r1(x + bw - rr)} q${rr} 0 ${rr} ${rr} V${Y1} z" fill="${C.orange}"/>`);
    }
    o.push(text(x + bw / 2, y - 8, `${w.count}${isPart ? "*" : ""}`, { size: 16, bold: w.count === peak, anchor: "middle", cls: "week-count" }));
  }
  o.push(`<line x1="${PX0}" x2="${PX1}" y1="${Y1}" y2="${Y1}" stroke="${C.axis}" stroke-width="1.5"/>`);
  const months = u.monthStarts(u.isoDay(d0), u.isoDay(d1));
  months.forEach((m, i) => {
    const x0 = X(dayNum(m)), x1 = i + 1 < months.length ? X(dayNum(months[i + 1])) : PX1;
    o.push(`<line x1="${r1(x0)}" x2="${r1(x0)}" y1="${Y1}" y2="${Y1 + 12}" stroke="${C.axis}" stroke-width="1.5"/>`);
    if (x1 - x0 > 60) o.push(text((x0 + x1) / 2, Y1 + 34, `${u.dayShort(m).split(" ")[1]}${i === 0 || m.slice(5, 7) === "01" ? ` ${m.slice(0, 4)}` : ""}`, { size: 16, fill: C.ink2, anchor: "middle" }));
  });
  let y = Y1 + 70;
  const notes = [];
  if (part) notes.push(`* Part week: the period starts or ends inside it, so it holds fewer than seven days of the period.`);
  if (fp.week_definition) notes.push(fp.week_definition);
  if (sum !== fp.count) notes.push(`The weekly counts add up to ${thousands(sum)}; the file's total is ${thousands(fp.count)}.`);
  notes.push("Counts are detections of satellite pixels, not fields and not separate fires.");
  for (const s of notes) {
    const b = block(40, y, s, { size: 16, fill: C.ink2, lineH: 22 });
    o.push(b.svg);
    y = b.y + 6;
  }
  y += 12;
  const foot = u.footer(y, regionFooter(g));
  o.push(foot.svg);
  return u.doc({ height: y + foot.height + 10, title, desc: "Number of fire detections in the area in each week of the period.", body: o.join("\n"), fixture: g.fixture });
}

// =====================================================================================
// Building and writing
// =====================================================================================
const readStable = (file) => {
  // the analysis may be rewritten while this runs: read, parse, and try again a few times if it is half written
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const buf = fs.readFileSync(file);
      return { buf, json: JSON.parse(buf.toString("utf8")) };
    } catch (e) {
      last = e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  throw last;
};

/**
 * All figures of one analysis, in memory. loadChip(file) -> Buffer or null.
 * Returns one entry per figure: drawn {file, svg, title, what_it_shows, ...}, skipped {file: null, name, skipped, reason},
 * or failed {file: null, name, failed, reason}. A figure that cannot be drawn is recorded and the others are still drawn.
 */
function plotFigures(a, loadChip) {
  const figs = [];
  const name = (a && a.plot && a.plot.name) || "Plot";
  // draw() returns {svg, what, ...extra}, or {skip: reason}
  const build = (file, title, draw, extra = {}) => {
    try {
      const r = draw();
      if (r.skip) figs.push({ file: null, name: file, svg: null, title, what_it_shows: null, ...extra, skipped: true, reason: r.skip });
      else {
        const { svg, what, ...more } = r;
        figs.push({ file, svg, title, what_it_shows: what, ...extra, ...more });
      }
    } catch (e) {
      figs.push({ file: null, name: file, svg: null, title, what_it_shows: null, ...extra, failed: true, reason: `Could not be drawn: ${(e && e.message) || e}` });
    }
  };
  build("timeseries.svg", `${name}: burn ratio over the season`, () => ({ svg: renderTimeseries(a), what: "Burn ratio of every clear image (median with the p10 to p90 range), images left out for cloud as ticks, fire-detection dates, the before/after pair the rule used, and the rule's 'ends at or below' line. No line crosses a gap longer than 15 days." }));
  build("fire-footprint.svg", `${name}: fire-detection pixels and the plot, to scale`, () => {
    const svg = renderFootprint(a);
    if (!(a.fire_points || []).length) return { svg, what: "States that the analysis lists no fire detection for this plot; no diagram is drawn." };
    if (!positionsShown(a)) return { svg, what: `The plot square and the satellite pixel of each fire detection the rule counted, side by side at one scale, for size only. ${WITHHELD} A fire detection marks a satellite pixel this size, not a field.`, positions_withheld: true };
    return { svg, what: "The plot square with each fire detection's satellite pixel at its real size and offset. A fire detection marks a satellite pixel this size, not a field." };
  });
  build("change-histogram.svg", `${name}: change in burn ratio inside the plot`, () => {
    const svg = renderHistogram(a);
    return svg ? { svg, what: "Number of plot pixels in each range of burn-ratio change between the before and after images, with the rule's threshold and the share that meets the rule." } : { skip: "The analysis has no before/after pair, so there is no change to show." };
  });
  build("evidence-panel.svg", `${name}: before and after pictures`, () => {
    const ev = renderEvidence(a, loadChip);
    return ev && ev.svg ? { svg: ev.svg, what: "Before and after pictures in true colour, false colour (infrared) and burn ratio, plus the change picture, with their colour scales. The pictures are embedded unchanged.", pictures_embedded: ev.embedded, not_shown: ev.missing } : { skip: (ev && ev.skip) || "The analysis lists no before/after pictures." };
  });
  // extra: the pair the analysis lists around a fire-detection date, where that is not the rule's own pair
  ((a && a.fire_point_pairs) || []).forEach((fp, i) => {
    if (!fp || fp.same_as_rule_pair || !fp.before || !fp.after) return;
    const dates = (fp.fire_dates || []).map(dayLong).join(", ");
    const title = `${name}: pictures around the fire detection of ${dates}`;
    build(`evidence-panel-fire-${i + 1}.svg`, title, () => {
      const share = fp.share_rule != null ? ` Share of the plot that meets the scar rule in this pair: ${pct(fp.share_rule)}${fp.rule_pixels != null && fp.compared_pixels != null ? ` (${thousands(fp.rule_pixels)} of ${thousands(fp.compared_pixels)} pixels)` : ""}.` : "";
      const panel = renderEvidence(a, loadChip, {
        before: fp.before, after: fp.after, images: fp.images, title,
        subtitle: `The image pair the analysis lists for that fire detection. Before: ${dayLong(fp.before)}. After: ${dayLong(fp.after)}.${share} This is not the pair the rule used. Burn ratio (NBR) and its change are computed from the infrared bands.`,
      });
      return panel && panel.svg ? { svg: panel.svg, what: "Extra figure. The same panel as evidence-panel.svg for the image pair the analysis lists around a fire-detection date, when that is not the pair the rule used.", pictures_embedded: panel.embedded, not_shown: panel.missing } : { skip: (panel && panel.skip) || "The analysis lists no pictures for this pair." };
    }, { extra: true });
  });
  build("rule-trace.svg", `${name}: the rule, test by test`, () => ({ svg: renderRuleTrace(a), what: "Each test of the rule with the value found, the value needed and whether it was met, the result in words, and every data-quality warning in full." }));
  return figs;
}

function indexFor(figs, { sourceFile, sourceSha, fixture, now }) {
  return {
    schema: "fahsai.figures-index/1",
    generated_at: now,
    fixture: !!fixture,
    source_file: sourceFile,
    source_analysis_sha256: sourceSha,
    note: "Each figure is a self-contained SVG for a plain <img> tag. Design width 1200 px.",
    figures: figs.map(({ svg, ...f }) => ({ ...f, source_analysis_sha256: sourceSha, generated_at: now, fixture: !!fixture, bytes: svg ? Buffer.byteLength(svg) : 0 })),
  };
}

function writeFolder(dir, figs, index, root = u.OUT) {
  const figDir = path.join(dir, "figures");
  for (const f of figs) {
    if (f.svg) u.writeFigureFile(path.join(figDir, f.file), f.svg, root);
    else if (f.name) fs.rmSync(u.assertFigurePath(path.join(figDir, f.name), root), { force: true }); // a figure skipped or failed now must not linger from an earlier run
  }
  // an extra panel of an earlier run whose pair is no longer listed must not linger
  const keep = new Set(figs.filter((f) => f.svg).map((f) => f.file));
  for (const f of fs.existsSync(figDir) ? fs.readdirSync(figDir) : []) if (/^evidence-panel-fire-\d+\.svg$/.test(f) && !keep.has(f)) fs.rmSync(u.assertFigurePath(path.join(figDir, f), root), { force: true });
  u.writeFigureFile(path.join(figDir, "index.json"), JSON.stringify(index, null, 2) + "\n", root);
  return figDir;
}

function buildPlot(id, opts = {}) {
  const root = opts.outRoot || u.OUT;
  const dir = path.join(root, id);
  const file = path.join(dir, "analysis.json");
  for (let attempt = 0; ; attempt++) {
    const { buf, json: a } = readStable(file);
    const loadChip = (f) => {
      const p = path.join(dir, path.basename(f));
      return fs.existsSync(p) ? fs.readFileSync(p) : null;
    };
    const figs = plotFigures(a, loadChip);
    // if the analysis changed while the figures were drawn, draw them again from the new file
    if (attempt < 2 && !fs.readFileSync(file).equals(buf)) continue;
    const index = indexFor(figs, { sourceFile: "analysis.json", sourceSha: u.sha256(buf), fixture: a.fixture, now: opts.now || new Date().toISOString().replace(/\.\d+Z$/, "Z") });
    if (opts.write !== false) writeFolder(dir, figs, index, root);
    return { id, dir, figs, index, failed: figs.filter((f) => f.failed).length };
  }
}

function buildRegion(opts = {}) {
  const root = opts.outRoot || u.OUT;
  const dir = path.join(root, "region");
  const { buf, json: g } = readStable(path.join(dir, "region.json"));
  const figDir = path.join(dir, "figures");
  const src = fs.readFileSync(path.join(dir, path.basename(g.basemap.file)));
  const hashOk = !g.basemap.sha256 || u.sha256(src) === g.basemap.sha256;
  if (!hashOk) throw new Error("basemap.png does not match the hash in region.json (is it being rewritten?)");
  const small = PNG.sync.write(u.downscale(PNG.sync.read(src), opts.basemapWidth || 900), { colorType: 2 });
  const jpeg = opts.write === false || opts.noJpeg ? null : u.jpegViaSips(small, figDir, 82, root);
  const embed = { uri: jpeg ? u.dataUri(jpeg, "image/jpeg") : u.dataUri(small), encoding: jpeg ? "jpeg (quality 82, via sips)" : "png" };
  // each figure on its own: one that cannot be drawn is recorded and the other is still drawn
  const figs = [];
  const build = (file, title, draw) => {
    try {
      figs.push({ file, title, ...draw() });
    } catch (e) {
      figs.push({ file: null, name: file, svg: null, title, what_it_shows: null, failed: true, reason: `Could not be drawn: ${(e && e.message) || e}` });
    }
  };
  build("region-map.svg", `${g.area_label}: fire detections on one satellite picture`, () => ({ svg: renderRegionMap(g, embed), what_it_shows: `Every fire detection of the period at its position on one Sentinel-2 picture of ${g.basemap.scene_date}. Each detection marks a satellite pixel of roughly 375 m or more; the picture is one date and shows no fires.`, basemap_embedded_as: `${opts.basemapWidth || 900} px wide, ${embed.encoding}, area-averaged from ${g.basemap.file}` }));
  build("fires-per-week.svg", `${g.area_label}: fire detections per week`, () => ({ svg: renderFiresPerWeek(g), what_it_shows: "Fire detections in the area in each week of the period, as bars, with the total." }));
  const index = indexFor(figs, { sourceFile: "region.json", sourceSha: u.sha256(buf), fixture: g.fixture, now: opts.now || new Date().toISOString().replace(/\.\d+Z$/, "Z") });
  if (opts.write !== false) writeFolder(dir, figs, index, root);
  return { id: "region", dir, figs, index, failed: figs.filter((f) => f.failed).length };
}

function listPlots(outRoot = u.OUT) {
  return fs.existsSync(outRoot) ? fs.readdirSync(outRoot).filter((d) => fs.existsSync(path.join(outRoot, d, "analysis.json"))).sort() : [];
}

/** Builds every target, whatever fails on the way, and sets a non-zero exit code at the end if anything failed. */
function main(argv, outRoot = u.OUT) {
  const all = !argv.length;
  const targets = all ? [...listPlots(outRoot), ...(fs.existsSync(path.join(outRoot, "region", "region.json")) ? ["region"] : [])] : argv;
  let failed = 0;
  for (const id of targets) {
    try {
      if (!/^[\w.-]+$/.test(id)) throw new Error("not a folder name");
      const r = id === "region" ? buildRegion({ outRoot }) : buildPlot(id, { outRoot });
      for (const f of r.index.figures) {
        if (f.failed) console.error(`${id}: FAILED ${f.name}: ${f.reason}`);
        else console.log(f.skipped ? `${id}: skipped ${f.name} (${f.reason})` : `${id}: figures/${f.file} ${(f.bytes / 1024).toFixed(0)} KB`);
      }
      failed += r.failed;
    } catch (e) {
      failed++;
      console.error(`${id}: FAILED, no figures written for it: ${e.message}`);
    }
  }
  if (!targets.length) console.error("Nothing to do: no out/<plot>/analysis.json and no out/region/region.json.");
  if (failed) console.error(`${failed} failure${failed > 1 ? "s" : ""}. Everything else was built.`);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { MAX_LINE_GAP_DAYS, WITHHELD, positionsShown, main, renderTimeseries, renderFootprint, renderFootprintSizes, renderHistogram, renderEvidence, renderRuleTrace, renderRegionMap, renderFiresPerWeek, plotFigures, indexFor, buildPlot, buildRegion, listPlots, resultWords };
