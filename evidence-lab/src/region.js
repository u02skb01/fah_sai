#!/usr/bin/env node
// Regional overview: one Sentinel-2 true-colour picture of the study box and every
// VIIRS S-NPP fire detection of the 2025 season on it. Writes only evidence-lab/out/region/.
//   node evidence-lab/src/region.js
// Resumable: the scene search and the pixels read from AWS are cached in out/region/.cache/.
"use strict";
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const { fromUrl } = require("geotiff");
const { fires, scenes, sha256, RAW } = require("../../verifier/lib.js");
const U = require("./region-util.js");

const BBOX = [98.2, 18.3, 98.6, 18.8]; // lon/lat: west, south, east, north
const AREA_LABEL = "Mae Chaem area, Chiang Mai province";
const YEAR = 2025;
const PERIOD = { start: "2025-01-01", end: "2025-05-31" };
const SCENE_WINDOW = { start: "2025-01-01", end: "2025-02-15" };
const MAX_CLOUD_PCT = 40;
const MIN_COVER = 0.9; // footprint must cover at least this share of the box
const TARGET_WIDTH = 1200;
const SOURCE_MAX_RES_M = 20; // read the coarsest overview that is no coarser than this
const SEARCH_URL = "https://earth-search.aws.element84.com/v1/search";
const FIRMS_URL = `https://firms.modaps.eosdis.nasa.gov/data/country/viirs-snpp/${YEAR}/viirs-snpp_${YEAR}_Thailand.csv`;

const OUT = U.OUT_DIR;
const CACHE = path.join(OUT, ".cache");
const log = (...a) => console.error(...a);
const round = (v, d) => +v.toFixed(d);

/** Sentinel-2 scenes over the box centre in the window, cached. */
async function searchScenes() {
  const file = path.join(CACHE, `search_${SCENE_WINDOW.start}_${SCENE_WINDOW.end}_cloud${MAX_CLOUD_PCT}.json`);
  if (fs.existsSync(file)) return { ...JSON.parse(fs.readFileSync(file, "utf8")), cached: true };
  const point = [(BBOX[0] + BBOX[2]) / 2, (BBOX[1] + BBOX[3]) / 2];
  const feats = await U.withRetry("scene search", () => scenes(point[0], point[1], SCENE_WINDOW.start, SCENE_WINDOW.end, MAX_CLOUD_PCT), { timeoutMs: 60000, log });
  const doc = {
    retrieved_at: new Date().toISOString(),
    url: SEARCH_URL,
    point,
    features: feats.map((f) => ({
      id: f.id,
      datetime: f.properties.datetime,
      cloud_cover_pct: f.properties["eo:cloud_cover"],
      geometry: f.geometry,
      visual_href: f.assets.visual.href,
      visual_transform: f.assets.visual["proj:transform"] || null,
      item_url: (f.links.find((l) => l.rel === "self") || {}).href || null,
    })),
  };
  U.writeAtomic(file, JSON.stringify(doc));
  return doc;
}

/** True-colour pixels of the requested box (UTM bounding rectangle) from one overview level, cached. */
async function readSource(scene) {
  const metaFile = path.join(CACHE, `${scene.id}.src.json`), rawFile = path.join(CACHE, `${scene.id}.src.rgb`);
  const want = U.utmBoundsOfBox(BBOX);
  if (fs.existsSync(metaFile) && fs.existsSync(rawFile)) {
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8")), data = fs.readFileSync(rawFile);
    if (sha256(data) === meta.sha256 && meta.href === scene.visual_href && meta.max_res_m === SOURCE_MAX_RES_M && JSON.stringify(meta.requested_utm) === JSON.stringify(want)) {
      return { ...meta, data, cached: true };
    }
    log("  cache does not match this request, reading again");
  }
  const got = await U.withRetry(`read ${scene.id}`, async (signal) => {
    const tiff = await fromUrl(scene.visual_href);
    const full = await tiff.getImage(0);
    const epsg = full.getGeoKeys().ProjectedCSTypeGeoKey;
    if (epsg !== 32647) throw Object.assign(new Error(`scene is EPSG:${epsg}, expected 32647`), { fatal: true });
    const [ox, oy] = full.getOrigin();
    const [rx, ry] = full.getResolution();
    let pick = null;
    for (let i = 0, n = await tiff.getImageCount(); i < n; i++) {
      const im = await tiff.getImage(i);
      if (im.getSamplesPerPixel() !== 3) continue;
      const resX = (rx * full.getWidth()) / im.getWidth(), resY = (-ry * full.getHeight()) / im.getHeight();
      if (Math.abs(resX - resY) > 1e-9 || resX > SOURCE_MAX_RES_M) continue;
      if (!pick || resX > pick.res) pick = { level: i, im, res: resX };
    }
    if (!pick) throw Object.assign(new Error("no usable overview level"), { fatal: true });
    const { im, res } = pick;
    const window = [
      Math.max(0, Math.floor((want[0] - ox) / res)),
      Math.max(0, Math.floor((oy - want[3]) / res)),
      Math.min(im.getWidth(), Math.ceil((want[2] - ox) / res)),
      Math.min(im.getHeight(), Math.ceil((oy - want[1]) / res)),
    ];
    if (window[2] <= window[0] || window[3] <= window[1]) throw Object.assign(new Error("box is outside the scene grid"), { fatal: true });
    const data = await im.readRasters({ window, interleave: true, signal });
    return { level: pick.level, res, window, data, tiff_origin: [ox, oy], tiff_resolution: [rx, ry], full_size: [full.getWidth(), full.getHeight()] };
  }, { timeoutMs: 300000, log });
  const data = Buffer.from(got.data.buffer, got.data.byteOffset, got.data.byteLength);
  const meta = {
    scene_id: scene.id, href: scene.visual_href, retrieved_at: new Date().toISOString(),
    max_res_m: SOURCE_MAX_RES_M, requested_utm: want,
    level: got.level, res_m: got.res, window: got.window,
    width: got.window[2] - got.window[0], height: got.window[3] - got.window[1],
    tiff_origin: got.tiff_origin, tiff_resolution: got.tiff_resolution, full_size: got.full_size,
    sha256: sha256(data),
  };
  if (data.length !== meta.width * meta.height * 3) throw new Error(`unexpected raster size ${data.length}`);
  U.writeAtomic(rawFile, data);
  U.writeAtomic(metaFile, JSON.stringify(meta));
  return { ...meta, data, cached: false };
}

function encodePng(rgba, width, height) {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  return PNG.sync.write(png, { colorType: 2, deflateLevel: 9 });
}
function rgbToRgba(rgb, n) {
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { out[4 * i] = rgb[3 * i]; out[4 * i + 1] = rgb[3 * i + 1]; out[4 * i + 2] = rgb[3 * i + 2]; out[4 * i + 3] = 255; }
  return out;
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const ignore = path.join(OUT, ".gitignore");
  if (!fs.existsSync(ignore)) U.writeAtomic(ignore, ".cache/\n*.tmp\n");

  // 1. Choose the scene by a fixed rule.
  const search = await searchScenes();
  log(`scenes: ${search.features.length} in window (${search.cached ? "cached" : "fetched"})`);
  const candidates = search.features
    .map((f) => ({ ...f, date: f.datetime.slice(0, 10), cover: U.coverageShare(f.geometry, BBOX) }))
    .sort((a, b) => a.cloud_cover_pct - b.cloud_cover_pct || a.datetime.localeCompare(b.datetime));
  const eligible = candidates.filter((c) => c.cover >= MIN_COVER);
  if (!eligible.length) throw new Error(`no scene covers ${MIN_COVER * 100}% of the box in ${SCENE_WINDOW.start}..${SCENE_WINDOW.end}`);
  const scene = eligible[0];
  const bestCover = Math.max(...candidates.map((c) => c.cover));
  log(`chosen: ${scene.id} (${scene.date}, cloud ${scene.cloud_cover_pct}%, footprint covers ${(scene.cover * 100).toFixed(1)}% of the box)`);

  // 2. Read its true-colour overview over the box, then keep the largest rectangle with no missing data.
  const src = await readSource(scene);
  log(`source: level ${src.level} at ${src.res_m} m, ${src.width} x ${src.height} px (${src.cached ? "cached" : "downloaded"})`);
  const [ox, oy] = src.tiff_origin;
  const { mask, zeroCount, edgeConnected } = U.missingDataMask(src.data, src.width, src.height);
  const rect = U.largestClearRect(mask, src.width, src.height);
  if (!rect.area) throw new Error("the scene has no data in the box");
  const minX = ox + (src.window[0] + rect.x0) * src.res_m;
  const maxX = ox + (src.window[0] + rect.x1) * src.res_m;
  const maxY = oy - (src.window[1] + rect.y0) * src.res_m;
  const clearMinY = oy - (src.window[1] + rect.y1) * src.res_m;
  const mpp = (maxX - minX) / TARGET_WIDTH;
  if (mpp < src.res_m) throw new Error(`covered extent is too narrow for ${TARGET_WIDTH} px at ${src.res_m} m`);
  const height = Math.floor((maxY - clearMinY) / mpp + 1e-9);
  const grid = { minX, maxY, mpp, width: TARGET_WIDTH, height };
  const minY = maxY - height * mpp;
  const scale = mpp / src.res_m;

  const rgb = U.areaAverage(src.data, src.width, src.height, rect.x0, rect.y0, scale, grid.width, grid.height);
  let zerosInside = 0;
  for (let y = rect.y0; y < rect.y1; y++) for (let x = rect.x0; x < rect.x1; x++) {
    const p = (y * src.width + x) * 3;
    if (!src.data[p] && !src.data[p + 1] && !src.data[p + 2]) zerosInside++;
  }
  const rgba = rgbToRgba(rgb, grid.width * grid.height);
  const basemapPng = encodePng(rgba, grid.width, grid.height);
  U.writeAtomic(path.join(OUT, "basemap.png"), basemapPng);

  const req = U.utmBoundsOfBox(BBOX);
  const shrunkBy = { west: round(minX - req[0], 1), south: round(minY - req[1], 1), east: round(req[2] - maxX, 1), north: round(req[3] - maxY, 1) };
  const corner = (x, y) => U.pixelToLonLat(x, y, grid).map((v) => round(v, 6));
  const corners = { nw: corner(0, 0), ne: corner(grid.width, 0), se: corner(grid.width, grid.height), sw: corner(0, grid.height) };
  let shown = 0;
  const NX = 400, NY = 500;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const p = U.lonLatToPixel(BBOX[0] + ((BBOX[2] - BBOX[0]) * (i + 0.5)) / NX, BBOX[1] + ((BBOX[3] - BBOX[1]) * (j + 0.5)) / NY, grid);
    if (U.insideImage(p, grid)) shown++;
  }
  const shareShown = shown / (NX * NY);
  const coversBox = [[BBOX[0], BBOX[1]], [BBOX[0], BBOX[3]], [BBOX[2], BBOX[1]], [BBOX[2], BBOX[3]]].every(([lo, la]) => U.insideImage(U.lonLatToPixel(lo, la, grid), grid));
  const moved = Object.entries(shrunkBy).filter(([, m]) => m > 100).map(([side, m]) => `${side} edge moved in by ${(m / 1000).toFixed(1)} km`);
  const extentNote = coversBox
    ? "The picture covers the whole requested box."
    : `No Sentinel-2 pass in the window covers the whole requested box (best footprint: ${(bestCover * 100).toFixed(1)}%). The picture is the largest north-up rectangle of this scene with no missing data: ${moved.join(", ")}. It shows ${(shareShown * 100).toFixed(1)}% of the requested box and spans about ${corners.nw[0].toFixed(3)} to ${corners.ne[0].toFixed(3)} E, ${corners.sw[1].toFixed(3)} to ${corners.nw[1].toFixed(3)} N.`;

  // 3. Fire detections of the season that fall inside the picture.
  const libRows = await U.withRetry("FIRMS file", () => fires(YEAR), { timeoutMs: 300000, log });
  const csvFile = path.join(RAW, `viirs-snpp_${YEAR}_Thailand.csv`);
  const csv = fs.readFileSync(csvFile);
  const rows = U.parseFirmsCsv(csv.toString("utf8"));
  const inPeriod = (r) => r.date >= PERIOD.start && r.date <= PERIOD.end;
  const inBox = (r) => r.lon >= BBOX[0] && r.lon <= BBOX[2] && r.lat >= BBOX[1] && r.lat <= BBOX[3];
  const points = [];
  let inRequested = 0, inRequestedNotShown = 0;
  for (const r of rows) {
    if (!inPeriod(r)) continue;
    const p = U.lonLatToPixel(r.lon, r.lat, grid), inside = U.insideImage(p, grid);
    if (inBox(r)) { inRequested++; if (!inside) inRequestedNotShown++; }
    if (inside) points.push({ lon: r.lon, lat: r.lat, x: round(p.x, 2), y: round(p.y, 2), date: r.date, time_utc: r.time_utc, frp_mw: r.frp_mw, confidence: r.confidence, scan_km: r.scan_km, track_km: r.track_km, daynight: r.daynight, type: r.type });
  }
  const libCount = libRows.filter((r) => r.date >= PERIOD.start && r.date <= PERIOD.end && U.insideImage(U.lonLatToPixel(r.lon, r.lat, grid), grid)).length;
  if (libRows.length !== rows.length || libCount !== points.length) throw new Error(`own CSV reading (${rows.length} rows, ${points.length} points) disagrees with verifier/lib.js (${libRows.length}, ${libCount})`);
  const tally = (key) => points.reduce((a, p) => ((a[p[key]] = (a[p[key]] || 0) + 1), a), {});
  const onSceneDate = points.filter((p) => p.date === scene.date).length;

  // 4. Preview: the picture, the requested box outline (white) and the detections (dots).
  const prev = Uint8Array.from(rgba);
  for (let k = 0; k <= 4000; k++) {
    const t = k / 4000, lon = BBOX[0] + (BBOX[2] - BBOX[0]) * t, lat = BBOX[1] + (BBOX[3] - BBOX[1]) * t;
    for (const [lo, la] of [[lon, BBOX[1]], [lon, BBOX[3]], [BBOX[0], lat], [BBOX[2], lat]]) {
      const p = U.lonLatToPixel(lo, la, grid);
      U.drawDisc(prev, grid.width, grid.height, p.x, p.y, 1, [255, 255, 255]);
    }
  }
  for (const p of points) U.drawDisc(prev, grid.width, grid.height, p.x, p.y, 3.2, [60, 0, 0]);
  for (const p of points) U.drawDisc(prev, grid.width, grid.height, p.x, p.y, 2.2, [255, 70, 0]);
  U.writeAtomic(path.join(OUT, "preview.png"), encodePng(prev, grid.width, grid.height));

  // 5. Georeferencing checks, kept in the file.
  const mPerDeg = 111194.93;
  const edgeOffsets = {};
  for (const [name, wantLon, wantLat] of [["nw", BBOX[0], BBOX[3]], ["ne", BBOX[2], BBOX[3]], ["se", BBOX[2], BBOX[1]], ["sw", BBOX[0], BBOX[1]]]) {
    const [lon, lat] = corners[name];
    edgeOffsets[name] = { east_m: round((lon - wantLon) * mPerDeg * Math.cos((lat * Math.PI) / 180), 0), north_m: round((lat - wantLat) * mPerDeg, 0), distance_m: round(U.distanceM([lon, lat], [wantLon, wantLat]), 0) };
  }
  let roundTrip = null;
  if (points.length) {
    const p = points[Math.floor(points.length / 2)];
    const exact = U.lonLatToPixel(p.lon, p.lat, grid), back = U.pixelToLonLat(exact.x, exact.y, grid);
    roundTrip = { lon: p.lon, lat: p.lat, x: p.x, y: p.y, back_lonlat: back.map((v) => round(v, 7)), error_m: round(U.distanceM([p.lon, p.lat], back), 4) };
  }
  const t = scene.visual_transform;
  const checks = {
    corner_offset_from_requested_box: edgeOffsets,
    point_round_trip: roundTrip,
    tiff_origin_matches_stac_transform: t ? t[2] === ox && t[5] === oy && t[0] === src.tiff_resolution[0] && t[4] === src.tiff_resolution[1] : null,
    tiff_origin_utm: [ox, oy],
    missing_data_pixels_in_picture_source: zerosInside,
    own_csv_reading_matches_verifier_lib: true,
  };

  // 6. region.json
  const doc = {
    schema: "fahsai.region/1",
    fixture: false,
    generated_at: new Date().toISOString(),
    area_label: AREA_LABEL,
    requested_bbox_lonlat: BBOX,
    basemap: {
      file: "basemap.png",
      sha256: sha256(basemapPng),
      width: grid.width,
      height: grid.height,
      scene_id: scene.id,
      scene_date: scene.date,
      scene_datetime_utc: scene.datetime,
      scene_cloud_cover_pct: scene.cloud_cover_pct,
      selection_rule: `Of the Sentinel-2 L2A scenes dated ${SCENE_WINDOW.start} to ${SCENE_WINDOW.end} (Earth Search, UTM zone 47, tile cloud cover under ${MAX_CLOUD_PCT}%, one per day) whose footprint covers at least ${MIN_COVER * 100}% of the requested box, the one with the lowest eo:cloud_cover, the earliest on a tie.`,
      candidates: candidates.map((c) => ({ scene_id: c.id, date: c.date, cloud_cover_pct: c.cloud_cover_pct, footprint_share_of_box_pct: round(c.cover * 100, 1), eligible: c.cover >= MIN_COVER })),
      crs: "EPSG:32647",
      bbox_utm: [minX, minY, maxX, maxY],
      corners_lonlat: corners,
      metres_per_pixel: mpp,
      pixel_formula: "x = (easting - bbox_utm[0]) / metres_per_pixel; y = (bbox_utm[3] - northing) / metres_per_pixel; origin is the top-left corner of the picture.",
      covers_requested_box: coversBox,
      requested_box_share_shown_pct: round(shareShown * 100, 1),
      shrunk_by_m: shrunkBy,
      extent_note: extentNote,
      source_asset: scene.visual_href,
      source_resolution_m: src.res_m,
      resampling: `Area average from the ${src.res_m} m overview of the true-colour image. No colour change, no reprojection, no mosaic.`,
      fire_detections_in_picture_on_scene_date: onSceneDate,
      note: onSceneDate === 0
        ? "Context picture only. It is one date and shows no fires."
        : "Context picture only. It is one date and is not evidence of fires.",
    },
    fire_points: {
      source: "NASA FIRMS VIIRS S-NPP",
      source_file_sha256: sha256(csv),
      period: PERIOD,
      count: points.length,
      pixel_note: "Each detection marks a satellite pixel of roughly 375 m or more, not a field.",
      selection: "Every row of the source file dated inside the period whose centre falls inside the picture. Nothing is filtered by confidence or type, nothing is merged or smoothed.",
      xy_note: "x, y are pixel coordinates in basemap.png, origin top-left, rounded to 0.01 px.",
      count_in_requested_bbox: inRequested,
      count_in_requested_bbox_outside_picture: inRequestedNotShown,
      count_in_picture_outside_requested_bbox: points.length - (inRequested - inRequestedNotShown),
      by_confidence: tally("confidence"),
      by_daynight: tally("daynight"),
      by_type: tally("type"),
      week_definition: "ISO weeks, Monday to Sunday, by UTC acquisition date. The first week starts before the period, so it is a part week.",
      points,
      per_week: U.perWeek(points, PERIOD.start, PERIOD.end),
      per_month: U.perMonth(points, PERIOD.start, PERIOD.end),
    },
    checks,
    sources: [
      { name: `NASA FIRMS, VIIRS S-NPP 375 m active fire, yearly country file Thailand ${YEAR}`, url: FIRMS_URL, retrieved_at: fs.statSync(csvFile).mtime.toISOString(), retrieved_at_basis: "modification time of the local copy" },
      { name: "Element 84 Earth Search, collection sentinel-2-l2a (scene search)", url: SEARCH_URL, retrieved_at: search.retrieved_at },
      { name: `Sentinel-2 L2A scene ${scene.id}, true-colour image (contains modified Copernicus Sentinel data ${YEAR})`, url: scene.visual_href, retrieved_at: src.retrieved_at },
      ...(scene.item_url ? [{ name: `Catalogue record of scene ${scene.id}`, url: scene.item_url, retrieved_at: search.retrieved_at }] : []),
    ],
    limits: [
      `The picture is one Sentinel-2 scene from ${scene.date}. It is background only and is not evidence of where or when anything burned.`,
      ...(coversBox ? [] : [`${extentNote} ${inRequestedNotShown} detections of the period lie in the requested box but outside the picture and are not listed.`]),
      "Each fire detection marks a satellite pixel of roughly 375 m or more (see scan_km and track_km), not a field. The fire can be anywhere inside that pixel.",
      "A detection is a hot spot, not proof of a crop-residue fire. Forest fires and other heat sources are included. The FIRMS type column is kept for each point (0 presumed vegetation fire, 2 other static land source).",
      "The satellite passes about twice a day. Small, short or cool fires, and fires under cloud or thick smoke, can be missed.",
      "Low-confidence detections are included. The confidence field (l, n, h) is kept so a viewer can filter.",
      "Dates and times are UTC. Thailand is 7 hours ahead, so a night detection can belong to the next local day.",
      "The cloud cover figure is for the whole Sentinel-2 tile (110 km), not for this picture.",
      "Satellite data here is from the 2025 season. Nothing here relates to the live air sensor at the venue.",
    ],
  };
  const problems = U.validateRegion(doc);
  if (problems.length) throw new Error("region.json failed its own shape check:\n  " + problems.join("\n  "));
  U.writeAtomic(path.join(OUT, "region.json"), JSON.stringify(doc, null, 1) + "\n");

  const top = [...doc.fire_points.per_month].sort((a, b) => b.count - a.count)[0];
  console.log(`basemap.png  ${grid.width} x ${grid.height} px, ${mpp.toFixed(3)} m/px, ${scene.id} (${scene.date}, cloud ${scene.cloud_cover_pct}%)`);
  console.log(`extent       ${extentNote}`);
  console.log(`fire points  ${points.length} in picture (${inRequested} in requested box, ${inRequestedNotShown} of them outside the picture); most in ${top.month}: ${top.count}`);
  console.log(`checks       ${JSON.stringify(checks)}`);
  console.log(`zero pixels  ${zeroCount} in source window, ${edgeConnected} connected to its edge, ${zerosInside} inside the picture`);
}

if (require.main === module) {
  main().catch((e) => { console.error("region.js failed: " + e.message); process.exit(1); });
}
module.exports = { BBOX, PERIOD, SCENE_WINDOW, MIN_COVER, MAX_CLOUD_PCT, TARGET_WIDTH };
