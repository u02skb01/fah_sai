// Finds candidate demo plots: 400 m cropland squares near Mae Chaem with and without 2025 fires.
const { fromUrl } = require("geotiff");
const { fires } = require("./lib");

const BOX = [98.2, 18.3, 98.6, 18.8]; // lon/lat
const STEP = 0.004;

(async () => {
  const all = (await fires(2025)).filter((f) => f.date >= "2025-01-01" && f.date <= "2025-05-31");
  // ESA WorldCover 2021, 10 m; class 40 = cropland
  const url = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N18E096_Map.tif";
  const image = await (await fromUrl(url)).getImage();
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  const window = [(BOX[0] - ox) / rx, (BOX[3] - oy) / ry, (BOX[2] - ox) / rx, (BOX[1] - oy) / ry].map(Math.round);
  const cover = await image.readRasters({ window, interleave: true });
  const width = window[2] - window[0];
  const n = Math.round(STEP / rx);
  const cells = [];
  for (let y = 0; y + n <= window[3] - window[1]; y += n) {
    for (let x = 0; x + n <= width; x += n) {
      let crop = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (cover[(y + j) * width + x + i] === 40) crop++;
      if (crop / (n * n) < 0.5) continue;
      const lon = BOX[0] + (x + n / 2) * rx;
      const lat = BOX[3] + (y + n / 2) * ry;
      const km = (f) => Math.hypot((f.lon - lon) * 105.5, (f.lat - lat) * 110.7);
      const inside = all.filter((f) => km(f) < 0.3).length;
      const near = all.filter((f) => km(f) < 1.5).length;
      cells.push({ lon: +lon.toFixed(5), lat: +lat.toFixed(5), crop: +(crop / (n * n)).toFixed(2), inside, near });
    }
  }
  console.log("cropland cells:", cells.length);
  console.log("most fires:", cells.slice().sort((a, b) => b.inside - a.inside).slice(0, 6));
  console.log("no fires within 1.5 km:", cells.filter((c) => c.near === 0).sort((a, b) => b.crop - a.crop).slice(0, 6));
})();
