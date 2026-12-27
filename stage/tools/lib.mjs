// Shared helpers for the stage data tools. No network here.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
export const TOOLS = here;
export const DATA = process.env.FAHSAI_DATA ? path.resolve(process.env.FAHSAI_DATA) : path.resolve(here, "../data"); // FAHSAI_DATA: test against a copy
// stage/tools -> stage -> wt-dashboard -> fahsai-build
export const ROOT = process.env.FAHSAI_ROOT || path.resolve(here, "../../..");
export const SRC = {
  upstream: path.join(ROOT, "upstream"),
  lab: path.join(ROOT, "wt-evidence/evidence-lab/out"),
  sensorLog: path.join(ROOT, "wt-station/station/data/telemetry-20261226.ndjson"),
  mock: path.join(ROOT, "reference/teammate-dashboard/index.html"),
};

export const sha256 = (buf) => "0x" + crypto.createHash("sha256").update(buf).digest("hex");
export const sha256File = (p) => sha256(fs.readFileSync(p));
export const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
export const exists = (p) => fs.existsSync(p);

export function writeFileAtomic(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, p);
}
export const writeJson = (p, obj) => writeFileAtomic(p, JSON.stringify(obj, null, 2) + "\n");

// "26 Dec 2026, 18:53:49" in Asia/Bangkok (ICT, UTC+7).
const ictFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
export function ict(dateOrSeconds) {
  const d = dateOrSeconds instanceof Date ? dateOrSeconds : new Date(Number(dateOrSeconds) * 1000);
  const p = Object.fromEntries(ictFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}:${p.second}`;
}
export const utc = (seconds) => new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");

// Every file under a folder, as paths relative to it, sorted.
export function walk(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

// Visit every key of a parsed JSON value.
export function eachKey(value, fn, trail = []) {
  if (Array.isArray(value)) value.forEach((v, i) => eachKey(v, fn, trail.concat(i)));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      fn(k, v, trail.concat(k));
      eachKey(v, fn, trail.concat(k));
    }
  }
}

// The four wallet roles, read from section 4 of the repo's docs/KLEROS_AND_DASHBOARD.md.
export function readRoles() {
  const md = fs.readFileSync(path.join(SRC.upstream, "docs/KLEROS_AND_DASHBOARD.md"), "utf8");
  const start = md.indexOf("## 4. Wallets");
  if (start < 0) throw new Error("docs/KLEROS_AND_DASHBOARD.md: section 4 (Wallets) not found");
  const next = md.indexOf("\n## ", start + 5);
  const sec = md.slice(start, next < 0 ? undefined : next);
  const label = { VERIFIER: "verifier", FUNDER: "funder", VILLAGE: "village", JUROR: "juror (team test wallet)" };
  const roles = {};
  for (const m of sec.matchAll(/^\|\s*([A-Z]+)\s*\|\s*`(0x[0-9a-fA-F]{40})`/gm)) {
    if (!label[m[1]]) throw new Error("unknown wallet role in the doc: " + m[1]);
    roles[m[2]] = label[m[1]];
  }
  if (Object.keys(roles).length !== 4) throw new Error("expected 4 wallet roles in the doc, found " + Object.keys(roles).length);
  return roles;
}

// Short commit of the read-only clone of the team repo (git rev-parse changes nothing). null if it cannot be read.
export function repoCommit() {
  try { return execFileSync("git", ["-C", SRC.upstream, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; }
  catch { return null; }
}
