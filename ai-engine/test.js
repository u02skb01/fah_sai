import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { assess } from "./src/engine.js";
import { loadVillage } from "./src/data.js";
import { checkRules, conclude, limitCells, finalAssessment } from "./src/rules.js";
import { TOOLS } from "./src/tools.js";
import { claudeModel, explainError } from "./src/claude.js";

const SRC = ["images", "fire_points", "plant_health", "air_quality"];
const cfg = { provider: "standin", model: "test", effort: "medium", maxSteps: 12, maxSeconds: 20 };
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const patch = (b) => ({ type: "NEW_DARK_PATCH", image: "after", box: b, note: "Dark patch" });
// A scripted model that keeps every reply it gets
const scripted = (calls) => ({ actor: "AI", name: "scripted", usage: null, replies: [], i: 0, async next() { const c = calls[this.i++]; return c ? { id: "x" + this.i, name: c[0], input: c[1] } : null; }, result(c, content, isError) { this.replies.push({ tool: c.name, isError, text: content.map((x) => x.text ?? "").join(" "), images: content.filter((x) => x.type === "image").length }); }, nudge() {} });
const weigh = (v) => ["weigh_explanations", { sources: Object.fromEntries(SRC.map((s) => [s, { verdict: "UNCLEAR", reason: "r" }])), explanations: ["FIRE_ON_PLOT", "FIRE_NEXT_DOOR", "PLOUGHING_OR_HARVEST"].map((id, i) => ({ id, evidence: Object.fromEntries(SRC.map((s) => [s, { value: v[i], reason: "r" }])) })) }];
const read = ["fire_points", "plant_health", "air_quality"].map((topic) => ["get_measurements", { topic }]);
const record = (f) => ["record_image_findings", { findings: f, summary: "s" }];
const finish = ["finish", { summary: "s", uncertainties: [] }];

test("stand-in: Village A is clean, and the cloud shadow is not called a burn", async () => {
  const r = await assess("village-a", { config: cfg });
  assert.equal(r.assessment, "SUPPORTED"); assert.equal(r.clean, true); assert.equal(r.runMode, "STAND_IN");
  assert.deepEqual(r.imageFindings.map((f) => [f.type, f.touchesPlot]), [["CLOUD_SHADOW", false]]);
});
test("stand-in: Village B is likely burned, and a person still decides", async () => {
  const r = await assess("village-b", { config: cfg });
  assert.equal(r.assessment, "POTENTIAL_NONCOMPLIANCE"); assert.equal(r.action, "REQUEST_REVIEW");
  assert.deepEqual(r.explanations.map((x) => x.conclusion), ["Likely", "Less supported", "Less supported"]);
});
test("the model can't see measurements before it records its findings, and is never told the rule result", async () => {
  const m = scripted([["get_measurements", { topic: "burn_scar" }], ["compare_images", {}], ["get_measurements", { topic: "fire_points" }], record([patch(box(330, 330, 520, 560))]), ["get_measurements", { topic: "plant_health" }], weigh(["FITS", "AGAINST", "UNCLEAR"]), ["get_measurements", { topic: "fire_points" }], ["get_measurements", { topic: "air_quality" }], weigh(["FITS", "AGAINST", "UNCLEAR"]), finish]);
  const r = await assess("village-b", { config: cfg, model: m });
  assert.equal(r.aiStatus, "DONE");
  assert.deepEqual(m.replies.map((x) => x.isError), [true, false, true, false, false, true, false, false, false, false]);
  assert.equal(m.replies[1].images, 4);
  assert.doesNotMatch(m.replies.map((x) => x.text).join(" "), /burned|ruleResult|2025-03-2[5-9]|2025-03-3|2025-0[4-6]/, "no rule result and nothing dated after the check");
});
test("boxes outside the image are dropped, and code decides what touches the plot", async () => {
  const m = scripted([["compare_images", {}], record([patch(box(-5, 0, 100, 100)), patch(box(0, 0, 100, 100))]), ...read, weigh(["AGAINST", "FITS", "UNCLEAR"]), finish]);
  const r = await assess("village-b", { config: cfg, model: m });
  assert.equal(r.droppedBoxes, 1); assert.equal(r.imageFindings.length, 1); assert.equal(r.imageFindings[0].touchesPlot, false);
  assert.equal(r.headline, "Possible burning, needs review"); assert.equal(r.notes.length, 1);
});
test("a patch on a clean plot adds a warning", () => {
  const f = finalAssessment({ rules: { result: "clean" }, explanations: [], findings: [{ type: "NEW_DARK_PATCH", touchesPlot: true }], aiStatus: "DONE" });
  assert.equal(f.assessment, "SUPPORTED"); assert.match(f.notes[0], /Check the image/);
});
test("if the AI fails or runs out of steps, nothing is approved", async () => {
  const a = await assess("village-a", { config: cfg, model: { actor: "AI", name: "x", async next() { throw new Error("offline"); } } });
  assert.equal(a.aiStatus, "FAILED"); assert.equal(a.assessment, "INCONCLUSIVE"); assert.equal(a.clean, null);
  const loop = scripted(Array(20).fill(["compare_images", {}]));
  const b = await assess("village-b", { config: cfg, model: loop });
  assert.equal(b.problem, "The step limit was reached"); assert.equal(loop.i, 12); assert.equal(b.headline, "Possible burning, needs review");
});
test("rules: a scar without a fire, or a fire without a scar, is unclear", () => {
  const e = loadVillage("village-b").evidence, c = (x) => checkRules({ ...e, ...x }).result;
  assert.equal(c({}), "burned");
  assert.equal(c({ firePoints: { ...e.firePoints, onPlot: [] } }), "unclear");
  assert.equal(c({ burnScar: { ...e.burnScar, plotPct: 19.9 } }), "unclear");
  assert.equal(checkRules({ ...e, firePoints: { onPlot: [] }, burnScar: { ...e.burnScar, plotPct: 1 }, coverage: { usable: 5 } }).result, "unclear");
});
test("all sources count except air quality, and code can only lower a verdict", () => {
  const c = (...v) => Object.fromEntries(SRC.map((s, i) => [s, { value: v[i], reason: "r" }])), F = "FITS", A = "AGAINST", U = "UNCLEAR";
  assert.equal(conclude(c(F, F, F, U)), "Likely"); assert.equal(conclude(c(F, F, U, F)), "Can't rule out", "plant health is needed");
  assert.equal(conclude(c(F, A, F, U)), "Can't rule out"); assert.equal(conclude(c(U, U, U, A)), "Can't rule out", "air quality can't count against");
  const none = limitCells("FIRE_ON_PLOT", c(F, F, F, F), { fires: 0 });
  assert.equal(none.fire_points.value, A); assert.equal(none.air_quality.value, U);
  assert.equal(limitCells("FIRE_ON_PLOT", c(F, F, F, U), { fires: 1, fireBetweenImages: false }).fire_points.value, U);
});
test("smoke rose near both villages on 21 March, but only Village B is flagged", async () => {
  for (const [id, hit] of [["village-a", false], ["village-b", true]]) {
    const d = Object.fromEntries(loadVillage(id).sensorDaily.map((x) => [x.date, x.pm25_corrected_ug_m3]));
    assert.ok(d["2025-03-21"] > d["2025-03-20"] * 1.4);
    const r = await assess(id, { config: cfg });
    assert.deepEqual(r.sources.map((s) => s.verdict), [...Array(3).fill(hit ? "POINTS_TO_BURNING" : "NO_SIGN_OF_BURNING"), "CONTEXT_ONLY"]);
  }
});
test("Claude connection: request shape, full conversation and a rejected key, against a fake server", async (t) => {
  const calls = [["compare_images", {}], record([patch(box(330, 330, 520, 560))]), ...read, weigh(["FITS", "AGAINST", "UNCLEAR"]), finish], bodies = [];
  let reject = false;
  const s = http.createServer((q, a) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => {
    a.setHeader("content-type", "application/json");
    if (reject) { a.statusCode = 401; return a.end('{"type":"error","error":{"type":"authentication_error","message":"bad"}}'); }
    bodies.push(JSON.parse(b)); const [name, input] = calls[bodies.length - 1];
    a.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-test", stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "t" + bodies.length, name, input }], usage: { input_tokens: 10, output_tokens: 5 } })); }); });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok)); t.after(() => s.close());
  const old = { ...process.env }; t.after(() => { process.env = old; });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${s.address().port}`; process.env.ANTHROPIC_API_KEY = "test";
  const c = { ...cfg, provider: "claude", model: "claude-opus-5-5" };
  const r = await assess("village-b", { config: c });
  assert.equal(r.aiStatus, "DONE"); assert.equal(r.runMode, "LIVE_AI"); assert.equal(r.usage.output, 35);
  assert.ok(TOOLS.every((x) => x.strict)); assert.equal(bodies[0].tool_choice.type, "auto");
  assert.equal(bodies[3].messages.length, 7); assert.equal(bodies[3].messages[1].content[0].signature, "sig", "thinking blocks go back unchanged");
  assert.equal(bodies[1].messages[2].content[0].content.filter((x) => x.type === "image").length, 4);
  reject = true;
  const bad = await assess("village-b", { config: c });
  assert.equal(bad.problem, "The API key was not accepted"); assert.equal(bad.runMode, "LIVE_AI");
});
