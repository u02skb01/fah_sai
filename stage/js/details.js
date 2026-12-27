// The details layer (key D): the technical facts behind the scene on screen.
// Built from the same data files as the scenes; nothing here is typed in by hand
// except plain statements of what the prototype is and is not.
//
// Each scene has one or two pages. A page always fits the panel, so nothing
// scrolls; the up and down arrows turn the page.

import { dataUrl } from './data.js';
import { clear, day, extLink, h, ictDate, ictStamp, isNum, num, parseTime, share, shortHex } from './util.js';

const block = (title, ...children) => h('section', { class: 'd-block' }, h('h3', null, title), children);
const col = (...children) => h('div', { class: 'd-col' }, children);
const wide = (...children) => h('div', { class: 'd-col d-wide' }, children);

function rows(pairs) {
  const dl = h('dl', { class: 'd-rows' });
  for (const p of pairs) {
    if (!p || p[1] === null || p[1] === undefined || p[1] === '') continue;
    dl.append(h('div', null, h('dt', null, p[0]), h('dd', { class: p[2] || null }, p[1])));
  }
  return dl;
}

const list = (items, cls) => h('ul', { class: cls || 'd-list' }, items.filter(Boolean).map((t) => h('li', null, t)));
const note = (text) => (text ? h('p', { class: 'd-note' }, text) : null);
const gone = (file) => note(`Not available: ${file} is missing from this copy of the stage.`);

/** A list of yes/no facts. Entries whose value is not a boolean are left out. */
function checks(items) {
  return h('ul', { class: 'd-checks' }, items.filter((it) => typeof it[1] === 'boolean').map(([text, ok]) => h('li', { class: ok ? 'pass' : 'fail' },
    h('span', { class: 'd-check-mark' }, ok ? 'yes' : 'NO'), h('span', null, text))));
}

function pic(src, title, caption) {
  const img = h('img', { src, alt: `${title}, ${caption}`, decoding: 'async' });
  img.addEventListener('error', () => img.replaceWith(h('div', { class: 'img-missing' }, 'picture not available')), { once: true });
  return h('figure', { class: 'd-pic' }, img, h('figcaption', null, h('b', null, title), caption));
}

const clock = (timeIct) => (timeIct ? String(timeIct).replace(/^.*, /, '') : '');

/* ---------- 1. The station ---------- */

function stationDetails(data, v) {
  const b = v.bridge;
  let answer;
  if (b.disabled) answer = 'not contacted (?nosensor=1)';
  else if (!b.asked) answer = 'not asked yet';
  else if (!b.reachable) answer = 'no answer';
  else answer = `state "${b.state}", mode "${b.mode}", fixture ${b.fixture}`;
  const hl = b.health || {};
  const src = b.source || {};
  const st = v.stats;

  const now = block('On screen now',
    rows([
      ['Shown as', [v.label, v.note].filter(Boolean).join(' · ')],
      ['Sample time', v.time],
      ['Bridge', b.base, 'mono'],
      ['Bridge answer', answer],
      b.reachable && hl.serial ? ['Device link', `${hl.serial}${hl.transport ? ` over ${hl.transport}` : ''}`] : null,
      v.kind === 'live' ? ['Device', [src.board, src.sensor, src.fw].filter(Boolean).join(' · ')] : null,
      ['PM10', v.pm10 === null ? null : `${v.pm10} µg/m³`],
      st ? ['This half hour', `PM2.5 from ${st.min} to ${st.max}, mean ${num(st.mean, 1)} µg/m³, ${st.n} points`] : null,
      v.flags.length ? ['Quality flags', v.flags.join(', ')] : null,
    ]),
    note('Checked every 2 seconds. A live reading replaces the recording by itself.'));

  const r = data.recording;
  const recordedDay = r && parseTime(r.recorded_from) !== null ? ` of ${ictDate(parseTime(r.recorded_from))}` : '';
  let recording;
  if (!r) {
    recording = block('The recording', gone('data/sensor-recorded.json'));
  } else {
    const from = parseTime(r.recorded_from);
    const to = parseTime(r.recorded_to);
    const gaps = Array.isArray(r.gaps) ? r.gaps.length : null;
    recording = block('The recording',
      rows([
        ['Kind', r.kind === 'genuine_recording' ? 'Genuine recording from the real sensor' : String(r.kind || '')],
        ['Device', r.device],
        ['Place', r.site && r.site.label],
        ['From', from !== null ? ictStamp(from) : null],
        ['To', to !== null ? ictStamp(to) : null],
        ['Readings', isNum(r.count) ? `${num(r.count)}${isNum(r.interval_s) ? `, one every ${r.interval_s} s` : ''}` : null],
        ['Set aside', isNum(r.rejected) ? `${r.rejected} by the quality checks` : null],
        ['Gaps over 6 s', gaps === null ? null : gaps === 0 ? 'none' : String(gaps)],
        ['Log SHA-256', r.source_log_sha256, 'mono'],
      ]),
      note('Every record, in order, unaltered. On stage it plays at its own pace with its own clock, and stops at its end.'));
  }

  const limits = block('What the sensor can and cannot say',
    list([
      'It measures the air in this room, indoors, in December 2026.',
      'It is not at any plot and cannot say who burned. The settlement rule never reads it.',
      'The module also derives gas estimates (TVOC, eCO2, eCH2O). They are not measurements and are left out.',
      'The module’s accuracy figures (about ±10% for particles) come from its data sheet. We have not verified them.',
    ]));

  const states = block('How the label is chosen',
    h('dl', { class: 'd-rin d-states' },
      h('div', null, h('dt', null, 'LIVE'), h('dd', null, 'The bridge answers with a current reading from the real device. Older than 6 seconds is not current.')),
      h('div', null, h('dt', null, 'RECORDED'), h('dd', null, `No current reading: the genuine recording${recordedDay}, with its own date and times. Also shown when the bridge replays a recording.`)),
      h('div', null, h('dt', null, 'SIMULATED'), h('dd', null, 'The bridge serves test data. The number is drawn hollow and never called a measurement.'))),
    note('A reading that fails a quality check is never the headline number.'));

  return [[col(now), col(recording)], [col(limits), col(states)]];
}

/* ---------- 2. The example plot ---------- */

const TESTS = {
  enough_images: ['Clear images in the season', (v) => String(v), (t) => `needs ${t}`],
  scar_share: ['Share of the square that changed', (v) => share(v), (t) => `needs ${share(t)}`],
  fire_point_match: ['Fire points at about the time of the change', (v) => String(v), (t) => `needs ${t}`],
  fire_points_in_radius: ['Fire points near the plot', (v) => String(v), (t) => `needs ${t}`],
};

function traceList(analysis) {
  const trace = analysis && analysis.rule && Array.isArray(analysis.rule.trace) ? analysis.rule.trace : [];
  if (!trace.length) return note('The rule trace is not in the data.');
  return h('ul', { class: 'd-trace' }, trace.map((t) => {
    const def = TESTS[t.test] || [String(t.test), (v) => String(v), (th) => `needs ${th}`];
    return h('li', { class: t.pass ? 'pass' : 'fail' },
      h('span', { class: 'd-trace-mark' }, t.pass ? 'met' : 'not met'),
      h('span', null, `${def[0]}: ${def[1](t.value)} (${def[2](t.threshold)})`));
  }));
}

const UNCLEAR = {
  fire_no_scar: 'a fire point was reported near the plot, but no scar large enough was found',
};

function exampleDetails(data) {
  const meta = data.exampleMeta;
  const an = data.exampleAnalysis;
  const cMeta = data.plotCMeta;
  const cAn = data.plotCAnalysis;

  const pics = h('div', { class: 'd-pics' });
  if (meta) {
    pics.append(
      pic(dataUrl('evidence/example-burn/truecolor_before.png'), 'Example plot', `true colour, ${day(meta.before) || 'before'}`),
      pic(dataUrl('evidence/example-burn/truecolor_after.png'), 'Example plot', `true colour, ${day(meta.after) || 'after'}`),
      pic(dataUrl('evidence/example-burn/dnbr.png'), 'Example plot', 'change between the two'),
    );
  }
  if (cMeta) {
    pics.append(
      pic(dataUrl('evidence/plot-c/falsecolor_before.png'), 'Plot C', `infrared, ${day(cMeta.before) || 'before'}`),
      pic(dataUrl('evidence/plot-c/falsecolor_after.png'), 'Plot C', `infrared, ${day(cMeta.after) || 'after'}`),
      pic(dataUrl('evidence/plot-c/dnbr.png'), 'Plot C', 'change between the two'),
    );
  }

  const exRule = meta
    ? block(`The rule on the example plot: ${meta.rule_result || 'no result'}`,
      traceList(an),
      isNum(meta.rule_pixels) && isNum(meta.compared_pixels) ? note(`${meta.rule_pixels} of ${meta.compared_pixels} pixels of the square passed the change test.`) : null)
    : block('The example plot', gone('data/evidence/example-burn/meta.json'));

  let cRule;
  if (cMeta) {
    const why = UNCLEAR[cMeta.unclear_reason] || (cMeta.unclear_reason ? String(cMeta.unclear_reason) : null);
    cRule = block(`Plot C: the rule says ${cMeta.rule_result || 'no result'}`,
      traceList(cAn),
      note([why ? `Why: ${why}.` : null, 'Unclear means a person must look before any report is made.'].filter(Boolean).join(' ')));
  } else {
    cRule = block('Plot C', gone('data/evidence/plot-c/meta.json'));
  }

  const about = meta
    ? block('About the example plot',
      list([
        meta.label ? `${meta.label}. No village, no agreement, no payment.` : null,
        meta.land_cover_note,
        meta.picked_as_clear_example === true ? 'Picked as a clear example. It says nothing about how often the rule is right.' : null,
        isNum(meta.plot_m) ? `The plot is a ${meta.plot_m} m square around one point, not a surveyed field boundary.` : null,
        meta.false_colour_bands ? `Infrared view: ${meta.false_colour_bands}, shown as red, green, blue.` : null,
      ]))
    : null;

  const sources = an && Array.isArray(an.sources) ? an.sources.map((s) => s && s.name).filter(Boolean) : [];
  const where = block('Where the pictures come from',
    sources.length ? list(sources) : note('Sources are not listed in the data.'),
    note('Village A and Village B have no infrared pictures: their locations are private. Real satellite data, 2025 season.'),
    cMeta && cMeta.label ? note(`${cMeta.label}: also no agreement and no payment.`) : null);

  return [[pics, col(exRule), col(cRule)], [col(about), col(where)]];
}

/* ---------- 3. The two agreements ---------- */

function timeline(ag) {
  const steps = Array.isArray(ag.steps) ? ag.steps : [];
  if (!steps.length) return note('No steps are listed in the data.');
  return h('ol', { class: 'd-steps' }, steps.map((s) => h('li', null,
    h('span', { class: 'd-step-time' }, clock(s.time_ict)),
    h('span', { class: 'd-step-label' }, String(s.label || s.key)),
    extLink(s.link, shortHex(s.tx, 8, 4), 'mono d-step-tx'))));
}

function evidenceBlock(name, key, ag, ev, matches) {
  const scar = ev && ev.burnScar ? ev.burnScar : null;
  const fires = ev && Array.isArray(ev.firePoints) ? ev.firePoints : [];
  return block(`${name}: evidence`,
    rows([
      ['File', `evidence/${key}/evidence.json`, 'mono'],
      ['Hash on chain', ag.evidence_hash_onchain, 'mono'],
      ['File matches it', typeof matches === 'boolean' ? h('span', { class: matches ? 'd-ok' : 'd-bad' }, matches ? 'yes' : 'NO') : null],
      ev ? ['Fire points', fires.length ? fires.map((f) => day(f.date, true) || String(f.date)).join(', ') : 'none'] : null,
      scar ? ['Largest change', `${scar.sharePct}% of the plot, ${day(scar.before) || scar.before} to ${day(scar.after) || scar.after}`] : null,
      ev && Array.isArray(ev.imagesUsed) ? ['Clear images', String(ev.imagesUsed.length)] : null,
    ]),
    ev ? null : gone(`data/evidence/${key}/evidence.json`));
}

function villageDetails(data) {
  const chain = data.chain;
  if (!chain) return [[wide(block('The two agreements', gone('data/chain.json')))]];
  const ags = chain.agreements || {};
  const matches = chain.checks && chain.checks.evidence_hash_matches ? chain.checks.evidence_hash_matches : {};
  const cols = [];
  for (const [key, name, ev] of [['village-a', 'Village A', data.evidenceA], ['village-b', 'Village B', data.evidenceB]]) {
    const ag = ags[key];
    if (!ag) { cols.push(col(block(name, note('This agreement is not in chain.json.')))); continue; }
    const date = ag.steps && ag.steps[0] && ag.steps[0].time_ict ? String(ag.steps[0].time_ict).replace(/,.*$/, '') : '';
    cols.push(col(
      block(`${name}: agreement ${ag.id}, ${String(ag.status || '').toLowerCase()}${date ? ` · ${date}, ICT` : ''}`, timeline(ag)),
      evidenceBlock(name, key, ag, ev, matches[key])));
  }
  const rules = (data.evidenceB && data.evidenceB.rules) || (data.evidenceA && data.evidenceA.rules) || null;
  const srcs = (data.evidenceB && data.evidenceB.sources) || (data.evidenceA && data.evidenceA.sources) || [];
  const rule = wide(
    block('The fixed rule',
      rules
        ? list([
          `Burned: a scar on at least ${share(rules.scarShare)} of the plot, and a fire point within ${rules.fireRadiusM} m of its centre that falls between the two pictures or within ${rules.matchDays} days of them.`,
          `Scar: between two clear pictures no more than ${rules.maxGapDays} days apart, a pixel’s burn index falls by ${rules.scarDrop} or more and ends at ${rules.scarMaxAfter} or less.`,
          `Clean: at least ${rules.minImages} clear pictures (each at least ${share(rules.minClearShare)} cloud-free), no scar and no fire point. Anything else is unclear, and a person must look.`,
        ])
        : note('The rule thresholds are not in the evidence files.'),
      note('The rule is fixed code. No AI takes part in the result.')),
    block('Sources and limits',
      list([
        srcs.length ? `Satellite data: ${srcs.join('; ')}. 2025 season.` : null,
        `Each plot is a ${rules && isNum(rules.halfWidthM) ? `${rules.halfWidthM * 2} m ` : ''}square around one point, not a surveyed field boundary. A fire point marks a satellite pixel about 375 m wide or more; it does not show which field burned.`,
        'Villages, funders and agreements are invented. The money is test USDC with no value. Every step on the first page is a real transaction on the test network.',
      ])));
  return [cols, [rule]];
}

/* ---------- 4. The receipt ---------- */

function roleAddress(chain, role) {
  const roles = chain.roles || {};
  return Object.keys(roles).find((a) => roles[a] === role) || null;
}

function receiptDetails(data) {
  const chain = data.chain;
  if (!chain) return [[wide(block('The receipt', gone('data/chain.json')))]];
  const agB = chain.agreements && chain.agreements['village-b'];
  if (!agB) return [[wide(block('The receipt', note('Agreement 2 is not in chain.json.')))]];
  const d = agB.dispute || {};
  const step = Array.isArray(agB.steps) ? agB.steps.find((s) => s && s.key === 'settle') : null;
  const tx = d.executed && d.executed.tx ? d.executed : step;
  const ck = chain.checks || {};
  const c = chain.contracts || {};
  const fetched = parseTime(chain.fetched_at);
  const subs = Array.isArray(d.evidence_submissions) ? d.evidence_submissions : [];
  const late = subs.filter((e) => e && e.after_ruling === true);

  let settlement = null;
  if (tx) {
    const move = Array.isArray(tx.usdc) && tx.usdc[0] ? tx.usdc[0] : null;
    settlement = block('The settlement transaction',
      rows([
        ['Hash', extLink(tx.link, tx.tx, 'mono')],
        ['Block', isNum(tx.block) ? num(tx.block) : null],
        ['Time', tx.time_ict ? `${tx.time_ict} ICT` : null],
        ['Sent by', step && step.from_role ? step.from_role : null],
        ['Transfer', move ? `${move.amount} test USDC, ${move.from} to ${move.to}` : 'none recorded'],
        ['Escrow', c.escrow, 'mono'],
        ['Funder', roleAddress(chain, 'funder'), 'mono'],
        ['Test USDC', c.usdc, 'mono'],
        ['Network', chain.network ? `${chain.network}, chain ${chain.chain_id}` : null],
      ]));
  }

  let kleros = null;
  if (agB.dispute) {
    const jurors = Array.isArray(d.jurors) ? d.jurors : [];
    const wallets = [...new Set(jurors.map((j) => j && j.address).filter(Boolean))];
    kleros = block(`Kleros case ${d.kleros_case}`,
      rows([
        ['Court', `${d.court_note || ''}${isNum(d.court_id) ? ` (court ${d.court_id})` : ''}`],
        ['Case page', extLink(d.url, String(d.url || '').replace(/^https?:\/\//, ''), 'mono')],
        ['Juror seats', jurors.length ? `${jurors.length}, held by ${wallets.length === 1 ? 'one wallet' : `${wallets.length} wallets`}: ${jurors[0].role || ''}` : null],
        wallets.length === 1 ? ['That wallet', wallets[0], 'mono'] : null,
        ['Votes', isNum(d.votes_for_burned) && isNum(d.votes_total) ? `${d.votes_for_burned} of ${d.votes_total} for “${d.ruling_label}”` : null],
        ['Time taken', isNum(d.minutes_from_challenge_to_ruling) ? `${d.minutes_from_challenge_to_ruling} minutes from challenge to ruling` : null],
      ]),
      typeof d.vote_justification === 'string' && d.vote_justification
        ? h('blockquote', { class: 'd-quote' }, h('p', null, `“${d.vote_justification}”`), h('footer', null, 'The reason recorded with the vote'))
        : null,
      note(`${d.all_seats_one_wallet === true ? 'The jurors were the team’s own test wallet. ' : ''}${late.length ? 'The pictures were attached to the case only afterwards.' : ''}`.trim()));
  }

  const held = subs.length
    ? block(`What the case held, and when${d.executed && d.executed.time_ict ? ` (ruling carried out ${clock(d.executed.time_ict)})` : ''}`,
      h('ol', { class: 'd-steps' }, subs.map((e) => h('li', { class: e.after_ruling ? 'late' : null },
        h('span', { class: 'd-step-time' }, clock(e.time_ict)),
        h('span', { class: 'd-step-label' }, String(e.label || 'evidence')),
        h('span', { class: 'd-step-tx' }, e.after_ruling === true ? 'after the ruling' : e.after_ruling === false ? 'before the vote' : '')))),
      late.length && late.length < subs.length ? note('At voting time the case held only what is marked “before the vote”.') : null)
    : null;

  const count = isNum(ck.transaction_count) ? `${ck.transaction_count} ` : '';
  const hashes = ck.evidence_hash_matches || {};
  const sums = ck.amounts_add_up || {};
  const checked = block('Checked when the chain was read',
    checks([
      [`All ${count}transactions succeeded`, ck.all_transactions_succeeded],
      ['Village B evidence file matches the hash on chain', hashes['village-b']],
      ['Village A evidence file matches the hash on chain', hashes['village-a']],
      ['The amounts add up for Village B', sums['village-b']],
    ]),
    note(`${fetched !== null ? `Read ${ictStamp(fetched)}. ` : ''}Read-only: no key, no wallet, no transaction. The stage works from this saved copy and needs no network.`));

  const not = [];
  if (d.all_seats_one_wallet === true) not.push('Independent jurors: one team test wallet held every seat.');
  if (late.length) not.push('Pictures and the AI note in front of the jurors: they were sent after the ruling.');
  if (chain.market && chain.market.note) not.push(`${String(chain.market.note).replace(/\.$/, '')}.`);
  not.push('Real money, real villages or real funders.');
  const rin = block('Real, invented, not done',
    h('dl', { class: 'd-rin' },
      h('div', null, h('dt', null, 'Real'), h('dd', null, 'Satellite data (2025 season). Every transaction shown, on a public test network. The Kleros case, in its development court. The air readings.')),
      h('div', null, h('dt', null, 'Invented'), h('dd', null, 'Villages, funders and agreements. The money is test USDC with no value.')),
      h('div', null, h('dt', null, 'Not done'), h('dd', null, list(not, 'd-list d-tight')))),
    Array.isArray(chain.not_in_repo) && chain.not_in_repo.length
      ? note(`Not shown here: ${chain.not_in_repo.map((n) => n && n.what).filter(Boolean).join('; ')}.`)
      : null);

  return [[col(settlement), col(kleros)], [col(held, checked), col(rin)]];
}

/**
 * Draw one page of a scene's details.
 * @returns {{page: number, pages: number}} the page shown (clamped) and how many there are.
 */
export function renderDetails(body, scene, data, sensorView, page = 0) {
  let pages;
  if (scene === 1) pages = stationDetails(data, sensorView);
  else if (scene === 2) pages = exampleDetails(data);
  else if (scene === 3) pages = villageDetails(data);
  else pages = receiptDetails(data);
  const shown = Math.min(Math.max(0, page), pages.length - 1);
  clear(body);
  body.className = `details-body d-scene-${scene} d-page-${shown + 1}`;
  body.append(...pages[shown].filter(Boolean));
  return { page: shown, pages: pages.length };
}
