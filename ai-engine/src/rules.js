// Fixed rules. No AI here. Same limits as the team's verifier and the juror policy.
const DAY = 864e5;
const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;
export const LIMITS = { scarPct: 20, usableImages: 6, pairGapDays: 35, fireMatchDays: 20 };
export const sayDate = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

export function checkRules(e) {
  const s = e.burnScar;
  const fires = e.firePoints.onPlot;
  const scar = s.plotPct >= LIMITS.scarPct && days(s.before, s.after) <= LIMITS.pairGapDays;
  const between = fires.filter((f) => f.date >= s.before && f.date <= s.after);
  const near = fires.filter((f) => days(f.date, s.before) <= LIMITS.fireMatchDays || days(f.date, s.after) <= LIMITS.fireMatchDays);
  const coverage = e.coverage.usable >= LIMITS.usableImages;
  const matched = scar && (between.length > 0 || near.length > 0);
  const result = matched ? "burned" : !scar && !fires.length && coverage ? "clean" : "unclear";
  return { result, scar, coverage, fires: fires.length, fireBetweenImages: between.length > 0, fireDate: fires[0]?.date ?? null };
}

// What starts the AI: the first usable image after a fire point, or the end of the season.
export function findTrigger(e, history) {
  const fire = e.firePoints.onPlot[0]?.date;
  if (fire) {
    const image = history.find((h) => h.date > fire);
    if (image) return { date: image.date, type: "NEW_IMAGE_AFTER_FIRE", text: "Clear satellite image arrived after a fire point, so the check started" };
  }
  return { date: e.period.end, type: "SEASON_ENDED", text: `Season ended with ${e.coverage.usable} clear images, so the closing check started` };
}

export const EXPLANATIONS = {
  FIRE_ON_PLOT: "Fire on this plot",
  FIRE_NEXT_DOOR: "Fire next door only",
  PLOUGHING_OR_HARVEST: "Ploughing or harvest",
  CLOUD_SHADOW: "Cloud shadow",
};
// The model judges every source. Code can only lower a verdict that the records don't support, never raise one.
export const SOURCES = { images: "Images", fire_points: "Fire points", plant_health: "Plant health", air_quality: "Air quality" };
const COUNTED = ["images", "fire_points", "plant_health"]; // Air quality is regional, so it never counts for or against one field
export function limitCells(id, cells, r, shadowCleared) {
  const out = structuredClone(cells), set = (s, value, reason) => { if (out[s].value !== value) out[s] = { value, reason, setByCode: true }; };
  if (id === "FIRE_ON_PLOT" && !r.fires) set("fire_points", "AGAINST", "None all season");
  if (id === "FIRE_ON_PLOT" && r.fires && !r.fireBetweenImages && out.fire_points.value === "FITS") set("fire_points", "UNCLEAR", "Fire is outside the image pair");
  if (id === "CLOUD_SHADOW" && !shadowCleared && out.images.value === "FITS") set("images", "UNCLEAR", "Also dark in the other image");
  set("air_quality", "UNCLEAR", "Regional, can't show which field");
  return out;
}
export function conclude(cells) {
  const v = COUNTED.map((s) => cells[s].value);
  if (v.every((x) => x === "FITS")) return "Likely";
  if (v.includes("AGAINST") && !v.includes("FITS")) return "Less supported";
  return "Can't rule out";
}

export function finalAssessment({ rules, explanations, findings, sources = [], aiStatus }) {
  const onPlot = explanations.find((x) => x.id === "FIRE_ON_PLOT")?.conclusion;
  if (rules.result === "burned") return {
    assessment: "POTENTIAL_NONCOMPLIANCE", action: "REQUEST_REVIEW", clean: false,
    headline: aiStatus === "DONE" && onPlot === "Likely" ? `Likely burned in ${sayDate(rules.fireDate).split(" ")[1]}` : "Possible burning, needs review",
    recommendation: "withhold, pending review",
    notes: aiStatus === "DONE" ? (onPlot === "Likely" ? [] : ["The sources don't all point to a fire on this plot. Look at each one before deciding"]) : ["The AI check did not finish. Only the fixed rules ran"],
  };
  if (rules.result === "clean" && aiStatus === "DONE") return {
    assessment: "SUPPORTED", action: "PROPOSE_ACCEPTANCE", clean: true, headline: "No burning detected", recommendation: "approve payment",
    notes: findings.some((f) => f.type === "NEW_DARK_PATCH" && f.touchesPlot) ? ["A change was seen on the plot. Check the image before approving"]
      : sources.filter((x) => x.verdict === "POINTS_TO_BURNING").map((x) => `${SOURCES[x.source]} may point to burning. Check before approving`),
  };
  return {
    assessment: "INCONCLUSIVE", action: "REQUEST_MORE_EVIDENCE", clean: null, headline: "Not enough evidence", recommendation: "hold payment and check",
    notes: [aiStatus === "DONE" ? "The fixed rules gave no clear result" : "The AI check did not finish"],
  };
}
