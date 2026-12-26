import { config as defaults } from "./config.js";
import { loadVillage, sha256 } from "./data.js";
import { checkRules, findTrigger, finalAssessment, LIMITS, sayDate } from "./rules.js";
import { buildToolbox } from "./tools.js";

const ACTOR = { compare_images: "AI", record_image_findings: "AI", inspect_region: "AI", get_measurements: "AI", weigh_explanations: "AI", finish: "AI" };

export async function assess(id, { config = defaults, model, onStep = () => {} } = {}) {
  const v = loadVillage(id), e = v.evidence;
  const started = Date.now(), steps = [];
  const log = (actor, tool, status, result, ms = 0, topic) => { const s = { n: steps.length + 1, actor, tool, ...(topic && { topic }), status, result, ms: Math.round(ms) }; steps.push(s); onStep(s); };

  // 1. Fixed rules
  const trigger = findTrigger(e, v.history);
  log("CODE", "start", "DONE", trigger.text);
  const rules = checkRules(e);
  if (rules.result !== e.ruleResult) throw new Error(`Rules disagree with the evidence file: ${rules.result} and ${e.ruleResult}`);
  log("CODE", "check_fire_points", "DONE", rules.fires ? `${rules.fires} fire point${rules.fires > 1 ? "s" : ""} within ${e.firePoints.searchM} m, on ${sayDate(rules.fireDate)}` : `No fire points within ${e.firePoints.searchM} m`);
  log("CODE", "check_burn_scar", "DONE", `Burn scar on ${e.burnScar.plotPct}% of the plot. The limit is ${LIMITS.scarPct}%`);

  // 2. The model looks at the images, reads the measured data, then weighs all of it together
  const box = buildToolbox(v, rules, trigger.date);
  let aiStatus = "FAILED", problem = null, usage = null, modelName = config.provider === "claude" ? config.model : "pixel comparison, not AI", explain = (x) => x.message;
  const who = config.provider === "claude" || model?.actor === "AI" ? "AI" : "STAND_IN";
  try {
    if (!model) {
      if (config.provider === "claude") { const m = await import("./claude.js"); explain = m.explainError; model = m.claudeModel(config); }
      else model = (await import("./standin.js")).standinModel();
    }
    model.see?.(box.pair);
    const end = Date.now() + config.maxSeconds * 1000;
    for (let n = 0; n < config.maxSteps && !box.state.finish; n++) {
      const left = end - Date.now();
      if (left <= 0) throw new Error("The time limit was reached");
      const t = Date.now(), call = await model.next(left);
      if (!call) { model.nudge("Continue with the next tool. End with finish."); continue; }
      let r, failed = false;
      try { r = box.call(call.name, call.input); } catch (err) { failed = true; r = { log: `Rejected: ${err.message}`, content: [{ type: "text", text: err.message }] }; }
      log(ACTOR[call.name] ? who : "CODE", call.name, failed ? "FAILED" : "DONE", r.log, Date.now() - t, call.input?.topic);
      model.result(call, r.content, failed);
    }
    if (!box.state.finish) throw new Error("The step limit was reached");
    aiStatus = "DONE";
  } catch (err) { problem = explain(err); log("CODE", "ai_stopped", "FAILED", `The AI check stopped. ${problem}`); }
  usage = model?.usage ?? null; modelName = model?.name ?? modelName;

  // 3. Final assessment, by fixed rules
  const s = box.state;
  const final = finalAssessment({ rules, explanations: s.explanations ?? [], findings: s.findings ?? [], sources: s.sources ?? [], aiStatus });
  log("CODE", "final_assessment", "DONE", `${final.headline}. Recommendation: ${final.recommendation}`);

  const report = {
    notice: e.notice, village: id, period: e.period, runMode: who === "AI" ? "LIVE_AI" : "STAND_IN", model: modelName, startedAt: new Date(started).toISOString(), seconds: +((Date.now() - started) / 1000).toFixed(1), usage,
    trigger, rules, aiStatus, problem,
    imagePair: { before: box.pair.before.date, after: box.pair.after.date }, imageSummary: s.imageSummary, imageFindings: s.findings ?? [], droppedBoxes: s.dropped,
    sources: s.sources ?? [], explanations: s.explanations ?? [], summary: s.finish?.summary ?? "", ...final,
    uncertainties: [...new Set([...(s.finish?.uncertainties ?? []), "No report can prove burning never happened"])],
    evidenceHash: v.evidenceHash, steps,
  };
  // The hash covers everything above. It can go on chain with the operator's decision.
  return { ...report, reportHash: sha256(JSON.stringify(report)) };
}
