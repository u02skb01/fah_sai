#!/usr/bin/env node
// Assertions against stage/DATA_CONTRACT.md. Prints a pass/fail table and
// exits non-zero when any row fails.
//
//   node checks.mjs [--only keys,journey,hooks,offline,sensor,honesty,layout,statelayout] [--skip journey] [--append]
//                   [--engine webkit|chromium] [--font arial|verdana|tahoma]
//
// FAIL: the contract or the task text is not met.  WARN: worth a look, does not fail the run.
// Results: out/checks/results.json, out/checks/results.txt, pictures in out/checks/.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {
  OUT, STAGE_DIR, SCENES, DURATIONS_S, SENSOR_STATES, PORTS, COORDINATOR_BRIDGE,
  ensureStage, startReplay, startSimulated, startStandIn, stop, stopAll, getJson, stageUrl,
  watch, waitReady, waitSensor, settle, gotoScene, setDetails, sleep, sceneWaitMs, eachDetailsPage,
  SURVEY, ENGINE, FONT, TAG, launchBrowser, applyFont,
} from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const ALL = ['hooks', 'keys', 'offline', 'sensor', 'honesty', 'layout', 'statelayout', 'journey'];
const append = argv.includes('--append'); // keep the rows of the groups not run this time (same engine and font)
const only = arg('--only', ALL.join(',')).split(',');
const skip = arg('--skip', '').split(',');
const groups = ALL.filter((g) => only.includes(g) && !skip.includes(g));
const dir = path.join(OUT, 'checks');
fs.mkdirSync(path.join(dir, 'test-only'), { recursive: true });
/** results.txt -> results-chromium.txt and so on, so runs in different engines sit side by side. */
const named = (file) => path.join(dir, file.replace(/(\.[a-z]+)$/, `${TAG}$1`));

const rows = [];
const cut = (s, n = 230) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
function row(group, name, status, detail = '') {
  if (typeof status === 'boolean') status = status ? 'PASS' : 'FAIL';
  rows.push({ group, name, status, detail: cut(detail, 600) });
  process.stdout.write(`  ${status.padEnd(4)} ${group}: ${name}${detail ? `  [${cut(detail, 160)}]` : ''}\n`);
}

// ---------- code that runs inside the page ----------
const INIT = () => {
  // every value the four body hooks ever take, and every scene/playing change with its time
  window.__cap = { seen: { scene: [], ready: [], sensor: [], details: [] }, events: [], fs: { request: 0, exit: 0 } };
  const note = () => {
    const b = document.body; if (!b) return;
    for (const k of ['scene', 'ready', 'sensor', 'details']) {
      const v = k in b.dataset ? b.dataset[k] : '(absent)';
      if (!window.__cap.seen[k].includes(v)) window.__cap.seen[k].push(v);
    }
  };
  let last = '';
  setInterval(() => {
    const b = document.body; if (!b) return;
    note();
    let playing = null;
    try { playing = window.__stage ? window.__stage.state().playing : null; } catch { playing = 'error'; }
    const s = `${b.dataset.ready}|${b.dataset.scene}|${playing}`;
    if (s !== last) { last = s; window.__cap.events.push({ t: performance.now(), ready: b.dataset.ready, scene: b.dataset.scene, playing }); }
  }, 20);
  // Full screen cannot be entered in a headless browser. Record the request instead of making it.
  const fake = function () { window.__cap.fs.request += 1; window.__cap.fs.on = this === document.documentElement ? 'html' : (this.id || this.tagName); return Promise.resolve(); };
  for (const k of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen']) { try { if (k in Element.prototype) Element.prototype[k] = fake; } catch { /* keep */ } }
  const fakeExit = function () { window.__cap.fs.exit += 1; return Promise.resolve(); };
  for (const k of ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen']) { try { if (k in Document.prototype) Document.prototype[k] = fakeExit; } catch { /* keep */ } }
};

// Every piece of text in the document, shown or not, with the attributes people read.
const ALLTEXT = () => {
  const out = [];
  const tw = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) {
    const el = tw.currentNode.parentElement;
    if (el && el.closest('script,style,noscript')) continue;
    out.push(tw.currentNode.nodeValue);
  }
  for (const el of document.querySelectorAll('*')) for (const a of el.attributes) if (/^(alt|title|aria-label|aria-description|placeholder|value|content|data-.*)$/.test(a.name)) out.push(a.value);
  return out.join('\n');
};

const testidText = (page, id) => page.evaluate((k) => {
  const els = [...document.querySelectorAll(`[data-testid="${k}"]`)];
  const vis = els.filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; });
  return { count: els.length, visible: vis.length, text: (vis[0] || els[0])?.innerText?.replace(/\s+/g, ' ').trim() ?? null };
}, id);
const visibleText = async (page, { withDetails = true } = {}) => (await page.evaluate(SURVEY)).texts.filter((t) => withDetails || !t.inDetails).map((t) => t.text).join(' \n');

// ---------- scaffolding ----------
const stage = await ensureStage();
const browser = await launchBrowser();
const everyLog = [];
const seenAll = { scene: new Set(), ready: new Set(), sensor: new Set(), details: new Set() };
const browserName = `${ENGINE === 'chromium' ? 'Chromium' : 'WebKit'} ${browser.version()}`;
console.log(`stage: ${stage.base} (${stage.served_by}); ${browserName}${FONT ? `; sans font forced to ${FONT}` : ''}`);

async function open(params = {}, { viewport = { width: 1920, height: 1080 }, stationBases = [], label = '', blockExternal = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await applyFont(context);
  await context.addInitScript(INIT);
  const blocked = [];
  if (blockExternal) {
    await context.route('**/*', (route) => {
      let host = '';
      try { host = new URL(route.request().url()).hostname; } catch { /* data: and the like */ }
      if (!host || host === '127.0.0.1') return route.continue();
      blocked.push(route.request().url());
      return route.abort('internetdisconnected');
    });
  }
  const page = await context.newPage();
  const log = watch(page, { stationBases });
  log.label = label || JSON.stringify(params);
  log.blocked = blocked;
  everyLog.push(log);
  const url = stageUrl(stage.base, params);
  await page.goto(url, { waitUntil: 'load' });
  const ready = await waitReady(page, 10000);
  const close = async () => {
    try {
      const seen = await page.evaluate(() => window.__cap && window.__cap.seen);
      if (seen) for (const k of Object.keys(seenAll)) for (const v of seen[k]) seenAll[k].add(v);
    } catch { /* page gone */ }
    await context.close();
  };
  return { page, log, url, ready, close, context };
}
const st = (page) => page.evaluate(() => { const s = window.__stage.state(); return { scene: s.scene, playing: s.playing, sensor: s.sensor, details: s.details, ds: { ...document.body.dataset } }; });
async function until(page, fn, argx, ms = 1500) { try { await page.waitForFunction(fn, argx, { timeout: ms, polling: 40 }); return true; } catch { return false; } }
const errorsOf = (log) => [...log.consoleErrors.map((e) => `console: ${e.text}`), ...log.pageErrors.map((e) => `uncaught: ${e.text}`)];

// ---------- hooks ----------
async function hooks() {
  const G = 'hooks';
  const o = await open({ nosensor: 1 });
  const { page } = o;
  row(G, 'body[data-ready] becomes "1"', o.ready);
  const api = await page.evaluate(() => {
    const s = window.__stage;
    if (!s) return null;
    const fns = ['goto', 'next', 'prev', 'play', 'stop', 'state'];
    let state = null; try { state = s.state(); } catch (e) { state = { error: String(e) }; }
    return { missing: fns.filter((f) => typeof s[f] !== 'function'), extra: Object.keys(s).filter((k) => !fns.includes(k)), state };
  });
  row(G, 'window.__stage has goto, next, prev, play, stop, state', !!api && api.missing.length === 0, api ? (api.missing.length ? `missing: ${api.missing.join(', ')}` : (api.extra.length ? `also: ${api.extra.join(', ')}` : '')) : 'window.__stage is not defined');
  if (api && api.state) {
    const s = api.state;
    const keysOk = ['scene', 'playing', 'sensor', 'details'].every((k) => k in s);
    const typesOk = keysOk && [1, 2, 3, 4].includes(Number(s.scene)) && typeof s.playing === 'boolean' && SENSOR_STATES.includes(s.sensor) && (typeof s.details === 'boolean' || ['0', '1', 0, 1].includes(s.details));
    row(G, 'state() returns {scene, playing, sensor, details} with sensible values', keysOk && typesOk, JSON.stringify(s));
  }
  const ids = ['sensor-status', 'sensor-pm25', 'sensor-time', 'scene-title', 'disclosure', 'details', 'progress'];
  const found = await page.evaluate((list) => Object.fromEntries(list.map((k) => [k, document.querySelectorAll(`[data-testid="${k}"]`).length])), ids);
  const miss = ids.filter((k) => !found[k]);
  row(G, 'data-testid present: sensor-status, sensor-pm25, sensor-time, scene-title, disclosure, details, progress', miss.length === 0, miss.length ? `missing: ${miss.join(', ')}` : JSON.stringify(found));
  // __stage methods do what their names say
  if (api && !api.missing.length) {
    const r = await page.evaluate(async () => {
      const w = (ms) => new Promise((res) => setTimeout(res, ms));
      const s = window.__stage; const out = {};
      s.stop(); s.goto(3); await w(60); out.goto3 = s.state().scene; out.ds3 = document.body.dataset.scene;
      s.next(); await w(60); out.next = s.state().scene;
      s.prev(); await w(60); out.prev = s.state().scene;
      s.goto(1); await w(60); s.play(); await w(60); out.play = s.state().playing;
      s.stop(); await w(60); out.stop = s.state().playing; out.after = s.state().scene;
      return out;
    });
    row(G, '__stage.goto / next / prev / play / stop work', Number(r.goto3) === 3 && r.ds3 === '3' && Number(r.next) === 4 && Number(r.prev) === 3 && r.play === true && r.stop === false, JSON.stringify(r));
  }
  await o.close();

  for (const n of SCENES) {
    const p = await open({ scene: n, nosensor: 1 });
    const ds = await p.page.evaluate(() => document.body.dataset.scene);
    row(G, `?scene=${n} starts on scene ${n}`, ds === String(n), `body[data-scene]="${ds}"`);
    await p.close();
  }
  {
    const p = await open({ autoplay: 1, nosensor: 1 });
    const ok = await until(p.page, () => window.__stage && window.__stage.state().playing === true, null, 2500);
    row(G, '?autoplay=1 starts the timed journey', ok, JSON.stringify(await st(p.page).catch(() => null)));
    await p.close();
  }
  {
    const p = await open({ nosensor: 1 });
    await p.page.waitForTimeout(5000);
    const api2 = p.log.requests.filter((u) => /\/api\//.test(u) || u.startsWith(COORDINATOR_BRIDGE));
    const sensor = await p.page.evaluate(() => document.body.dataset.sensor);
    row(G, '?nosensor=1 never contacts a bridge (5 s watched)', api2.length === 0 && sensor === 'recorded', api2.length ? `requests: ${api2.slice(0, 3).join(' ')}` : `sensor="${sensor}", ${p.log.requests.length} requests, all to the stage`);
    const tagNoCap = (await visibleText(p.page)).includes('RECORDED DEMONSTRATION');
    row(G, 'without ?capture=1 the tag RECORDED DEMONSTRATION is not shown', tagNoCap ? 'WARN' : 'PASS', tagNoCap ? 'the tag is visible in normal presenting mode' : '');
    await p.close();
  }
  {
    const p = await open({ capture: 1, nosensor: 1 });
    const res = [];
    for (const n of SCENES) {
      await gotoScene(p.page, n); await settle(p.page, 2000, 300);
      const s = await p.page.evaluate(SURVEY);
      const tag = s.texts.find((t) => /RECORDED DEMONSTRATION/i.test(t.text));
      const cursor = await p.page.evaluate(() => [getComputedStyle(document.body).cursor, getComputedStyle(document.elementFromPoint(innerWidth / 2, innerHeight / 2) || document.body).cursor, getComputedStyle(document.documentElement).cursor]);
      res.push({ n, tag: tag ? `${tag.size}px at ${tag.x},${tag.y}` : null, cursor });
    }
    row(G, '?capture=1 shows the tag RECORDED DEMONSTRATION on every scene', res.every((r) => r.tag), res.map((r) => `scene ${r.n}: ${r.tag || 'NOT SHOWN'}`).join('; '));
    row(G, '?capture=1 hides the cursor', res.every((r) => r.cursor.slice(0, 2).every((c) => c === 'none')), `cursor (body, centre element, html) on scene 1: ${res[0].cursor.join(', ')}`);
    await p.close();
  }
}

// ---------- keyboard ----------
async function keys() {
  const G = 'keys';
  const o = await open({ nosensor: 1 });
  const { page } = o;
  const reset = async (n) => {
    await page.evaluate((k) => { const s = window.__stage; s.stop(); s.goto(k); }, n);
    await setDetails(page, false);
    await until(page, (k) => document.body.dataset.scene === String(k) && document.body.dataset.details !== '1' && window.__stage.state().playing === false, n, 2000);
    await page.waitForTimeout(80);
  };
  const sceneAfter = async (key, want) => { await page.keyboard.press(key); await until(page, (k) => document.body.dataset.scene === String(k), want, 1200); return Number(await page.evaluate(() => document.body.dataset.scene)); };
  const fails = []; const warns = []; const tally = {};
  const note = (name, ok, msg, warn = false) => { tally[name] = tally[name] || { pass: 0, fail: 0, warn: 0 }; if (ok) tally[name].pass += 1; else if (warn) { tally[name].warn += 1; warns.push(`${name}: ${msg}`); } else { tally[name].fail += 1; fails.push(`${name}: ${msg}`); } };

  for (const s of SCENES) {
    for (const key of ['ArrowRight', 'Space', 'PageDown']) {
      await reset(s);
      const want = Math.min(4, s + 1); const got = await sceneAfter(key, want);
      if (s === 4) note(`${key} next`, got === 4, `from scene 4 went to ${got} (the journey rests on 4; a wrap to 1 would surprise the presenter)`, got === 1);
      else note(`${key} next`, got === want, `from scene ${s} went to ${got}, expected ${want}`);
    }
    for (const key of ['ArrowLeft', 'PageUp']) {
      await reset(s);
      const want = Math.max(1, s - 1); const got = await sceneAfter(key, want);
      if (s === 1) note(`${key} previous`, got === 1, `from scene 1 went to ${got}`, got === 4);
      else note(`${key} previous`, got === want, `from scene ${s} went to ${got}, expected ${want}`);
    }
    for (const n of SCENES) {
      await reset(s);
      const got = await sceneAfter(String(n), n);
      note('1 to 4 jump', got === n, `key ${n} from scene ${s} went to ${got}`);
    }
    for (const key of ['p', 'P']) {
      await reset(s);
      await page.keyboard.press(key);
      const on = await until(page, () => window.__stage.state().playing === true, null, 1200);
      const during = await st(page);
      await page.keyboard.press(key);
      const off = await until(page, () => window.__stage.state().playing === false, null, 1200);
      note(`${key} play or stop`, on && off, `from scene ${s}: playing after first press ${during.playing}, after second ${(await st(page)).playing}`, key === 'P');
      if (key === 'p' && on && Number(during.scene) !== s) row(G, `P pressed on scene ${s}`, 'INFO', `the journey starts on scene ${during.scene} (the app's documented choice: from the last scene at rest it starts from the top)`);
    }
    for (const key of ['d', 'D']) {
      await reset(s);
      await page.keyboard.press(key);
      const on = await until(page, () => document.body.dataset.details === '1', null, 1200);
      const sOpen = await st(page);
      await page.keyboard.press(key);
      const off = await until(page, () => document.body.dataset.details !== '1', null, 1200);
      note(`${key} details`, on && off && Number(sOpen.scene) === s, `from scene ${s}: opened ${on}, closed by second press ${off}, scene while open ${sOpen.scene}`, key === 'D');
      if (key === 'd' && on && !(sOpen.details === true || sOpen.details === '1' || sOpen.details === 1)) fails.push(`state().details is ${JSON.stringify(sOpen.details)} while body[data-details]="1" (scene ${s})`);
    }
    {
      await reset(s);
      await page.keyboard.press('d');
      const on = await until(page, () => document.body.dataset.details === '1', null, 1200);
      await page.keyboard.press('Escape');
      const off = await until(page, () => document.body.dataset.details !== '1', null, 1200);
      note('Escape closes details', on && off && Number((await st(page)).scene) === s, `from scene ${s}: opened ${on}, closed ${off}`);
      await reset(s);
      await page.keyboard.press('Escape'); await page.waitForTimeout(150);
      const after = await st(page);
      note('Escape closes details', Number(after.scene) === s && after.ds.details !== '1', `Escape with nothing open changed the page: ${JSON.stringify(after)}`);
    }
    for (const key of ['r', 'R']) {
      await reset(s);
      await page.keyboard.press('d'); await page.waitForTimeout(120);
      await page.keyboard.press(key);
      const ok = await until(page, () => document.body.dataset.scene === '1', null, 1500);
      const a = await st(page);
      note(`${key} restart`, ok, `from scene ${s} went to ${a.scene}`, key === 'R');
      if (key === 'r' && s === 4) row(G, 'R restart: what it does besides going to scene 1', 'INFO', `after R from scene 4 with details open: playing=${a.playing}, details=${JSON.stringify(a.ds.details ?? '(absent)')}`);
    }
    for (const key of ['f', 'F']) {
      await reset(s);
      const before = await page.evaluate(() => window.__cap.fs.request);
      await page.keyboard.press(key); await page.waitForTimeout(200);
      const fsr = await page.evaluate(() => window.__cap.fs);
      const a = await st(page);
      note(`${key} full screen`, fsr.request === before + 1 && Number(a.scene) === s, `from scene ${s}: full screen requested ${fsr.request - before} times, scene now ${a.scene}`, key === 'F');
    }
  }
  for (const [name, t] of Object.entries(tally)) row(G, `${name}, from every scene`, t.fail ? 'FAIL' : (t.warn ? 'WARN' : 'PASS'), `${t.pass} ok${t.fail ? `, ${t.fail} failed` : ''}${t.warn ? `, ${t.warn} warnings` : ''}${t.fail || t.warn ? `: ${[...fails, ...warns].filter((m) => m.startsWith(name)).slice(0, 3).join(' | ')}` : ''}`);
  for (const m of fails.filter((x) => !Object.keys(tally).some((n) => x.startsWith(n)))) row(G, 'keyboard state', 'FAIL', m);
  for (const m of warns.filter((x) => !Object.keys(tally).some((n) => x.startsWith(n)))) row(G, 'keyboard note', 'WARN', m);
  const fsOn = await page.evaluate(() => window.__cap.fs.on);
  row(G, 'full screen is requested on', 'INFO', `${fsOn || 'nothing'} (the request is intercepted here: a headless browser has no full screen)`);
  const errs = errorsOf(o.log);
  row(G, 'no console error or uncaught exception during the keyboard run', errs.length === 0, errs.slice(0, 3).join(' | '));
  await o.close();
}

// ---------- timed journey ----------
async function journey() {
  const G = 'journey';
  const o = await open({ autoplay: 1, nosensor: 1 });
  const { page } = o;
  const done = await until(page, () => { const e = window.__cap.events; const i = e.findIndex((x) => x.playing === true); return i >= 0 && e.slice(i).some((x) => x.playing === false); }, null, 64000);
  await page.waitForTimeout(3500);
  const ev = await page.evaluate(() => window.__cap.events);
  const end = await st(page).catch(() => null);
  const iStart = ev.findIndex((x) => x.playing === true);
  if (iStart < 0) { row(G, 'timed journey starts with ?autoplay=1', false, `events: ${JSON.stringify(ev.slice(0, 6))}`); await o.close(); return; }
  const t0 = ev[iStart].t;
  const at = (n) => { const e = ev.slice(iStart).find((x) => x.scene === String(n)); return e ? (e.t - t0) / 1000 : null; };
  const stopEv = ev.slice(iStart).find((x) => x.playing === false);
  const tEnd = stopEv ? (stopEv.t - t0) / 1000 : null;
  const starts = [at(1), at(2), at(3), at(4)];
  const durs = [starts[1] - starts[0], starts[2] - starts[1], starts[3] - starts[2], tEnd === null ? null : tEnd - starts[3]];
  const fmt = (x) => (x === null || Number.isNaN(x) ? '?' : x.toFixed(2));
  row(G, 'scenes come in the order 1, 2, 3, 4', starts.every((x) => x !== null) && starts[0] < starts[1] && starts[1] < starts[2] && starts[2] < starts[3] && ev[iStart].scene === '1', `scene start times ${starts.map(fmt).join(', ')} s`);
  row(G, 'scene durations 12, 14, 13, 13 s (each within 1 s)', durs.every((d, i) => d !== null && Math.abs(d - DURATIONS_S[i]) <= 1), `measured ${durs.map(fmt).join(', ')} s`);
  row(G, 'the journey takes 52 s (within 2 s)', done && tEnd !== null && Math.abs(tEnd - 52) <= 2, done ? `measured ${fmt(tEnd)} s from play to stop` : 'playing never went back to false within 64 s');
  row(G, 'it then rests on scene 4', !!end && Number(end.scene) === 4 && end.playing === false && end.ds.scene === '4', `3.5 s after the end: ${JSON.stringify(end)}`);
  const errs = errorsOf(o.log);
  row(G, 'no console error or uncaught exception during the journey', errs.length === 0, errs.slice(0, 3).join(' | '));
  await o.close();
}

// ---------- offline ----------
async function offline() {
  const G = 'offline';
  for (const [label, params] of [['default address', {}], ['?nosensor=1', { nosensor: 1 }]]) {
    const o = await open(params, { blockExternal: true, label: `offline ${label}` });
    const { page } = o;
    row(G, `page loads with every host but 127.0.0.1 blocked (${label})`, o.ready, o.ready ? '' : 'body[data-ready] never became "1"');
    const per = [];
    for (const n of SCENES) {
      await gotoScene(page, n); await settle(page, 2500, sceneWaitMs(n));
      const s = await page.evaluate(SURVEY);
      const title = await testidText(page, 'scene-title');
      const broken = s.imgs.filter((i) => !i.ok).map((i) => i.src.split('/').slice(-2).join('/'));
      per.push({ n, ok: title.visible > 0 && !!title.text && s.texts.length >= 3 && broken.length === 0, title: title.text, texts: s.texts.length, imgs: s.imgs.length, broken });
      if (label === 'default address') await page.screenshot({ path: named(`offline-scene-${n}.png`) });
      await setDetails(page, true); await settle(page, 1500, 250);
      await eachDetailsPage(page, async (k) => {
        const d = await page.evaluate(SURVEY);
        const dbroken = d.imgs.filter((i) => !i.ok).map((i) => i.src.split('/').slice(-2).join('/'));
        per[per.length - 1].detailPictures = (per[per.length - 1].detailPictures || 0) + d.imgs.length;
        if (dbroken.length) { per[per.length - 1].ok = false; per[per.length - 1].broken.push(...dbroken.map((x) => `details page ${k}:${x}`)); }
      });
      await setDetails(page, false);
    }
    row(G, `all four scenes render offline (${label})`, per.every((p) => p.ok), per.map((p) => `${p.n}: "${cut(p.title, 28)}" ${p.texts} texts, ${p.imgs} pictures (+${p.detailPictures || 0} in details)${p.broken.length ? `, BROKEN ${p.broken.join(',')}` : ''}`).join('; '));
    const others = [...new Set([...o.log.external, ...o.log.blocked])];
    row(G, `no request to any other host (${label})`, others.length === 0, others.length ? others.slice(0, 4).join(' ') : `${o.log.requests.length} requests, hosts: ${[...new Set(o.log.requests.map((u) => { try { return new URL(u).host || new URL(u).protocol; } catch { return '?'; } }))].join(', ')}`);
    row(G, `no missing file (${label})`, o.log.bad.length === 0 && o.log.failed.length === 0, [...o.log.bad, ...o.log.failed].slice(0, 4).join(' | '));
    const errs = errorsOf(o.log);
    row(G, `no console error or uncaught exception (${label})`, errs.length === 0, errs.slice(0, 3).join(' | '));
    fs.writeFileSync(named(`offline-requests-${label.replace(/\W+/g, '')}.txt`), `${o.log.requests.join('\n')}\n`);
    await o.close();
  }
}

// ---------- sensor states ----------
const NOT_LIVE = (s) => !/\blive\b/i.test(String(s || '').replace(/not\s+live/gi, '').replace(/live\s+when/gi, ''));
const ICT = 'Asia/Bangkok';
const REC_DATE = /26\s+Dec(ember)?\s+2026|2026-12-26|26\/12\/2026/i;
function todayPattern(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: ICT }).formatToParts(d).map((x) => [x.type, x.value]));
  const mm = new Intl.DateTimeFormat('en-GB', { month: '2-digit', timeZone: ICT }).format(d);
  const dd = String(p.day).padStart(2, '0');
  return { text: `${p.day} ${p.month.slice(0, 3)} ${p.year}`, re: new RegExp(`\\b0?${p.day}\\s+${p.month.slice(0, 3)}[a-z]*\\.?\\s+${p.year}|${p.year}-${mm}-${dd}|\\b${dd}/${mm}/${p.year}`, 'i'), isRecordingDay: `${p.day} ${p.month} ${p.year}` === '26 December 2026' };
}
/** Clock times in a label, as minutes of the day. */
const clockTimes = (s) => [...String(s).matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b/g)].map((m) => ({ text: m[0], min: Number(m[1]) * 60 + Number(m[2]) }));
function insideRecording(mins, recording) {
  // the recording's period, as minutes of the day, in local time (ICT) and in UTC
  const span = (tz) => [recording.recorded_from, recording.recorded_to].map((iso) => { const [h, m] = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(iso)).split(':').map(Number); return h * 60 + m; });
  return [span(ICT), span('UTC')].some(([a, b]) => mins >= a - 1 && mins <= b + 1);
}
function nowClocks() {
  const out = [];
  for (const off of [-60000, 0, 60000]) for (const tz of [ICT, 'UTC']) out.push(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(Date.now() + off)));
  return [...new Set(out)];
}
async function sensorPanel(page) {
  await gotoScene(page, 1); await settle(page, 2000, 500);
  const [status, pm, time] = [await testidText(page, 'sensor-status'), await testidText(page, 'sensor-pm25'), await testidText(page, 'sensor-time')];
  const look = await page.evaluate(() => {
    const e = document.querySelector('[data-testid="sensor-pm25"]'); if (!e) return null;
    const cs = getComputedStyle(e);
    return { style: [cs.color, cs.webkitTextFillColor, cs.webkitTextStrokeWidth, cs.opacity].join(' | '), block: (e.parentElement?.innerText || '').replace(/\s+/g, ' ').trim() };
  });
  return { status: status.text || '', pm: pm.text || '', pmVisible: pm.visible > 0, pmStyle: look?.style ?? '', pmBlock: look?.block ?? '', time: time.text || '', all: await visibleText(page, { withDetails: false }), ds: await page.evaluate(() => document.body.dataset.sensor) };
}
async function sensor() {
  const G = 'sensor';
  const recording = JSON.parse(fs.readFileSync(path.join(STAGE_DIR, 'data', 'sensor-recorded.json'), 'utf8'));
  const pmCol = recording.columns.indexOf('pm25');
  const recordedPm = new Set(recording.rows.map((r) => r[pmCol]));
  const num = (s) => { const m = String(s).match(/\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
  const today = todayPattern();
  let readingStyle = null; // how the number is drawn when it is a real (recorded) reading
  /** The time label of a recording (bundled or replayed): the recording's day, never today, and clock times inside the recording. */
  const recordedTimeCheck = (p) => {
    const label = `${p.status} ${p.time}`;
    const times = clockTimes(p.time);
    const outsideRec = times.filter((t) => !insideRecording(t.min, recording));
    const nowShown = nowClocks().filter((c) => times.some((t) => t.text.startsWith(c)) && !insideRecording(Number(c.slice(0, 2)) * 60 + Number(c.slice(3)), recording));
    const hasDate = REC_DATE.test(label);
    const hasToday = !today.isRecordingDay && today.re.test(label);
    return { ok: hasDate && !hasToday && nowShown.length === 0 && outsideRec.length === 0, detail: `status "${cut(p.status, 70)}", time "${cut(p.time, 70)}": 26 Dec 2026 ${hasDate ? 'shown' : 'NOT shown'}${hasToday ? `, TODAY'S DATE (${today.text}) SHOWN` : ''}${nowShown.length ? `, THE CURRENT CLOCK TIME ${nowShown.join('/')} IS SHOWN` : ''}${outsideRec.length ? `, times outside the recording (21:36 to 22:39 ICT): ${outsideRec.map((t) => t.text).join(', ')}` : ''}` };
  };

  // 1. no bridge at all
  for (const [label, params, bases] of [['bridge unreachable', { scene: 1, station: `http://127.0.0.1:${PORTS.closed}` }, [`http://127.0.0.1:${PORTS.closed}`]], ['?nosensor=1', { scene: 1, nosensor: 1 }, []]]) {
    const o = await open(params, { stationBases: bases, label: `sensor ${label}` });
    await waitSensor(o.page, 'recorded', 8000);
    const p = await sensorPanel(o.page);
    row(G, `no bridge (${label}): the page says recorded`, p.ds === 'recorded' && /RECORDED/i.test(p.status) && NOT_LIVE(p.status), `data-sensor="${p.ds}", status "${cut(p.status, 80)}"`);
    const tc = recordedTimeCheck(p);
    row(G, `no bridge (${label}): shows the recording's real date and times, not today's`, tc.ok, tc.detail);
    row(G, `no bridge (${label}): says "sensor not connected now"`, /sensor not connected now/i.test(p.all), /sensor not connected now/i.test(p.all) ? '' : 'the words are not on scene 1');
    const n = num(p.pm);
    readingStyle = p.pmStyle;
    row(G, `no bridge (${label}): the PM2.5 number is a value from the recording`, n !== null && recordedPm.has(n) && p.pmVisible, `shows "${cut(p.pm, 30)}"; the recording holds ${[...recordedPm].sort((a, b) => a - b).join(', ')}`);
    if (label === 'bridge unreachable') await o.page.screenshot({ path: named('sensor-recorded-unreachable.png') });
    const errs = errorsOf(o.log);
    row(G, `no bridge (${label}): no console error or uncaught exception`, errs.length === 0, errs.slice(0, 3).join(' | ') || (o.log.stationNetErrors.length ? `(${o.log.stationNetErrors.length} browser notices of the failed fetch, which a page cannot prevent)` : ''));
    await o.close();
  }

  // 2. the coordinator's bridge with no sensor (stale), read only
  {
    const l = await getJson(`${COORDINATOR_BRIDGE}/api/telemetry/latest`);
    if (!l) row(G, 'stale bridge on 8787: falls back to the recording', 'SKIP', 'nothing answers on 8787 right now');
    else {
      const o = await open({ scene: 1 }, { label: 'sensor stale 8787' });
      await waitSensor(o.page, 'recorded', 8000);
      const p = await sensorPanel(o.page);
      const usedDefault = o.log.requests.some((u) => u.startsWith(COORDINATOR_BRIDGE));
      const want = l.state === 'live' && l.mode === 'live' && l.fixture === false ? 'live' : 'recorded';
      if (want === 'live') row(G, 'bridge on 8787 is LIVE right now (a sensor is attached)', p.ds === 'live', `data-sensor="${p.ds}", status "${cut(p.status, 80)}"`);
      else {
        row(G, `bridge on 8787 answers "${l.state}": the page says recorded, not live`, p.ds === 'recorded' && /RECORDED/i.test(p.status) && NOT_LIVE(p.status) && /sensor not connected now/i.test(p.all), `data-sensor="${p.ds}", status "${cut(p.status, 80)}"`);
        const tc = recordedTimeCheck(p);
        row(G, `bridge on 8787 answers "${l.state}": shows the recording's real date and times`, tc.ok, tc.detail);
      }
      row(G, 'with no ?station the page asks 127.0.0.1:8787', usedDefault, usedDefault ? '' : 'no request to 8787 seen');
      const errs = errorsOf(o.log);
      row(G, 'stale bridge: no console error or uncaught exception', errs.length === 0, errs.slice(0, 3).join(' | '));
      await o.close();
    }
  }

  // 3. replay of the genuine recording
  {
    const src = await startReplay();
    await sleep(3000);
    const o = await open({ scene: 1, station: src.base }, { stationBases: [src.base], label: 'sensor replay' });
    const got = await waitSensor(o.page, 'replay', 8000);
    const b1 = await getJson(`${src.base}/api/telemetry/latest`);
    const p = await sensorPanel(o.page);
    const b2 = await getJson(`${src.base}/api/telemetry/latest`);
    row(G, 'replay bridge: the page says replay', got && p.ds === 'replay', `data-sensor="${p.ds}" (the bridge sends mode "replay" with fixture true)`);
    row(G, 'replay bridge: labelled RECORDED, never live or simulated', /RECORDED/i.test(p.status) && NOT_LIVE(p.status) && !/SIMULATED/i.test(p.status), `status "${cut(p.status, 90)}"`);
    // In a replay host_ts is the time of serving. The period comes from /api/health -> replay.recorded_from / recorded_to.
    const tc = recordedTimeCheck(p);
    row(G, 'replay bridge: the sample time or period shows 26 Dec 2026, not today\'s date or the current time', tc.ok, tc.detail);
    await o.page.waitForTimeout(4200); // two more polls: the label must still not turn into the re-stamped time
    const p2 = await sensorPanel(o.page);
    const tc2 = recordedTimeCheck(p2);
    row(G, 'replay bridge: still so after two more readings', tc2.ok && p2.ds === 'replay', tc2.detail);
    const n = num(p.pm); const bridgeVals = [b1, b2].map((b) => b?.record?.measured?.pm25_ugm3);
    row(G, 'replay bridge: the number shown is a recorded value', n !== null && recordedPm.has(n) && p.pmVisible, `shows "${cut(p.pm, 30)}", bridge had ${bridgeVals.join(' then ')}`);
    await o.page.screenshot({ path: named('sensor-replay.png') });
    const errs = errorsOf(o.log);
    row(G, 'replay bridge: no console error or uncaught exception', errs.length === 0, errs.slice(0, 3).join(' | '));
    await o.close();
    await stop(src.proc);
  }

  // 4. simulator
  {
    const src = await startSimulated();
    await sleep(2500);
    const o = await open({ scene: 1, station: src.base }, { stationBases: [src.base], label: 'sensor simulated' });
    const got = await waitSensor(o.page, 'simulated', 8000);
    const p = await sensorPanel(o.page);
    const b = await getJson(`${src.base}/api/telemetry/latest`);
    row(G, 'simulated bridge: the page says simulated', got && p.ds === 'simulated', `data-sensor="${p.ds}"`);
    row(G, 'simulated bridge: labelled "SIMULATED, not a measurement"', /SIMULATED/i.test(p.status) && /not a measurement/i.test(p.all) && NOT_LIVE(p.status), `status "${cut(p.status, 90)}"`);
    const n = num(p.pm);
    const shown = p.pmVisible && n !== null;
    // A simulated number may be on screen only if it cannot be taken for a reading: drawn differently from a reading, and named "simulated" right beside the number.
    const drawnDifferently = !!readingStyle && p.pmStyle !== readingStyle; const namedBeside = /simulated/i.test(p.pmBlock);
    row(G, 'simulated bridge: the number is not shown as a reading', !shown || (drawnDifferently && namedBeside), shown ? `number and unit read "${cut(p.pmBlock, 40)}" (simulator value ${b?.record?.measured?.pm25_ugm3}); drawn differently from a reading: ${drawnDifferently} (${p.pmStyle} against ${readingStyle}); "simulated" beside the number: ${namedBeside}; see out/checks/sensor-simulated${TAG}.png` : `the PM2.5 element shows "${cut(p.pm, 30)}"`);
    const side = p.all.match(/Temperature[\s\S]{0,40}?°C[\s\S]{0,40}?%/i);
    const sideMarked = /simulated/i.test(p.all.slice(p.all.search(/Temperature/i) >= 0 ? p.all.search(/Temperature/i) - 40 : 0, (p.all.search(/Humidity/i) >= 0 ? p.all.search(/Humidity/i) : 0) + 80));
    row(G, 'simulated bridge: temperature and humidity are not shown as readings either', !side || sideMarked ? 'PASS' : 'WARN', side ? `"${cut(side[0], 60)}" ${sideMarked ? 'with the word simulated beside it' : 'with no "simulated" beside it'}` : 'not shown');
    await o.page.screenshot({ path: named('sensor-simulated.png') });
    const errs = errorsOf(o.log);
    row(G, 'simulated bridge: no console error or uncaught exception', errs.length === 0, errs.slice(0, 3).join(' | '));
    await o.close();
    await src.stop();
  }

  // 5. live rendering path, through the live-payload stand-in (test use only)
  {
    const src = await startStandIn();
    const o = await open({ scene: 1, station: src.base }, { stationBases: [src.base], label: 'sensor live-payload-stand-in' });
    const got = await waitSensor(o.page, 'live', 8000);
    const p = await sensorPanel(o.page);
    row(G, 'live-payload stand-in: the page says live', got && p.ds === 'live' && /\bLIVE\b/i.test(p.status) && !/RECORDED|SIMULATED/i.test(p.status), `data-sensor="${p.ds}", status "${cut(p.status, 80)}"`);
    row(G, 'live-payload stand-in: shows the payload\'s PM2.5 (11)', num(p.pm) === 11 && p.pmVisible, `shows "${cut(p.pm, 30)}"`);
    const near = nowClocks();
    row(G, 'live-payload stand-in: shows the sample time (now)', near.some((t) => `${p.time} ${p.status}`.includes(t)), `time "${cut(p.time, 60)}", now ${near.join('/')}`);
    const gases = /TVOC|eCO2|CO₂|CO2|formaldehyde|eCH2O|HCHO/i.test(p.all);
    row(G, 'live-payload stand-in: derived gases are not shown', !gases, gases ? cut(p.all.match(/.{0,30}(TVOC|eCO2|CO₂|CO2|formaldehyde|eCH2O|HCHO).{0,30}/i)?.[0]) : '');
    await o.page.evaluate(() => { const d = document.createElement('div'); d.textContent = 'TEST ONLY: live-payload stand-in. One captured real response served again. NOT a live reading.'; d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;background:#c00;color:#fff;font:700 34px system-ui;padding:14px;text-align:center'; document.body.appendChild(d); });
    await o.page.screenshot({ path: path.join(dir, 'test-only', `live-payload-stand-in--NOT-A-LIVE-READING${TAG}.png`) });
    const errs = errorsOf(o.log);
    row(G, 'live-payload stand-in: no console error or uncaught exception', errs.length === 0, errs.slice(0, 3).join(' | '));
    await o.close();
    await stop(src.proc);
  }
  // 5b. a live record with quality.ok false is never headlined (payload altered for this test only)
  {
    const src = await startStandIn(PORTS.standIn, 'not-ok');
    const o = await open({ scene: 1, station: src.base }, { stationBases: [src.base], label: 'sensor stand-in quality not ok' });
    await o.page.waitForTimeout(3000);
    const p = await sensorPanel(o.page);
    row(G, 'live-payload stand-in with quality.ok false: the value is not headlined', !(p.pmVisible && num(p.pm) === 11 && p.ds === 'live'), `data-sensor="${p.ds}", PM2.5 element "${cut(p.pm, 30)}", status "${cut(p.status, 70)}"`);
    const errs = errorsOf(o.log);
    row(G, 'quality.ok false: no console error or uncaught exception', errs.length === 0, errs.slice(0, 3).join(' | '));
    await o.close();
    await stop(src.proc);
  }

  // 5c. the real bridge right after a restart or an unplug: "stale" with a young age. Not current, so not live.
  {
    const src = await startStandIn(PORTS.standIn, 'stale-young');
    const o = await open({ scene: 1, station: src.base }, { stationBases: [src.base], label: 'sensor stand-in stale with a young age' });
    await o.page.waitForTimeout(2500);
    const p = await sensorPanel(o.page);
    row(G, 'bridge says "stale" with an age under 6 s (just restarted or unplugged): recorded, not live', p.ds === 'recorded' && /RECORDED/i.test(p.status) && NOT_LIVE(p.status), `data-sensor="${p.ds}", status "${cut(p.status, 70)}"`);
    await o.close();
    await stop(src.proc);
  }

  // 5d. bridges that misbehave: the page must stay up, say recorded, and throw nothing
  {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    const cases = [
      ['accepts the connection and never answers', () => net.createServer(() => { /* say nothing */ })],
      ['answers 500 with text', () => http.createServer((q, r) => { r.writeHead(500, { ...cors, 'Content-Type': 'text/plain' }); r.end('boom'); })],
      ['answers 200 with something that is not JSON', () => http.createServer((q, r) => { r.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); r.end('<html>not json'); })],
      ['answers with an empty object', () => http.createServer((q, r) => { r.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); r.end('{}'); })],
      ['has no data yet (state "no_data", record null)', () => http.createServer((q, r) => { r.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); r.end(q.url.startsWith('/api/telemetry/history') ? '{"mode":"live","fixture":false,"count":0,"records":[]}' : '{"state":"no_data","age_ms":null,"record":null,"fixture":false,"mode":"live","last_frame_age_ms":null}'); })],
    ];
    for (const [name, make] of cases) {
      const server = make();
      const socks = new Set();
      server.on('connection', (c) => { socks.add(c); c.on('close', () => socks.delete(c)); });
      await new Promise((res) => server.listen(PORTS.transient, '127.0.0.1', res));
      const base = `http://127.0.0.1:${PORTS.transient}`;
      const t = Date.now();
      const o = await open({ scene: 1, station: base }, { stationBases: [base], label: `sensor bridge ${name}` });
      const readyS = (Date.now() - t) / 1000;
      await o.page.waitForTimeout(4500);
      const p = await sensorPanel(o.page);
      const errs = errorsOf(o.log);
      row(G, `bridge that ${name}: page ready, recorded, no error`, o.ready && readyS <= 6 && p.ds === 'recorded' && /RECORDED/i.test(p.status) && errs.length === 0, `ready after ${readyS.toFixed(1)} s, data-sensor="${p.ds}"${errs.length ? `, ${errs.slice(0, 2).join(' | ')}` : ''}`);
      await o.close();
      for (const c of socks) c.destroy();
      await new Promise((res) => server.close(res));
    }
  }

  // 6. a bridge that appears, and then disappears, with the page left open
  for (const kind of ['replay', 'live-payload-stand-in']) {
    const port = PORTS.transient; const base = `http://127.0.0.1:${port}`;
    const want = kind === 'replay' ? 'replay' : 'live';
    const o = await open({ scene: 1, station: base }, { stationBases: [base], label: `sensor ${kind} appears and disappears` });
    await waitSensor(o.page, 'recorded', 8000);
    const before = await o.page.evaluate(() => { window.__mark = Math.random(); return { mark: window.__mark, sensor: document.body.dataset.sensor }; });
    const src = kind === 'replay' ? await startReplay(port) : await startStandIn(port);
    let t = Date.now();
    const up = await until(o.page, (w) => document.body.dataset.sensor === w, want, 10000);
    const tUp = (Date.now() - t) / 1000;
    row(G, `${kind} appears mid-run: state changes to ${want} within 6 s, no reload`, up && tUp <= 6 && before.sensor === 'recorded', `was "${before.sensor}", became "${await o.page.evaluate(() => document.body.dataset.sensor)}" after ${tUp.toFixed(1)} s`);
    await o.page.waitForTimeout(2500);
    await stop(src.proc);
    t = Date.now();
    const down = await until(o.page, () => document.body.dataset.sensor === 'recorded', null, 12000);
    const tDown = (Date.now() - t) / 1000;
    const after = await o.page.evaluate(() => ({ mark: window.__mark, sensor: document.body.dataset.sensor }));
    const p = await sensorPanel(o.page);
    row(G, `${kind} disappears mid-run: state changes to recorded within 6 s, no reload`, down && tDown <= 6 && after.mark === before.mark && /RECORDED/i.test(p.status) && NOT_LIVE(p.status), `became "${after.sensor}" after ${tDown.toFixed(1)} s, same page ${after.mark === before.mark}, status "${cut(p.status, 60)}"`);
    const errs = errorsOf(o.log);
    row(G, `${kind} appears and disappears: no console error or uncaught exception`, errs.length === 0, errs.slice(0, 3).join(' | ') || `(${o.log.stationNetErrors.length} browser notices of failed fetches to the station address, not counted)`);
    await o.close();
  }
}

// ---------- honesty text ----------
const FORBIDDEN = [['"21 March"', /21\s+March/i], ['"23.5"', /23\.5/]];
const FORBIDDEN_MORE = [['21 March in another form', /\b21\s+Mar\b|March\s+21|2025-03-21|21\/0?3\/2025/i], ['24 March (the mock\'s second picture)', /\b24\s+Mar(ch)?\b|March\s+24|2025-03-24/i]];
const views = { count: 0 };
async function forbiddenPass(page, where, hits) {
  for (const n of SCENES) {
    for (const details of [false, true]) {
      await gotoScene(page, n); await setDetails(page, details); await page.waitForTimeout(250);
      const look = async (k) => {
        const text = await page.evaluate(ALLTEXT);
        views.count += 1;
        for (const [name, re] of [...FORBIDDEN, ...FORBIDDEN_MORE]) {
          const m = text.match(new RegExp(`.{0,40}(${re.source}).{0,40}`, re.flags));
          if (m) hits.push({ name, where: `${where}, scene ${n}${details ? ` details page ${k}` : ''}`, context: m[0].replace(/\s+/g, ' ') });
        }
      };
      if (details) await eachDetailsPage(page, look); else await look(1);
    }
  }
  await setDetails(page, false);
}
async function honesty() {
  const G = 'honesty';
  const hits = [];
  const o = await open({ nosensor: 1 }, { label: 'honesty recorded' });
  const { page } = o;
  await forbiddenPass(page, 'recorded', hits);

  // scene 2: the example plot's tag
  await gotoScene(page, 2); await setDetails(page, false); await settle(page, 2500, sceneWaitMs(2));
  const t2 = await visibleText(page, { withDetails: false });
  const ex = t2.match(/[^\n.]{0,60}example[^\n.]{0,80}/i);
  row(G, 'scene 2: the example plot\'s tag is present', !!ex && /example\s+plot|example[^.\n]{0,30}plot/i.test(t2), ex ? `"${cut(ex[0], 120)}"` : 'no visible text with "example plot" on scene 2');
  const flat2 = t2.replace(/\s*\n\s*/g, ' ');
  const noAg = /(no|without|not (part of|under) an?)\s+agreement/i.test(flat2); const noPay = /(no|without)\s+(payment|money)/i.test(flat2); const notVillage = /not (a |one of the |Village|a village)|different plot|another plot|not Village/i.test(flat2);
  row(G, 'scene 2: the example is labelled as a different plot with no agreement and no payment', noAg && noPay ? 'PASS' : 'WARN', `no agreement ${noAg ? 'said' : 'NOT said'}, no payment ${noPay ? 'said' : 'NOT said'}, different plot or not a village ${notVillage ? 'said' : 'not said'}`);

  // scene 4: own jurors, after the ruling
  await gotoScene(page, 4); await settle(page, 2500, 500);
  const t4 = await visibleText(page, { withDetails: false });
  const sentences = t4.split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const flat = t4.replace(/\s*\n\s*/g, ' ');
  const own = flat.match(/[^.]{0,120}(juror|seat|vote)[^.]{0,120}/gi)?.find((s) => /\b(team|our|own|we|ourselves)\b/i.test(s));
  const after = flat.match(/[^.]{0,120}after the ruling[^.]{0,80}/i) || flat.match(/[^.]{0,120}after (it|the case) was ruled[^.]{0,80}/i);
  row(G, 'scene 4: the own-jurors sentence is on screen without opening details', !!own, own ? `"${cut(own, 150)}"` : `nothing found; sentences with juror: ${cut(sentences.filter((s) => /juror|seat|vote/i.test(s)).join(' | '), 200) || 'none'}`);
  row(G, 'scene 4: the after-the-ruling sentence is on screen without opening details', !!after, after ? `"${cut(after[0], 150)}"` : `nothing found; sentences with ruling: ${cut(sentences.filter((s) => /ruling|ruled/i.test(s)).join(' | '), 200) || 'none'}`);
  row(G, 'scene 4: says the money is test money on a test network', /test (USDC|money|network|token)/i.test(flat) ? 'PASS' : 'WARN', cut(flat.match(/[^.]{0,60}test (USDC|money|network|token)[^.]{0,60}/i)?.[0] || 'not said on scene 4', 140));

  // disclosure line on every scene
  const disc = [];
  for (const n of SCENES) {
    await gotoScene(page, n); await settle(page, 2000, 350);
    const s = await page.evaluate(SURVEY);
    const inside = s.texts.filter((t) => /\[data-testid=disclosure\]/.test(t.sel));
    const el = await testidText(page, 'disclosure');
    disc.push({ n, ok: inside.length > 0 && el.visible > 0 && !!el.text, text: el.text, size: inside.length ? Math.min(...inside.map((t) => t.size)) : null, op: inside.length ? Math.min(...inside.map((t) => t.op)) : null });
  }
  row(G, 'the disclosure line is visible on every scene', disc.every((d) => d.ok), disc.map((d) => `${d.n}: ${d.ok ? `${d.size}px, opacity ${d.op}` : 'NOT VISIBLE'}`).join('; '));
  row(G, 'the disclosure line: text', 'INFO', `"${cut(disc[0].text, 220)}"`);
  const dtext = disc.map((d) => d.text || '').join(' ');
  row(G, 'the disclosure line names test money and invented villages', /test/i.test(dtext) && /(invented|fictional|made up|not real|simulated|example)/i.test(dtext) ? 'PASS' : 'WARN', '');
  await o.close();

  // forbidden strings again with a bridge answering (default address: the stale bridge, if it is up)
  const o2 = await open({}, { label: 'honesty default address' });
  await forbiddenPass(o2.page, 'default address', hits);
  await o2.close();

  for (const [name] of FORBIDDEN) {
    const h = hits.filter((x) => x.name === name);
    row(G, `${name} never appears in any scene or details layer`, h.length === 0, h.length ? `${h.length} places, first: ${h[0].where}: "…${cut(h[0].context, 100)}…"` : `looked at all text and attributes, shown or hidden, in ${views.count} views (every scene and every page of every details layer, twice)`);
  }
  for (const [name] of FORBIDDEN_MORE) {
    const h = hits.filter((x) => x.name === name);
    row(G, `${name} never appears`, h.length === 0 ? 'PASS' : (name.startsWith('21') ? 'FAIL' : 'WARN'), h.length ? `${h.length} places, first: ${h[0].where}: "…${cut(h[0].context, 100)}…"` : '');
  }
  fs.writeFileSync(named('forbidden-hits.json'), JSON.stringify(hits, null, 2));
}

// ---------- layout ----------
async function layout() {
  const G = 'layout';
  const report = { small: [], outside: [], clipped: [], overlaps: [], escapes: [], minSize: {} };
  for (const [w, h] of [[1920, 1080], [1280, 720]]) {
    const o = await open({ nosensor: 1 }, { viewport: { width: w, height: h }, label: `layout ${w}x${h}` });
    const { page } = o;
    for (const n of SCENES) {
      for (const details of [false, true]) {
        await gotoScene(page, n); await setDetails(page, details); await settle(page, 2500, sceneWaitMs(n, details));
        const look = async (k) => {
          const s = await page.evaluate(SURVEY);
          const where = `${w}x${h} scene ${n}${details ? ` details page ${k}` : ''}`;
          const main = s.texts.filter((t) => !t.inDetails);
          if (!details) {
            report.minSize[where] = main.length ? Math.min(...main.map((t) => t.size)) : null;
            if (w === 1920) for (const t of main.filter((x) => x.size < 27.95)) report.small.push({ where, ...t });
          } else {
            const inside = s.texts.filter((t) => t.inDetails);
            if (inside.length) report.minDetails = Math.min(report.minDetails ?? 1e9, ...inside.map((t) => t.size * (1920 / w)));
            report.detailViews = (report.detailViews || 0) + 1;
          }
          for (const x of s.outside) report.outside.push({ where, ...x });
          if (s.scroll.w > w + 1 || s.scroll.h > h + 1) report.outside.push({ where, kind: 'page scrolls', sel: 'document', x: 0, y: 0, r: s.scroll.w, b: s.scroll.h, text: '' });
          for (const x of s.clipped) report.clipped.push({ where, ...x });
          for (const x of s.overlaps) report.overlaps.push({ where, sel: x.sel, text: `"${x.a}" over "${x.b}"`, ...x });
          for (const x of s.escapes) report.escapes.push({ where, sel: x.card, ...x });
          for (const x of s.across) report.escapes.push({ where, sel: x.card, text: x.text, by: x.h, across: true });
          for (const x of s.cardOverlaps) report.overlaps.push({ where, sel: x.a, text: `card ${cut(x.a, 34)} over card ${cut(x.b, 34)}`, w: x.w, h: x.h });
        };
        if (details) await eachDetailsPage(page, look); else await look(1);
      }
    }
    await setDetails(page, false);
    await o.close();
  }
  const uniq = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, { ...x, count: 0, wheres: [] }); const e = m.get(k); e.count += 1; if (!e.wheres.includes(x.where)) e.wheres.push(x.where); } return [...m.values()]; };
  const small = uniq(report.small, (x) => `${x.sel}|${x.text}`);
  row(G, 'no text smaller than 28 px on the main scenes at 1920 x 1080', small.length === 0, small.length ? `${small.length} items, smallest ${Math.min(...small.map((x) => x.size))}px: ${small.sort((a, b) => a.size - b.size).slice(0, 4).map((x) => `${x.size}px "${cut(x.text, 28)}" (${x.wheres[0].replace('1920x1080 ', '')})`).join('; ')}` : `smallest per scene: ${SCENES.map((n) => report.minSize[`1920x1080 scene ${n}`]).join(', ')} px`);
  const out1080 = uniq(report.outside.filter((x) => x.where.startsWith('1920')), (x) => `${x.sel}|${x.text}`);
  row(G, 'no element overflows the 1920 x 1080 stage (scenes and details)', out1080.length === 0, out1080.slice(0, 4).map((x) => `${x.kind} ${cut(x.sel, 50)} "${cut(x.text, 24)}" box ${x.x},${x.y} to ${x.r},${x.b} (${x.wheres[0].replace('1920x1080 ', '')})`).join('; '));
  const out720 = uniq(report.outside.filter((x) => x.where.startsWith('1280')), (x) => `${x.sel}|${x.text}`);
  row(G, 'no element overflows at 1280 x 720', out720.length === 0 ? 'PASS' : 'WARN', out720.slice(0, 3).map((x) => `${x.kind} ${cut(x.sel, 50)} box ${x.x},${x.y} to ${x.r},${x.b} (${x.wheres[0]})`).join('; '));
  const clip = uniq(report.clipped, (x) => `${x.sel}|${x.text}`);
  const clipMain = clip.filter((x) => !x.inDetails);
  row(G, 'no text cut off by its box on the main scenes', clipMain.length === 0 ? 'PASS' : 'WARN', clipMain.slice(0, 4).map((x) => `${cut(x.sel, 50)} "${cut(x.text, 24)}" loses ${x.dx}x${x.dy}px (${x.wheres[0]})`).join('; '));
  const over = uniq(report.overlaps.filter((x) => x.where.startsWith('1920')), (x) => x.text);
  row(G, 'no text drawn on top of other text, no card over another card (scenes and details, 1920 x 1080)', over.length === 0, over.slice(0, 4).map((x) => `${x.text} by ${x.w}x${x.h}px (${x.wheres[0].replace('1920x1080 ', '')})`).join('; '));
  const esc = uniq(report.escapes.filter((x) => x.where.startsWith('1920')), (x) => `${x.sel}|${x.text}`);
  row(G, 'no text runs out of its card, or lies across a card it does not belong to (scenes and details, 1920 x 1080)', esc.length === 0, esc.slice(0, 4).map((x) => `"${cut(x.text, 30)}" ${x.across ? 'lies across' : 'leaves'} ${cut(x.sel, 40)} by ${x.by}px (${x.wheres[0].replace('1920x1080 ', '')})`).join('; '));
  const clipDet = clip.filter((x) => x.inDetails);
  row(G, 'no text cut off by its box in the details layer', clipDet.length === 0 ? 'PASS' : 'WARN', clipDet.slice(0, 4).map((x) => `${cut(x.sel, 50)} "${cut(x.text, 24)}" loses ${x.dx}x${x.dy}px (${x.wheres[0]})`).join('; '));
  row(G, 'smallest text in the details layer (as on a 1920 x 1080 stage)', 'INFO', `${report.minDetails ? Math.round(report.minDetails * 10) / 10 : '?'} px over ${report.detailViews || 0} details pages (the 28 px rule is for the main scenes)`);
  row(G, 'smallest text at 1280 x 720', 'INFO', `${SCENES.map((n) => report.minSize[`1280x720 scene ${n}`]).join(', ')} px per scene`);
  fs.writeFileSync(named('layout-report.json'), JSON.stringify({ overlaps: over, escapes: esc, small, outside: uniq(report.outside, (x) => `${x.where.split(' ')[0]}|${x.sel}|${x.text}`), clipped: clip, minSize: report.minSize }, null, 2));
}

// ---------- scene 1 in every sensor state: does it still fit? ----------
async function statelayout() {
  const G = 'statelayout';
  const cases = [
    ['recorded', async () => ({ params: { nosensor: 1 }, want: 'recorded' })],
    ['replay', async () => { const s = await startReplay(); await sleep(3000); return { src: s, params: { station: s.base }, want: 'replay' }; }],
    ['simulated', async () => { const s = await startSimulated(); await sleep(2500); return { src: s, params: { station: s.base }, want: 'simulated' }; }],
    ['live (live-payload stand-in)', async () => { const s = await startStandIn(); return { src: s, params: { station: s.base }, want: 'live' }; }],
    ['live with the reading set aside (stand-in, quality not ok)', async () => { const s = await startStandIn(PORTS.standIn, 'not-ok'); return { src: s, params: { station: s.base }, want: 'live' }; }],
  ];
  for (const [name, prepare] of cases) {
    const { src, params, want } = await prepare();
    const o = await open({ scene: 1, ...params }, { stationBases: src ? [src.base] : [], label: `statelayout ${name}` });
    const reached = await waitSensor(o.page, want, 8000);
    await gotoScene(o.page, 1); await settle(o.page, 2500, sceneWaitMs(1));
    const bad = [];
    const look = async (where) => {
      const s = await o.page.evaluate(SURVEY);
      for (const x of s.outside) bad.push(`${where}: outside the stage: ${x.kind} "${cut(x.text, 30)}" ${x.x},${x.y} to ${x.r},${x.b}`);
      for (const x of s.clipped) bad.push(`${where}: cut by its box: "${cut(x.text, 30)}" loses ${x.dx}x${x.dy}px`);
      for (const x of s.overlaps) bad.push(`${where}: "${cut(x.a, 26)}" drawn over "${cut(x.b, 26)}"`);
      for (const x of s.escapes) bad.push(`${where}: "${cut(x.text, 26)}" runs ${x.by}px out of its card`);
      for (const x of s.across) bad.push(`${where}: "${cut(x.text, 26)}" lies across the card ${cut(x.card, 30)}`);
      for (const x of s.cardOverlaps) bad.push(`${where}: card ${cut(x.a, 26)} overlaps card ${cut(x.b, 26)}`);
      if (where === 'scene') for (const t of s.texts.filter((x) => !x.inDetails && x.size < 27.95)) bad.push(`scene: ${t.size}px "${cut(t.text, 30)}"`);
      if (s.scroll.w > s.W + 1 || s.scroll.h > s.H + 1) bad.push(`${where}: the page scrolls (${s.scroll.w}x${s.scroll.h})`);
    };
    await look('scene');
    await setDetails(o.page, true); await settle(o.page, 1500, 300);
    await eachDetailsPage(o.page, (k) => look(`details page ${k}`));
    await setDetails(o.page, false);
    for (const e of errorsOf(o.log)) bad.push(e);
    row(G, `scene 1 and its details fit in the ${name} state (nothing outside, cut or overlapping, no text under 28 px)`, reached && bad.length === 0, reached ? [...new Set(bad)].slice(0, 4).join('; ') : `the page did not reach the ${want} state`);
    await o.close();
    if (src) await (src.stop ? src.stop() : stop(src.proc));
  }
}

// ---------- run ----------
const run = { hooks, keys, offline, sensor, honesty, layout, statelayout, journey };
try {
  for (const g of groups) {
    console.log(`\n== ${g}`);
    try { await run[g](); } catch (e) { row(g, 'the check itself could not finish', 'FAIL', e.message.split('\n')[0]); }
  }
  // across everything that was opened
  console.log('\n== across all runs');
  const docd = { scene: ['1', '2', '3', '4'], ready: ['1', '(absent)'], sensor: [...SENSOR_STATES, '(absent)'], details: ['1', '(absent)', '0', ''] };
  for (const k of Object.keys(docd)) {
    const seen = [...seenAll[k]]; const bad = seen.filter((v) => !docd[k].includes(v));
    row('hooks', `body[data-${k}] took only documented values`, seen.length > 0 && bad.length === 0, `seen: ${seen.map((v) => JSON.stringify(v)).join(', ') || 'nothing'}${bad.length ? `; not documented: ${bad.join(', ')}` : ''}`);
  }
  const allErr = everyLog.flatMap((l) => errorsOf(l).map((e) => `[${l.label}] ${e}`));
  row('all', 'no console error or uncaught exception in any scenario', allErr.length === 0, allErr.length ? `${allErr.length}: ${[...new Set(allErr)].slice(0, 3).join(' | ')}` : `${everyLog.length} page loads watched`);
  const allExt = [...new Set(everyLog.flatMap((l) => l.external))];
  row('all', 'no request to a host other than 127.0.0.1 in any scenario', allExt.length === 0, allExt.length ? allExt.slice(0, 4).join(' ') : `${everyLog.reduce((a, l) => a + l.requests.length, 0)} requests recorded`);
  const allBad = [...new Set(everyLog.flatMap((l) => [...l.bad, ...l.failed]))];
  row('all', 'no missing or failed file from the stage server', allBad.length === 0, allBad.slice(0, 4).join(' | '));
  fs.writeFileSync(named('console-and-requests.json'), JSON.stringify(everyLog.map((l) => ({ label: l.label, consoleErrors: l.consoleErrors, pageErrors: l.pageErrors, stationNetErrors: l.stationNetErrors.length, external: l.external, bad: l.bad, failed: l.failed, requests: l.requests.length })), null, 2));
} finally {
  await browser.close();
  await stopAll();
}

if (append && fs.existsSync(named('results.json'))) {
  // keep what an earlier run of the other groups found, and replace only the groups run now
  const before = JSON.parse(fs.readFileSync(named('results.json'), 'utf8')).rows.filter((r) => !groups.includes(r.group) && !['all'].includes(r.group) && !/took only documented values/.test(r.name));
  const tail = rows.filter((r) => r.group === 'all' || /took only documented values/.test(r.name));
  const mine = rows.filter((r) => !tail.includes(r));
  const kept = JSON.parse(fs.readFileSync(named('results.json'), 'utf8')).rows.filter((r) => r.group === 'all' || /took only documented values/.test(r.name));
  rows.length = 0;
  rows.push(...before, ...mine, ...(groups.length < ALL.length ? kept : tail));
}
const counts = rows.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
const wName = Math.min(86, Math.max(...rows.map((r) => r.name.length + r.group.length + 2)));
let table = `Fah Sai stage checks, ${new Date().toISOString()}\nstage ${stage.base} (${stage.served_by}), ${browserName}${FONT ? `, sans font forced to ${FONT} by the test` : ''}\n\n`;
table += `${'RESULT'.padEnd(7)}${'CHECK'.padEnd(wName + 2)}DETAIL\n${'-'.repeat(7 + wName + 2 + 40)}\n`;
for (const r of rows) table += `${r.status.padEnd(7)}${`${r.group}: ${r.name}`.padEnd(wName + 1)} ${cut(r.detail, 260)}\n`;
table += `\n${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join('   ')}\n`;
fs.writeFileSync(named('results.txt'), table);
fs.writeFileSync(named('results.json'), JSON.stringify({ at: new Date().toISOString(), stage: stage.base, served_by: stage.served_by, engine: browserName, font: FONT, groups, counts, rows }, null, 2));
console.log(`\n${table}`);
console.log(`written: ${named('results.txt')}`);
process.exit(counts.FAIL ? 1 : 0);
