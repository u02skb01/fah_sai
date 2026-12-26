import { EXPLANATIONS, SOURCES, limitCells, conclude, sayDate } from "./rules.js";
import { enlarge, toBase64, brightness, overlap, VIEW } from "./images.js";

const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: "string" }, int = { type: "integer" };
const which = { type: "string", enum: ["before", "after"] };
const box = { ...obj({ left: int, top: int, right: int, bottom: int }), description: `Pixels in the ${VIEW} x ${VIEW} image, origin top left` };
const TYPES = ["NEW_DARK_PATCH", "CLOUD", "CLOUD_SHADOW", "NO_CHANGE", "OTHER"];
const TOPICS = ["fire_points", "plant_health", "air_quality", "burn_scar"];
const MUST_READ = ["fire_points", "plant_health", "air_quality"];
const reason = { type: "string", description: "At most 8 words" };
const cell = obj({ value: { type: "string", enum: ["FITS", "UNCLEAR", "AGAINST"] }, reason });
const perSource = (schema) => obj(Object.fromEntries(Object.keys(SOURCES).map((s) => [s, schema])));

export const TOOLS = [
  { name: "compare_images", description: "Get the before and after satellite images of the area, each in true colour and infrared. Call this first.", input_schema: obj({}) },
  { name: "record_image_findings", description: "Record what you see in the images, before you get any measurements. One finding per region. If nothing changed on the ground, record a single NO_CHANGE finding that covers the whole image. The reply says which findings touch the registered plot.",
    input_schema: obj({ findings: { type: "array", items: obj({ type: { type: "string", enum: TYPES }, image: { ...which, description: "The image where the region is visible" }, box, note: { type: "string", description: "One short plain sentence" } }) }, summary: { type: "string", description: "One plain sentence, at most 20 words" } }) },
  { name: "inspect_region", description: "Zoom in on one region of one image.", input_schema: obj({ image: which, view: { type: "string", enum: ["colour", "infrared"] }, box }) },
  { name: "get_measurements", description: "Get measured data on one topic. Only available after record_image_findings. fire_points, plant_health and air_quality must all be read before weigh_explanations.", input_schema: obj({ topic: { type: "string", enum: TOPICS } }) },
  { name: "weigh_explanations", description: "Combine all four sources. First say what each source shows on its own, then how well it supports each listed explanation. Code works out the conclusions.",
    input_schema: obj({ sources: perSource(obj({ verdict: { type: "string", enum: ["POINTS_TO_BURNING", "NO_SIGN_OF_BURNING", "UNCLEAR"] }, reason })),
      explanations: { type: "array", items: obj({ id: { type: "string", enum: Object.keys(EXPLANATIONS) }, evidence: perSource(cell) }) } }) },
  { name: "finish", description: "End the check. Only available after weigh_explanations.", input_schema: obj({ summary: { type: "string", description: "One or two plain sentences for the operator" }, uncertainties: { type: "array", items: str, description: "What this evidence cannot show. At most 3 short items" } }) },
].map((t) => ({ ...t, strict: true }));

export const SYSTEM = `You check several kinds of evidence, satellite images and measured data, for an agreement in which a village is paid not to burn a field after harvest. An operator reads your findings and decides on the payment. Your findings can cost a village money, so report only what the evidence shows and say when it is unclear.

Images are Sentinel-2, 10 m per pixel, about 1.2 km across, enlarged to ${VIEW} x ${VIEW}. The registered plot is not marked. In the infrared view, healthy plants look green, bare soil looks pink or tan, and freshly burned ground looks dark red or dark brown. Clouds look white or pale in both views. A cloud's shadow is dark in both views, lies near a cloud, and is gone in the other image.

Steps: compare the images, record your findings, read the fire points, plant health and air quality, weigh all the sources together, then finish. Judge each source on its own before you combine them, and say so when they disagree. Burning, harvest and ploughing can all darken a field, so look at the infrared view before you call something a burn mark. Fire points are accurate to about 375 m, so one can belong to the next field. Plant health is the NBR index: it falls after burning, but also as crops dry out or are harvested, so compare the plot with the land around it. PM2.5 sensors are up to 50 km away: they show regional smoke and cannot show which field burned, so mark air quality UNCLEAR for every explanation.

Write for a general reader, in short plain sentences. Never call anything proof, and never say who caused a fire.`;

export function buildToolbox(v, rules, asOf) {
  const { evidence: e, images } = v;
  const pair = { before: images.before, after: images.after };
  const other = { before: "after", after: "before" };
  const plot = e.imageArea.plotBox;
  const state = { findings: null, imageSummary: "", read: new Set(), sources: null, explanations: null, finish: null, dropped: 0 };
  const image = (png) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: toBase64(png) } });
  const text = (t) => ({ type: "text", text: t });
  const fraction = (b) => {
    const f = [b.left, b.top, b.right, b.bottom].map((x) => x / VIEW);
    return f.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) && f[2] > f[0] && f[3] > f[1] ? f : null;
  };
  const needed = () => rules.fires ? ["FIRE_ON_PLOT", "FIRE_NEXT_DOOR", "PLOUGHING_OR_HARVEST"]
    : ["FIRE_ON_PLOT", ...(state.findings?.some((f) => f.type === "CLOUD_SHADOW") ? ["CLOUD_SHADOW"] : [])];
  // The model only sees records up to the day the check starts
  const known = (rows) => rows.filter((r) => r.date <= asOf);
  const near = (all, date, n) => { const rows = known(all); const at = rows.findIndex((r) => r.date >= date), i = at < 0 ? rows.length - 1 : at; return rows.slice(Math.max(0, i - n), i + n + 1); };

  // Each returns { content, log }. Throwing sends an error back to the model.
  const run = {
    compare_images() {
      return { log: `Opened images from ${sayDate(pair.before.date)} and ${sayDate(pair.after.date)}`, content: ["before", "after"].flatMap((w) => [
        text(`${w}, ${pair[w].date}, true colour:`), image(enlarge(pair[w].colour)), text(`${w}, ${pair[w].date}, infrared:`), image(enlarge(pair[w].infrared))]) };
    },
    record_image_findings({ findings, summary }) {
      if (!state.opened) throw new Error("Call compare_images first");
      if (state.findings) throw new Error("Findings are already recorded and can't be changed");
      const kept = [];
      for (const f of findings) {
        const b = fraction(f.box);
        if (!b) { state.dropped++; continue; }
        // The model never decides what touches the plot. A patch counts if it covers part of the plot.
        kept.push({ type: f.type, image: f.image, box: b.map((x) => +x.toFixed(3)), note: f.note, touchesPlot: f.type !== "NO_CHANGE" && overlap(plot, b) >= 0.05 });
      }
      if (!kept.length) throw new Error("No finding has a valid box. Record at least one");
      state.findings = kept; state.imageSummary = summary;
      return { log: summary, content: [text(JSON.stringify({ findings: kept.map((f, i) => ({ n: i + 1, type: f.type, touches_registered_plot: f.touchesPlot })), dropped_invalid_boxes: state.dropped, weigh_these: needed() }))] };
    },
    inspect_region({ image: w, view, box: b }) {
      const f = fraction(b);
      if (!f) throw new Error("The box is outside the image");
      return { log: `Zoomed in on the ${sayDate(pair[w].date)} image`, content: [image(enlarge(pair[w][view], f))] };
    },
    get_measurements({ topic }) {
      if (!state.findings) throw new Error("Record your image findings first");
      const s = e.burnScar;
      const [data, log] = {
        fire_points: () => [{ on_or_near_plot: e.firePoints.onPlot, search_radius_m: e.firePoints.searchM }, "Checked the NASA fire points"],
        burn_scar: () => [{ plot_pct: s.plotPct, surroundings_pct: s.surroundingsPct, before: s.before, after: s.after, limit_pct: s.limitPct }, "Checked the burn scar measurement"],
        plant_health: () => [{ note: "NBR index from every clear image. It falls after burning. plot is the registered plot, around is the land around it", before: pair.before.date, after: pair.after.date, rows: known(v.history).map((h) => ({ date: h.date, plot: h.plot_nbr, around: h.around_nbr })) }, "Compared plant health with the land around the plot"],
        air_quality: () => [{ note: "Regional sensor up to 50 km away. Context only", rows: near(v.sensorDaily, rules.fireDate ?? pair.after.date, 4), highest_days: known(v.sensorDaily).filter((r) => r.pm25_corrected_ug_m3 != null).sort((a, b) => b.pm25_corrected_ug_m3 - a.pm25_corrected_ug_m3).slice(0, 5).map((r) => ({ date: r.date, pm25: r.pm25_corrected_ug_m3 })) }, "Checked regional air quality"],
      }[topic]();
      state.read.add(topic);
      return { log, content: [text(JSON.stringify(data))] };
    },
    weigh_explanations({ sources, explanations }) {
      if (!state.findings) throw new Error("Record your image findings first");
      const unread = MUST_READ.filter((t) => !state.read.has(t));
      if (unread.length) throw new Error(`Read these first: ${unread.join(", ")}`);
      const want = needed(), got = new Map(explanations.map((x) => [x.id, x]));
      const missing = want.filter((id) => !got.has(id));
      if (missing.length) throw new Error(`Also weigh: ${missing.join(", ")}`);
      const shadow = state.findings.find((f) => f.type === "CLOUD_SHADOW");
      const cleared = shadow && brightness(pair[other[shadow.image]].infrared, shadow.box) > brightness(pair[shadow.image].infrared, shadow.box) * 1.25;
      state.sources = Object.keys(SOURCES).map((source) => ({ source, ...sources[source] }));
      const fire = state.sources[1];
      if (!rules.fires && fire.verdict !== "NO_SIGN_OF_BURNING") Object.assign(fire, { verdict: "NO_SIGN_OF_BURNING", reason: "None all season", setByCode: true });
      Object.assign(state.sources[3], { verdict: "CONTEXT_ONLY" });
      state.explanations = want.map((id) => {
        const cells = limitCells(id, got.get(id).evidence, rules, cleared);
        return { id, name: EXPLANATIONS[id], cells, conclusion: conclude(cells) };
      });
      const top = state.explanations.find((x) => x.conclusion === "Likely");
      return { log: top ? `Weighed 4 sources. ${top.name} fits best` : "Weighed 4 sources. No explanation fits them all", content: [text(JSON.stringify(state.explanations))] };
    },
    finish({ summary, uncertainties }) {
      if (!state.explanations) throw new Error("Weigh the explanations first");
      state.finish = { summary, uncertainties: uncertainties.slice(0, 3) };
      return { log: "Wrote the summary for the operator", content: [text("Saved")] };
    },
  };
  return { state, pair, call(name, input) { if (!run[name]) throw new Error(`Unknown tool: ${name}`); const r = run[name](input ?? {}); if (name === "compare_images") state.opened = true; return r; } };
}
