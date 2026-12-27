// Loads one village's evidence and checks that no image has been changed since the evidence file was written.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const ROOT = fileURLToPath(new URL("../../ai-engine-data/", import.meta.url));
export const sha256 = (x) => "0x" + createHash("sha256").update(x).digest("hex");

const csv = (file) => {
  const [head, ...rows] = readFileSync(file, "utf8").trim().split("\n").map((l) => l.split(","));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, h === "date" || h === "local_time" ? r[i] : r[i] === "" ? null : Number(r[i])])));
};

export function loadVillage(id) {
  if (!/^village-[ab]$/.test(id)) throw new Error(`Unknown village: ${id}`);
  const dir = `${ROOT}${id}/`;
  const raw = readFileSync(dir + "evidence.json");
  const evidence = JSON.parse(raw);
  const images = {};
  for (const i of evidence.images) {
    const bytes = readFileSync(dir + i.file);
    if (sha256(bytes) !== i.sha256) throw new Error(`${id}/${i.file} does not match its recorded hash`);
    (images[i.role] ||= { date: i.date })[i.view.startsWith("infrared") ? "infrared" : "colour"] = PNG.sync.read(bytes);
  }
  return { id, evidence, evidenceHash: sha256(raw), images, history: csv(dir + "plot-history.csv"), sensorDaily: csv(dir + "sensor-daily.csv"), sensorHourly: csv(dir + "sensor-hourly.csv") };
}
export const modelledPm25 = () => csv(ROOT + "pm25-chiang-mai-hourly.csv");
