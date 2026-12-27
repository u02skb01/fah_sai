// Small helpers: DOM building, and dates in Indochina Time (UTC+7) that do not
// depend on the laptop's own time zone.

const ICT_OFFSET_MS = 7 * 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'g', 'path', 'line', 'circle', 'rect', 'text', 'polyline', 'polygon', 'defs', 'pattern', 'title', 'tspan']);

const two = (n) => String(n).padStart(2, '0');

function ict(ms) {
  const d = new Date(ms + ICT_OFFSET_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

/** "26 Dec 2026" */
export function ictDate(ms) {
  const p = ict(ms);
  return `${p.d} ${MONTHS[p.mo]} ${p.y}`;
}
/** "22:06:14" */
export function ictTime(ms) {
  const p = ict(ms);
  return `${two(p.h)}:${two(p.mi)}:${two(p.s)}`;
}
/** "22:06" */
export function ictHM(ms) {
  const p = ict(ms);
  return `${two(p.h)}:${two(p.mi)}`;
}
/** "26 Dec 2026, 22:06:14 ICT" */
export function ictStamp(ms) {
  return `${ictDate(ms)}, ${ictTime(ms)} ICT`;
}

/** A calendar day "2025-02-22" as "22 Feb 2025" (or "22 February 2025"). Returns null if it is not a day. */
export function day(isoDay, long = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDay || ''));
  if (!m) return null;
  const mo = Number(m[2]) - 1;
  if (mo < 0 || mo > 11) return null;
  return `${Number(m[3])} ${(long ? MONTHS_LONG : MONTHS)[mo]} ${m[1]}`;
}

export function parseTime(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** "0x1234abcd…ef12" */
export function shortHex(hex, head = 8, tail = 4) {
  const s = String(hex || '');
  if (s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function num(n, digits) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return n.toLocaleString('en-GB', digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 0.945 -> "94.5%" */
export function share(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  const pct = Math.round(x * 1000) / 10;
  return `${pct}%`;
}

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Build an element. Children that are null, undefined or false are skipped;
 * strings become text nodes, so data is never parsed as HTML.
 */
export function h(tag, attrs, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Only http and https links from the data files are made clickable. */
export function safeLink(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** An outside link that opens in a new tab and can never navigate the stage away. */
export function extLink(url, label, cls) {
  const href = safeLink(url);
  if (!href) return h('span', { class: cls }, label);
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls }, label);
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const word = (n) => (Number.isInteger(n) && n >= 0 && n <= 10 ? WORDS[n] : String(n));
