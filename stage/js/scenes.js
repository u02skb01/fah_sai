// The four scenes. Each builder reads only the loaded data files; where a file
// or a field is missing the scene says so and shows nothing in its place.

import { dataUrl } from './data.js';
import { renderTrend } from './trend.js';
import { clear, day, extLink, h, isNum, num, share, shortHex, word } from './util.js';

export const TITLES = ['The station', 'What the satellite sees', 'Two villages, two outcomes', 'The receipt'];

const $ = (id) => document.getElementById(id);

function missing(what, file) {
  return h('div', { class: 'missing' },
    h('p', { class: 'missing-title' }, `${what} not available`),
    h('p', null, `The file ${file} is missing from this copy of the stage, so nothing is shown here.`));
}

/** A picture that says so when its file cannot be loaded. */
function picture(src, alt, cls) {
  const img = h('img', { src, alt, class: cls, decoding: 'async', draggable: 'false' });
  img.addEventListener('error', () => {
    img.replaceWith(h('div', { class: `${cls || ''} img-missing` }, 'picture not available'));
  }, { once: true });
  return img;
}

const check = () => h('svg', { class: 'glyph', viewBox: '0 0 32 32', 'aria-hidden': 'true' }, h('path', { d: 'M6 17 L13 24 L26 9', class: 'glyph-stroke' }));
const diamond = () => h('svg', { class: 'glyph', viewBox: '0 0 32 32', 'aria-hidden': 'true' }, h('path', { d: 'M16 4 L28 16 L16 28 L4 16 Z', class: 'glyph-fill' }));
const arrow = () => h('svg', { class: 'arrow', viewBox: '0 0 64 32', 'aria-hidden': 'true' }, h('path', { d: 'M4 16 H56 M44 5 L57 16 L44 27', class: 'glyph-stroke' }));

/* ---------- 1. The station ---------- */

export function initScene1(data) {
  if (data.assets.includes('station.jpg')) {
    const box = $('station-pic');
    const img = h('img', { src: 'assets/station.jpg', alt: 'The sensor station at the venue', class: 'station-photo' });
    img.addEventListener('load', () => { clear(box).append(img); box.classList.add('has-photo'); }, { once: true });
  }
}

export function updateScene1(v) {
  document.body.dataset.sensor = v.kind;
  const value = $('pm-value');
  value.textContent = v.pm25 === null ? '–' : String(v.pm25);
  value.classList.toggle('is-empty', v.pm25 === null);
  const sim = v.kind === 'simulated' ? ', simulated' : '';
  $('temp-label').textContent = `Temperature${sim}`;
  $('rh-label').textContent = `Humidity${sim}`;
  $('pm-unit').textContent = v.kind === 'simulated' ? 'µg/m³, simulated' : 'µg/m³';
  $('status-label').textContent = v.label;
  $('status-note').textContent = v.note;
  $('sensor-time').textContent = v.time;
  $('site-label').textContent = v.site;
  $('temp').textContent = v.temp === null ? '–' : `${num(v.temp, 1)} °C`;
  $('rh').textContent = v.rh === null ? '–' : `${num(v.rh, 0)} %`;
  $('trend-caption').textContent = v.caption;
  renderTrend($('trend'), v);
  if (v.fresh) {
    const mark = document.querySelector('#sensor-status .status-mark');
    mark.classList.remove('tick');
    void mark.offsetWidth;
    mark.classList.add('tick');
  }
}

/* ---------- 2. What the satellite sees ---------- */

export function buildScene2(el, data) {
  clear(el);
  const meta = data.exampleMeta;
  if (!meta) {
    el.append(missing('The example pictures are', 'data/evidence/example-burn/meta.json'));
    return;
  }
  const dir = 'evidence/example-burn/';
  const before = day(meta.before) || 'date not given';
  const after = day(meta.after) || 'date not given';
  const km = isNum(meta.picture_m) ? `${num(meta.picture_m / 1000)} km across` : null;
  const plot = isNum(meta.plot_m) ? `the plot, ${num(meta.plot_m)} m` : 'the plot';

  const figure = h('figure', { class: 'wipe', id: 'wipe' },
    picture(dataUrl(`${dir}falsecolor_before.png`), `Infrared picture of the example plot before, ${before}`, 'wipe-img'),
    h('p', { class: 'img-chip chip-when' }, h('b', null, 'Before'), ` ${before}`),
    h('div', { class: 'wipe-after' },
      picture(dataUrl(`${dir}falsecolor_after.png`), `Infrared picture of the example plot after, ${after}`, 'wipe-img'),
      h('p', { class: 'img-chip chip-when' }, h('b', null, 'After'), ` ${after}`)),
    h('div', { class: 'wipe-line', 'aria-hidden': 'true' }),
    h('p', { class: 'img-chip chip-plot' }, h('i', { 'aria-hidden': 'true' }), plot),
    h('figcaption', { class: 'img-chip chip-caption' }, ['Infrared view', km].filter(Boolean).join(' · ')),
    h('div', { class: 'wipe-inset' },
      picture(dataUrl(`${dir}falsecolor_before.png`), '', 'wipe-inset-img'),
      h('p', null, h('b', null, 'Before'))),
  );

  const flags = [];
  if (meta.not_a_village === true) flags.push('Not Village A or B.');
  if (meta.no_agreement === true) flags.push('No agreement, no payment.');
  const pct = share(meta.scar_share);
  // The land-cover note is free text; only a stated tree-cover share above half is turned into the short line.
  const trees = /(\d+(?:\.\d+)?)% tree cover/.exec(String(meta.land_cover_note || ''));
  const landLine = trees && Number(trees[1]) > 50 ? `It is mostly tree cover (${trees[1]}%), not a crop field.` : null;

  const text = h('div', { class: 's2-text' },
    h('div', { class: 'tag-box' },
      h('p', { class: 'tag-title' }, 'Example plot'),
      flags.length ? h('p', { class: 'tag-lines' }, flags.map((f) => h('span', null, f))) : null),
    h('p', { class: 'dates' }, h('span', null, before), arrow(), h('span', null, after)),
    pct
      ? h('p', { class: 'big-figure' }, h('span', { class: 'big-figure-value' }, pct), h('span', { class: 'big-figure-label' }, 'of the example square changed'))
      : h('p', { class: 'big-figure-label' }, 'Changed share not given in the data'),
    h('div', { class: 'quiet' },
      h('p', null, 'Village locations are private, so this is a public plot.'),
      landLine ? h('p', null, landLine) : null),
  );

  el.append(figure, text);
}

/** Play the before-to-after wipe once. */
export function playReveal() {
  const fig = $('wipe');
  if (!fig) return;
  fig.classList.remove('revealed');
  void fig.offsetWidth; // restart the transition from the "before" picture
  fig.classList.add('revealed');
}

/* ---------- 3. Two villages, two outcomes ---------- */

function moneyBlocks(count, kind) {
  const row = h('div', { class: `blocks blocks-${kind}`, role: 'img', 'aria-label': `${count} test USDC` });
  for (let i = 0; i < count; i += 1) row.append(h('i', { style: `--i:${i}` }));
  return row;
}

function money(ag) {
  const { amount_usdc: total, upfront_usdc: up, remainder_usdc: rest } = ag;
  if (![total, up, rest].every((n) => Number.isInteger(n) && n >= 0) || total > 20 || up + rest !== total) {
    return h('p', { class: 'money-plain' }, `${total} test USDC: ${up} at signing, ${rest} at the end`);
  }
  const toVillage = ag.remainder_went_to === 'village';
  return h('div', { class: 'money' },
    h('p', { class: 'money-total' }, h('b', null, String(total)), ' test USDC locked by the funder'),
    h('div', { class: 'money-row' },
      h('div', { class: 'money-group' },
        h('p', { class: 'money-label' }, h('b', null, String(up)), ' at signing'),
        moneyBlocks(up, 'village')),
      h('span', { class: 'money-plus', 'aria-hidden': 'true' }, '+'),
      h('div', { class: 'money-group' },
        h('p', { class: 'money-label' }, h('b', null, String(rest)), toVillage ? ' after a clean season' : ' back to the funder'),
        moneyBlocks(rest, toVillage ? 'village' : 'funder'))),
  );
}

function evidenceFacts(ev) {
  const lines = [];
  const fires = Array.isArray(ev.firePoints) ? ev.firePoints : [];
  const scar = ev.burnScar || {};
  if (fires.length) {
    const d = day(fires[0].date, true);
    lines.push(fires.length === 1 ? `Fire point ${d || ''}`.trim() : `${fires.length} fire points, first ${d || ''}`.trim());
  } else {
    lines.push('No fire point');
  }
  if (isNum(scar.sharePct)) {
    lines.push(scar.found === true ? `Scar on ${scar.sharePct}% of the plot` : `No scar: ${scar.sharePct}% changed`);
  }
  return lines;
}

/** One caption for a before and after pair, with the year said once: "4 → 14 Mar 2025". */
function pairCaption(before, after) {
  const a = day(before);
  const b = day(after);
  if (!a || !b) return a || b || 'before and after';
  const [da, ma, ya] = a.split(' ');
  const [db, mb, yb] = b.split(' ');
  if (ya !== yb) return `${a} → ${b}`;
  return ma === mb ? `${da} → ${db} ${mb} ${yb}` : `${da} ${ma} → ${db} ${mb} ${yb}`;
}

function villageCard(key, name, data) {
  const ag = data.chain.agreements && data.chain.agreements[key];
  const ev = key === 'village-a' ? data.evidenceA : data.evidenceB;
  const card = h('article', { class: `village ${key}` });
  if (!ag) {
    card.append(h('h2', null, name), h('p', { class: 'missing-inline' }, 'This agreement is not in chain.json.'));
    return card;
  }
  const clean = ag.report === 'clean';
  const paid = ag.remainder_went_to === 'village';
  const pct = (part) => (isNum(part) && isNum(ag.amount_usdc) && ag.amount_usdc > 0 ? `${Math.round((part / ag.amount_usdc) * 100)}%` : null);

  let headline;
  let sub;
  if (paid) {
    headline = 'Paid in full';
    sub = ag.certificate_id !== null && ag.certificate_id !== undefined ? 'Certificate issued.' : '';
  } else {
    headline = `${pct(ag.remainder_usdc) || 'The rest'} returned to the funder`;
    sub = `${ag.dispute ? 'After a dispute. ' : ''}The village keeps its ${pct(ag.upfront_usdc) || 'first payment'}.`;
  }

  card.append(
    h('header', { class: 'village-head' },
      h('h2', null, name),
      h('p', { class: `chip ${clean ? 'chip-clean' : 'chip-burned'}` }, clean ? check() : diamond(), clean ? 'Clean' : ag.report === 'burned' ? 'Burned' : String(ag.report || 'no report'))),
    h('p', { class: 'village-outcome' }, headline),
    h('p', { class: 'village-sub' }, sub),
    money(ag),
  );

  if (ev) {
    const images = Array.isArray(ev.images) ? ev.images : [];
    const dir = `evidence/${key}/`;
    const pair = h('div', { class: 'pair' });
    const dates = [];
    for (const [file, fallback] of [['before.png', 'before'], ['after.png', 'after']]) {
      const meta = images.find((im) => im && im.file === file);
      dates.push(meta ? meta.date : null);
      pair.append(picture(dataUrl(dir + file), `${name}, true colour, ${fallback}${meta && day(meta.date) ? `, ${day(meta.date)}` : ''}`, 'pair-img'));
    }
    card.append(h('div', { class: 'village-evidence' },
      h('figure', { class: 'pair-wrap' }, pair, h('figcaption', { class: 'pair-caption' }, pairCaption(dates[0], dates[1]))),
      h('ul', { class: 'facts' }, evidenceFacts(ev).map((t) => h('li', null, t)))));
  } else {
    card.append(h('p', { class: 'missing-inline' }, `The evidence file for ${name} is missing.`));
  }
  return card;
}

export function buildScene3(el, data) {
  clear(el);
  if (!data.chain) {
    el.append(missing('The two agreements are', 'data/chain.json'));
    return;
  }
  el.append(
    h('div', { class: 's3-grid' }, villageCard('village-a', 'Village A', data), villageCard('village-b', 'Village B', data)),
    h('p', { class: 'tag-line' }, 'Invented villages. Test money. Real satellite data.'),
  );
}

/* ---------- 4. The receipt ---------- */

function settlement(agB) {
  const d = agB.dispute || {};
  const fromSteps = Array.isArray(agB.steps) ? agB.steps.find((s) => s && s.key === 'settle') : null;
  return d.executed && d.executed.tx ? d.executed : fromSteps;
}

/** "26 Dec 2026, 18:59:53" -> "18:59:53" */
const clock = (timeIct) => (timeIct ? String(timeIct).replace(/^.*, /, '') : '');

function courtSentence(d) {
  const court = /development/i.test(String(d.court_note || '')) ? 'Development court.' : d.court_note ? `${d.court_note}.` : '';
  let votes = '';
  if (d.all_seats_one_wallet === true && isNum(d.votes_total)) {
    votes = d.votes_total === 1 ? 'Our own test wallet held the only vote.' : `Our own test wallet held all ${word(d.votes_total)} votes.`;
  } else if (isNum(d.votes_for_burned) && isNum(d.votes_total)) {
    votes = `${d.votes_for_burned} of ${d.votes_total} votes.`;
  }
  return `${court} ${votes}`.trim();
}

function lateEvidenceSentence(d) {
  const late = (Array.isArray(d.evidence_submissions) ? d.evidence_submissions : []).filter((e) => e && e.after_ruling === true).map((e) => String(e.label || 'evidence'));
  if (!late.length) return '';
  const pictures = late.some((l) => /picture|image/i.test(l));
  const note = late.some((l) => /AI note/i.test(l));
  if (pictures && note && late.length === 2) return 'Pictures and the AI note were added after the ruling.';
  return `Added after the ruling: ${late.join(', ')}.`;
}

export function buildScene4(el, data) {
  clear(el);
  const chain = data.chain;
  if (!chain) {
    el.append(missing('The settlement receipt is', 'data/chain.json'));
    return;
  }
  const agB = chain.agreements && chain.agreements['village-b'];
  const tx = agB ? settlement(agB) : null;
  if (!agB || !tx) {
    el.append(missing('The Village B settlement is', 'data/chain.json (agreements.village-b)'));
    return;
  }
  const d = agB.dispute || null;
  const move = Array.isArray(tx.usdc) && tx.usdc.length ? tx.usdc[0] : null;
  const matches = chain.checks && chain.checks.evidence_hash_matches ? chain.checks.evidence_hash_matches['village-b'] : undefined;

  const rows = h('dl', { class: 'receipt-rows' },
    h('div', null, h('dt', null, 'Transaction'), h('dd', null, extLink(tx.link, shortHex(tx.tx, 10, 6), 'mono out-link'))),
    isNum(tx.block) ? h('div', null, h('dt', null, 'Block'), h('dd', null, num(tx.block))) : null,
    tx.time_ict ? h('div', null, h('dt', null, 'Time'), h('dd', null, `${tx.time_ict} ICT`)) : null,
    chain.network ? h('div', null, h('dt', null, 'Network'), h('dd', null, chain.network)) : null,
  );

  const receipt = h('article', { class: 'receipt' },
    h('p', { class: 'kicker-caps' }, `Settlement · Village B · agreement ${agB.id}`),
    move
      ? h('p', { class: 'receipt-amount' }, h('span', { class: 'receipt-number' }, String(move.amount)), h('span', { class: 'receipt-unit' }, 'test USDC'))
      : h('p', { class: 'receipt-flow' }, 'No test USDC transfer is recorded in this transaction'),
    move ? h('p', { class: 'receipt-flow' }, h('span', null, `from the ${move.from}`), arrow(), h('span', null, `back to the ${move.to}`)) : null,
    rows,
    h('div', { class: 'receipt-foot' },
      matches === true ? h('p', { class: 'match' }, check(), 'Evidence file matches the hash on chain') : null,
      matches === false ? h('p', { class: 'match match-bad' }, diamond(), 'Evidence file does NOT match the hash on chain') : null),
  );

  const caseCard = h('article', { class: 'case' });
  if (d) {
    const court = courtSentence(d);
    const late = lateEvidenceSentence(d);
    caseCard.append(
      h('p', { class: 'kicker-caps' }, 'The dispute'),
      h('h2', null, `Kleros case ${d.kleros_case}`),
      h('p', { class: 'case-ruling' }, 'Ruling: ', h('b', null, String(d.ruling_label || d.ruling))),
      isNum(d.votes_for_burned) && isNum(d.votes_total) ? h('p', { class: 'case-votes' }, `${d.votes_for_burned} of ${d.votes_total} votes`) : null,
      h('dl', { class: 'receipt-rows case-rows' },
        clock(d.opened && d.opened.time_ict) ? h('div', null, h('dt', null, 'Challenged'), h('dd', null, `${clock(d.opened.time_ict)} ICT`)) : null,
        clock(d.executed && d.executed.time_ict) ? h('div', null, h('dt', null, 'Ruling carried out'), h('dd', null, `${clock(d.executed.time_ict)} ICT`)) : null,
        isNum(d.minutes_from_challenge_to_ruling) ? h('div', null, h('dt', null, 'Time between'), h('dd', null, `${d.minutes_from_challenge_to_ruling} minutes`)) : null),
      h('div', { class: 'plain' },
        court ? h('p', null, court) : null,
        late ? h('p', null, late) : null),
      extLink(d.url, `Open case ${d.kleros_case}`, 'out-link'),
    );
  } else {
    caseCard.append(h('p', { class: 'kicker-caps' }, 'The dispute'), h('p', { class: 'missing-inline' }, 'No dispute is recorded for this agreement in chain.json.'));
  }

  el.append(receipt, caseCard);
}
