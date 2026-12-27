// The PM2.5 trend: one series, one axis that starts at zero, a line that breaks
// where readings are missing. No health bands and no index: the sensor gives
// context, not a verdict.

import { clear, h } from './util.js';

const W = 1060;
const H = 268;
const M = { left: 64, right: 22, top: 14, bottom: 46 };

function ceiling(maxValue) {
  // A calm fixed scale for ordinary indoor air; it grows in steps of 20 if readings need it.
  return Math.max(20, Math.ceil((maxValue * 1.15) / 20) * 20);
}

/**
 * @param {SVGSVGElement} svg
 * @param {{points: {t:number,v:number}[], from: number, to: number, breakMs: number, axis: string[]|null, kind: string}} view
 */
export function renderTrend(svg, view) {
  clear(svg);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const { points, from, to } = view;
  const x0 = M.left, x1 = W - M.right, y0 = H - M.bottom, y1 = M.top;
  const top = ceiling(points.reduce((m, p) => Math.max(m, p.v), 0));
  const span = Math.max(1, to - from);
  const x = (t) => x0 + ((t - from) / span) * (x1 - x0);
  const y = (v) => y0 - (v / top) * (y0 - y1);
  const simulated = view.kind === 'simulated';

  // Grid and axis labels: recessive, solid, three levels.
  for (const v of [0, top / 2, top]) {
    svg.append(
      h('line', { x1: x0, x2: x1, y1: y(v), y2: y(v), class: v === 0 ? 'trend-base' : 'trend-grid' }),
      h('text', { x: x0 - 14, y: y(v) + 10, class: 'trend-tick', 'text-anchor': 'end' }, String(v)),
    );
  }
  if (view.axis) {
    svg.append(
      h('text', { x: x0, y: H - 6, class: 'trend-tick', 'text-anchor': 'start' }, view.axis[0]),
      h('text', { x: x1, y: H - 6, class: 'trend-tick', 'text-anchor': 'end' }, view.axis[1]),
    );
  }

  if (!points.length) {
    svg.append(h('text', { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + 10, class: 'trend-empty', 'text-anchor': 'middle' }, 'No readings in this half hour'));
    return;
  }

  // Runs of readings; a gap longer than breakMs starts a new run.
  const runs = [];
  let run = [];
  points.forEach((p, i) => {
    if (i > 0 && p.t - points[i - 1].t > view.breakMs) { runs.push(run); run = []; }
    run.push(p);
  });
  runs.push(run);

  for (const r of runs) {
    const line = r.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
    if (r.length > 1 && !simulated) {
      svg.append(h('path', { d: `${line} L${x(r[r.length - 1].t).toFixed(1)} ${y0} L${x(r[0].t).toFixed(1)} ${y0} Z`, class: 'trend-area' }));
    }
    if (r.length > 1) svg.append(h('path', { d: line, class: simulated ? 'trend-line trend-line-sim' : 'trend-line' }));
    else svg.append(h('circle', { cx: x(r[0].t), cy: y(r[0].v), r: 3, class: 'trend-dot-small' }));
  }

  const last = points[points.length - 1];
  svg.append(h('circle', { cx: x(last.t), cy: y(last.v), r: 9, class: simulated ? 'trend-end trend-end-sim' : 'trend-end' }));
}
