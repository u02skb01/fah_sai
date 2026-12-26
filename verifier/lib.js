// Satellite helpers in plain JavaScript (no native binaries).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const proj4 = require("proj4");
const { fromUrl } = require("geotiff");

const RAW = path.join(__dirname, "..", "data", "raw");
const UTM47 = "+proj=utm +zone=47 +datum=WGS84 +units=m +no_defs";
const toUtm = (lon, lat) => proj4("EPSG:4326", UTM47, [lon, lat]);
const sha256 = (buf) => "0x" + crypto.createHash("sha256").update(buf).digest("hex");

/** NASA FIRMS yearly country file (VIIRS S-NPP), cached in data/raw. */
async function fires(year, country = "Thailand") {
  const file = path.join(RAW, `viirs-snpp_${year}_${country}.csv`);
  if (!fs.existsSync(file)) {
    const url = `https://firms.modaps.eosdis.nasa.gov/data/country/viirs-snpp/${year}/viirs-snpp_${year}_${country}.csv`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`FIRMS download failed: ${res.status}`);
    fs.mkdirSync(RAW, { recursive: true });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const [head, ...rows] = fs.readFileSync(file, "utf8").trim().split(/\r?\n/);
  const cols = head.split(",");
  const at = (name) => cols.indexOf(name);
  const [la, lo, d, t, c, f] = ["latitude", "longitude", "acq_date", "acq_time", "confidence", "frp"].map(at);
  return rows.map((r) => {
    const v = r.split(",");
    return { lat: +v[la], lon: +v[lo], date: v[d], time: v[t], confidence: v[c], frp: +v[f] };
  });
}

/** Read one band over a UTM box [minX, minY, maxX, maxY]. */
async function readBox(url, box) {
  const image = await (await fromUrl(url)).getImage();
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  const window = [
    Math.round((box[0] - ox) / rx),
    Math.round((box[3] - oy) / ry),
    Math.round((box[2] - ox) / rx),
    Math.round((box[1] - oy) / ry),
  ];
  if (window[0] < 0 || window[1] < 0 || window[2] > image.getWidth() || window[3] > image.getHeight()) return null;
  const data = await image.readRasters({ window, interleave: true });
  return { data, width: window[2] - window[0], height: window[3] - window[1] };
}

/** Free, keyless Sentinel-2 L2A search. */
async function scenes(lon, lat, start, end, maxCloud = 40) {
  const res = await fetch("https://earth-search.aws.element84.com/v1/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      collections: ["sentinel-2-l2a"],
      intersects: { type: "Point", coordinates: [lon, lat] },
      datetime: `${start}T00:00:00Z/${end}T23:59:59Z`,
      limit: 200,
      query: { "eo:cloud_cover": { lt: maxCloud } },
    }),
  });
  if (!res.ok) throw new Error(`Sentinel-2 search failed: ${res.status}`);
  const seen = new Set();
  return (await res.json()).features
    .filter((f) => f.properties["proj:code"] === "EPSG:32647" || f.properties["proj:epsg"] === 32647)
    .sort((a, b) => a.properties.datetime.localeCompare(b.properties.datetime))
    .filter((f) => {
      const day = f.properties.datetime.slice(0, 10);
      return seen.has(day) ? false : seen.add(day);
    });
}

module.exports = { fires, readBox, scenes, toUtm, sha256, RAW };
