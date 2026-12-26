// Writes a plain-English note about one evidence file, using a local model through Ollama.
// Usage: node verifier/explain.js village-b
// The note explains only. The code below does every comparison; the model just words them.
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

/** Numbers in the note that are not in the facts. */
function invented(note, source) {
  const numbers = (s) => s.match(/\d+(\.\d+)?/g) || [];
  const known = new Set(numbers(source).map(Number));
  return numbers(note).filter((n) => !known.has(Number(n)));
}

async function explain(id) {
  const evidence = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "evidence", id, "evidence.json"), "utf8"));
  const source = facts(evidence).join("\n");
  const prompt =
    "Rewrite the facts below as one short paragraph in plain English for a juror. " +
    "Keep every fact and add nothing: no opinions, causes, greetings or adjectives such as 'significant'. " +
    "Copy every number and date exactly as written, without rounding. A fire point is a satellite detection, not a confirmed fire. " +
    "Do not say how to vote. Return only the paragraph.\n\n" +
    source;
  const res = await fetch(`${OLLAMA}/api/generate`, {
    method: "POST",
    body: JSON.stringify({ model: MODEL, prompt, stream: false, options: { temperature: 0, seed: 1 } }),
  });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}. Is it running, with ${MODEL} installed?`);
  const note = (await res.json()).response.trim();
  const extra = invented(note, source);
  if (!note || extra.length) throw new Error(`Note rejected, it has numbers not in the evidence: ${extra.join(", ")}\n${note}`);

  const file = path.join(__dirname, "..", "evidence", id, "ai-note.md");
  fs.writeFileSync(
    file,
    `**AI-generated explanation (${MODEL}, run locally). Not proof and not a decision.**\n\n${note}\n\n` +
      `Facts given to the model:\n\n${facts(evidence).map((f) => `- ${f}`).join("\n")}\n`
  );
  console.log(fs.readFileSync(file, "utf8"));
}

explain(process.argv[2] || "village-b").catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
