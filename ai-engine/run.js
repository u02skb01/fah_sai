// Runs the AI engine on both villages, saves each run, and updates the portal.
// Usage: node run.js            both villages
//        node run.js village-b  one village
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./src/config.js";
import { assess } from "./src/engine.js";
import { exportPortal } from "./src/portal.js";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const ids = process.argv[2] ? [process.argv[2]] : ["village-a", "village-b"];
console.log(config.provider === "claude" ? `Model: ${config.model}` : "Model: stand-in, not AI. Set AI_PROVIDER=claude in .env for real AI");
mkdirSync(at("runs"), { recursive: true });
let failed = false;
for (const id of ids) {
  console.log(`\n${id}`);
  const r = await assess(id, { onStep: (s) => console.log(`  ${s.n}. ${s.actor.padEnd(8)} ${s.status === "FAILED" ? "FAILED " : ""}${s.result}${s.ms > 99 ? ` (${(s.ms / 1000).toFixed(1)} s)` : ""}`) });
  // A failed run never replaces the last good one
  writeFileSync(at(`runs/${id}${r.aiStatus === "DONE" ? "" : ".failed"}.json`), JSON.stringify(r, null, 2) + "\n");
  if (r.aiStatus !== "DONE") { failed = true; console.log("  Saved as a failed run. The portal keeps the last good run"); }
}
exportPortal();
console.log("\nPortal updated: mock-ui/engine-data.js");
if (failed) process.exitCode = 1;
