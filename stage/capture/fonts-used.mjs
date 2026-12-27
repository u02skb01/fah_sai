#!/usr/bin/env node
// Which fonts does the page really get? Chromium can say (WebKit cannot be asked).
//   node fonts-used.mjs [--font arial|verdana|tahoma]
// Prints, for a few kinds of text on each scene, the platform font Chromium drew it with on THIS machine.
// On another machine the same stack resolves differently; see FINDINGS.md.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { OUT, ensureStage, stopAll, stageUrl, waitReady, gotoScene, setDetails, applyFont, FONT } from './lib.mjs';

const stage = await ensureStage();
const browser = await chromium.launch();
const out = { engine: `Chromium ${browser.version()}`, font_forced: FONT, stacks: null, used: {} };
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await applyFont(context);
  const page = await context.newPage();
  await page.goto(stageUrl(stage.base, { nosensor: 1 }));
  await waitReady(page);
  out.stacks = await page.evaluate(() => { const cs = getComputedStyle(document.documentElement); return { sans: cs.getPropertyValue('--sans').trim(), mono: cs.getPropertyValue('--mono').trim() }; });
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const fontsOf = async (selector) => {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const tally = {};
    for (const nodeId of nodeIds.slice(0, 40)) {
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId }).catch(() => ({ fonts: [] }));
      for (const f of fonts) tally[f.familyName] = (tally[f.familyName] || 0) + f.glyphCount;
    }
    return tally;
  };
  for (const n of [1, 2, 3, 4]) {
    await gotoScene(page, n); await page.waitForTimeout(n === 2 ? 4400 : 700);
    out.used[`scene ${n}: all text`] = await fontsOf(`#scene-${n} *, header.top *, [data-testid="disclosure"]`);
    out.used[`scene ${n}: mono text`] = await fontsOf(`#scene-${n} .mono`);
    await setDetails(page, true); await page.waitForTimeout(400);
    out.used[`scene ${n} details: all text`] = await fontsOf('[data-testid="details"] *');
    out.used[`scene ${n} details: mono text`] = await fontsOf('[data-testid="details"] .mono');
    await setDetails(page, false);
  }
} finally { await browser.close(); await stopAll(); }
const file = path.join(OUT, 'checks', `fonts-used-chromium${FONT ? `-${FONT}` : ''}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log(`${out.engine}${FONT ? `, sans forced to ${FONT}` : ''}\n--sans: ${out.stacks.sans}\n--mono: ${out.stacks.mono}`);
for (const [k, v] of Object.entries(out.used)) console.log(`${k.padEnd(30)} ${Object.entries(v).sort((a, b) => b[1] - a[1]).map(([f, c]) => `${f} (${c} glyphs)`).join(', ') || '-'}`);
console.log(file);
