"use strict";
// Band-window cache, network retry and the write guard for evidence-lab.
// Every read of satellite data goes through here, so a rerun works offline and gives the same bytes.
// Every file this package writes goes through writeFile(), which refuses any path outside evidence-lab/.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const lib = require("../../verifier/lib"); // read-only helpers of the upstream verifier; never verifier/check.js

const LAB = path.resolve(__dirname, "..");
const ROOT = path.resolve(LAB, "..");
const CACHE = path.join(LAB, "cache");
const OUT = path.join(LAB, "out");
const OFFLINE = process.env.FAHSAI_OFFLINE === "1";

const hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Throws unless `file` is inside evidence-lab/ (symlinks resolved). Returns the absolute path. */
function assertInsideLab(file) {
  const abs = path.resolve(file);
  const outside = (base, target) => {
    const rel = path.relative(base, target);
    return rel === "" || rel.startsWith("..") || path.isAbsolute(rel);
  };
  if (outside(LAB, abs)) throw new Error(`Refusing to write outside evidence-lab/: ${abs}`);
  let dir = path.dirname(abs);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const realDir = fs.realpathSync(dir), realLab = fs.realpathSync(LAB);
  if (realDir !== realLab && outside(realLab, realDir)) throw new Error(`Refusing to write outside evidence-lab/ (through a link): ${abs}`);
  return abs;
}

/** The only way this package writes a file. Atomic: a crash leaves either the old file or the new one. */
function writeFile(file, data) {
  const abs = assertInsideLab(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, abs);
  return abs;
}
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");

// ---- network: a small queue, a timeout and retries with backoff ----
const MAX_PARALLEL = +(process.env.FAHSAI_PARALLEL || 12);
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    const next = waiting.shift();
    if (next) next();
  }
}
const stats = { network_calls: 0, retries: 0, cache_hits: 0 };

async function net(label, fn, { tries = 6, timeoutMs = 60000 } = {}) {
  if (OFFLINE) throw new Error(`offline (FAHSAI_OFFLINE=1) and not in cache: ${label}`);
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      stats.network_calls++;
      return await slot(() => {
        let timer;
        const timeout = new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)));
        return Promise.race([fn(), timeout]).finally(() => clearTimeout(timer));
      });
    } catch (e) {
      last = e;
      if (i === tries - 1) break;
      stats.retries++;
      await sleep(Math.min(20000, 700 * 2 ** i) + Math.random() * 400);
    }
  }
  throw new Error(`${label}: ${last && last.message}`);
}

// ---- band windows ----
const TYPES = { Uint8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array };
const bandPaths = (key) => {
  const dir = path.join(CACHE, "bands", key.slice(0, 2));
  return { meta: path.join(dir, `${key}.json`), bin: path.join(dir, `${key}.bin`) };
};

/**
 * Same call and same result as readBox() in verifier/lib.js (it is that function underneath),
 * with the answer kept on disk. Returns null when the box is not inside the tile, as upstream does.
 */
async function readBox(url, box, reader = lib.readBox) {
  const key = hex(`${url}|${box.join(",")}`);
  const p = bandPaths(key);
  if (fs.existsSync(p.meta)) {
    const meta = JSON.parse(fs.readFileSync(p.meta, "utf8"));
    if (meta.outside) return stats.cache_hits++, null;
    if (fs.existsSync(p.bin)) {
      const buf = fs.readFileSync(p.bin);
      if ("0x" + hex(buf) === meta.sha256) {
        stats.cache_hits++;
        const data = new TYPES[meta.type](buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        return { data, width: meta.width, height: meta.height, sha256: meta.sha256 };
      }
    }
  }
  const r = await net(`read ${url.split("/").slice(-2).join("/")}`, () => reader(url, box));
  if (!r) {
    writeJson(p.meta, { url, box, outside: true });
    return null;
  }
  const buf = Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  const sha256 = "0x" + hex(buf);
  writeFile(p.bin, buf); // the data first, the note last: a note on disk means the data is complete
  writeJson(p.meta, { url, box, width: r.width, height: r.height, type: r.data.constructor.name, sha256 });
  return { data: r.data, width: r.width, height: r.height, sha256 };
}

/** Origin, pixel size and size of a GeoTIFF, kept on disk so the grid can be rebuilt offline. */
async function imageInfo(url) {
  const file = path.join(CACHE, "info", `${hex(url)}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  const { fromUrl } = require("geotiff");
  const info = await net(`header ${url.split("/").pop()}`, async () => {
    const image = await (await fromUrl(url)).getImage();
    return { url, origin: image.getOrigin(), resolution: image.getResolution(), width: image.getWidth(), height: image.getHeight() };
  });
  writeJson(file, { ...info, retrieved_at: new Date().toISOString() });
  return info;
}

// ---- scene search ----
const KEEP_ASSETS = ["nir08", "swir22", "scl", "visual", "red"];
const slim = (f) => ({
  id: f.id,
  bbox: f.bbox,
  geometry: f.geometry,
  properties: f.properties,
  assets: Object.fromEntries(KEEP_ASSETS.filter((k) => f.assets[k]).map((k) => [k, { href: f.assets[k].href }])),
});

/** scenes() of verifier/lib.js (same query, same filter, same order), answer kept on disk. */
async function scenes(lon, lat, start, end) {
  const file = path.join(CACHE, "search", `${hex(`point|${lon}|${lat}|${start}|${end}`)}.json`);
  if (fs.existsSync(file)) {
    stats.cache_hits++;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const features = await net("Sentinel-2 search", () => lib.scenes(lon, lat, start, end));
  const text = JSON.stringify(features.map(slim));
  // the file holds no query point, so the cache does not spell out a private location
  const saved = { retrieved_at: new Date().toISOString(), sha256: "0x" + hex(text), features: JSON.parse(text) };
  writeFile(file, JSON.stringify(saved));
  return saved;
}

// ---- fire points ----
const FIRMS_URL = (year, country = "Thailand") =>
  `https://firms.modaps.eosdis.nasa.gov/data/country/viirs-snpp/${year}/viirs-snpp_${year}_${country}.csv`;
const firesMemo = new Map();

/**
 * fires() of verifier/lib.js (it downloads the yearly file to data/raw/ once), plus the pixel size
 * columns `scan` and `track` that upstream does not read. Rows keep the order of the file.
 */
async function fires(year, country = "Thailand") {
  const memoKey = `${year}|${country}`;
  if (firesMemo.has(memoKey)) return firesMemo.get(memoKey);
  const file = path.join(lib.RAW, `viirs-snpp_${year}_${country}.csv`);
  const rows = fs.existsSync(file) ? await lib.fires(year, country) : await net("FIRMS download", () => lib.fires(year, country), { timeoutMs: 300000 });
  const raw = fs.readFileSync(file);
  const lines = raw.toString("utf8").trim().split(/\r?\n/);
  const cols = lines[0].split(",");
  const [sc, tr, sat, dn] = ["scan", "track", "satellite", "daynight"].map((n) => cols.indexOf(n));
  if (lines.length - 1 !== rows.length) throw new Error("FIRMS file changed while reading");
  for (let i = 0; i < rows.length; i++) {
    const v = lines[i + 1].split(",");
    rows[i].scan = +v[sc];
    rows[i].track = +v[tr];
    rows[i].satellite = v[sat];
    rows[i].daynight = v[dn];
  }
  const out = {
    rows,
    source: {
      name: `NASA FIRMS VIIRS S-NPP ${year} ${country}`,
      url: FIRMS_URL(year, country),
      retrieved_at: fs.statSync(file).mtime.toISOString(),
      sha256: lib.sha256(raw),
    },
  };
  firesMemo.set(memoKey, out);
  return out;
}

// Fire points of other satellites, for context only. The rule counts VIIRS S-NPP alone.
const OTHER_SENSORS = [
  { key: "viirs-jpss1", label: () => "VIIRS NOAA-20", name: "VIIRS NOAA-20" },
  { key: "modis", label: (sat) => (sat === "Terra" || sat === "Aqua" ? `MODIS ${sat}` : "MODIS"), name: "MODIS" },
];
const otherMemo = new Map();

/** Yearly country files of the other sensors, kept in evidence-lab/cache/firms/. Returns [{name, rows, source}]. */
async function otherFires(year, country = "Thailand") {
  const memoKey = `${year}|${country}`;
  if (otherMemo.has(memoKey)) return otherMemo.get(memoKey);
  const out = [];
  for (const sensor of OTHER_SENSORS) {
    const url = `https://firms.modaps.eosdis.nasa.gov/data/country/${sensor.key}/${year}/${sensor.key}_${year}_${country}.csv`;
    const file = path.join(CACHE, "firms", `${sensor.key}_${year}_${country}.csv`);
    if (!fs.existsSync(file)) {
      const buf = await net(`FIRMS ${sensor.name} download`, async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`status ${res.status}`);
        const b = Buffer.from(await res.arrayBuffer());
        if (!b.subarray(0, 200).toString("utf8").startsWith("latitude,longitude,")) throw new Error("not a FIRMS file");
        return b;
      }, { timeoutMs: 300000 });
      writeFile(file, buf);
    }
    const raw = fs.readFileSync(file);
    const [head, ...lines] = raw.toString("utf8").trim().split(/\r?\n/);
    const cols = head.split(",");
    const at = (n) => cols.indexOf(n);
    const [la, lo, d, t, c, f, sc, tr, sat] = ["latitude", "longitude", "acq_date", "acq_time", "confidence", "frp", "scan", "track", "satellite"].map(at);
    const rows = lines.map((r) => {
      const v = r.split(",");
      return { lat: +v[la], lon: +v[lo], date: v[d], time: v[t], confidence: v[c], frp: +v[f], scan: +v[sc], track: +v[tr], sensor: sensor.label(v[sat]) };
    });
    out.push({ name: sensor.name, rows, source: { name: `NASA FIRMS ${sensor.name} ${year} ${country}`, url, retrieved_at: fs.statSync(file).mtime.toISOString(), sha256: lib.sha256(raw), note: "Context only. The rule does not count these detections." } });
  }
  otherMemo.set(memoKey, out);
  return out;
}

module.exports = { LAB, ROOT, CACHE, OUT, OFFLINE, assertInsideLab, writeFile, writeJson, net, readBox, imageInfo, scenes, fires, otherFires, stats, hex, sleep, FIRMS_URL };
