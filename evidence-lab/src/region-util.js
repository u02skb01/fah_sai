// Helpers for the regional overview (region.js). Pure functions except writeAtomic.
"use strict";
const fs = require("fs");
const path = require("path");
const proj4 = require("proj4");
const { toUtm } = require("../../verifier/lib.js");

const UTM47 = "+proj=utm +zone=47 +datum=WGS84 +units=m +no_defs";
const fromUtm = (e, n) => proj4(UTM47, "EPSG:4326", [e, n]);
const OUT_DIR = path.resolve(__dirname, "..", "out", "region");

// ---------- image grid ----------
// grid = { minX, maxY, mpp, width, height }: a north-up UTM 47 grid with square pixels.
// Pixel coordinates are continuous, origin at the top-left corner of the top-left pixel.

function utmToPixel(e, n, grid) {
  return { x: (e - grid.minX) / grid.mpp, y: (grid.maxY - n) / grid.mpp };
}
function lonLatToPixel(lon, lat, grid) {
  const [e, n] = toUtm(lon, lat);
  return utmToPixel(e, n, grid);
}
function pixelToLonLat(x, y, grid) {
  return fromUtm(grid.minX + x * grid.mpp, grid.maxY - y * grid.mpp);
}
function insideImage(p, grid) {
  return p.x >= 0 && p.x < grid.width && p.y >= 0 && p.y < grid.height;
}
/** UTM bounding rectangle [minX, minY, maxX, maxY] of a lon/lat box (edges sampled, not only corners). */
function utmBoundsOfBox([w, s, e, n], steps = 20) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i <= steps; i++) {
    const lon = w + ((e - w) * i) / steps, lat = s + ((n - s) * i) / steps;
    for (const [lo, la] of [[lon, s], [lon, n], [w, lat], [e, lat]]) {
      const [x, y] = toUtm(lo, la);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  return [minX, minY, maxX, maxY];
}
/** Great-circle distance in metres (sphere of radius 6,371,008.8 m). */
function distanceM([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180, R = 6371008.8;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------- FIRMS ----------

/** Parse a FIRMS VIIRS CSV, keeping the columns the region product needs. */
function parseFirmsCsv(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = head.split(",");
  const ix = {};
  for (const name of ["latitude", "longitude", "scan", "track", "acq_date", "acq_time", "confidence", "frp", "daynight", "type"]) {
    ix[name] = cols.indexOf(name);
    if (ix[name] < 0) throw new Error(`FIRMS file has no column "${name}"`);
  }
  return rows.map((r) => {
    const v = r.split(",");
    return {
      lon: +v[ix.longitude], lat: +v[ix.latitude], date: v[ix.acq_date], time_utc: v[ix.acq_time],
      frp_mw: +v[ix.frp], confidence: v[ix.confidence], scan_km: +v[ix.scan], track_km: +v[ix.track],
      daynight: v[ix.daynight], type: +v[ix.type],
    };
  });
}

/** Monday (UTC) of the ISO week holding a YYYY-MM-DD date. */
function weekStart(date) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
/** Counts per ISO week from the week holding `start` to the week holding `end`, empty weeks included. */
function perWeek(points, start, end) {
  const counts = new Map();
  for (const d = new Date(weekStart(start) + "T00:00:00Z"); d.toISOString().slice(0, 10) <= weekStart(end); d.setUTCDate(d.getUTCDate() + 7)) {
    counts.set(d.toISOString().slice(0, 10), 0);
  }
  for (const p of points) {
    const k = weekStart(p.date);
    if (!counts.has(k)) throw new Error(`point dated ${p.date} is outside ${start}..${end}`);
    counts.set(k, counts.get(k) + 1);
  }
  return [...counts].map(([week_start, count]) => ({ week_start, count }));
}
/** Counts per calendar month from `start` to `end`, empty months included. */
function perMonth(points, start, end) {
  const counts = new Map();
  let [y, m] = start.slice(0, 7).split("-").map(Number);
  for (;;) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k > end.slice(0, 7)) break;
    counts.set(k, 0);
    if (++m > 12) { m = 1; y++; }
  }
  for (const p of points) {
    const k = p.date.slice(0, 7);
    if (!counts.has(k)) throw new Error(`point dated ${p.date} is outside ${start}..${end}`);
    counts.set(k, counts.get(k) + 1);
  }
  return [...counts].map(([month, count]) => ({ month, count }));
}

// ---------- scene footprint ----------

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function pointInGeometry(lon, lat, geom) {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
  return polys.some((rings) => pointInRing(lon, lat, rings[0]) && !rings.slice(1).some((hole) => pointInRing(lon, lat, hole)));
}
/** Share of a lon/lat box inside a GeoJSON footprint, on an nx by ny grid of cell centres. */
function coverageShare(geom, [w, s, e, n], nx = 80, ny = 100) {
  let hit = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (pointInGeometry(w + ((e - w) * (i + 0.5)) / nx, s + ((n - s) * (j + 0.5)) / ny, geom)) hit++;
  }
  return hit / (nx * ny);
}

// ---------- raster ----------

/**
 * Missing-data mask of an interleaved RGB raster. In the Sentinel-2 true-colour image 0,0,0 means "no data".
 * Only zero pixels connected to the border of the window are masked (that is how a swath edge looks);
 * isolated zero pixels inside are counted but left alone. The mask is then grown by one pixel so that
 * half-covered edge pixels of an overview are excluded too.
 */
function missingDataMask(rgb, w, h) {
  const n = w * h, zero = new Uint8Array(n), mask = new Uint8Array(n);
  let zeroCount = 0;
  for (let i = 0; i < n; i++) if (!rgb[3 * i] && !rgb[3 * i + 1] && !rgb[3 * i + 2]) { zero[i] = 1; zeroCount++; }
  const stack = new Int32Array(n);
  let sp = 0, edgeConnected = 0;
  const push = (i) => { if (zero[i] && !mask[i]) { mask[i] = 1; stack[sp++] = i; edgeConnected++; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const i = stack[--sp], x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < n - w) push(i + w);
  }
  const grown = new Uint8Array(n);
  if (edgeConnected) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < w && yy >= 0 && yy < h) grown[yy * w + xx] = 1;
      }
    }
  }
  return { mask: grown, zeroCount, edgeConnected };
}

/** Largest axis-aligned rectangle of unmasked cells. Returns { x0, y0, x1, y1, area }, x1 and y1 exclusive. */
function largestClearRect(mask, w, h) {
  const heights = new Int32Array(w + 1), stack = new Int32Array(w + 1);
  let best = { x0: 0, y0: 0, x1: 0, y1: 0, area: 0 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) heights[x] = mask[y * w + x] ? 0 : heights[x] + 1;
    let sp = 0;
    for (let x = 0; x <= w; x++) {
      while (sp > 0 && heights[stack[sp - 1]] >= heights[x]) {
        const hh = heights[stack[--sp]];
        const left = sp > 0 ? stack[sp - 1] + 1 : 0;
        const area = hh * (x - left);
        if (area > best.area) best = { x0: left, y0: y - hh + 1, x1: x, y1: y + 1, area };
      }
      stack[sp++] = x;
    }
  }
  return best;
}

/**
 * Shrink an interleaved RGB raster by area averaging. Output pixel (i, j) is the weighted mean of the source
 * rectangle [ox + i*s, ox + (i+1)*s) x [oy + j*s, oy + (j+1)*s), in source pixel units (s >= 1).
 */
function areaAverage(src, sw, sh, ox, oy, s, outW, outH) {
  const spans = (o, count, limit) => {
    const all = [];
    for (let i = 0; i < count; i++) {
      const a = o + i * s, b = o + (i + 1) * s, items = [];
      for (let k = Math.max(0, Math.floor(a)); k < limit && k < b; k++) {
        const wgt = Math.min(b, k + 1) - Math.max(a, k);
        if (wgt > 1e-9) items.push([k, wgt]);
      }
      if (!items.length) throw new Error("areaAverage: output pixel has no source pixels");
      all.push(items);
    }
    return all;
  };
  const xs = spans(ox, outW, sw), ys = spans(oy, outH, sh);
  const out = new Uint8Array(outW * outH * 3);
  for (let j = 0; j < outH; j++) for (let i = 0; i < outW; i++) {
    let r = 0, g = 0, b = 0, t = 0;
    for (const [sy, wy] of ys[j]) for (const [sx, wx] of xs[i]) {
      const p = (sy * sw + sx) * 3, wgt = wx * wy;
      r += src[p] * wgt; g += src[p + 1] * wgt; b += src[p + 2] * wgt; t += wgt;
    }
    const q = (j * outW + i) * 3;
    out[q] = Math.round(r / t); out[q + 1] = Math.round(g / t); out[q + 2] = Math.round(b / t);
  }
  return out;
}

/** Filled disc on an RGBA buffer. */
function drawDisc(rgba, w, h, cx, cy, radius, [r, g, b]) {
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(h - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(w - 1, Math.ceil(cx + radius)); x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > radius * radius) continue;
      const p = (y * w + x) * 4;
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = 255;
    }
  }
}

// ---------- network and files ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Run fn (given an AbortSignal) with a timeout; retry with doubling waits. */
async function withRetry(label, fn, { tries = 6, baseMs = 2000, timeoutMs = 120000, log = console.error } = {}) {
  let last;
  for (let k = 0; k < tries; k++) {
    const ctl = new AbortController();
    let timer;
    try {
      return await Promise.race([
        fn(ctl.signal),
        new Promise((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error(`timed out after ${timeoutMs} ms`)); }, timeoutMs); }),
      ]);
    } catch (e) {
      last = e;
      if (e && e.fatal) throw e;
      if (k < tries - 1) {
        const wait = baseMs * 2 ** k;
        log(`  ${label}: ${e.message}; retry ${k + 1}/${tries - 1} in ${wait / 1000} s`);
        await sleep(wait);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`${label} failed after ${tries} tries: ${last && last.message}`);
}

/** Write through a temporary file. Refuses any path outside evidence-lab/out/region/. */
function writeAtomic(file, data) {
  const full = path.resolve(file);
  if (!full.startsWith(OUT_DIR + path.sep)) throw new Error(`refusing to write outside ${OUT_DIR}: ${full}`);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full + ".tmp", data);
  fs.renameSync(full + ".tmp", full);
}

// ---------- shape check for fahsai.region/1 ----------

/** Returns a list of problems; empty means the document has the agreed shape and is self-consistent. */
function validateRegion(doc, { allowFixture = false } = {}) {
  const errs = [];
  const need = (ok, msg) => { if (!ok) errs.push(msg); };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const isStr = (v) => typeof v === "string" && v.length > 0;
  const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const isHash = (v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);
  const isPair = (v) => Array.isArray(v) && v.length === 2 && v.every(isNum);
  if (!doc || typeof doc !== "object") return ["not an object"];

  need(doc.schema === "fahsai.region/1", "schema must be fahsai.region/1");
  need(typeof doc.fixture === "boolean", "fixture must be a boolean");
  need(allowFixture || doc.fixture === false, "fixture must be false for real output");
  need(isStr(doc.generated_at) && !Number.isNaN(Date.parse(doc.generated_at)), "generated_at must be a timestamp");
  need(isStr(doc.area_label), "area_label missing");
  need(Array.isArray(doc.requested_bbox_lonlat) && doc.requested_bbox_lonlat.length === 4 && doc.requested_bbox_lonlat.every(isNum), "requested_bbox_lonlat must be 4 numbers");

  const b = doc.basemap || {};
  need(isStr(b.file), "basemap.file missing");
  need(isHash(b.sha256), "basemap.sha256 must be 0x + 64 hex");
  need(Number.isInteger(b.width) && b.width > 0, "basemap.width must be a positive integer");
  need(Number.isInteger(b.height) && b.height > 0, "basemap.height must be a positive integer");
  need(isStr(b.scene_id), "basemap.scene_id missing");
  need(isDate(b.scene_date), "basemap.scene_date must be YYYY-MM-DD");
  need(isNum(b.scene_cloud_cover_pct) && b.scene_cloud_cover_pct >= 0 && b.scene_cloud_cover_pct <= 100, "basemap.scene_cloud_cover_pct must be 0..100");
  need(isStr(b.selection_rule), "basemap.selection_rule missing");
  need(b.crs === "EPSG:32647", "basemap.crs must be EPSG:32647");
  const u = b.bbox_utm;
  need(Array.isArray(u) && u.length === 4 && u.every(isNum) && u[0] < u[2] && u[1] < u[3], "basemap.bbox_utm must be [minX, minY, maxX, maxY]");
  for (const c of ["nw", "ne", "se", "sw"]) need(b.corners_lonlat && isPair(b.corners_lonlat[c]), `basemap.corners_lonlat.${c} must be [lon, lat]`);
  need(isNum(b.metres_per_pixel) && b.metres_per_pixel > 0, "basemap.metres_per_pixel must be positive");
  need(isStr(b.note), "basemap.note missing");
  if (!errs.length) {
    need(Math.abs((u[2] - u[0]) / b.metres_per_pixel - b.width) < 1e-6, "bbox_utm width does not equal width * metres_per_pixel");
    need(Math.abs((u[3] - u[1]) / b.metres_per_pixel - b.height) < 1e-6, "bbox_utm height does not equal height * metres_per_pixel");
  }

  const f = doc.fire_points || {};
  need(isStr(f.source), "fire_points.source missing");
  need(isHash(f.source_file_sha256), "fire_points.source_file_sha256 must be 0x + 64 hex");
  need(f.period && isDate(f.period.start) && isDate(f.period.end) && f.period.start <= f.period.end, "fire_points.period must have start and end dates");
  need(Number.isInteger(f.count) && f.count >= 0, "fire_points.count must be a non-negative integer");
  need(isStr(f.pixel_note), "fire_points.pixel_note missing");
  need(Array.isArray(f.points), "fire_points.points must be an array");
  need(Array.isArray(f.per_week), "fire_points.per_week must be an array");
  need(Array.isArray(f.per_month), "fire_points.per_month must be an array");
  if (Array.isArray(f.points)) {
    need(f.points.length === f.count, "fire_points.count does not equal points.length");
    f.points.forEach((p, i) => {
      const bad = [];
      for (const k of ["lon", "lat", "x", "y", "frp_mw", "scan_km", "track_km"]) if (!isNum(p[k])) bad.push(k);
      if (!isDate(p.date)) bad.push("date");
      if (!/^\d{4}$/.test(p.time_utc || "")) bad.push("time_utc");
      if (!["l", "n", "h"].includes(p.confidence)) bad.push("confidence");
      if (bad.length) errs.push(`points[${i}]: bad ${bad.join(", ")}`);
      else {
        if (f.period && (p.date < f.period.start || p.date > f.period.end)) errs.push(`points[${i}]: date outside period`);
        if (!(p.x >= 0 && p.x <= b.width && p.y >= 0 && p.y <= b.height)) errs.push(`points[${i}]: x, y outside the image`);
      }
    });
  }
  const sum = (rows) => rows.reduce((a, r) => a + r.count, 0);
  if (Array.isArray(f.per_week)) {
    need(f.per_week.every((r) => isDate(r.week_start) && Number.isInteger(r.count) && r.count >= 0), "per_week rows must be { week_start, count }");
    need(f.per_week.every((r) => isDate(r.week_start) && new Date(r.week_start + "T00:00:00Z").getUTCDay() === 1), "per_week week_start must be a Monday");
    need(sum(f.per_week) === f.count, "per_week counts do not add up to count");
  }
  if (Array.isArray(f.per_month)) {
    need(f.per_month.every((r) => /^\d{4}-\d{2}$/.test(r.month || "") && Number.isInteger(r.count) && r.count >= 0), "per_month rows must be { month, count }");
    need(sum(f.per_month) === f.count, "per_month counts do not add up to count");
  }

  need(Array.isArray(doc.sources) && doc.sources.length > 0 && doc.sources.every((s) => isStr(s.name) && isStr(s.url) && isStr(s.retrieved_at)), "sources must be { name, url, retrieved_at }");
  need(Array.isArray(doc.limits) && doc.limits.length > 0 && doc.limits.every(isStr), "limits must be plain sentences");
  return errs;
}

module.exports = {
  UTM47, OUT_DIR, toUtm, fromUtm, utmToPixel, lonLatToPixel, pixelToLonLat, insideImage, utmBoundsOfBox, distanceM,
  parseFirmsCsv, weekStart, perWeek, perMonth, pointInRing, pointInGeometry, coverageShare,
  missingDataMask, largestClearRect, areaAverage, drawDisc, withRetry, writeAtomic, validateRegion,
};
