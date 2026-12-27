#!/usr/bin/env node
// Compare two sets of screenshots made by shots.mjs, picture by picture:
// WebKit (out/shots) against another engine or font test (out/shots-chromium, out/shots-chromium-arial ...).
//
//   node compare.mjs [--with chromium] [--base ""] [--states recorded,replay,simulated,stale]
//
// For every 1920 x 1080 picture it reports
//   - geometry: text that sits somewhere else, wraps differently, or exists in only one of the two
//     (from the positions shots.mjs measured in the page, so font smoothing does not count);
//   - pixels: the share of the picture that differs clearly, and where.
// Output: out/compare-<with>/index.html (base | other | difference), report.json, and a summary on the console.
import { webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { OUT } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const other = arg('--with', 'chromium');
const base = arg('--base', '');
const states = arg('--states', 'recorded,replay,simulated,stale').split(',');
const dirA = path.join(OUT, `shots${base ? `-${base}` : ''}`);
const dirB = path.join(OUT, `shots-${other}`);
const out = path.join(OUT, `compare-${other}${base ? `-vs-${base}` : ''}`);
fs.mkdirSync(out, { recursive: true });
const geoA = JSON.parse(fs.readFileSync(path.join(dirA, 'geometry.json'), 'utf8'));
const geoB = JSON.parse(fs.readFileSync(path.join(dirB, 'geometry.json'), 'utf8'));
const metaA = JSON.parse(fs.readFileSync(path.join(dirA, 'shots.json'), 'utf8'));
const metaB = JSON.parse(fs.readFileSync(path.join(dirB, 'shots.json'), 'utf8'));
const nameA = `${metaA.browser}${metaA.font_forced ? `, ${metaA.font_forced}` : ''}`;
const nameB = `${metaB.browser}${metaB.font_forced ? `, ${metaB.font_forced}` : ''}`;

// Text that changes by itself between two runs (the recording plays on, clocks tick): compared for place, not for content.
const LIVE_TEXT = /sensor-(pm25|time|status)|#temp|#rh|trend|pm-unit|status-note|secondary|d-rows|details-body/;

function geometryDiff(a = [], b = []) {
  const key = (t, n) => `${t.sel}#${n}`;
  const index = (list) => { const m = new Map(); const seen = {}; for (const t of list) { seen[t.sel] = (seen[t.sel] || 0) + 1; m.set(key(t, seen[t.sel]), t); } return m; };
  const A = index(a); const B = index(b);
  const moved = []; const changed = []; const onlyA = []; const onlyB = [];
  for (const [k, ta] of A) {
    const tb = B.get(k);
    if (!tb) { onlyA.push(ta); continue; }
    const d = { dx: tb.x - ta.x, dy: tb.y - ta.y, dw: (tb.r - tb.x) - (ta.r - ta.x), dh: (tb.b - tb.y) - (ta.b - ta.y) };
    const lines = (t) => Math.max(1, Math.round((t.b - t.y) / (t.size * 1.25)));
    const big = Math.max(Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dw), Math.abs(d.dh));
    if (ta.text !== tb.text && !LIVE_TEXT.test(ta.sel)) changed.push({ sel: ta.sel, a: ta.text.slice(0, 60), b: tb.text.slice(0, 60) });
    if (big > 3) moved.push({ text: ta.text.slice(0, 50), sel: ta.sel, ...d, big, size: ta.size, wraps: lines(ta) !== lines(tb) ? `${lines(ta)} line(s) against ${lines(tb)}` : null, a: [ta.x, ta.y, ta.r, ta.b], b: [tb.x, tb.y, tb.r, tb.b] });
  }
  for (const [k, tb] of B) if (!A.has(k)) onlyB.push(tb);
  moved.sort((x, y) => y.big - x.big);
  return { moved, changed, onlyA: onlyA.map((t) => t.text.slice(0, 50)), onlyB: onlyB.map((t) => t.text.slice(0, 50)), wraps: moved.filter((m) => m.wraps) };
}

const files = Object.keys(geoA).filter((k) => states.includes(k.split('/')[0]) && !/1280x720/.test(k) && geoB[k] && fs.existsSync(path.join(dirA, k)) && fs.existsSync(path.join(dirB, k))).sort();
const missing = Object.keys(geoA).filter((k) => states.includes(k.split('/')[0]) && !/1280x720/.test(k) && !geoB[k]);

const browser = await webkit.launch();
const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
const report = [];
try {
  for (const k of files) {
    const a = fs.readFileSync(path.join(dirA, k)).toString('base64');
    const b = fs.readFileSync(path.join(dirB, k)).toString('base64');
    const px = await page.evaluate(async ({ a: A, b: B }) => {
      const load = (d) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = `data:image/png;base64,${d}`; });
      const [ia, ib] = await Promise.all([load(A), load(B)]);
      const w = ia.width; const h = ia.height;
      const ctx = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); return x; };
      const da = ctx(ia).getImageData(0, 0, w, h).data; const db = ctx(ib).getImageData(0, 0, w, h).data;
      const B_ = 40; const cols = Math.ceil(w / B_); const rows = Math.ceil(h / B_);
      const blocks = new Uint32Array(cols * rows);
      const comp = document.createElement('canvas'); comp.width = (w / 2) * 3; comp.height = h / 2;
      const cx = comp.getContext('2d');
      cx.drawImage(ia, 0, 0, w / 2, h / 2); cx.drawImage(ib, w / 2, 0, w / 2, h / 2);
      const diff = document.createElement('canvas'); diff.width = w; diff.height = h; const dx = diff.getContext('2d');
      const dd = dx.createImageData(w, h);
      let count = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
          const g = (da[i] + da[i + 1] + da[i + 2]) / 9;
          if (d > 64) { count += 1; blocks[Math.floor(y / B_) * cols + Math.floor(x / B_)] += 1; dd.data[i] = 255; dd.data[i + 1] = 60; dd.data[i + 2] = 60; } else { dd.data[i] = g; dd.data[i + 1] = g; dd.data[i + 2] = g; }
          dd.data[i + 3] = 255;
        }
      }
      dx.putImageData(dd, 0, 0);
      cx.drawImage(diff, w, 0, w / 2, h / 2);
      const hot = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (blocks[r * cols + c] > B_ * B_ * 0.12) hot.push([c * B_, r * B_]);
      return { share: count / (w * h), hot, composite: comp.toDataURL('image/png').split(',')[1] };
    }, { a, b });
    const comp = path.join(out, `${k.replace('/', '--')}`);
    fs.writeFileSync(comp, Buffer.from(px.composite, 'base64'));
    const g = geometryDiff(geoA[k], geoB[k]);
    report.push({ file: k, composite: path.basename(comp), pixel_share: px.share, hot_blocks: px.hot.length, hot: px.hot.slice(0, 40), moved: g.moved.length, max_move: g.moved[0]?.big ?? 0, wraps: g.wraps.map((m) => `${m.text}: ${m.wraps}`), top_moves: g.moved.slice(0, 8), changed: g.changed, only_base: g.onlyA, only_other: g.onlyB });
  }
} finally { await browser.close(); }

fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ base: nameA, other: nameB, files: report, missing_in_other: missing }, null, 2));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let html = `<!doctype html><meta charset="utf-8"><title>Fah Sai stage: ${esc(nameA)} against ${esc(nameB)}</title><style>body{font:14px/1.4 system-ui,sans-serif;margin:20px;background:#16181c;color:#e8e8e8}img{width:100%;border:1px solid #333}h2{font-size:16px;margin:26px 0 4px}p{margin:2px 0;color:#aab}.w{color:#ffb86b}</style><h1>${esc(nameA)} (left) · ${esc(nameB)} (middle) · clear differences in red (right)</h1>`;
for (const r of [...report].sort((x, y) => y.pixel_share - x.pixel_share)) {
  html += `<h2>${esc(r.file)}</h2><p>${(r.pixel_share * 100).toFixed(2)}% of pixels differ clearly; ${r.moved} texts sit more than 3 px elsewhere (largest ${r.max_move} px)</p>`;
  for (const w of r.wraps) html += `<p class="w">wraps differently: ${esc(w)}</p>`;
  for (const t of r.only_base) html += `<p class="w">only in the left picture: ${esc(t)}</p>`;
  for (const t of r.only_other) html += `<p class="w">only in the middle picture: ${esc(t)}</p>`;
  html += `<img loading="lazy" src="${esc(r.composite)}">`;
}
fs.writeFileSync(path.join(out, 'index.html'), html);

console.log(`${nameA}  against  ${nameB}: ${report.length} pictures${missing.length ? `, ${missing.length} missing in the second set` : ''}`);
console.log('pixels%  moved  max_px  wraps  only  picture');
for (const r of [...report].sort((x, y) => y.pixel_share - x.pixel_share)) console.log(`${(r.pixel_share * 100).toFixed(2).padStart(6)}  ${String(r.moved).padStart(5)}  ${String(r.max_move).padStart(6)}  ${String(r.wraps.length).padStart(5)}  ${String(r.only_base.length + r.only_other.length).padStart(4)}  ${r.file}`);
const allWraps = report.flatMap((r) => r.wraps.map((w) => `${r.file}: ${w}`));
if (allWraps.length) { console.log('\nwraps differently:'); for (const w of [...new Set(allWraps)].slice(0, 40)) console.log(`  ${w}`); }
const only = report.flatMap((r) => [...r.only_base.map((t) => `${r.file}: only in base: ${t}`), ...r.only_other.map((t) => `${r.file}: only in other: ${t}`)]);
if (only.length) { console.log('\npresent in one set only:'); for (const w of [...new Set(only)].slice(0, 40)) console.log(`  ${w}`); }
console.log(`\n${path.join(out, 'index.html')}`);
