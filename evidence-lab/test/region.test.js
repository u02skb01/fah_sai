// node --test evidence-lab/test/region.test.js
// Every array, grid, CSV text and document built in this file is SYNTHETIC TEST DATA ("fixture": true where it is a document).
// The last block checks the real files in out/region/ when they exist.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const U = require("../src/region-util.js");

const OUT = path.join(__dirname, "..", "out", "region");
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || "value"}: ${a} vs ${b} (tolerance ${tol})`);

// SYNTHETIC grid: not the real picture.
const GRID = { minX: 420000, maxY: 2080000, mpp: 30, width: 1200, height: 1600 };

/** Independent UTM forward formula (Snyder 1987, series form), WGS84. Used only to check proj4. */
function utmSeries(lon, lat, zone = 47) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, rad = Math.PI / 180;
  const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const phi = lat * rad, lam = (lon - (zone * 6 - 183)) * rad;
  const s = Math.sin(phi), c = Math.cos(phi), t = Math.tan(phi);
  const N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C = ep2 * c * c, A = lam * c;
  const M = a * ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * phi
    - ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi)
    + ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi)
    - ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) + 500000;
  const y = k0 * (M + N * t * ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  return [x, y];
}

test("lon/lat to pixel on a synthetic grid", () => {
  const [lon, lat] = U.fromUtm(450000, 2050000); // 30 km east and 30 km south of the grid origin
  const p = U.lonLatToPixel(lon, lat, GRID);
  near(p.x, 1000, 1e-4, "x");
  near(p.y, 1000, 1e-4, "y");
  const o = U.lonLatToPixel(...U.fromUtm(GRID.minX, GRID.maxY), GRID);
  near(o.x, 0, 1e-4, "origin x");
  near(o.y, 0, 1e-4, "origin y");
  // north is up: a point further north has a smaller y; a point further east has a larger x
  assert.ok(U.lonLatToPixel(lon, lat + 0.01, GRID).y < p.y);
  assert.ok(U.lonLatToPixel(lon + 0.01, lat, GRID).x > p.x);
  assert.equal(U.insideImage({ x: 0, y: 0 }, GRID), true);
  assert.equal(U.insideImage({ x: 1199.99, y: 1599.99 }, GRID), true);
  assert.equal(U.insideImage({ x: 1200, y: 10 }, GRID), false);
  assert.equal(U.insideImage({ x: -0.01, y: 10 }, GRID), false);
  assert.equal(U.insideImage({ x: 10, y: 1600 }, GRID), false);
});

test("pixel to lon/lat and back", () => {
  for (const [x, y] of [[0, 0], [1200, 1600], [512.3, 700.1], [37.25, 1433.5]]) {
    const [lon, lat] = U.pixelToLonLat(x, y, GRID);
    const p = U.lonLatToPixel(lon, lat, GRID);
    near(p.x, x, 1e-4, "x");
    near(p.y, y, 1e-4, "y");
  }
});

test("the UTM projection agrees with an independent series formula", () => {
  for (const [lon, lat] of [[98.2, 18.3], [98.2, 18.8], [98.6, 18.3], [98.6, 18.8], [98.4, 18.55]]) {
    const [e, n] = U.toUtm(lon, lat), [e2, n2] = utmSeries(lon, lat);
    near(e, e2, 0.05, `easting at ${lon}, ${lat}`);
    near(n, n2, 0.05, `northing at ${lon}, ${lat}`);
  }
});

test("UTM bounds of a lon/lat box hold all four corners", () => {
  const box = [98.2, 18.3, 98.6, 18.8];
  const [minX, minY, maxX, maxY] = U.utmBoundsOfBox(box);
  for (const [lo, la] of [[98.2, 18.3], [98.2, 18.8], [98.6, 18.3], [98.6, 18.8]]) {
    const [e, n] = U.toUtm(lo, la);
    assert.ok(e >= minX && e <= maxX && n >= minY && n <= maxY);
  }
  near(maxX - minX, 42400, 400, "box width in metres");
  near(maxY - minY, 55460, 400, "box height in metres");
});

test("week starts are Mondays (UTC)", () => {
  assert.equal(U.weekStart("2025-01-01"), "2024-12-30"); // a Wednesday
  assert.equal(U.weekStart("2025-01-06"), "2025-01-06"); // a Monday
  assert.equal(U.weekStart("2025-01-12"), "2025-01-06"); // a Sunday
  assert.equal(U.weekStart("2025-03-31"), "2025-03-31");
  assert.equal(U.weekStart("2025-05-31"), "2025-05-26"); // a Saturday
});

test("per-week and per-month counts, synthetic points", () => {
  const pts = ["2025-01-01", "2025-01-05", "2025-01-06", "2025-01-12", "2025-01-13", "2025-03-12", "2025-03-12", "2025-05-31"].map((date) => ({ date }));
  const weeks = U.perWeek(pts, "2025-01-01", "2025-05-31");
  assert.equal(weeks.length, 22);
  assert.equal(weeks[0].week_start, "2024-12-30");
  assert.equal(weeks.at(-1).week_start, "2025-05-26");
  const get = (w) => weeks.find((r) => r.week_start === w).count;
  assert.equal(get("2024-12-30"), 2);
  assert.equal(get("2025-01-06"), 2);
  assert.equal(get("2025-01-13"), 1);
  assert.equal(get("2025-03-10"), 2);
  assert.equal(get("2025-05-26"), 1);
  assert.equal(get("2025-02-03"), 0); // empty weeks are listed
  assert.equal(weeks.reduce((a, r) => a + r.count, 0), pts.length);
  for (let i = 1; i < weeks.length; i++) assert.equal(Date.parse(weeks[i].week_start) - Date.parse(weeks[i - 1].week_start), 7 * 86400000);
  assert.deepEqual(U.perMonth(pts, "2025-01-01", "2025-05-31"), [
    { month: "2025-01", count: 5 }, { month: "2025-02", count: 0 }, { month: "2025-03", count: 2 }, { month: "2025-04", count: 0 }, { month: "2025-05", count: 1 },
  ]);
  assert.throws(() => U.perWeek([{ date: "2025-06-10" }], "2025-01-01", "2025-05-31"), /outside/);
});

test("FIRMS CSV parsing, synthetic rows", () => {
  const text = [
    "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight,type",
    "18.5,98.4,340.5,0.39,0.36,2025-03-12,0546,N,VIIRS,n,2,299.5,13.55,D,0",
    "18.6,98.5,330.1,0.41,0.45,2025-03-13,1902,N,VIIRS,h,2,290.2,2.1,N,2",
  ].join("\n") + "\n";
  assert.deepEqual(U.parseFirmsCsv(text), [
    { lon: 98.4, lat: 18.5, date: "2025-03-12", time_utc: "0546", frp_mw: 13.55, confidence: "n", scan_km: 0.39, track_km: 0.36, daynight: "D", type: 0 },
    { lon: 98.5, lat: 18.6, date: "2025-03-13", time_utc: "1902", frp_mw: 2.1, confidence: "h", scan_km: 0.41, track_km: 0.45, daynight: "N", type: 2 },
  ]);
  assert.throws(() => U.parseFirmsCsv("latitude,longitude\n1,2\n"), /no column/);
});

test("footprint share of a box, synthetic polygon", () => {
  const box = [0, 0, 4, 10];
  const west = { type: "Polygon", coordinates: [[[-1, -1], [2, -1], [2, 11], [-1, 11], [-1, -1]]] };
  near(U.coverageShare(west, box), 0.5, 1e-9, "half");
  const all = { type: "Polygon", coordinates: [[[-1, -1], [5, -1], [5, 11], [-1, 11], [-1, -1]]] };
  assert.equal(U.coverageShare(all, box), 1);
  const none = { type: "Polygon", coordinates: [[[10, 10], [11, 10], [11, 11], [10, 10]]] };
  assert.equal(U.coverageShare(none, box), 0);
});

test("missing-data mask and largest clear rectangle, synthetic raster", () => {
  const w = 10, h = 8, rgb = new Uint8Array(w * h * 3).fill(90);
  const zero = (x, y) => rgb.fill(0, (y * w + x) * 3, (y * w + x) * 3 + 3);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4 - y; x++) zero(x, y); // a missing triangle in the top-left corner
  zero(7, 5); // one black pixel in the middle: not treated as missing
  const { mask, zeroCount, edgeConnected } = U.missingDataMask(rgb, w, h);
  assert.equal(zeroCount, 11);
  assert.equal(edgeConnected, 10);
  assert.equal(mask[5 * w + 7], 0);
  assert.equal(mask[0], 1);
  assert.equal(mask[0 * w + 4], 1); // grown by one pixel
  assert.equal(mask[0 * w + 5], 0);
  const r = U.largestClearRect(mask, w, h);
  assert.deepEqual(r, { x0: 5, y0: 0, x1: 10, y1: 8, area: 40 });
  for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) assert.equal(mask[y * w + x], 0);
  const clear = U.missingDataMask(new Uint8Array(w * h * 3).fill(7), w, h);
  assert.deepEqual(U.largestClearRect(clear.mask, w, h), { x0: 0, y0: 0, x1: w, y1: h, area: w * h });
});

test("area averaging, synthetic rasters", () => {
  const px = (v) => [v, v, v];
  // 3 x 1 down to 2 x 1 with factor 1.5: each output pixel is one whole and one half source pixel
  const a = U.areaAverage(Uint8Array.from([...px(0), ...px(90), ...px(180)]), 3, 1, 0, 0, 1.5, 2, 1);
  assert.deepEqual([...a], [...px(30), ...px(150)]);
  // 4 x 4 down to 2 x 2 with factor 2: block means
  const src = new Uint8Array(48);
  for (let i = 0; i < 16; i++) src.fill(i * 10, i * 3, i * 3 + 3);
  const b = U.areaAverage(src, 4, 4, 0, 0, 2, 2, 2);
  assert.deepEqual([b[0], b[3], b[6], b[9]], [25, 45, 105, 125]);
  // an offset start reads from the right place; a flat picture stays flat
  const c = U.areaAverage(src, 4, 4, 2, 2, 1, 2, 2);
  assert.deepEqual([c[0], c[3], c[6], c[9]], [100, 110, 140, 150]);
  const flat = U.areaAverage(new Uint8Array(30 * 30 * 3).fill(77), 30, 30, 1, 2, 1.7, 15, 14);
  assert.ok(flat.every((v) => v === 77));
});

test("files can only be written under out/region/", () => {
  assert.throws(() => U.writeAtomic(path.join(__dirname, "..", "..", "evidence", "x.json"), "{}"), /refusing/);
  assert.throws(() => U.writeAtomic(path.join(OUT, "..", "index.json"), "{}"), /refusing/);
  assert.throws(() => U.writeAtomic(OUT + "-other/x.json", "{}"), /refusing/);
});

/** SYNTHETIC document ("fixture": true). Never written to disk. */
function fixtureDoc() {
  const grid = GRID, lonlat = U.fromUtm(435000, 2060000), p = U.lonLatToPixel(...lonlat, grid);
  const points = [{ lon: lonlat[0], lat: lonlat[1], x: p.x, y: p.y, date: "2025-03-12", time_utc: "0546", frp_mw: 13.55, confidence: "n", scan_km: 0.39, track_km: 0.36 }];
  const corner = (x, y) => U.pixelToLonLat(x, y, grid);
  return {
    schema: "fahsai.region/1", fixture: true, generated_at: "2026-12-26T14:00:00.000Z",
    area_label: "SYNTHETIC test area", requested_bbox_lonlat: [98.2, 18.3, 98.6, 18.8],
    basemap: {
      file: "basemap.png", sha256: "0x" + "ab".repeat(32), width: grid.width, height: grid.height,
      scene_id: "SYNTHETIC_SCENE", scene_date: "2025-01-15", scene_cloud_cover_pct: 0.5, selection_rule: "Synthetic.",
      crs: "EPSG:32647", bbox_utm: [grid.minX, grid.maxY - grid.height * grid.mpp, grid.minX + grid.width * grid.mpp, grid.maxY],
      corners_lonlat: { nw: corner(0, 0), ne: corner(grid.width, 0), se: corner(grid.width, grid.height), sw: corner(0, grid.height) },
      metres_per_pixel: grid.mpp, note: "Synthetic.",
    },
    fire_points: {
      source: "SYNTHETIC", source_file_sha256: "0x" + "cd".repeat(32), period: { start: "2025-01-01", end: "2025-05-31" },
      count: 1, pixel_note: "Synthetic.", points,
      per_week: U.perWeek(points, "2025-01-01", "2025-05-31"), per_month: U.perMonth(points, "2025-01-01", "2025-05-31"),
    },
    sources: [{ name: "synthetic", url: "https://example.invalid/", retrieved_at: "2026-12-26T14:00:00.000Z" }],
    limits: ["Synthetic test data."],
  };
}

test("shape check accepts a well-formed document and names what is wrong in a broken one", () => {
  assert.deepEqual(U.validateRegion(fixtureDoc(), { allowFixture: true }), []);
  // a fixture can never pass as real output
  assert.match(U.validateRegion(fixtureDoc()).join("\n"), /fixture must be false/);
  const broken = (edit, pattern) => {
    const d = fixtureDoc();
    edit(d);
    assert.match(U.validateRegion(d, { allowFixture: true }).join("\n"), pattern);
  };
  broken((d) => { d.schema = "fahsai.region/2"; }, /schema/);
  broken((d) => { d.fire_points.count = 2; }, /count does not equal/);
  broken((d) => { d.fire_points.per_week[0].count = 5; }, /per_week counts/);
  broken((d) => { d.fire_points.per_month[0].count = 5; }, /per_month counts/);
  broken((d) => { d.fire_points.points[0].x = 5000; }, /outside the image/);
  broken((d) => { d.fire_points.points[0].date = "2025-07-01"; }, /outside period/);
  broken((d) => { delete d.fire_points.points[0].scan_km; }, /bad scan_km/);
  broken((d) => { d.fire_points.points[0].confidence = "high"; }, /bad confidence/);
  broken((d) => { d.basemap.sha256 = "abc"; }, /sha256/);
  broken((d) => { d.basemap.crs = "EPSG:4326"; }, /crs/);
  broken((d) => { d.basemap.metres_per_pixel = 31; }, /bbox_utm width/);
  broken((d) => { delete d.basemap.corners_lonlat.se; }, /corners_lonlat\.se/);
  broken((d) => { d.fire_points.per_week[3].week_start = "2025-01-21"; }, /Monday/);
  broken((d) => { d.limits = []; }, /limits/);
  broken((d) => { d.sources = [{ name: "x" }]; }, /sources/);
});

// ---------- the real output ----------
const realFile = path.join(OUT, "region.json");
const haveReal = fs.existsSync(realFile);

test("real out/region/region.json has the agreed shape and matches its picture", { skip: haveReal ? false : "out/region/region.json not generated yet" }, () => {
  const doc = JSON.parse(fs.readFileSync(realFile, "utf8"));
  assert.deepEqual(U.validateRegion(doc), []);
  assert.equal(doc.fixture, false);
  const b = doc.basemap, f = doc.fire_points;

  const png = fs.readFileSync(path.join(OUT, b.file));
  assert.equal("0x" + crypto.createHash("sha256").update(png).digest("hex"), b.sha256, "basemap.png hash");
  assert.equal(png.readUInt32BE(16), b.width, "PNG width");
  assert.equal(png.readUInt32BE(20), b.height, "PNG height");
  near(b.width, 1200, 120, "about 1,200 px wide");

  const grid = { minX: b.bbox_utm[0], maxY: b.bbox_utm[3], mpp: b.metres_per_pixel, width: b.width, height: b.height };
  // corners in the file are the corners of the grid
  for (const [name, x, y] of [["nw", 0, 0], ["ne", b.width, 0], ["se", b.width, b.height], ["sw", 0, b.height]]) {
    const p = U.lonLatToPixel(...b.corners_lonlat[name], grid);
    near(p.x, x, 0.02, `${name} x`);
    near(p.y, y, 0.02, `${name} y`);
  }
  // north up: north corners have the larger latitude, east corners the larger longitude
  assert.ok(b.corners_lonlat.nw[1] > b.corners_lonlat.sw[1] && b.corners_lonlat.ne[0] > b.corners_lonlat.nw[0]);
  // the picture never reaches more than 500 m outside the requested box
  const [w, s, e, n] = doc.requested_bbox_lonlat;
  for (const [lon, lat] of Object.values(b.corners_lonlat)) {
    const clamped = [Math.min(e, Math.max(w, lon)), Math.min(n, Math.max(s, lat))];
    assert.ok(U.distanceM([lon, lat], clamped) < 500, `corner ${lon}, ${lat} is too far outside the requested box`);
  }
  // every point: its lon/lat gives its pixel, and it lies in the period
  for (const p of f.points) {
    const q = U.lonLatToPixel(p.lon, p.lat, grid);
    near(q.x, p.x, 0.0051, "point x");
    near(q.y, p.y, 0.0051, "point y");
    assert.ok(U.insideImage(q, grid));
    assert.ok(p.date >= f.period.start && p.date <= f.period.end);
  }
  assert.deepEqual(f.per_week, U.perWeek(f.points, f.period.start, f.period.end));
  assert.deepEqual(f.per_month, U.perMonth(f.points, f.period.start, f.period.end));
  assert.ok(doc.limits.some((l) => /375 m/.test(l)), "the pixel-size limit is stated");
  assert.match(f.pixel_note, /375 m/);
});

const csvFile = path.join(__dirname, "..", "..", "data", "raw", "viirs-snpp_2025_Thailand.csv");
test("real fire points are exactly the rows of the FIRMS file that fall in the picture", { skip: haveReal && fs.existsSync(csvFile) ? false : "region.json or the FIRMS file is missing" }, () => {
  const doc = JSON.parse(fs.readFileSync(realFile, "utf8")), b = doc.basemap, f = doc.fire_points;
  const csv = fs.readFileSync(csvFile);
  assert.equal("0x" + crypto.createHash("sha256").update(csv).digest("hex"), f.source_file_sha256, "FIRMS file hash");
  const grid = { minX: b.bbox_utm[0], maxY: b.bbox_utm[3], mpp: b.metres_per_pixel, width: b.width, height: b.height };
  // an independent, minimal reading of the file (fixed column positions checked against the header)
  const lines = csv.toString("utf8").trim().split(/\r?\n/);
  assert.equal(lines[0].split(",").slice(0, 7).join(","), "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time");
  const want = [];
  for (const line of lines.slice(1)) {
    const v = line.split(",");
    if (v[5] < f.period.start || v[5] > f.period.end) continue;
    if (U.insideImage(U.lonLatToPixel(+v[1], +v[0], grid), grid)) want.push(`${v[1]},${v[0]},${v[5]},${v[6]}`);
  }
  assert.equal(f.count, want.length);
  assert.deepEqual(f.points.map((p) => `${p.lon},${p.lat},${p.date},${p.time_utc}`), want.map((k) => k.split(",").map((s, i) => (i < 2 ? String(+s) : s)).join(",")));
});
