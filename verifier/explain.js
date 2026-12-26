// Writes a note about one evidence file, with a TV-lawyer voice from a local model through Ollama.
// Usage: node verifier/explain.js village-b
// The note explains only. The code below writes every fact; the model only writes the opening and closing.
// A person reads the note before it goes anywhere.
const fs = require("fs");
const path = require("path");

const MODEL = process.env.OLLAMA_MODEL || "gemma3:4b";
const OLLAMA = process.env.OLLAMA_URL || "http://127.0.0.1:11434";

function facts(e) {
  const r = e.rules;
  const scar = e.burnScar;
  const list = [`Season checked: ${e.plot.seasonStart} to ${e.plot.seasonEnd}.`];
  list.push(
    e.firePoints.length
      ? `Satellite fire points within ${r.fireRadiusM} m of the plot centre: ${e.firePoints.map((f) => f.date).join(", ")}.`
      : `No satellite fire point within ${r.fireRadiusM} m of the plot centre.`
  );
  if (scar) {
    list.push(
      `Largest burn scar between two images (${scar.before} and ${scar.after}): ${scar.sharePct}% of the plot. ` +
        `This is ${scar.found ? "at or above" : "below"} the ${r.scarShare * 100}% threshold.`
    );
    if (scar.found)
      for (const f of e.firePoints)
        if (f.date >= scar.before && f.date <= scar.after)
          list.push(`The fire point of ${f.date} falls between those two images.`);
  }
  list.push(`Usable cloud-free images: ${e.imagesUsed.length}. At least ${r.minImages} are needed.`);
  list.push(`Result from the fixed rules: ${e.result}.`);
  return list;
}

async function explain(id) {
  const evidence = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "evidence", id, "evidence.json"), "utf8"));
  const list = facts(evidence);
  // The model supplies the voice only. The facts are printed by the code, so it can't bend them.
  const prompt =
    "You are a sharp, confident lawyer in a TV drama, opening and closing a briefing to a jury about whether a field was burned. " +
    "Use your own original words, with wit and swagger. Do not name any show or character. " +
    "Do not state any facts, numbers, dates, evidence or verdict: a separate list of facts goes between your two parts. " +
    "Do not take a side. The closing must tell the jury to weigh the facts and decide for themselves. " +
    'Reply as JSON: {"opening": "one or two sentences", "closing": "one or two sentences"}';
  const res = await fetch(`${OLLAMA}/api/generate`, {
    method: "POST",
    body: JSON.stringify({
      model: MODEL, prompt, stream: false, format: "json",
      options: { temperature: 0.8, seed: Number(process.env.NOTE_SEED || 1) },
    }),
  });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}. Is it running, with ${MODEL} installed?`);
  const { opening, closing } = JSON.parse((await res.json()).response);
  const voice = `${opening} ${closing}`;
  if (!opening || !closing || /\d|guilty|burn(ed|t)\b/i.test(voice))
    throw new Error(`Note rejected, the model stated a fact or a verdict. Try another NOTE_SEED.\n${voice}`);

  const file = path.join(__dirname, "..", "evidence", id, "ai-note.md");
  fs.writeFileSync(
    file,
    `**AI-generated commentary (${MODEL}, run locally), in the voice of a TV lawyer. Not proof and not a decision.**\n\n` +
      `*${opening.trim()}*\n\n${list.map((f) => `- ${f}`).join("\n")}\n\n*${closing.trim()}*\n`
  );
  console.log(fs.readFileSync(file, "utf8"));
}
explain(process.argv[2] || "village-b").catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
