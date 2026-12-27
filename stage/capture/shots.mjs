#!/usr/bin/env node
// Screenshots of every scene and of its details layer, in four sensor states,
// at 1920x1080 and 1280x720, plus a contact sheet.
//
//   node shots.mjs [--states recorded,replay,simulated,stale] [--sizes 1920x1080,1280x720]
//
// out/shots/<state>/scene-<n>[-details].png            1920 x 1080
// out/shots/<state>/scene-<n>[-details]-1280x720.png   1280 x 720
// out/shots/index.html                                 contact sheet
//
// The `live` state is not photographed here on purpose: without the hardware it
// can only be produced by the live-payload stand-in, which is for checks only.
import fs from 'node:fs';
import path from 'node:path';
import { OUT, SCENES, COORDINATOR_BRIDGE, ensureStage, startReplay, startSimulated, stop, stopAll, getJson, stageUrl, watch, waitReady, waitSensor, settle, gotoScene, setDetails, sleep, sceneWaitMs, eachDetailsPage, SURVEY, ENGINE, FONT, TAG, launchBrowser, applyFont } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const states = arg('--states', 'recorded,replay,simulated,stale').split(',');
const sizes = arg('--sizes', '1920x1080,1280x720').split(',').map((s) => s.split('x').map(Number));
const dir = path.join(OUT, `shots${TAG}`); // out/shots (WebKit), out/shots-chromium, out/shots-chromium-arial ...
const geometry = {}; // where every piece of text sits in every picture: compare.mjs reads this
fs.mkdirSync(dir, { recursive: true });

const stage = await ensureStage();
const browser = await launchBrowser();
const meta = { taken_at: new Date().toISOString(), stage: stage.base, served_by: stage.served_by, browser: `${ENGINE === 'chromium' ? 'Chromium' : 'WebKit'} ${browser.version()}`, font_forced: FONT, states: {} };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

try {
  for (const state of states) {
    let src = null; let params = {}; let expect = state; let note = '';
    if (state === 'recorded') { params = { nosensor: 1 }; note = 'no bridge contacted (?nosensor=1): the bundled genuine recording'; }
    else if (state === 'replay') { src = await startReplay(); params = { station: src.base }; note = 'bridge replay tool serving the genuine recording of 26 Dec 2026'; await sleep(6000); }
    else if (state === 'simulated') { src = await startSimulated(); params = { station: src.base }; note = 'QA simulator through the bridge test transport: artificial numbers'; await sleep(4000); }
    else if (state === 'stale') {
      const l = await getJson(`${COORDINATOR_BRIDGE}/api/telemetry/latest`);
      expect = 'recorded';
      note = l ? `coordinator's bridge on 8787 answered state "${l.state}" (age ${l.age_ms} ms): page should fall back to the recording` : 'NOTHING answered on 8787 at capture time: this is the unreachable-bridge case, not stale';
    } else { console.error(`unknown state ${state}`); continue; }
    const sdir = path.join(dir, state);
    fs.mkdirSync(sdir, { recursive: true });
    const entry = { note, expect, shots: [], warnings: [] };
    meta.states[state] = entry;

    for (const [w, h] of sizes) {
      const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      await applyFont(context);
      const page = await context.newPage();
      const log = watch(page, { stationBases: src ? [src.base] : [] });
      const url = stageUrl(stage.base, { scene: 1, ...params });
      await page.goto(url, { waitUntil: 'load' });
      if (!(await waitReady(page))) entry.warnings.push(`${w}x${h}: body[data-ready] never became "1"`);
      if (!(await waitSensor(page, expect))) entry.warnings.push(`${w}x${h}: body[data-sensor] is "${await page.evaluate(() => document.body.dataset.sensor)}", expected "${expect}"`);
      await page.evaluate(() => { try { window.__stage.stop(); } catch { /* reported by checks */ } });
      for (const n of SCENES) {
        for (const details of [false, true]) {
          try {
            await gotoScene(page, n);
            const ok = await setDetails(page, details);
            if (!ok) entry.warnings.push(`${w}x${h} scene ${n}: details layer did not ${details ? 'open' : 'close'}`);
            await settle(page, 3000, sceneWaitMs(n, details));
            const name = `scene-${n}${details ? '-details' : ''}${w === 1920 ? '' : `-${w}x${h}`}.png`;
            await page.screenshot({ path: path.join(sdir, name) });
            const ds = await page.evaluate(() => ({ ...document.body.dataset }));
            geometry[`${state}/${name}`] = (await page.evaluate(SURVEY)).texts;
            entry.shots.push({ file: `${state}/${name}`, size: `${w}x${h}`, scene: n, details, dataset: ds, url });
            if (ds.scene !== String(n)) entry.warnings.push(`${w}x${h} scene ${n}: body[data-scene] is "${ds.scene}"`);
            // the details layer has pages: photograph the others too (1920 x 1080 only)
            if (details && w === 1920) {
              await eachDetailsPage(page, async (k) => {
                if (k === 1) return;
                const more = `scene-${n}-details-page${k}.png`;
                await page.screenshot({ path: path.join(sdir, more) });
                geometry[`${state}/${more}`] = (await page.evaluate(SURVEY)).texts;
                entry.shots.push({ file: `${state}/${more}`, size: `${w}x${h}`, scene: n, details: true, part: k, dataset: ds, url });
              });
            }
          } catch (e) {
            entry.warnings.push(`${w}x${h} scene ${n}${details ? ' details' : ''}: ${e.message.split('\n')[0]}`);
          }
        }
        await setDetails(page, false).catch(() => {});
      }
      for (const e of log.consoleErrors) entry.warnings.push(`${w}x${h} console error: ${e.text}`);
      for (const e of log.pageErrors) entry.warnings.push(`${w}x${h} page error: ${e.text}`);
      for (const u of log.external) entry.warnings.push(`${w}x${h} request to another host: ${u}`);
      for (const u of log.bad) entry.warnings.push(`${w}x${h} bad response: ${u}`);
      await context.close();
    }
    if (src) await (src.stop ? src.stop() : stop(src.proc));
    console.log(`${state}: ${entry.shots.length} pictures${entry.warnings.length ? `, ${entry.warnings.length} warnings` : ''}`);
    for (const wn of [...new Set(entry.warnings)]) console.log(`  warning: ${wn}`);
  }
} finally {
  await browser.close();
  await stopAll();
}

fs.writeFileSync(path.join(dir, 'shots.json'), JSON.stringify(meta, null, 2));
fs.writeFileSync(path.join(dir, 'geometry.json'), JSON.stringify(geometry));
let html = `<!doctype html><meta charset="utf-8"><title>Fah Sai stage: contact sheet</title>
<style>body{font:15px/1.4 -apple-system,system-ui,sans-serif;margin:24px;background:#16181c;color:#e8e8e8}h1{font-size:22px}h2{margin:32px 0 4px;font-size:19px}
.note{color:#aab;margin:0 0 10px}.warn{color:#ffb86b;margin:2px 0}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
figure{margin:0}img{width:100%;display:block;border:1px solid #333}figcaption{font-size:12px;color:#9aa;padding:3px 0 8px}a{color:inherit}</style>
<h1>Fah Sai stage: contact sheet</h1>
<p class="note">Taken ${esc(meta.taken_at)} with ${esc(meta.browser)}${FONT ? `, sans font forced to ${esc(FONT)} by the test` : ''} from ${esc(meta.stage)} (${esc(meta.served_by)}). These are test pictures of the page in each sensor state. The simulated set shows artificial numbers on purpose.</p>`;
for (const [state, e] of Object.entries(meta.states)) {
  html += `<h2>${esc(state)}</h2><p class="note">${esc(e.note)}</p>`;
  for (const wn of [...new Set(e.warnings)]) html += `<p class="warn">warning: ${esc(wn)}</p>`;
  for (const size of [...new Set(e.shots.map((s) => s.size))]) {
    html += `<p class="note">${esc(size)}</p><div class="grid">`;
    const list = e.shots.filter((s) => s.size === size).sort((a, b) => (a.details - b.details) || (a.scene - b.scene) || ((a.part || 1) - (b.part || 1)));
    for (const s of list) html += `<figure><a href="${esc(s.file)}"><img loading="lazy" src="${esc(s.file)}" alt=""></a><figcaption>scene ${s.scene}${s.details ? ', details' : ''}${s.part ? `, page ${s.part}` : ''} · sensor=${esc(s.dataset.sensor)} scene=${esc(s.dataset.scene)} details=${esc(s.dataset.details ?? '')}</figcaption></figure>`;
    html += '</div>';
  }
}
fs.writeFileSync(path.join(dir, 'index.html'), html);
const total = Object.values(meta.states).reduce((a, e) => a + e.shots.length, 0);
const warned = Object.values(meta.states).reduce((a, e) => a + new Set(e.warnings).size, 0);
console.log(`${total} pictures, ${warned} warnings. Contact sheet: ${path.join(dir, 'index.html')}`);
