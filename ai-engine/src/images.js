import { PNG } from "pngjs";

export const VIEW = 840; // pixels. The model answers in pixels of this size, so it must not be resized again.

// Smoothly enlarges a region of an image. box is left, top, right, bottom as fractions.
export function enlarge(png, box = [0, 0, 1, 1], size = VIEW) {
  const out = new PNG({ width: size, height: size });
  const [l, t, r, b] = box;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = Math.min(Math.max((l + ((x + 0.5) / size) * (r - l)) * png.width - 0.5, 0), png.width - 1);
    const fy = Math.min(Math.max((t + ((y + 0.5) / size) * (b - t)) * png.height - 0.5, 0), png.height - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, png.width - 1), y1 = Math.min(y0 + 1, png.height - 1), dx = fx - x0, dy = fy - y0;
    for (let c = 0; c < 4; c++) {
      const p = (X, Y) => png.data[(Y * png.width + X) * 4 + c];
      out.data[(y * size + x) * 4 + c] = Math.round((p(x0, y0) * (1 - dx) + p(x1, y0) * dx) * (1 - dy) + (p(x0, y1) * (1 - dx) + p(x1, y1) * dx) * dy);
    }
  }
  return out;
}
export const toBase64 = (png) => PNG.sync.write(png).toString("base64");

export const brightness = (png, box) => {
  let sum = 0, n = 0;
  for (let y = Math.floor(box[1] * png.height); y < Math.ceil(box[3] * png.height); y++)
    for (let x = Math.floor(box[0] * png.width); x < Math.ceil(box[2] * png.width); x++) {
      const i = (y * png.width + x) * 4;
      sum += (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3; n++;
    }
  return n ? sum / n : 0;
};
// Share of box a that lies inside box b
export const overlap = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? (w * h) / ((a[2] - a[0]) * (a[3] - a[1])) : 0;
};
