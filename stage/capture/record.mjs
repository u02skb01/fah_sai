#!/usr/bin/env node
// Silent recording of the timed journey at 1920 x 1080 (WebKit, VP9 in .webm).
//
//   node record.mjs [--takes replay,nosensor] [--warmup 60] [--tail 3]
//
// Take "replay":   ?capture=1&autoplay=1&station=<replay bridge of the genuine recording of 26 Dec 2026>
//                  so the sensor scene is labelled as recorded data, which is true.
// Take "nosensor": ?capture=1&autoplay=1&nosensor=1 (the bundled genuine recording, no bridge contacted).
// The page itself shows the tag RECORDED DEMONSTRATION in both. Never recorded from the
// simulator or from the live-payload stand-in.
//
// out/video/fahsai-stage-<UTC>.webm            + -scene-<n>.png stills (screenshots during the run)
// out/video/fahsai-stage-<UTC>-nosensor.webm   + the same
// out/video/<name>.json                        what was measured during the take
import { webkit } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OUT, SCENES, DURATIONS_S, ensureStage, startReplay, findLongReplay, stop, stopAll, getJson, stageUrl, watch, sleep, utcStamp } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const takes = arg('--takes', 'replay,nosensor').split(',');
const warmup = Number(arg('--warmup', '60'));
const tail = Number(arg('--tail', '3'));
const dir = path.join(OUT, 'video');
fs.mkdirSync(dir, { recursive: true });

function ffmpegPath() {
  const root = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  try { const d = fs.readdirSync(root).filter((x) => x.startsWith('ffmpeg-')).sort().pop(); const f = path.join(root, d, 'ffmpeg-mac'); return fs.existsSync(f) ? f : null; } catch { return null; }
}
const FF = ffmpegPath();
function probe(file) {
  if (!FF) return null;
  let out = '';
  try { execFileSync(FF, ['-hide_banner', '-i', file], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { out = String(e.stderr || ''); }
  const d = out.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  const s = out.match(/Video: ([^,]+).*?(\d{3,4}x\d{3,4}).*?(\d+(?:\.\d+)?) fps/);
  return { duration_s: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null, codec: s ? s[1].trim() : null, size: s ? s[2] : null, fps: s ? Number(s[3]) : null };
}
function frameFromFile(file, atS, out) {
  if (!FF) return false;
  try { execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', atS.toFixed(2), '-i', file, '-frames:v', '1', out], { stdio: 'ignore' }); return fs.existsSync(out); } catch { return false; }
}

const stage = await ensureStage();
const browser = await webkit.launch();
const stamp = utcStamp();
const summary = [];
let failed = false;

try {
  for (const take of takes) {
    let src = null; let params; let want;
    if (take === 'replay') {
      src = await findLongReplay();
      if (src) console.log(`using the replay bridge of the genuine recording already running on ${src.base} for ${Math.round(src.uptime_s / 60)} min${src.uptime_s < 1800 ? ' (under 30 min: the half-hour trend is not full yet)' : ' (the half-hour trend is full)'}`);
      else {
        src = await startReplay();
        console.log(`replay bridge of the genuine recording started on ${src.base}; letting it run ${warmup} s. The half-hour trend will be nearly empty: for a full one leave a replay running on port 8806 for 30 min first (see lib.mjs, findLongReplay)`);
        await sleep(warmup * 1000);
      }
      params = { capture: 1, autoplay: 1, station: src.base }; want = 'replay';
    } else if (take === 'nosensor') { params = { capture: 1, autoplay: 1, nosensor: 1 }; want = 'recorded'; } else { console.error(`unknown take ${take}`); continue; }
    const name = `fahsai-stage-${stamp}${take === 'replay' ? '' : `-${take}`}`;
    const file = path.join(dir, `${name}.webm`);
    const url = stageUrl(stage.base, params);
    const info = { name, file, take, url, replay_bridge_uptime_s_at_start: src ? (src.uptime_s ?? warmup) : null, source: take === 'replay' ? 'bridge replay tool serving station/data/telemetry-20261226.ndjson (genuine recording)' : 'stage/data/sensor-recorded.json (genuine recording), no bridge contacted', started_at: new Date().toISOString(), scenes: [], problems: [] };

    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    await context.addInitScript(() => {
      window.__cap = { events: [] };
      let last = '';
      setInterval(() => {
        const b = document.body; if (!b) return;
        let playing = null; try { playing = window.__stage ? window.__stage.state().playing : null; } catch { playing = 'error'; }
        const s = `${b.dataset.ready}|${b.dataset.scene}|${playing}`;
        if (s !== last) { last = s; window.__cap.events.push({ t: Date.now(), ready: b.dataset.ready, scene: b.dataset.scene, playing }); }
      }, 20);
    });
    const page = await context.newPage();
    const log = watch(page, { stationBases: src ? [src.base] : [] });
    // a black page first, so the file opens on black and not on a white flash
    await page.setContent('<html><body style="margin:0;background:#000"></body></html>');
    await page.screencast.start({ path: file, size: { width: 1920, height: 1080 } });
    const tRec = Date.now();
    await page.waitForTimeout(250);
    await page.goto(url, { waitUntil: 'load' });

    const ready = await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 10000 }).then(() => true, () => false);
    if (!ready) info.problems.push('body[data-ready] never became "1"');
    for (const n of SCENES) {
      const hit = await page.waitForFunction((k) => document.body.dataset.scene === String(k), n, { timeout: 30000, polling: 40 }).then(() => true, () => false);
      const tScene = Date.now();
      if (!hit) { info.problems.push(`scene ${n} never came`); break; }
      await page.waitForTimeout(DURATIONS_S[n - 1] * 1000 * 0.6);
      const still = path.join(dir, `${name}-scene-${n}.png`);
      await page.screenshot({ path: still });
      const at = await page.evaluate(() => {
        const txt = (k) => document.querySelector(`[data-testid="${k}"]`)?.innerText?.replace(/\s+/g, ' ').trim() ?? null;
        const tag = [...document.querySelectorAll('body *')].some((e) => e.children.length === 0 && /RECORDED DEMONSTRATION/i.test(e.textContent) && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden');
        return { dataset: { ...document.body.dataset }, playing: window.__stage.state().playing, tag, title: txt('scene-title'), status: txt('sensor-status'), pm25: txt('sensor-pm25'), time: txt('sensor-time') };
      });
      info.scenes.push({ scene: n, still, video_time_s: (tScene - tRec) / 1000, still_video_time_s: (Date.now() - tRec) / 1000, ...at });
      if (!at.tag) info.problems.push(`scene ${n}: the tag RECORDED DEMONSTRATION is not on screen`);
      if (at.dataset.sensor !== want) info.problems.push(`scene ${n}: body[data-sensor] is "${at.dataset.sensor}", expected "${want}"`);
      if (at.dataset.scene !== String(n)) info.problems.push(`still for scene ${n} was taken on scene ${at.dataset.scene}`);
    }
    const ended = await page.waitForFunction(() => window.__stage.state().playing === false, null, { timeout: 30000, polling: 40 }).then(() => true, () => false);
    if (!ended) info.problems.push('the journey did not stop');
    await page.waitForTimeout(tail * 1000);
    const end = await page.evaluate(() => ({ scene: document.body.dataset.scene, playing: window.__stage.state().playing, events: window.__cap.events }));
    await page.screencast.stop();
    await context.close();
    if (src) { info.bridge_at_end = (await getJson(`${src.base}/api/health`))?.replay ?? null; if (src.proc) await stop(src.proc); }

    const ev = end.events; const i0 = ev.findIndex((e) => e.playing === true);
    if (i0 >= 0) {
      const t0 = ev[i0].t; const stopEv = ev.slice(i0).find((e) => e.playing === false);
      const starts = SCENES.map((n) => ev.slice(i0).find((e) => e.scene === String(n))?.t ?? null);
      info.journey = { play_to_stop_s: stopEv ? (stopEv.t - t0) / 1000 : null, scene_starts_s: starts.map((t) => (t === null ? null : (t - t0) / 1000)), rests_on_scene: end.scene, video_time_of_play_s: (t0 - tRec) / 1000 };
      if (!stopEv || Math.abs(info.journey.play_to_stop_s - 52) > 2) info.problems.push(`journey took ${info.journey.play_to_stop_s} s, expected 52`);
      if (end.scene !== '4') info.problems.push(`rests on scene ${end.scene}, expected 4`);
    } else info.problems.push('the journey never started');
    for (const e of log.consoleErrors) info.problems.push(`console error: ${e.text}`);
    for (const e of log.pageErrors) info.problems.push(`uncaught: ${e.text}`);
    for (const u of log.external) info.problems.push(`request to another host: ${u}`);

    info.bytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    info.video = probe(file);
    if (!info.bytes) info.problems.push('no video file was written');
    // one frame per scene taken back out of the file itself, to show what the file holds
    for (const s of info.scenes) {
      const out = path.join(dir, `${name}-scene-${s.scene}-from-file.png`);
      if (frameFromFile(file, s.still_video_time_s, out)) s.frame_from_file = out;
    }
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(info, null, 2));
    summary.push(info);
    if (info.problems.length) failed = true;
    console.log(`\n${file}\n  ${(info.bytes / 1e6).toFixed(2)} MB, ${info.video?.duration_s ?? '?'} s, ${info.video?.size ?? '?'} ${info.video?.codec ?? ''} ${info.video?.fps ?? '?'} fps`);
    console.log(`  journey ${info.journey?.play_to_stop_s?.toFixed(2) ?? '?'} s, scene starts ${info.journey?.scene_starts_s?.map((x) => x?.toFixed(1)).join(', ')} s, rests on scene ${info.journey?.rests_on_scene}`);
    for (const s of info.scenes) console.log(`  still scene ${s.scene}: ${path.basename(s.still)} (${(fs.statSync(s.still).size / 1e3).toFixed(0)} kB) sensor=${s.dataset.sensor} status="${s.status ?? ''}"`);
    for (const p of [...new Set(info.problems)]) console.log(`  PROBLEM: ${p}`);
  }
} finally {
  await browser.close();
  await stopAll();
}
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(summary.map((i) => ({ file: i.file, take: i.take, bytes: i.bytes, duration_s: i.video?.duration_s ?? null, journey_s: i.journey?.play_to_stop_s ?? null, stills: i.scenes.map((s) => s.still), problems: [...new Set(i.problems)] })), null, 2));
process.exit(failed ? 1 : 0);
