// Shared helpers for shots.mjs, checks.mjs and record.mjs.
// Everything started here is a child of the calling script, bound to 127.0.0.1,
// and stopped by process id at the end. The coordinator's bridge on 8787 is
// only ever read (GET), never started, stopped or restarted.
import { webkit, chromium } from 'playwright';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STAGE_DIR = path.resolve(HERE, '..');
export const OUT = path.join(HERE, 'out');
export const BUILD = path.resolve(STAGE_DIR, '..', '..');
export const BRIDGE_DIR = path.join(BUILD, 'wt-station', 'station', 'bridge');
export const RECORDING = path.join(BUILD, 'wt-station', 'station', 'data', 'telemetry-20261226.ndjson');
export const SIM = path.join(BUILD, 'wt-integration', 'qa', 'sim', 'station_sim.py');

// ---- engine and font options, shared by shot.mjs, shots.mjs and checks.mjs ----
//   --engine webkit|chromium   (default webkit: the presenter's Safari; chromium: the Windows laptop's Chrome or Edge)
//   --font arial|verdana|tahoma   force another sans font for a layout test, by setting the page's own
//                                 --sans variable from the test. The page's files are not touched.
const ARGV = process.argv.slice(2);
const argOf = (n, d) => { const i = ARGV.indexOf(n); return i >= 0 ? ARGV[i + 1] : d; };
export const ENGINE = argOf('--engine', 'webkit');
if (!['webkit', 'chromium'].includes(ENGINE)) { process.stderr.write(`--engine must be webkit or chromium, not "${ENGINE}"\n`); process.exit(2); }
export const FONT_STACKS = { arial: 'Arial, sans-serif', verdana: 'Verdana, sans-serif', tahoma: 'Tahoma, sans-serif', helvetica: '"Helvetica Neue", Helvetica, sans-serif' };
export const FONT = argOf('--font', null);
// "arial+3": Arial drawn 3% larger inside the same font size (CSS size-adjust), to find how much wider a font the layout can take.
const WIDER = FONT && FONT.match(/^arial\+(\d+)$/);
if (WIDER) FONT_STACKS[FONT] = '"CaptureWide", Arial, sans-serif';
if (FONT && !FONT_STACKS[FONT]) { process.stderr.write(`--font must be one of ${Object.keys(FONT_STACKS).join(', ')}, or arial+N for Arial drawn N% wider\n`); process.exit(2); }
/** Appended to output names so that engines and font tests never overwrite each other: "", "-chromium", "-chromium-arial". */
export const TAG = `${ENGINE === 'webkit' ? '' : `-${ENGINE}`}${FONT ? `-${FONT.replace('+', '-plus-')}` : ''}`;
export const launchBrowser = () => (ENGINE === 'chromium' ? chromium : webkit).launch();
/** Call on every new context: applies the forced font, when one was asked for. */
export async function applyFont(context) {
  if (!FONT) return;
  await context.addInitScript(({ stack, wider }) => {
    const set = () => {
      if (!document.documentElement) return;
      document.documentElement.style.setProperty('--sans', stack);
      if (wider && document.head && !document.getElementById('capture-wide-font')) {
        const st = document.createElement('style'); st.id = 'capture-wide-font';
        st.textContent = `@font-face{font-family:"CaptureWide";font-weight:100 500;src:local("Arial"),local("ArialMT");size-adjust:${100 + wider}%}@font-face{font-family:"CaptureWide";font-weight:501 900;src:local("Arial Bold"),local("Arial-BoldMT");size-adjust:${100 + wider}%}`;
        document.head.appendChild(st);
      }
    };
    set(); document.addEventListener('readystatechange', set); document.addEventListener('DOMContentLoaded', set);
  }, { stack: FONT_STACKS[FONT], wider: WIDER ? Number(WIDER[1]) : 0 });
}
// Each engine (and each font test) gets its own ports, so two runs can go on at the same time.
const OFF = Number(process.env.CAPTURE_PORT_OFFSET || (ENGINE === 'chromium' ? 20 : 0) + (FONT ? 40 : 0));
export const PORTS = { stageDefault: 4173, ownStatic: 4273 + OFF, replay: 8801 + OFF, simBridge: 8802 + OFF, simTcp: 9911 + OFF, standIn: 8803 + OFF, transient: 8804 + OFF, closed: 8805 + OFF, longReplay: 8806 };
export const COORDINATOR_BRIDGE = 'http://127.0.0.1:8787'; // read only
export const SENSOR_STATES = ['live', 'simulated', 'replay', 'recorded'];
export const SCENES = [1, 2, 3, 4];
export const DURATIONS_S = [12, 14, 13, 13];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const utcStamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

export function get(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}
export async function getJson(url, timeoutMs) {
  const r = await get(url, timeoutMs);
  if (!r || r.status !== 200) return null;
  try { return JSON.parse(r.body); } catch { return null; }
}
export async function waitHttp(url, ms = 10000, pred = (r) => r && r.status === 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await get(url, 1000);
    if (pred(r)) return true;
    await sleep(150);
  }
  return false;
}

const children = new Set();
function start(cmd, args, opts = {}) {
  const logDir = path.join(OUT, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.openSync(path.join(logDir, `${opts.name || path.basename(cmd)}.log`), 'a');
  const p = spawn(cmd, args, { cwd: opts.cwd, stdio: ['ignore', log, log] });
  p.label = opts.name;
  children.add(p);
  p.on('exit', () => children.delete(p));
  return p;
}
export async function stop(p) {
  if (!p || p.exitCode !== null || p.signalCode) return;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill('SIGTERM');
  await Promise.race([gone, sleep(1500)]);
  if (p.exitCode === null && !p.signalCode) { p.kill('SIGKILL'); await Promise.race([gone, sleep(1000)]); }
}
export async function stopAll() { await Promise.all([...children].map(stop)); }
let hooked = false;
export function stopChildrenOnExit() {
  if (hooked) return; hooked = true;
  process.on('exit', () => { for (const p of children) { try { p.kill('SIGKILL'); } catch { /* gone */ } } });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await stopAll(); process.exit(130); });
}

/**
 * The page under test. STAGE_URL if given; otherwise our own instance of the app's
 * stage/serve.mjs on port 4273 (same code and headers as the presenter's 4173, but its
 * lifetime is ours, so the app agent can stop and start 4173 freely); otherwise, while
 * serve.mjs does not exist, a plain static server.
 */
export async function ensureStage() {
  stopChildrenOnExit();
  if (process.env.STAGE_URL) return { base: process.env.STAGE_URL, served_by: 'STAGE_URL' };
  const own = `http://127.0.0.1:${PORTS.ownStatic}/`;
  const ping = await getJson(`${own}__stage/ping`, 800);
  if (ping && ping.stage && ping.root === STAGE_DIR) return { base: own, served_by: `stage/serve.mjs --port ${PORTS.ownStatic} (already running)` };
  const serve = path.join(STAGE_DIR, 'serve.mjs');
  if (fs.existsSync(serve)) {
    const p = start(process.execPath, [serve, '--port', String(PORTS.ownStatic)], { cwd: STAGE_DIR, name: 'stage-serve' });
    if (await waitHttp(`${own}__stage/ping`, 8000)) return { base: own, served_by: `stage/serve.mjs --port ${PORTS.ownStatic} (started by capture, stopped at the end)`, proc: p };
    await stop(p);
  }
  const p = start(process.execPath, [path.join(HERE, 'static-server.mjs'), STAGE_DIR, String(PORTS.ownStatic)], { name: 'own-static' });
  if (!(await waitHttp(own, 5000))) throw new Error('could not serve the stage folder');
  return { base: own, served_by: 'capture/static-server.mjs (serve.mjs not available)', proc: p };
}

/** Replay of the genuine recording through the bridge's own replay tool. It writes no log. */
export async function startReplay(port = PORTS.replay) {
  const p = start(process.execPath, ['tools/replay.js', RECORDING, '--http-port', String(port), '--loop'], { cwd: BRIDGE_DIR, name: `replay-${port}` });
  const base = `http://127.0.0.1:${port}`;
  const ok = await waitHttp(`${base}/api/telemetry/latest`, 10000, (r) => r && r.status === 200 && /"record":\{/.test(r.body));
  if (!ok) { await stop(p); throw new Error(`replay bridge did not come up on ${port}`); }
  return { base, proc: p, kind: 'replay' };
}

/**
 * A replay of the genuine recording that someone left running on port 8806, so that the page's
 * half-hour trend is full (a fresh replay has no history yet). Start one with:
 *   cd <build>/wt-station/station/bridge && node tools/replay.js ../data/telemetry-20261226.ndjson --http-port 8806 --loop
 * Returns null when nothing suitable answers.
 */
export async function findLongReplay(port = PORTS.longReplay) {
  const base = `http://127.0.0.1:${port}`;
  const h = await getJson(`${base}/api/health`, 1000);
  if (!h || h.mode !== 'replay' || !h.replay || h.replay.file !== path.basename(RECORDING)) return null;
  return { base, kind: 'replay', uptime_s: h.uptime_s, health: h, proc: null };
}

/** QA simulator over the bridge's TCP test transport: everything is marked fixture by the bridge. */
export async function startSimulated(port = PORTS.simBridge, tcp = PORTS.simTcp) {
  const dataDir = path.join(OUT, 'tmp', `sim-data-${port}`);
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const sim = start('python3', [SIM, '--transport', 'tcp', '--listen', `127.0.0.1:${tcp}`, '--scenario', 'normal', '--quiet'], { name: `sim-${tcp}` });
  await sleep(700);
  const p = start(process.execPath, ['src/server.js', '--tcp', `127.0.0.1:${tcp}`, '--http-port', String(port), '--data-dir', dataDir, '--no-scan', '--no-serial', '--no-display'],
    { cwd: BRIDGE_DIR, name: `sim-bridge-${port}` });
  const base = `http://127.0.0.1:${port}`;
  const ok = await waitHttp(`${base}/api/telemetry/latest`, 15000, (r) => r && r.status === 200 && /"record":\{/.test(r.body));
  if (!ok) { await stop(p); await stop(sim); throw new Error(`simulated bridge did not come up on ${port}`); }
  return { base, proc: p, sim, kind: 'simulated', stop: async () => { await stop(p); await stop(sim); } };
}

/** One captured real response, served again with a fresh age. Test use only; never captured for showing. */
export async function startStandIn(port = PORTS.standIn, variant = 'live') {
  const p = start(process.execPath, [path.join(HERE, 'live-payload-stand-in.mjs'), '--http-port', String(port), '--variant', variant], { name: `live-payload-stand-in-${port}` });
  const base = `http://127.0.0.1:${port}`;
  if (!(await waitHttp(`${base}/api/telemetry/latest`, 5000))) { await stop(p); throw new Error('live-payload-stand-in did not come up'); }
  return { base, proc: p, kind: 'live-payload-stand-in' };
}

export function stageUrl(base, params = {}) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  return u.toString();
}

/**
 * Records everything a page does that the checks care about.
 * Console errors that are only the browser reporting a failed fetch to the
 * station address under test are kept apart: a page cannot prevent those.
 */
export function watch(page, { stationBases = [] } = {}) {
  const log = { consoleErrors: [], stationNetErrors: [], pageErrors: [], requests: [], external: [], failed: [], bad: [] };
  const isStation = (u) => stationBases.some((b) => u && u.startsWith(b)) || (u && u.startsWith(COORDINATOR_BRIDGE));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const loc = m.location()?.url || '';
    const text = m.text();
    const entry = { text, url: loc };
    if (/Failed to load resource|could not connect|Could not connect|network connection was lost|Load failed|due to access control checks/i.test(text) && (isStation(loc) || stationBases.some((b) => text.includes(b)) || text.includes(COORDINATOR_BRIDGE))) log.stationNetErrors.push(entry);
    else log.consoleErrors.push(entry);
  });
  page.on('pageerror', (e) => log.pageErrors.push({ text: e.message, stack: (e.stack || '').split('\n').slice(0, 4).join(' | ') }));
  page.on('request', (r) => {
    const u = r.url();
    log.requests.push(u);
    let host = '';
    try { const p = new URL(u); host = p.protocol === 'data:' || p.protocol === 'blob:' || p.protocol === 'about:' ? '' : p.hostname; } catch { /* not a url */ }
    if (host && host !== '127.0.0.1') log.external.push(u);
  });
  page.on('requestfailed', (r) => { if (!isStation(r.url())) log.failed.push(`${r.url()} (${r.failure()?.errorText || '?'})`); });
  page.on('response', (r) => { if (r.status() >= 400 && !isStation(r.url())) log.bad.push(`${r.status()} ${r.url()}`); });
  return log;
}

export async function waitReady(page, ms = 10000) {
  try { await page.waitForFunction(() => document.body && document.body.dataset.ready === '1', null, { timeout: ms }); return true; } catch { return false; }
}
export async function waitSensor(page, want, ms = 8000) {
  try { await page.waitForFunction((w) => document.body.dataset.sensor === w, want, { timeout: ms }); return true; } catch { return false; }
}
/** Wait until running finite animations and transitions have ended (capped). */
export async function settle(page, capMs = 2500, minMs = 350) {
  await page.waitForTimeout(minMs);
  const end = Date.now() + capMs;
  while (Date.now() < end) {
    const busy = await page.evaluate(() => document.getAnimations().filter((a) => {
      if (a.playState !== 'running') return false;
      const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      return t && Number.isFinite(t.endTime); // endless decorative loops do not hold the picture
    }).length).catch(() => 0);
    if (!busy) break;
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(120);
}
/** Scene 2 reveals its picture over about 3.2 s after it appears; a still of the final state needs longer. */
export const sceneWaitMs = (n, details = false) => (details ? 450 : n === 2 ? 4400 : n === 1 ? 900 : 500);
export async function gotoScene(page, n) {
  await page.evaluate((k) => window.__stage.goto(k), n);
  await page.waitForFunction((k) => document.body.dataset.scene === String(k), n, { timeout: 4000 }).catch(() => {});
}
export async function setDetails(page, open) {
  const isOpen = () => page.evaluate(() => document.body.dataset.details === '1');
  if ((await isOpen()) !== open) await page.keyboard.press(open ? 'd' : 'Escape');
  await page.waitForFunction((o) => (document.body.dataset.details === '1') === o, open, { timeout: 3000 }).catch(() => {});
  return (await isOpen()) === open;
}

/**
 * The details layer has pages ("Page 1 of 3", turned with the Down key). Calls fn(k, pages)
 * on every page of the open layer, first page first. A layer without pages is one page.
 */
export async function eachDetailsPage(page, fn, max = 8) {
  const where = () => page.evaluate(() => {
    const d = document.querySelector('[data-testid="details"]');
    const m = d && (d.innerText || '').match(/Page\s+(\d+)\s+of\s+(\d+)/i);
    return m ? { page: Number(m[1]), pages: Number(m[2]) } : null;
  });
  const first = await where();
  const pages = first ? Math.min(max, first.pages) : 1;
  await fn(1, pages);
  for (let k = 2; k <= pages; k++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((want) => { const d = document.querySelector('[data-testid="details"]'); const m = d && (d.innerText || '').match(/Page\s+(\d+)\s+of\s+(\d+)/i); return m && Number(m[1]) === want; }, k, { timeout: 2000 }).catch(() => {});
    const now = await where();
    if (!now || now.page !== k) break;
    await page.waitForTimeout(250);
    await fn(k, pages);
  }
  return pages;
}

// Visible text with its effective size; things that leave the stage; clipped text.
export const SURVEY = () => {
  const W = window.innerWidth; const H = window.innerHeight;
  const opCache = new Map();
  const chain = (el) => {
    if (!el || el === document.documentElement) return { op: 1, shown: true, scale: 1 };
    if (opCache.has(el)) return opCache.get(el);
    const cs = getComputedStyle(el);
    const p = chain(el.parentElement);
    let scale = p.scale;
    if (cs.transform && cs.transform !== 'none') { try { const m = new DOMMatrix(cs.transform); scale *= Math.hypot(m.a, m.b); } catch { /* keep */ } }
    if (cs.zoom && cs.zoom !== 'normal' && Number(cs.zoom)) scale *= Number(cs.zoom);
    const r = { op: p.op * Number(cs.opacity), shown: p.shown && cs.display !== 'none', scale };
    opCache.set(el, r);
    return r;
  };
  const sel = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.dataset && e.dataset.testid) s += `[data-testid=${e.dataset.testid}]`;
      else if (e.id) s += `#${e.id}`;
      else if (e.classList && e.classList.length) s += `.${[...e.classList].slice(0, 2).join('.')}`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const inView = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H;
  // What the ancestors let through: `all` counts every box that clips or scrolls, `hard` only the ones that cut without scrolling.
  const clipCache = new Map();
  const BIG = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 };
  const clipOf = (el) => {
    if (!el || el === document.documentElement) return { all: BIG, hard: BIG };
    if (clipCache.has(el)) return clipCache.get(el);
    const up = clipOf(el.parentElement);
    const cs = getComputedStyle(el);
    let all = up.all; let hard = up.hard;
    const ox = cs.overflowX; const oy = cs.overflowY;
    if (ox !== 'visible' || oy !== 'visible') {
      const r = el.getBoundingClientRect();
      const cut = (c, isHard) => ({
        left: ox !== 'visible' && (!isHard || /hidden|clip/.test(ox)) ? Math.max(c.left, r.left) : c.left,
        right: ox !== 'visible' && (!isHard || /hidden|clip/.test(ox)) ? Math.min(c.right, r.right) : c.right,
        top: oy !== 'visible' && (!isHard || /hidden|clip/.test(oy)) ? Math.max(c.top, r.top) : c.top,
        bottom: oy !== 'visible' && (!isHard || /hidden|clip/.test(oy)) ? Math.min(c.bottom, r.bottom) : c.bottom,
      });
      all = cut(all, false); hard = cut(hard, true);
    }
    const out = { all, hard };
    clipCache.set(el, out);
    return out;
  };
  const meet = (b, c) => { const o = { left: Math.max(b.left, c.left), top: Math.max(b.top, c.top), right: Math.min(b.right, c.right), bottom: Math.min(b.bottom, c.bottom) }; o.width = o.right - o.left; o.height = o.bottom - o.top; return o; };
  const texts = []; const outside = []; const clipped = []; const lineRects = [];
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (tw.nextNode()) {
    const node = tw.currentNode; const el = node.parentElement;
    const raw = node.nodeValue.replace(/\s+/g, ' ').trim();
    if (!raw || !el || el.closest('script,style,noscript,template,title')) continue;
    const cs = getComputedStyle(el);
    const c = chain(el);
    if (!c.shown || cs.visibility === 'hidden' || cs.visibility === 'collapse' || c.op < 0.05) continue;
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) continue;
    const box = rects.reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) }), { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 });
    box.width = box.right - box.left; box.height = box.bottom - box.top;
    const full = box;
    const clip = clipOf(el.parentElement ? el : null);
    const seen = meet(full, clip.all);
    if (seen.width < 1 || seen.height < 1) continue; // scrolled out of its box, or wiped away
    if (!inView(seen)) continue; // off stage altogether: an inactive scene
    const hardSeen = meet(full, clip.hard);
    const lostX = full.width - hardSeen.width; const lostY = full.height - hardSeen.height;
    Object.assign(box, seen);
    const size = parseFloat(cs.fontSize);
    let eff = size * c.scale;
    if (el instanceof SVGElement && el.getScreenCTM) { const m = el.getScreenCTM(); if (m) eff = size * Math.hypot(m.a, m.b); }
    const inDetails = !!el.closest('[data-testid="details"]');
    const item = { text: raw.slice(0, 600), size: Math.round(eff * 10) / 10, sel: sel(el), inDetails, x: Math.round(box.left), y: Math.round(box.top), r: Math.round(box.right), b: Math.round(box.bottom), op: Math.round(c.op * 100) / 100, lines: rects.length };
    // Is something else lying on top of this text (the other half of the wipe, the details panel)? Then it is not on screen.
    const mid = rects[Math.floor(rects.length / 2)];
    const topEl = document.elementFromPoint(Math.min(W - 1, Math.max(0, (mid.left + mid.right) / 2)), Math.min(H - 1, Math.max(0, (mid.top + mid.bottom) / 2)));
    const covered = !!topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el);
    // The letters are shorter than their line box, most of all in the very large numbers: keep the middle 80% of the font size.
    const ink = (r) => { const hgt = Math.min(r.bottom - r.top, eff * 0.8); const midY = (r.top + r.bottom) / 2; return { left: r.left, right: r.right, top: midY - hgt / 2, bottom: midY + hgt / 2 }; };
    if (!covered) lineRects.push({ item, el, rects: rects.map(ink) });
    texts.push(item);
    if (box.left < -1 || box.top < -1 || box.right > W + 1 || box.bottom > H + 1) outside.push({ ...item, kind: 'text' });
    if (lostX > 2 || lostY > 2) clipped.push({ sel: item.sel, dx: Math.round(lostX), dy: Math.round(lostY), text: raw.slice(0, 70), inDetails });
  }
  for (const el of document.body.querySelectorAll('img,svg,canvas,video,[data-testid]')) {
    const cs = getComputedStyle(el); const c = chain(el);
    if (!c.shown || cs.visibility === 'hidden' || c.op < 0.05) continue;
    const r = meet(el.getBoundingClientRect(), clipOf(el.parentElement).all);
    if (r.width < 1 || r.height < 1 || !inView(r)) continue;
    if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) outside.push({ kind: el.tagName.toLowerCase(), sel: sel(el), x: Math.round(r.left), y: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), text: (el.getAttribute('alt') || '').slice(0, 60) });
  }
  // Text drawn on top of other text, and text that runs out of the card or chip it belongs to.
  // While the details layer is open only its own text counts: the scene underneath is covered.
  const detailsOpen = document.body.dataset.details === '1';
  const live = lineRects.filter((t) => (detailsOpen ? t.item.inDetails : !t.item.inDetails));
  const overlaps = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const A = live[i]; const B = live[j];
      if (A.el === B.el || A.el.contains(B.el) || B.el.contains(A.el)) continue; // one sentence with a bold word in it
      let worst = null;
      for (const ra of A.rects) for (const rb of B.rects) {
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left); const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        // line boxes are taller than the letters: count only a real collision
        if (w > 6 && h > Math.min(ra.bottom - ra.top, rb.bottom - rb.top) * 0.45 && (!worst || w * h > worst.w * worst.h)) worst = { w: Math.round(w), h: Math.round(h) };
      }
      if (worst) overlaps.push({ a: A.item.text.slice(0, 50), b: B.item.text.slice(0, 50), ...worst, sel: A.item.sel });
    }
  }
  const escapes = [];
  const boxed = (e) => {
    const cs = getComputedStyle(e);
    const border = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none').length;
    const bg = cs.backgroundColor.match(/rgba?\(([^)]+)\)/); const alpha = bg ? (bg[1].split(',').length === 4 ? parseFloat(bg[1].split(',')[3]) : 1) : 0;
    return border >= 3 || alpha > 0.05;
  };
  for (const t of live) {
    let card = null;
    for (let e = t.el; e && e !== document.body && e.id !== 'stage'; e = e.parentElement) { if (!(e instanceof SVGElement) && boxed(e)) { card = e; break; } }
    if (!card) continue;
    const cr = card.getBoundingClientRect();
    if (cr.width < 40 || cr.height < 20) continue; // a mark, not a card
    for (const r of t.rects) {
      const over = Math.max(cr.left - r.left, r.right - cr.right, cr.top - r.top, r.bottom - cr.bottom);
      if (over > 3) { escapes.push({ text: t.item.text.slice(0, 50), by: Math.round(over), card: sel(card) }); break; }
    }
  }
  // Cards (anything with a border on three sides or more): text of one card lying across another, and cards that overlap.
  const bordered = (e) => { const cs = getComputedStyle(e); return ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none').length >= 3; };
  const cards = [...document.body.querySelectorAll('*')].filter((e) => {
    if (e instanceof SVGElement || !bordered(e)) return false;
    const c = chain(e); const cs = getComputedStyle(e);
    if (!c.shown || cs.visibility === 'hidden' || c.op < 0.05) return false;
    const inD = !!e.closest('[data-testid="details"]');
    if (detailsOpen ? !inD : inD) return false;
    const r = e.getBoundingClientRect();
    return r.width >= 40 && r.height >= 20 && inView(r);
  });
  const across = []; const cardOverlaps = [];
  for (const t of live) {
    for (const card of cards) {
      if (card === t.el || card.contains(t.el) || t.el.contains(card)) continue;
      // a label laid over its own picture frame is one small component, not a collision
      const cp = card.parentElement; const tp = t.el.parentElement;
      if (cp && tp && (cp === tp || cp === tp.parentElement) && !/^scene-\d$/.test(cp.id || '')) continue;
      const cr = card.getBoundingClientRect();
      for (const r of t.rects) {
        const w = Math.min(r.right, cr.right) - Math.max(r.left, cr.left); const h = Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top);
        if (w > 6 && h > (r.bottom - r.top) * 0.3) { across.push({ text: t.item.text.slice(0, 50), card: sel(card), w: Math.round(w), h: Math.round(h) }); break; }
      }
    }
  }
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const A = cards[i]; const B = cards[j];
    if (A.contains(B) || B.contains(A)) continue;
    const ra = A.getBoundingClientRect(); const rb = B.getBoundingClientRect();
    const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left); const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (w > 4 && h > 4) cardOverlaps.push({ a: sel(A), b: sel(B), w: Math.round(w), h: Math.round(h) });
  }
  const imgs = [...document.images].filter((i) => { const c = chain(i); return c.shown && c.op >= 0.05 && getComputedStyle(i).visibility !== 'hidden' && inView(i.getBoundingClientRect()); })
    .map((i) => ({ src: i.currentSrc || i.src, ok: i.complete && i.naturalWidth > 0 }));
  const de = document.documentElement;
  return { W, H, texts, outside, clipped, overlaps, escapes, across, cardOverlaps, imgs, scroll: { w: Math.max(de.scrollWidth, document.body.scrollWidth), h: Math.max(de.scrollHeight, document.body.scrollHeight) } };
};
