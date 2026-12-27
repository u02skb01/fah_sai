// Keeps the main scenes in their layout when the system font is wider than
// San Francisco (the Windows laptop). With Safari's own font nothing here
// changes anything: a text is only made smaller when it would not fit.
// No text goes below 28px.

const ONE_LINE = [
  // selector, smallest size in px
  ['.s2 .quiet p', 28],
  ['.s2 .big-figure-value', 170],
  ['.s2 .big-figure-label', 36],
  ['.s2 .dates', 34],
  ['.s2 .tag-lines span', 32],
  ['.village-outcome', 42],
  ['.village-sub', 28],
  ['.money-total', 28],
  ['.facts li', 28],
  ['.pair-caption', 28],
  ['.receipt-flow', 32],
  ['.s4 .match', 28],
  ['.s1 .kicker', 30],
  ['.pm-unit', 40],
];

// Boxes with a fixed size, and the texts that give way together when the box is too full:
// 'y' when the box overflows downwards, 'x' when it overflows sideways.
const BOXES = [
  ['.status-row', '.status-chip, .sample-time', 28, 'x'],
  ['.case', '.plain p', 30, 'y'],
  ['.receipt', '.receipt-rows dt, .receipt-rows dd', 28, 'y'],
];

/** Shrink a one-line text until it fits its box. */
function fitLine(el, min) {
  el.style.fontSize = '';
  let size = parseFloat(getComputedStyle(el).fontSize);
  while (size > min && el.scrollWidth > el.clientWidth) {
    size -= 1;
    el.style.fontSize = `${size}px`;
  }
}

/** Shrink the given texts together until the box no longer overflows. */
function fitBox(box, texts, min, axis) {
  if (!texts.length) return;
  texts.forEach((t) => { t.style.fontSize = ''; });
  const over = axis === 'x' ? () => box.scrollWidth > box.clientWidth : () => box.scrollHeight > box.clientHeight;
  let size = parseFloat(getComputedStyle(texts[0]).fontSize);
  while (size > min && over()) {
    size -= 1;
    texts.forEach((t) => { t.style.fontSize = `${size}px`; });
  }
}

export function fitStage() {
  for (const [selector, min] of ONE_LINE) {
    document.querySelectorAll(selector).forEach((el) => fitLine(el, min));
  }
  for (const [boxSel, textSel, min, axis] of BOXES) {
    document.querySelectorAll(boxSel).forEach((box) => fitBox(box, [...box.querySelectorAll(textSel)], min, axis));
  }
}
