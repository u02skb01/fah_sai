#!/usr/bin/env node
// Screenshot any URL with WebKit (the presenter's browser is Safari).
//
//   node shot.mjs "<url>" out.png [width=1920] [height=1080] [--full] [--wait-ms N] [--key K ...]
//                [--engine webkit|chromium] [--font arial|verdana|tahoma]
//
// Waits for document.body.dataset.ready === "1" when the page sets it. If it
// does not appear within the timeout the picture is still taken and a warning
// is printed. Console errors and failed requests are printed, never hidden.
import { launchBrowser, applyFont, ENGINE, FONT } from './lib.mjs';
import path from 'node:path';
import fs from 'node:fs';

const args = process.argv.slice(2);
const pos = [];
const opt = { full: false, waitMs: 300, readyMs: 8000, keys: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--full') opt.full = true;
  else if (a === '--wait-ms') opt.waitMs = Number(args[++i]);
  else if (a === '--ready-ms') { opt.readyMs = Number(args[++i]); opt.forceReady = true; }
  else if (a === '--key') opt.keys.push(args[++i]);
  else if (a === '--engine' || a === '--font') i += 1; // read by lib.mjs
  else if (a === '--help' || a === '-h') { pos.length = 0; break; }
  else pos.push(a);
}
if (pos.length < 2) {
  process.stderr.write('usage: node shot.mjs "<url>" out.png [width=1920] [height=1080] [--full] [--wait-ms N] [--ready-ms N] [--key K ...] [--engine webkit|chromium] [--font arial|verdana|tahoma]\n');
  process.exit(2);
}
let [url, out, width = '1920', height = '1080'] = pos;
if (!Number.isInteger(Number(width)) || !Number.isInteger(Number(height)) || Number(width) < 1 || Number(height) < 1) {
  process.stderr.write(`width and height must be whole numbers, as two separate arguments (got "${width}" and "${height}")\n`);
  process.exit(2);
}
if (!/^[a-z]+:\/\//i.test(url)) url = 'file://' + path.resolve(url);
out = path.resolve(out);
fs.mkdirSync(path.dirname(out), { recursive: true });

const browser = await launchBrowser();
let code = 0;
try {
  const context = await browser.newContext({ viewport: { width: Number(width), height: Number(height) }, deviceScaleFactor: 1 });
  await applyFont(context);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') process.stderr.write(`console error: ${m.text()}\n`); });
  page.on('pageerror', (e) => process.stderr.write(`page error: ${e.message}\n`));
  page.on('requestfailed', (r) => process.stderr.write(`request failed: ${r.url()} (${r.failure()?.errorText || '?'})\n`));
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 20000 });
  } catch (e) {
    process.stderr.write(`warning: load did not finish: ${e.message.split('\n')[0]}\n`);
    code = 1;
  }
  // A page that uses the ready flag (or is a stage page) gets the full wait;
  // any other page is given 2 s to show the flag and is then photographed as is.
  const usesReady = opt.forceReady || await page.waitForFunction(
    () => document.body && ('ready' in document.body.dataset || 'scene' in document.body.dataset || !!window.__stage),
    null, { timeout: 2000 }).then(() => true, () => false);
  if (usesReady) {
    try {
      await page.waitForFunction(() => document.body && document.body.dataset.ready === '1', null, { timeout: opt.readyMs });
    } catch {
      process.stderr.write(`warning: body[data-ready] did not become "1" within ${opt.readyMs} ms; picture taken anyway\n`);
    }
  }
  await page.evaluate(() => (document.fonts && document.fonts.ready) || null).catch(() => {});
  for (const k of opt.keys) { await page.keyboard.press(k); await page.waitForTimeout(150); }
  await page.waitForTimeout(opt.waitMs);
  await page.screenshot({ path: out, fullPage: opt.full });
  const ds = await page.evaluate(() => ({ ...document.body.dataset })).catch(() => ({}));
  process.stdout.write(`${out}  ${width}x${height}  ${ENGINE}${FONT ? ` font=${FONT}` : ''}  body.dataset=${JSON.stringify(ds)}\n`);
} finally {
  await browser.close();
}
process.exit(code);
