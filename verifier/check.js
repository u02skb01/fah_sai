// Checks one plot for burning and writes an evidence file.
// Usage: node verifier/check.js data/private/village-a.json
//
// The rules below decide the result. No AI is involved in this step.
//   burned  = a NASA fire point on the plot AND a Sentinel-2 burn scar at about the same time
//   clean   = no fire point and no burn scar
//   unclear = anything else, or too few clear images. A person must look before any report is made.
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const { fires, readBox, scenes, toUtm, sha256 } = require("./lib");

const RULES = {
  halfWidthM: 200, // plot is a 400 m square
  fireRadiusM: 390, // half the plot plus half a 375 m fire pixel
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

async function nbr(scene, box) {
  const [nir, swir, scl] = await Promise.all(
    ["nir08", "swir22", "scl"].map((k) => readBox(scene.assets[k].href, box))
  );
  if (!nir || !swir || !scl) return null;
  const offset = scene.properties["earthsearch:boa_offset_applied"] ? 0 : -1000;
  const out = new Float32Array(nir.data.length).fill(NaN);
  let clear = 0;
  for (let i = 0; i < out.length; i++) {
    if (!CLEAR.has(scl.data[i]) || nir.data[i] === 0 || swir.data[i] === 0) continue;
    const n = Math.max(nir.data[i] + offset, 1);
    const s = Math.max(swir.data[i] + offset, 1);
    out[i] = (n - s) / (n + s);
    clear++;
  }
  return { nbr: out, clearShare: clear / out.length };
}

async function picture(scene, box, file) {
  const wide = [box[0] - 400, box[1] - 400, box[2] + 400, box[3] + 400];
  const v = await readBox(scene.assets.visual.href, wide);
  if (!v) return null;
  const zoom = 4;
  const png = new PNG({ width: v.width * zoom, height: v.height * zoom });
  const edge = [40, 40 + (box[2] - box[0]) / 10]; // plot outline, in 10 m pixels
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const px = Math.floor(x / zoom), py = Math.floor(y / zoom);
      const src = (py * v.width + px) * 3, dst = (y * png.width + x) * 4;
      const inX = px >= edge[0] && px <= edge[1], inY = py >= edge[0] && py <= edge[1];
      const line = (inY && (px === edge[0] || px === edge[1])) || (inX && (py === edge[0] || py === edge[1]));
      for (let c = 0; c < 3; c++) png.data[dst + c] = line ? [255, 220, 0][c] : v.data[src + c];
      png.data[dst + 3] = 255;
    }
  }
  const buf = PNG.sync.write(png);
  fs.writeFileSync(file, buf);
  return { file: path.basename(file), date: scene.properties.datetime.slice(0, 10), sha256: sha256(buf) };
}

async function check(plotFile) {
  const raw = fs.readFileSync(plotFile);
  const plot = JSON.parse(raw);
  const [cx, cy] = toUtm(plot.lon, plot.lat).map((v) => Math.round(v / 20) * 20);
  const h = RULES.halfWidthM;
  const box = [cx - h, cy - h, cx + h, cy + h];

  const points = (await fires(+plot.seasonStart.slice(0, 4))).filter((f) => {
    if (f.date < plot.seasonStart || f.date > plot.seasonEnd) return false;
    const [x, y] = toUtm(f.lon, f.lat);
    return Math.max(Math.abs(x - cx), Math.abs(y - cy)) <= RULES.fireRadiusM;
  });

  const used = [];
  for (const scene of await scenes(plot.lon, plot.lat, plot.seasonStart, plot.seasonEnd)) {
    const r = await nbr(scene, box);
    if (r && r.clearShare >= RULES.minClearShare) used.push({ scene, date: scene.properties.datetime.slice(0, 10), ...r });
  }

  let scar = null;
  for (let i = 1; i < used.length; i++) {
    const a = used[i - 1], b = used[i];
    if (days(a.date, b.date) > RULES.maxGapDays) continue;
    let hit = 0, both = 0;
    for (let p = 0; p < a.nbr.length; p++) {
      if (Number.isNaN(a.nbr[p]) || Number.isNaN(b.nbr[p])) continue;
      both++;
      if (a.nbr[p] - b.nbr[p] >= RULES.scarDrop && b.nbr[p] <= RULES.scarMaxAfter) hit++;
    }
    const share = both ? hit / both : 0;
    if (!scar || share > scar.share) scar = { share, a, b };
  }

  const hasScar = !!scar && scar.share >= RULES.scarShare;
  const matched = hasScar
    ? points.filter((f) => f.date >= scar.a.date && f.date <= scar.b.date || Math.min(days(f.date, scar.a.date), days(f.date, scar.b.date)) <= RULES.matchDays)
    : [];
  const enough = used.length >= RULES.minImages;
  const result = hasScar && matched.length ? "burned" : enough && !hasScar && !points.length ? "clean" : "unclear";

  const dir = path.join(__dirname, "..", "evidence", plot.id);
  fs.mkdirSync(dir, { recursive: true });
  const images = [];
  if (scar) {
    images.push(await picture(scar.a.scene, box, path.join(dir, "before.png")));
    images.push(await picture(scar.b.scene, box, path.join(dir, "after.png")));
  }
  const evidence = {
    notice: "Early prototype. Real satellite data, invented village. This does not describe any real farmer.",
    // exact location stays private; plotHash commits to the private file, which holds a random salt
    plot: { id: plot.id, name: plot.name, area: plot.area, seasonStart: plot.seasonStart, seasonEnd: plot.seasonEnd, plotHash: sha256(raw) },
    result,
    firePoints: points.map((f) => ({ date: f.date, time: f.time, confidence: f.confidence, frp: f.frp })),
    burnScar: scar && { sharePct: +(scar.share * 100).toFixed(1), before: scar.a.date, after: scar.b.date, found: hasScar },
    imagesUsed: used.map((u) => u.date),
    images: images.filter(Boolean),
    rules: RULES,
    sources: ["NASA FIRMS VIIRS S-NPP", "Copernicus Sentinel-2 L2A via Earth Search"],
  };
  const text = JSON.stringify(evidence, null, 2) + "\n";
  fs.writeFileSync(path.join(dir, "evidence.json"), text);
  return { ...evidence, evidenceHash: sha256(Buffer.from(text)) };
}

module.exports = { check };
if (require.main === module) {
  check(process.argv[2]).then((e) =>
    console.log(JSON.stringify({ id: e.plot.id, result: e.result, fires: e.firePoints.map((f) => f.date), scar: e.burnScar, images: e.imagesUsed.length, hash: e.evidenceHash }, null, 1))
  );
}
