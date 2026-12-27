// Writes the portal's data file: the saved runs plus the season's fire, image and air records. Also copies the images.
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadVillage, modelledPm25 } from "./data.js";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
export function exportPortal() {
  const out = {};
  const modelled = {};
  for (const r of modelledPm25()) (modelled[r.local_time.slice(0, 10)] ||= []).push(r.pm25_ug_m3);
  for (const [key, id] of [["A", "village-a"], ["B", "village-b"]]) {
    const file = at(`../runs/${id}.json`);
    if (!existsSync(file)) throw new Error(`No saved run for ${id} yet. Run it first`);
    const run = JSON.parse(readFileSync(file, "utf8")), v = loadVillage(id);
    const hours = {};
    for (const r of v.sensorHourly) (hours[r.local_time.slice(0, 10)] ||= []).push(r.pm25_corrected_ug_m3);
    out[key] = {
      run, coverage: v.evidence.coverage, burnScar: v.evidence.burnScar, firePoints: v.evidence.firePoints.onPlot,
      imageDates: v.history.map((h) => h.date),
      plants: v.history.map((h) => ({ date: h.date, plot: h.plot_nbr, around: h.around_nbr })),
      air: v.sensorDaily.map((d) => d.pm25_corrected_ug_m3 != null ? { source: "sensor", mean: d.pm25_corrected_ug_m3, hours: hours[d.date] } : { source: "modelled", mean: +(modelled[d.date].reduce((a, b) => a + b, 0) / 24).toFixed(1), hours: modelled[d.date] }),
    };
    for (const w of ["start", "before", "after"]) for (const view of ["colour", "infrared"]) copyFileSync(at(`../../ai-engine-data/${id}/images/${w}-${view}.png`), at(`../../mock-ui/${key}-${w}-${view}.png`));
  }
  writeFileSync(at("../../mock-ui/engine-data.js"), `// Written by ai-engine/run.js. Don't edit by hand.\nwindow.ENGINE = ${JSON.stringify(out)};\n`);
}
