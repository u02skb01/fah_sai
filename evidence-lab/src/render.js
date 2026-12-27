"use strict";
// PNG chips. Every picture is computed from band values; no index is ever derived from an RGB picture.
// The functions return PNG bytes and write nothing.
const { PNG } = require("pngjs");

const hexColor = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

// Viridis: perceptually even and readable with the common forms of colour blindness.
const VIRIDIS = ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#fde725"].map(fromHex);
// ColorBrewer PuOr, purple (burn ratio rose) to orange-brown (burn ratio fell). Colour-blind safe.
const PUOR = ["#2d004b", "#542788", "#8073ac", "#b2abd2", "#d8daeb", "#f7f7f7", "#fee0b6", "#fdb863", "#e08214", "#b35806", "#7f3b08"].map(fromHex);
const NO_DATA = [128, 128, 128];
const NO_DATA_STRIPE = [88, 88, 88];
const OUTLINE = [255, 220, 0];

const NBR_RANGE = [-0.5, 0.9];
const DNBR_RANGE = [-0.6, 0.6];
// One fixed stretch for every false-colour chip, in surface reflectance (0 to 1). Never fitted to an image.
const FALSECOLOR_STRETCH = { red: { band: "swir22", min: 0.0, max: 0.4 }, green: { band: "nir08", min: 0.0, max: 0.5 }, blue: { band: "red", min: 0.0, max: 0.25 } };

function ramp(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return [0, 1, 2].map((c) => Math.round(stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f));
}
const rampStops = (stops, [min, max]) => stops.map((c, i) => [+(min + ((max - min) * i) / (stops.length - 1)).toFixed(3), hexColor(c)]);

/**
 * Paints a grid of cells, each `scale` output pixels wide (nearest neighbour), then the plot outline.
 * colorAt(i) returns [r, g, b], or null for "no clear value" (drawn as striped grey).
 * `plot` = {x0, y0, x1, y1} in source cells; the outline is drawn just outside it, so no plot cell is covered.
 */
function paint(width, height, scale, colorAt, plot) {
  const png = new PNG({ width: width * scale, height: height * scale });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const c = colorAt(Math.floor(y / scale) * width + Math.floor(x / scale)) || ((x + y) % 6 < 2 ? NO_DATA_STRIPE : NO_DATA);
      const dst = (y * png.width + x) * 4;
      png.data[dst] = c[0];
      png.data[dst + 1] = c[1];
      png.data[dst + 2] = c[2];
      png.data[dst + 3] = 255;
    }
  }
  if (plot) {
    const [l, t, r, b] = [plot.x0 * scale, plot.y0 * scale, plot.x1 * scale - 1, plot.y1 * scale - 1];
    const ring = (d, color) => {
      for (let x = l - d; x <= r + d; x++) for (const y of [t - d, b + d]) put(png, x, y, color);
      for (let y = t - d; y <= b + d; y++) for (const x of [l - d, r + d]) put(png, x, y, color);
    };
    ring(1, OUTLINE);
    ring(2, OUTLINE);
    ring(3, [0, 0, 0]);
  }
  return PNG.sync.write(png);
}
function put(png, x, y, c) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const dst = (y * png.width + x) * 4;
  png.data[dst] = c[0];
  png.data[dst + 1] = c[1];
  png.data[dst + 2] = c[2];
  png.data[dst + 3] = 255;
}

/**
 * True colour from the 10 m `visual` asset. This is the loop of picture() in verifier/check.js, unchanged,
 * so the bytes can be compared with the committed before.png and after.png.
 * `v` = {data (RGB interleaved), width, height}; `plotWidthM` = 400.
 */
function truecolor(v, plotWidthM) {
  const zoom = 4;
  const png = new PNG({ width: v.width * zoom, height: v.height * zoom });
  const edge = [40, 40 + plotWidthM / 10]; // plot outline, in 10 m pixels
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
  return PNG.sync.write(png);
}

/** Surface reflectance (0 to 1) from the stored integers. Same offset rule as the burn ratio. */
const reflectance = (dn, boaOffsetApplied) => (dn === 0 ? NaN : Math.max(dn + (boaOffsetApplied ? 0 : -1000), 1) / 10000);

/** Mean of each 2 by 2 block: the 10 m red band brought to the 20 m grid of the infrared bands. */
function halve(data, width, height) {
  const w = width / 2, h = height / 2;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 2 * y * width + 2 * x;
      out[y * w + x] = (data[i] + data[i + 1] + data[i + width] + data[i + width + 1]) / 4;
    }
  return out;
}

/**
 * False colour: red = swir22, green = nir08, blue = red band, all 20 m, fixed linear stretch.
 * swir, nir: {data, width, height} at 20 m. red10: {data, width, height} at 10 m (twice the size).
 */
function falsecolor({ swir, nir, red10, boaOffsetApplied, plot, scale = 8 }) {
  const red20 = halve(red10.data, red10.width, red10.height);
  const s = FALSECOLOR_STRETCH;
  const byte = (v, { min, max }) => Math.round(255 * Math.min(1, Math.max(0, (v - min) / (max - min))));
  return paint(swir.width, swir.height, scale, (i) => {
    const r = reflectance(swir.data[i], boaOffsetApplied);
    const g = reflectance(nir.data[i], boaOffsetApplied);
    const b = red20[i] === 0 ? NaN : Math.max(red20[i] + (boaOffsetApplied ? 0 : -1000), 1) / 10000;
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null; // no data in the tile here
    return [byte(r, s.red), byte(g, s.green), byte(b, s.blue)];
  }, plot);
}

/** Burn ratio on the fixed ramp. `nbr` is a Float32Array with NaN where the pixel is not clear. */
function nbrChip({ nbr, width, height, plot, scale = 8 }) {
  const [min, max] = NBR_RANGE;
  return paint(width, height, scale, (i) => (Number.isNaN(nbr[i]) ? null : ramp(VIRIDIS, (nbr[i] - min) / (max - min))), plot);
}

/** Change in burn ratio, before minus after, on the fixed diverging ramp. */
function dnbrChip({ before, after, width, height, plot, scale = 8 }) {
  const [min, max] = DNBR_RANGE;
  return paint(width, height, scale, (i) => {
    if (Number.isNaN(before[i]) || Number.isNaN(after[i])) return null;
    return ramp(PUOR, (before[i] - after[i] - min) / (max - min));
  }, plot);
}

const NO_DATA_LEGEND = { color: hexColor(NO_DATA), pattern: "striped", meaning: "cloud, shadow or no data: no value" };
const LEGENDS = {
  falsecolor: {
    type: "linear_stretch",
    unit: "surface reflectance, 0 to 1",
    fixed: true,
    channels: FALSECOLOR_STRETCH,
    note: "The same stretch is used for every date and every plot, so pictures can be compared.",
  },
  nbr: { type: "ramp", name: "viridis", quantity: "Normalised Burn Ratio", min: NBR_RANGE[0], max: NBR_RANGE[1], stops: rampStops(VIRIDIS, NBR_RANGE), no_data: NO_DATA_LEGEND },
  dnbr: (rules) => ({
    type: "diverging",
    name: "PuOr",
    quantity: "Burn ratio before minus burn ratio after",
    min: DNBR_RANGE[0],
    max: DNBR_RANGE[1],
    stops: rampStops(PUOR, DNBR_RANGE),
    threshold: rules.scarDrop,
    threshold_note: `A pixel counts toward the scar share if the burn ratio fell by ${rules.scarDrop} or more and ended at ${rules.scarMaxAfter.toFixed(2)} or lower. No severity classes are shown: published classes were set on forest fires, not crop residue.`,
    no_data: NO_DATA_LEGEND,
  }),
};

module.exports = { truecolor, falsecolor, nbrChip, dnbrChip, halve, reflectance, ramp, paint, LEGENDS, NBR_RANGE, DNBR_RANGE, FALSECOLOR_STRETCH, VIRIDIS, PUOR };
