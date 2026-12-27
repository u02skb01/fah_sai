"use strict";
// Helpers for figures.js: SVG text and layout, dates, picture embedding, and a guarded writer.
// Nothing here computes a value that is not in the JSON; it only places and labels.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { PNG } = require("pngjs");

const LAB = path.resolve(__dirname, "..");
const OUT = path.join(LAB, "out");
const W = 1200; // design width; no text is smaller than 16 px at this width
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const WATERMARK = "DEVELOPMENT FIXTURE, NOT A RESULT";

// Light surface, dark inks. Blue and orange are the two series colours (checked with the dataviz palette
// validator: colour-blind separation passes; orange is under 3:1 on white, so it is always labelled).
const C = {
  surface: "#ffffff",
  panel: "#f6f6f6",
  ink: "#191919",
  ink2: "#4d4d4d",
  muted: "#8a8a8a",
  grid: "#e4e4e4",
  axis: "#9a9a9a",
  blue: "#257de0",
  blueLight: "#9dc8f7",
  bluePale: "#dbe9fb",
  orange: "#f47230",
  orangeDark: "#c44e0d",
  greyBar: "#b4bcc6",
  gap: "#efefef",
  mapDot: "#ffd21f",
  warn: "#b00020",
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r1 = (v) => +v.toFixed(1);

// ---- text ----
function charW(ch) {
  if (ch === " ") return 0.28;
  if ("iljI.,:;'|!".includes(ch)) return 0.27;
  if ('ftr()[]-"/'.includes(ch)) return 0.36;
  if ("mwMW@%".includes(ch)) return 0.88;
  if (ch >= "A" && ch <= "Z") return 0.68;
  if (ch >= "0" && ch <= "9") return 0.6;
  return 0.55;
}
/** Rough width of a string in px. A little generous on purpose, so wrapped text does not run past its box. */
const textWidth = (s, size, bold) => [...String(s)].reduce((a, c) => a + charW(c), 0) * size * (bold ? 1.07 : 1);

function wrap(s, size, maxW, bold) {
  const lines = [];
  let line = "";
  for (const word of String(s).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > maxW) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function text(x, y, s, o = {}) {
  const { size = 16, fill = C.ink, anchor = "start", bold = false, halo = false, cls = null, rotate = null } = o;
  const attrs = [
    `x="${r1(x)}"`,
    `y="${r1(y)}"`,
    `font-size="${size}"`,
    `fill="${fill}"`,
    anchor !== "start" ? `text-anchor="${anchor}"` : "",
    bold ? 'font-weight="700"' : "",
    halo ? `stroke="${C.surface}" stroke-width="5" stroke-linejoin="round" paint-order="stroke"` : "",
    cls ? `class="${cls}"` : "",
    rotate !== null ? `transform="rotate(${rotate} ${r1(x)} ${r1(y)})"` : "",
  ].filter(Boolean);
  return `<text ${attrs.join(" ")}>${esc(s)}</text>`;
}

/** Wrapped text. Returns the SVG and the y of the next free baseline. */
function block(x, y, s, o = {}) {
  const { size = 16, maxW = W - 80, lineH = Math.round(size * 1.38), bold = false } = o;
  const lines = wrap(s, size, maxW, bold);
  return { svg: lines.map((l, i) => text(x, y + i * lineH, l, o)).join("\n"), y: y + lines.length * lineH, lines: lines.length };
}

// ---- numbers and dates ----
const MINUS = "\u2212";
const num = (v, dp = 2) => (v < 0 ? MINUS : "") + Math.abs(v).toFixed(dp);
const trim = (v) => (v < 0 ? MINUS : "") + String(Math.abs(+v.toFixed(3)));
const pct = (share) => {
  const p = share * 100;
  return (p !== 0 && Math.abs(p) < 1 ? p.toFixed(2) : p.toFixed(1)) + "%";
};
const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayNum = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);
const isoDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => dayNum(b) - dayNum(a);
const dayShort = (d) => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]}`;
const dayLong = (d) => `${dayShort(d)} ${d.slice(0, 4)}`;
/** "1 Jan to 31 May 2025", or both years when they differ. */
const dayRange = (a, b) => `${a.slice(0, 4) === b.slice(0, 4) ? dayShort(a) : dayLong(a)} to ${dayLong(b)}`;
/** First day of each month that falls inside [start, end]. */
function monthStarts(start, end) {
  const out = [];
  let y = +start.slice(0, 4), m = +start.slice(5, 7);
  for (;;) {
    const d = `${y}-${String(m).padStart(2, "0")}-01`;
    if (d > end) break;
    if (d >= start) out.push(d);
    if (++m > 12) (m = 1), y++;
  }
  return out;
}
function niceCeil(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

// ---- document frame ----
function header(title, subtitle, o = {}) {
  const t = block(40, 48, title, { size: 28, bold: true, lineH: 35, maxW: W - 80 });
  let y = t.y - 35 + 30;
  let svg = t.svg;
  for (const s of [].concat(subtitle || [])) {
    const b = block(40, y, s, { size: o.subSize || 18, fill: C.ink2, maxW: W - 80, lineH: 25 });
    svg += "\n" + b.svg;
    y = b.y;
  }
  return { svg, y: y - 25 + 8 }; // y: bottom of the last line of the header
}

function footer(yTop, s) {
  const b = block(40, yTop + 18, s, { size: 16, fill: C.ink2, maxW: W - 80, lineH: 22 });
  return { svg: `<line x1="40" x2="${W - 40}" y1="${yTop}" y2="${yTop}" stroke="${C.grid}" stroke-width="1"/>\n${b.svg}`, height: b.lines * 22 + 14 };
}

function watermark(height) {
  const n = Math.max(1, Math.round(height / 460));
  const out = [];
  for (let i = 0; i < n; i++) {
    const cy = (height * (i + 0.5)) / n;
    out.push(
      `<text class="fixture-watermark" x="${W / 2}" y="${r1(cy)}" text-anchor="middle" dominant-baseline="middle" font-size="50" font-weight="800" fill="${C.warn}" fill-opacity="0.5" stroke="${C.surface}" stroke-opacity="0.7" stroke-width="5" paint-order="stroke" transform="rotate(-18 ${W / 2} ${r1(cy)})">${WATERMARK}</text>`
    );
  }
  return out.join("\n");
}

function doc({ height, title, desc, body, fixture }) {
  const h = Math.ceil(height);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" font-family="${FONT}">`,
    `<title>${esc(title)}</title>`,
    `<desc>${esc(desc)}</desc>`,
    `<rect width="${W}" height="${h}" fill="${C.surface}"/>`,
    body,
    fixture ? watermark(h) : "",
    "</svg>",
    "",
  ].join("\n");
}

/** Legend entries laid out left to right, wrapping. item = {icon(x, yMid) -> svg, w, label}. */
function legendFlow(items, x0, y0, maxW, size = 16) {
  const lineH = size + 13;
  let x = x0, y = y0;
  const out = [];
  for (const it of items) {
    const w = it.w + 8 + textWidth(it.label, size);
    if (x > x0 && x + w > x0 + maxW) (x = x0), (y += lineH);
    out.push(it.icon(x, y - size * 0.34), text(x + it.w + 8, y, it.label, { size, fill: C.ink2 }));
    x += w + 30;
  }
  return { svg: out.join("\n"), y: y + 8 };
}

/** Small drawn marks for "yes" and "no", so meaning does not rest on colour or on a font having a glyph. */
const tick = (x, y) => `<path d="M${x} ${y + 1} l5 6 l9 -13" fill="none" stroke="${C.ink}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
const cross = (x, y) => `<path d="M${x + 1} ${y - 6} l12 12 M${x + 13} ${y - 6} l-12 12" fill="none" stroke="${C.ink}" stroke-width="3" stroke-linecap="round"/>`;

/** North arrow, 26 px tall, with its letter to the left; (x, y) is the tip. */
const northArrow = (x, y, ink = C.ink) => `<g class="north-arrow"><path d="M${x} ${y} l9 26 l-9 -6 l-9 6 z" fill="${ink}"/>${text(x - 16, y + 22, "North", { size: 16, bold: true, anchor: "end", fill: ink })}</g>`;

/** Scale bar. px per metre and the widest bar allowed give the longest round length that fits. */
function scaleBar(x, y, pxPerM, maxPx, o = {}) {
  const lengths = [50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  const m = [...lengths].reverse().find((l) => l * pxPerM <= maxPx) || lengths[0];
  const w = m * pxPerM;
  const label = m >= 1000 ? `${m / 1000} km` : `${m} m`;
  const bg = o.box ? `<rect x="${r1(x - 10)}" y="${r1(y - 30)}" width="${r1(w + 20)}" height="46" rx="4" fill="${C.surface}" fill-opacity="0.88"/>` : "";
  return {
    metres: m,
    svg: `<g class="scale-bar" data-metres="${m}">${bg}<path d="M${r1(x)} ${r1(y - 7)} v14 M${r1(x)} ${r1(y)} h${r1(w)} M${r1(x + w)} ${r1(y - 7)} v14" fill="none" stroke="${C.ink}" stroke-width="2.5"/>${text(x + w / 2, y - 10, label, { size: 16, bold: true, anchor: "middle" })}</g>`,
  };
}

// ---- pictures ----
const sha256 = (buf) => "0x" + crypto.createHash("sha256").update(buf).digest("hex");
const dataUri = (buf, mime = "image/png") => `data:${mime};base64,${buf.toString("base64")}`;

/** Area-average downscale to a given width. Every source pixel is weighted by the part of it that falls in the target pixel. */
function downscale(png, dw) {
  const { width: sw, height: sh, data } = png;
  const dh = Math.max(1, Math.round((sh * dw) / sw));
  const spans = (s, d) => {
    const ratio = s / d, out = [];
    for (let i = 0; i < d; i++) {
      const a = i * ratio, b = a + ratio, w = [];
      for (let j = Math.floor(a); j < Math.min(s, Math.ceil(b)); j++) w.push([j, Math.min(j + 1, b) - Math.max(j, a)]);
      out.push(w);
    }
    return out;
  };
  const xs = spans(sw, dw), ys = spans(sh, dh);
  const mid = new Float64Array(dw * sh * 4);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < dw; x++) {
      let total = 0;
      const o = (y * dw + x) * 4;
      for (const [j, w] of xs[x]) {
        const i = (y * sw + j) * 4;
        for (let c = 0; c < 4; c++) mid[o + c] += data[i + c] * w;
        total += w;
      }
      for (let c = 0; c < 4; c++) mid[o + c] /= total;
    }
  const out = new PNG({ width: dw, height: dh });
  for (let y = 0; y < dh; y++)
    for (let x = 0; x < dw; x++) {
      let total = 0;
      const acc = [0, 0, 0, 0];
      for (const [j, w] of ys[y]) {
        const i = (j * dw + x) * 4;
        for (let c = 0; c < 4; c++) acc[c] += mid[i + c] * w;
        total += w;
      }
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) out.data[o + c] = Math.round(acc[c] / total);
    }
  return out;
}

// ---- guarded writing: only <root>/<folder>/figures/<file> ----
// The root is evidence-lab/out. Another root is used only when a caller names one (the tests build into a temporary folder).
function assertFigurePath(file, root = OUT) {
  const abs = path.resolve(file), base = path.resolve(root);
  const rel = path.relative(base, abs).split(path.sep);
  if (rel.length !== 3 || rel[0] === ".." || rel[0] === "" || rel[1] !== "figures" || !/^[\w.-]+$/.test(rel[2])) throw new Error(`Refusing to write outside ${base === OUT ? "out" : base}/<folder>/figures/: ${abs}`);
  const folder = path.join(base, rel[0]);
  if (fs.realpathSync(folder) !== path.join(fs.realpathSync(base), rel[0])) throw new Error(`Refusing to write through a link: ${abs}`);
  const dir = path.join(folder, "figures");
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error(`Refusing to write through a link: ${abs}`);
  return abs;
}
/** Writes the whole file under a temporary name, then renames it, so a reader never sees half a file. */
function writeFigureFile(file, data, root = OUT) {
  const abs = assertFigurePath(file, root);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, abs);
  return abs;
}

/**
 * JPEG copy of a PNG through the macOS `sips` tool, to keep a figure with a large photo small.
 * Returns null where sips is missing or fails; the caller then embeds the PNG.
 * The two temporary files live in the figures folder (ending in .tmp, which git ignores) and are removed.
 */
function jpegViaSips(pngBuf, figuresDir, quality = 82, root = OUT) {
  const a = assertFigurePath(path.join(figuresDir, `basemap-in.${process.pid}.tmp`), root);
  const b = assertFigurePath(path.join(figuresDir, `basemap-out.${process.pid}.tmp`), root);
  try {
    fs.mkdirSync(figuresDir, { recursive: true });
    fs.writeFileSync(a, pngBuf);
    execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", String(quality), a, "--out", b], { stdio: "pipe" });
    const out = fs.readFileSync(b);
    return out.length > 1000 && out[0] === 0xff && out[1] === 0xd8 ? out : null;
  } catch {
    return null;
  } finally {
    for (const f of [a, b]) fs.rmSync(f, { force: true });
  }
}

module.exports = {
  LAB, OUT, W, FONT, C, WATERMARK, MINUS,
  esc, r1, textWidth, wrap, text, block, num, trim, pct, thousands,
  dayNum, isoDay, daysBetween, dayShort, dayLong, dayRange, monthStarts, niceCeil,
  header, footer, watermark, doc, legendFlow, tick, cross, northArrow, scaleBar,
  sha256, dataUri, downscale, assertFigurePath, writeFigureFile, jpegViaSips,
};
