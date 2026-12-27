#!/usr/bin/env node
// After record.mjs: prove that each recording plays in WebKit (Safari's engine)
// from start to end, then copy the two videos and their stills to the handoff folder.
//
//   node finish-video.mjs [--no-copy] [--rate 1]
//   node finish-video.mjs --engine chromium     play them in Chromium as well (the Windows laptop's browser family);
//                                               copies nothing, adds one line to handoff/video/ABOUT.txt
//
// Each file is opened in a page with a <video> element and played to its end.
// Checked: it loads, its picture is 1920 x 1080, its duration matches what the
// file says, the `ended` event arrives, and no media error is raised.
import { webkit, chromium } from 'playwright';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OUT, BUILD } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const rate = Number(arg('--rate', '1'));
const engine = arg('--engine', 'webkit');
const copy = !argv.includes('--no-copy') && engine === 'webkit';
const dir = path.join(OUT, 'video');
const dest = path.join(BUILD, 'handoff', 'video');
const latest = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
const PLAIN = { replay: 'recorded-sensor', nosensor: 'no-sensor' };

const browser = await (engine === 'chromium' ? chromium : webkit).launch();
const webkitVersion = browser.version();
const engineName = engine === 'chromium' ? 'Chromium' : 'WebKit';
const results = [];
try {
  await Promise.all(latest.map(async (v) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const html = path.join(OUT, 'tmp', `play-${v.take}.html`);
    fs.mkdirSync(path.dirname(html), { recursive: true });
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><video id="v" muted playsinline preload="auto" style="width:100vw;height:100vh" src="${pathToFileURL(v.file).href}"></video>`);
    await page.goto(pathToFileURL(html).href);
    const r = await page.evaluate(async ({ rate: playRate, limitMs }) => {
      const v = document.getElementById('v');
      const out = { canPlayType: v.canPlayType('video/webm; codecs="vp9"'), events: [] };
      const done = new Promise((resolve) => {
        v.addEventListener('ended', () => resolve('ended'));
        v.addEventListener('error', () => resolve('error'));
        setTimeout(() => resolve('timeout'), limitMs);
      });
      for (const e of ['loadedmetadata', 'canplay', 'playing', 'stalled', 'waiting']) v.addEventListener(e, () => out.events.push(`${e}@${v.currentTime.toFixed(1)}`));
      const t0 = performance.now();
      try { v.playbackRate = playRate; await v.play(); } catch (e) { out.playError = String(e); }
      out.how = await done;
      out.wall_s = (performance.now() - t0) / 1000;
      out.duration = v.duration; out.currentTime = v.currentTime; out.width = v.videoWidth; out.height = v.videoHeight; out.ended = v.ended;
      out.error = v.error ? `${v.error.code} ${v.error.message || ''}` : null;
      const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
      out.frames = q ? { total: q.totalVideoFrames, dropped: q.droppedVideoFrames } : null;
      return out;
    }, { rate, limitMs: ((v.duration_s || 60) / rate + 25) * 1000 });
    await context.close();
    const ok = r.how === 'ended' && r.ended && !r.error && r.width === 1920 && r.height === 1080 && Math.abs(r.duration - v.duration_s) < 0.6 && Math.abs(r.currentTime - r.duration) < 0.6;
    results.push({ ...v, play: r, plays_in_webkit: ok });
  }));
} finally {
  await browser.close();
}

let failed = false;
const lines = [];
for (const v of results.sort((a) => (a.take === 'replay' ? -1 : 1))) {
  const r = v.play;
  const sha = createHash('sha256').update(fs.readFileSync(v.file)).digest('hex');
  v.sha256 = sha;
  console.log(`${path.basename(v.file)}\n  ${(v.bytes / 1e6).toFixed(2)} MB, file says ${v.duration_s} s; ${engineName} ${webkitVersion}: ${v.plays_in_webkit ? 'PLAYS TO THE END' : 'DOES NOT PLAY'} (${r.how}; duration ${Number(r.duration).toFixed(2)} s, stopped at ${Number(r.currentTime).toFixed(2)} s, ${r.width}x${r.height}, took ${r.wall_s.toFixed(1)} s at ${rate}x${r.frames ? `, ${r.frames.total} frames, ${r.frames.dropped} dropped` : ''}${r.error ? `, error ${r.error}` : ''}${r.playError ? `, play() ${r.playError}` : ''}; canPlayType "${r.canPlayType}")`);
  if (!v.plays_in_webkit) failed = true;
  if (v.problems.length) { failed = true; console.log(`  problems noted while recording: ${v.problems.join('; ')}`); }
}
fs.writeFileSync(path.join(dir, `playback${engine === 'webkit' ? '' : `-${engine}`}.json`), JSON.stringify(results, null, 2));
if (engine !== 'webkit') {
  // second engine: nothing is copied; the handoff note gets one line saying what was found
  const about = path.join(dest, 'ABOUT.txt');
  if (fs.existsSync(about)) {
    const same = results.every((v) => { const f = path.join(dest, `fahsai-stage-${PLAIN[v.take]}.webm`); return fs.existsSync(f) && createHash('sha256').update(fs.readFileSync(f)).digest('hex') === v.sha256; });
    const line = `Also played from start to end in ${engineName} ${webkitVersion} (headless, on this Mac): ${results.map((v) => `${PLAIN[v.take]} ${v.plays_in_webkit ? `yes (${Number(v.play.duration).toFixed(2)} s${v.play.frames ? `, ${v.play.frames.dropped} dropped frames` : ''})` : 'NO'}`).join('; ')}.`;
    if (same) fs.writeFileSync(about, `${fs.readFileSync(about, 'utf8').split('\n').filter((l) => !l.startsWith('Also played from start to end in')).join('\n').replace(/\n+$/, '')}\n\n${line}\n`);
    else console.log('the files in the handoff folder are not the ones just played: ABOUT.txt left as it is');
  }
  process.exit(failed ? 1 : 0);
}

if (copy && !failed) {
  fs.mkdirSync(dest, { recursive: true });
  for (const v of results) {
    const plain = PLAIN[v.take];
    const to = path.join(dest, `fahsai-stage-${plain}.webm`);
    fs.copyFileSync(v.file, to);
    v.stills.forEach((s, i) => fs.copyFileSync(s, path.join(dest, `still-${plain}-scene-${i + 1}.png`)));
    const about = v.take === 'replay'
      ? 'sensor scene fed by the station bridge replaying the genuine recording of 26 Dec 2026 (shown on screen as RECORDED, 26 Dec 2026, 21:36 to 22:39 ICT, replayed by the bridge)'
      : 'no bridge contacted: the sensor scene plays the bundled genuine recording of 26 Dec 2026 (shown on screen as RECORDED 26 Dec 2026, sensor not connected now)';
    lines.push(`fahsai-stage-${plain}.webm`, `  ${about}`, `  ${(v.bytes / 1e6).toFixed(2)} MB, ${v.duration_s} s, 1920 x 1080, VP9 in WebM, no sound; timed journey ${v.journey_s?.toFixed(1)} s, then rest on scene 4`, `  plays to the end in WebKit ${webkitVersion}: yes (${v.play.frames ? `${v.play.frames.total} frames, ${v.play.frames.dropped} dropped` : 'frame count not reported'})`, `  sha256 ${v.sha256}`, `  made from ${path.basename(v.file)}`, `  stills: still-${plain}-scene-1.png to -4.png (screenshots taken during this take, 60% into each scene)`, '');
  }
  fs.writeFileSync(path.join(dest, 'ABOUT.txt'), [
    'Fah Sai stage: silent backup recordings of the timed journey (4 scenes, 52 s).',
    `Made ${new Date().toISOString()} by stage/capture/record.mjs with Playwright WebKit, from the stage page with ?capture=1&autoplay=1.`,
    'The tag RECORDED DEMONSTRATION is on screen for the whole journey (each file opens on about half a second of plain dark grey, the empty page of the browser while the stage loads; it was left in, nothing was trimmed). Nothing in them is live, simulated or from a stand-in.',
    'The air readings are the real ones taken indoors at the venue on 26 Dec 2026; the money is test USDC on a test network; villages are invented.',
    `Format: WebM (VP9), no sound. Checked: each file plays from start to end in WebKit ${webkitVersion} (Safari's engine, driven by Playwright). Not tried in the Safari application itself, nor in Chrome or Edge on Windows. To play one, drag the file onto a browser window.`,
    '', ...lines,
  ].join('\n'));
  console.log(`copied to ${dest}`);
} else if (copy) console.log('NOT copied to the handoff folder: see the problems above');
process.exit(failed ? 1 : 0);
