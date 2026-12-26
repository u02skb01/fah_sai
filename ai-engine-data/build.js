// Builds the AI engine's input data for Village A and Village B from public satellite data.
// Usage: node build.js private/village-b.json     (plot file: id, lat, lon, seasonStart, seasonEnd)
// Exact locations stay in private/. Nothing written elsewhere holds coordinates, exact fire times or fire power,
// because those can be matched to the public fire list to find the field.
const fs = require("fs"), path = require("path");
const REPO = [path.join(__dirname, ".."), path.join(__dirname, "..", "fah_sai")].find((d) => fs.existsSync(path.join(d, "verifier", "lib.js")));
const { fires, readBox, scenes, toUtm, sha256 } = require(path.join(REPO, "verifier", "lib.js"));
const { PNG } = require(path.join(REPO, "node_modules", "pngjs"));
// Same thresholds as fah_sai/verifier/check.js and the juror policy
const R = { half: 200, fireM: 390, drop: 0.27, after: 0.1, share: 0.2, clear: 0.8, minImages: 6, maxGap: 35, match: 20 };
const OK = new Set([4, 5, 6, 7]);
const gap = (a, b) => Math.abs(new Date(a) - new Date(b)) / 864e5;
const med = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
// The catalogue's "boa_offset_applied" flag is wrong for some 2025 images: it says false on images that are already corrected.
// Correcting twice exaggerates burn-like change. Uncorrected values can't go below 1000, so read the pixels instead of the flag.
const offset = (...bands) => { let m = Infinity; for (const b of bands) for (const v of b.data) if (v > 0 && v < m) m = v; return m >= 1000 ? -1000 : 0; };
const r3 = (v) => (v === null ? "" : v.toFixed(3));
async function pool(xs, n, f) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]); } })); return out; }

// 1.2 km square at 20 m = 60 x 60 pixels. The plot is the middle 20 x 20.
const inPlot = (i) => { const x = i % 60, y = (i / 60) | 0; return x >= 20 && x < 40 && y >= 20 && y < 40; };
async function measure(scene, wide) {
  const [red, nir, s16, s22, scl] = await Promise.all(["red", "nir08", "swir16", "swir22", "scl"].map((k) => readBox(scene.assets[k].href, wide)));
  if (!red || !nir || !s16 || !s22 || !scl) return null;
  const off = offset(red, nir, s22);
  const px = { nbr: [], nbr2: [], ndvi: [] }; let clear = 0;
  for (let i = 0; i < 3600; i++) {
    const ok = OK.has(scl.data[i]) && nir.data[i] && s22.data[i];
    if (ok && inPlot(i)) clear++;
    if (!ok) { px.nbr.push(NaN); px.nbr2.push(NaN); px.ndvi.push(NaN); continue; }
    const x = (i % 60) * 2, y = ((i / 60) | 0) * 2, at = (a, b) => red.data[(y + b) * 120 + x + a];
    const v = (n) => Math.max(n + off, 1), rd = v((at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4), n = v(nir.data[i]), a = v(s16.data[i]), b = v(s22.data[i]);
    px.nbr.push((n - b) / (n + b)); px.nbr2.push((a - b) / (a + b)); px.ndvi.push((n - rd) / (n + rd));
  }
  return { scene, date: scene.properties.datetime.slice(0, 10), clear: clear / 400, ...px };
}
function scarred(a, b, plot) { let h = 0, t = 0; for (let i = 0; i < 3600; i++) { if (inPlot(i) !== plot || Number.isNaN(a.nbr[i]) || Number.isNaN(b.nbr[i])) continue; t++; if (a.nbr[i] - b.nbr[i] >= R.drop && b.nbr[i] <= R.after) h++; } return t ? h / t : null; }
function save(file, w, h, zoom, rgb) {
  const p = new PNG({ width: w * zoom, height: h * zoom });
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) { const s = ((y / zoom) | 0) * w + ((x / zoom) | 0), d = (y * p.width + x) * 4, c = rgb(s); p.data[d] = c[0]; p.data[d + 1] = c[1]; p.data[d + 2] = c[2]; p.data[d + 3] = 255; }
  const buf = PNG.sync.write(p); fs.writeFileSync(file, buf); return sha256(buf);
}
(async () => {
  const plot = JSON.parse(fs.readFileSync(process.argv[2])), dir = path.join(__dirname, plot.id);
  fs.rmSync(path.join(dir, "images"), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, "images"), { recursive: true });
  const [cx, cy] = toUtm(plot.lon, plot.lat).map((v) => Math.round(v / 20) * 20), wide = [cx - 600, cy - 600, cx + 600, cy + 600];
  const season = (await fires(+plot.seasonStart.slice(0, 4))).filter((f) => f.date >= plot.seasonStart && f.date <= plot.seasonEnd)
    .map((f) => { const [x, y] = toUtm(f.lon, f.lat); return { ...f, m: Math.max(Math.abs(x - cx), Math.abs(y - cy)) }; });
  const on = season.filter((f) => f.m <= R.fireM), near = season.filter((f) => f.m > R.fireM && f.m <= 3000);
  const all = await scenes(plot.lon, plot.lat, plot.seasonStart, plot.seasonEnd);
  const got = (await pool(all, 8, (s) => measure(s, wide))).filter(Boolean), used = got.filter((g) => g.clear >= R.clear);
  let best = null; const rows = [];
  used.forEach((b, i) => {
    const a = used[i - 1], ok = a && gap(a.date, b.date) <= R.maxGap, share = ok ? scarred(a, b, true) : null, around = ok ? scarred(a, b, false) : null;
    if (ok && (!best || share > best.share)) best = { share, around, a, b, i };
    const m = (k, p) => r3(med(b[k].filter((_, j) => inPlot(j) === p)));
    rows.push([b.date, (b.clear * 100).toFixed(0), m("nbr", true), m("nbr2", true), m("ndvi", true), m("nbr", false), m("nbr2", false), m("ndvi", false), share === null ? "" : (share * 100).toFixed(1), around === null ? "" : (around * 100).toFixed(1)].join(","));
  });
  // Second measure: last clear image before the first fire date against the "after" image
  const pre = on.length ? used.filter((u) => u.date < on[0].date).pop() : null;
  const across = pre && gap(pre.date, best.b.date) <= R.maxGap ? { plotPct: +(scarred(pre, best.b, true) * 100).toFixed(1), surroundingsPct: +(scarred(pre, best.b, false) * 100).toFixed(1), before: pre.date, after: best.b.date } : null;
  const has = best.share >= R.share, hit = has ? on.filter((f) => (f.date >= best.a.date && f.date <= best.b.date) || Math.min(gap(f.date, best.a.date), gap(f.date, best.b.date)) <= R.match) : [];
  const result = has && hit.length ? "burned" : used.length >= R.minImages && !has && !on.length ? "clean" : "unclear";
  fs.writeFileSync(path.join(dir, "plot-history.csv"), "date,clear_pct,plot_nbr,plot_nbr2,plot_ndvi,around_nbr,around_nbr2,around_ndvi,plot_scar_pct,around_scar_pct\n" + rows.join("\n") + "\n");
  const pics = [["start", used[0]], ["before-fire", pre && pre.date !== best.a.date ? pre : null], ["before", best.a], ["after", best.b], ["later", used.find((u) => gap(u.date, best.b.date) >= 15 && u.date > best.b.date)], ["end", used[used.length - 1]]].filter((p, i, l) => p[1] && l.findIndex((q) => q[1] === p[1]) === i);
  const images = [];
  for (const [role, u] of pics) {
    const v = await readBox(u.scene.assets.visual.href, wide), [b22, b8, b4] = await Promise.all(["swir22", "nir08", "red"].map((k) => readBox(u.scene.assets[k].href, wide)));
    const off = offset(b4, b8, b22), st = (n, max) => Math.max(0, Math.min(255, Math.round(((n + off) / max) * 255)));
    const tc = `${role}-colour.png`, ir = `${role}-infrared.png`;
    images.push({ role, view: "true colour", file: "images/" + tc, date: u.date, sha256: save(path.join(dir, "images", tc), 120, 120, 6, (s) => [v.data[s * 3], v.data[s * 3 + 1], v.data[s * 3 + 2]]) });
    images.push({ role, view: "infrared (B12, B8A, B4)", file: "images/" + ir, date: u.date, sha256: save(path.join(dir, "images", ir), 60, 60, 12, (s) => { const x = s % 60, y = (s / 60) | 0; return [st(b22.data[s], 4500), st(b8.data[s], 4500), st(b4.data[(y * 2) * 120 + x * 2], 3000)]; }) });
  }
  const local = (f) => { const h = +f.time.slice(0, 2) + 7; return { date: h >= 24 ? new Date(+new Date(f.date) + 864e5).toISOString().slice(0, 10) : f.date, part: h % 24 >= 6 && h % 24 < 18 ? "day" : "night" }; };
  const json = (n, o) => fs.writeFileSync(path.join(dir, n), JSON.stringify(o, null, 2) + "\n");
  json("evidence.json", {
    notice: "Real public satellite data for an anonymous field. The village, its people and its agreement are invented.",
    village: plot.id, area: "Chiang Mai province", farmlandPct: plot.farmlandPct, period: { start: plot.seasonStart, end: plot.seasonEnd }, plotSizeM: 400,
    ruleResult: result,
    firePoints: { onPlot: on.map((f) => ({ ...local(f), confidence: { l: "low", n: "nominal", h: "high" }[f.confidence] })), searchM: R.fireM },
    burnScar: { plotPct: +(best.share * 100).toFixed(1), surroundingsPct: +(best.around * 100).toFixed(1), before: best.a.date, after: best.b.date, limitPct: 20, acrossFireDate: across },
    coverage: { satelliteImages: all.length, usable: used.length, needed: R.minImages, longestGapDays: Math.max(...used.slice(1).map((u, i) => gap(u.date, used[i].date))) },
    images, imageArea: { sizeM: 1200, plotBox: [1 / 3, 1 / 3, 2 / 3, 2 / 3].map((n) => +n.toFixed(3)), note: "Images are unmarked. plotBox is left, top, right, bottom, for code only: don't send it to the image model" },
    sources: ["NASA FIRMS VIIRS S-NPP", "Copernicus Sentinel-2 L2A via Element 84 Earth Search"],
  });
  console.log(plot.id, result, "fires", on.length, "nearby", near.length, "scar", (best.share * 100).toFixed(1), "around", (best.around * 100).toFixed(1), best.a.date, best.b.date, "usable", used.length + "/" + all.length, "ndvi", rows.map((r) => r.split(",")[4]).join(" "));
})().catch((e) => { console.error("FAILED", e); process.exit(1); });
