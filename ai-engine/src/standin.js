// Stand-in for the AI, used when no API key is set. It is NOT AI: it compares image pixels and measured numbers with simple thresholds.
// It uses the same tools and limits as the real model, and does not see the measurements before recording its findings.
import { VIEW } from "./images.js";

const CELL = 12; // image pixels per grid cell
function cells(png) {
  const n = Math.floor(png.width / CELL), g = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const s = [0, 0, 0];
    for (let j = 0; j < CELL; j++) for (let i = 0; i < CELL; i++) for (let c = 0; c < 3; c++) s[c] += png.data[((y * CELL + j) * png.width + x * CELL + i) * 4 + c];
    g.push(s.map((v) => v / CELL / CELL));
  }
  return { n, g };
}
// Largest connected group of cells that pass a test
function largest(n, pass) {
  const seen = new Set(); let best = [];
  for (let s = 0; s < n * n; s++) {
    if (seen.has(s) || !pass(s)) continue;
    const group = [], todo = [s]; seen.add(s);
    while (todo.length) {
      const c = todo.pop(), x = c % n; group.push(c);
      for (const d of [x > 0 && c - 1, x < n - 1 && c + 1, c - n, c + n]) if (d !== false && d >= 0 && d < n * n && !seen.has(d) && pass(d)) { seen.add(d); todo.push(d); }
    }
    if (group.length > best.length) best = group;
  }
  return best;
}
const toBox = (group, n) => { const xs = group.map((c) => c % n), ys = group.map((c) => Math.floor(c / n)), k = VIEW / n; return { left: Math.round(Math.min(...xs) * k), top: Math.round(Math.min(...ys) * k), right: Math.round((Math.max(...xs) + 1) * k), bottom: Math.round((Math.max(...ys) + 1) * k) }; };

export function look(pair) {
  const I = { before: cells(pair.before.infrared), after: cells(pair.after.infrared) }, C = { before: cells(pair.before.colour), after: cells(pair.after.colour) };
  const n = I.before.n, sum = (c) => c[0] + c[1] + c[2], MIN = 12, out = [];
  // Freshly burned: green has dropped a lot, and red is now stronger than green
  const burn = largest(n, (i) => { const a = I.after.g[i], b = I.before.g[i]; return b[1] - a[1] > 35 && a[0] > a[1] * 1.1 && sum(a) < 330; });
  if (burn.length >= MIN) out.push({ type: "NEW_DARK_PATCH", image: "after", box: toBox(burn, n), note: "New dark red patch, looks like a burn mark" });
  for (const [w, o] of [["before", "after"], ["after", "before"]]) {
    const shadow = largest(n, (i) => sum(C[w].g[i]) < 110 && sum(I[w].g[i]) < 0.62 * sum(I[o].g[i]));
    if (shadow.length >= MIN) out.push({ type: "CLOUD_SHADOW", image: w, box: toBox(shadow, n), note: "Dark in this image only, looks like cloud shadow" });
  }
  return out;
}

// An unusual drop: the plot falls clearly more than the land around it, to its lowest value of the season so far
export function dropped({ before, after, rows }) {
  const b = rows.find((r) => r.date === before), a = rows.find((r) => r.date === after);
  return (b.plot - a.plot) - (b.around - a.around) > 0.05 && rows.every((r) => r.date > after || r.plot >= a.plot);
}

export function standinModel() {
  let pair, findings, weigh, n = 0;
  const data = {};
  const plan = [
    () => ({ name: "compare_images", input: {} }),
    () => {
      findings = look(pair);
      const p = findings.find((f) => f.type === "NEW_DARK_PATCH"), s = findings.find((f) => f.type === "CLOUD_SHADOW");
      return { name: "record_image_findings", input: { findings: findings.length ? findings : [{ type: "NO_CHANGE", image: "after", box: { left: 0, top: 0, right: VIEW, bottom: VIEW }, note: "No clear change" }],
        summary: p ? "One new dark patch that looks like a burn mark" : s ? "No new burn mark. One dark area looks like cloud shadow" : "No clear change between the images" } };
    },
    () => ({ name: "get_measurements", input: { topic: "fire_points" } }),
    () => ({ name: "get_measurements", input: { topic: "plant_health" } }),
    () => ({ name: "get_measurements", input: { topic: "air_quality" } }),
    () => {
      const hit = findings.some((f, i) => f.type === "NEW_DARK_PATCH" && weigh.findings[i].touches_registered_plot);
      const fire = data.fire_points.on_or_near_plot.length > 0, drop = dropped(data.plant_health);
      const F = "FITS", U = "UNCLEAR", A = "AGAINST", air = [U, "Regional, can't show which field"];
      const cell = {
        FIRE_ON_PLOT: [hit ? [F, "New dark patch on this plot"] : [A, "No new burn mark on the plot"], fire ? [F, "Fire detected near the plot"] : [A, "None all season"], drop ? [F, "Fell on this plot only"] : [A, "No unusual drop"], air],
        FIRE_NEXT_DOOR: [hit ? [A, "The patch is on this plot"] : [U, "No burn mark on this plot"], [U, "Accurate to about 375 m"], drop ? [A, "Land around it did not fall"] : [U, "No drop on this plot"], air],
        PLOUGHING_OR_HARVEST: [[U, "Can also darken a field"], fire ? [A, "Would not show as a fire"] : [U, "No fire either way"], [U, "Can also lower this index"], air],
        CLOUD_SHADOW: [[F, "Dark in one image only"], fire ? [U, "Fire detected nearby"] : [F, "No fire detected"], drop ? [A, "Plot fell sharply"] : [F, "No unusual drop"], air],
      };
      const names = ["images", "fire_points", "plant_health", "air_quality"], each = (f) => Object.fromEntries(names.map((s, i) => [s, f(i)]));
      const own = [hit, fire, drop].map((x) => x ? "POINTS_TO_BURNING" : "NO_SIGN_OF_BURNING").concat("UNCLEAR");
      return { name: "weigh_explanations", input: { sources: each((i) => ({ verdict: own[i], reason: cell.FIRE_ON_PLOT[i][1] })),
        explanations: weigh.weigh_these.map((id) => ({ id, evidence: each((i) => ({ value: cell[id][i][0], reason: cell[id][i][1] })) })) } };
    },
    () => {
      const p = findings.some((f) => f.type === "NEW_DARK_PATCH");
      return { name: "finish", input: { summary: p ? dropped(data.plant_health) ? "A new dark patch appeared, and plant health fell on this plot but not around it." : "A new dark patch appeared on the plot." : "No new burn mark, no fire points and no unusual drop in plant health.", uncertainties: ["Satellites can miss small or short fires", ...(p ? ["The evidence does not show who caused a fire"] : [])] } };
    },
  ];
  return {
    actor: "STAND_IN", name: "pixel comparison, not AI", usage: null,
    see(p) { pair = p; },
    async next() { return plan[n] ? { id: String(n), ...plan[n++]() } : null; },
    result(call, content, isError) { if (isError) throw new Error(content[0].text); if (call.name === "record_image_findings") weigh = JSON.parse(content[0].text); if (call.name === "get_measurements") data[call.input.topic] = JSON.parse(content[0].text); },
    nudge() {},
  };
}
