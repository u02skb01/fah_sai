// Re-checks stage/data without any network access. Exit code 1 on any failure.
import fs from "node:fs";
import path from "node:path";
import { DATA, SRC, sha256File, readJson, walk, eachKey, exists } from "./lib.mjs";

const failures = [], passed = [];
const bad = (m) => failures.push(m);
const ok = (m) => passed.push(m);
const check = (cond, okMsg, badMsg) => (cond ? ok(okMsg) : bad(badMsg || "NOT TRUE: " + okMsg));
const P = (f) => path.join(DATA, f);
const json = (f) => { try { return readJson(P(f)); } catch (e) { bad(`${f}: cannot be read as JSON (${e.message})`); return null; } };

if (!exists(DATA)) { console.error("VERIFY FAILED: stage/data does not exist. Run `npm run build`."); process.exit(1); }
const files = walk(DATA);
const SKIP = new Set(["manifest.json", "DATA-READY.txt"]);

// ---------- 1. manifest ----------
const manifest = exists(P("manifest.json")) ? json("manifest.json") : (bad("manifest.json is missing"), null);
if (manifest) {
  check(manifest.schema === "fahsai.stage-manifest/1" && manifest.fixture === false, "manifest.json: schema and fixture false");
  const listed = new Set();
  let wrong = 0;
  for (const f of manifest.files || []) {
    listed.add(f.path);
    if (!exists(P(f.path))) { bad(`manifest lists ${f.path}, which is missing`); wrong++; continue; }
    const got = sha256File(P(f.path));
    if (got !== f.sha256) { bad(`${f.path}: SHA-256 ${got} differs from manifest ${f.sha256} (run \`npm run build\` after a snapshot)`); wrong++; }
    if (!f.origin) { bad(`${f.path}: no origin in the manifest`); wrong++; }
  }
  if (!wrong) ok(`manifest: all ${listed.size} files present with matching SHA-256 and an origin`);
  const extra = files.filter((f) => !SKIP.has(f) && !listed.has(f));
  check(extra.length === 0, "no file under data/ is missing from the manifest", "files under data/ not in the manifest: " + extra.join(", "));
}

// ---------- 2. required files (the data contract) ----------
const PICS = ["falsecolor_before.png", "falsecolor_after.png", "truecolor_before.png", "truecolor_after.png", "nbr_before.png", "nbr_after.png", "dnbr.png"];
const required = ["chain.json", "sensor-recorded.json", "reconciliation.json", "README.md", "region/region.json", "region/basemap.png",
  ...["village-a", "village-b"].flatMap((v) => ["evidence.json", "before.png", "after.png"].map((f) => `evidence/${v}/${f}`)),
  ...["example-burn", "plot-c"].flatMap((v) => ["analysis.json", "meta.json", ...PICS].map((f) => `evidence/${v}/${f}`))];
const missing = required.filter((f) => !exists(P(f)));
check(missing.length === 0, `all ${required.length} files named in the data contract are present`, "missing files: " + missing.join(", "));

// ---------- 3. every picture against its evidence file ----------
for (const v of ["village-a", "village-b"]) {
  const ev = exists(P(`evidence/${v}/evidence.json`)) ? json(`evidence/${v}/evidence.json`) : null;
  if (!ev) continue;
  let n = 0;
  for (const img of ev.images || []) {
    const f = `evidence/${v}/${img.file}`;
    if (!exists(P(f))) { bad(`${f} is missing`); continue; }
    const got = sha256File(P(f));
    if (got === img.sha256) n++; else bad(`${f}: SHA-256 ${got} differs from evidence.json ${img.sha256}`);
  }
  check(n === (ev.images || []).length && n === 2, `evidence/${v}: before.png and after.png match the hashes in evidence.json`);
  if (exists(path.join(SRC.upstream, "evidence", v, "evidence.json")))
    check(sha256File(P(`evidence/${v}/evidence.json`)) === sha256File(path.join(SRC.upstream, "evidence", v, "evidence.json")), `evidence/${v}/evidence.json is byte-identical to the repo's file`);
}
for (const v of ["example-burn", "plot-c"]) {
  if (!exists(P(`evidence/${v}/analysis.json`)) || !exists(P(`evidence/${v}/meta.json`))) continue;
  const a = json(`evidence/${v}/analysis.json`), meta = json(`evidence/${v}/meta.json`);
  if (!a || !meta) continue;
  let n = 0;
  for (const pic of PICS) {
    const m = meta.pictures?.[pic];
    const src = m && (a.images || []).find((i) => i.file === m.from);
    if (!src) { bad(`evidence/${v}/${pic}: no matching picture in analysis.json`); continue; }
    if (!exists(P(`evidence/${v}/${pic}`))) continue;
    const got = sha256File(P(`evidence/${v}/${pic}`));
    if (got === src.sha256) n++; else bad(`evidence/${v}/${pic}: SHA-256 ${got} differs from analysis.json ${src.sha256}`);
    const isBefore = pic.includes("before") || pic === "dnbr.png";
    if (src.date !== (isBefore ? a.pair.before : a.pair.after) || (pic === "dnbr.png" && src.date_b !== a.pair.after)) bad(`evidence/${v}/${pic}: its date is not the rule's image pair`);
  }
  check(n === PICS.length, `evidence/${v}: all 7 pictures match the hashes in analysis.json and are the rule's image pair`);
  check(meta.fixture === false && meta.not_a_village === true && meta.no_agreement === true && a.onchain_evidence === null && a.plot?.location?.public === true,
    `evidence/${v}: public plot, not a village, no agreement`);
  check(meta.before === a.pair.before && meta.after === a.pair.after && meta.scar_share === a.pair.dnbr.share_rule && meta.rule_result === a.rule.result,
    `evidence/${v}/meta.json: dates, scar share and rule result equal analysis.json`);
  check(meta.land_cover_note === null || (a.limits || []).includes(meta.land_cover_note) || (a.quality?.warnings || []).some((w) => w.text === meta.land_cover_note),
    `evidence/${v}/meta.json: the land-cover note is ${meta.land_cover_note === null ? "null" : "a sentence copied from analysis.json"}`);
}
if (exists(P("region/region.json")) && exists(P("region/basemap.png"))) {
  const r = json("region/region.json");
  if (r) check(r.fixture === false && r.basemap?.sha256 === sha256File(P("region/basemap.png")), "region/basemap.png matches the hash in region.json");
}

// ---------- 4. nothing private, secret or simulated ----------
const TEXT = /\.(json|md|txt)$/;
const COORD_KEY = /^(lat|lon|lng|long|latitude|longitude|coords?|coordinates|geometry|easting|northing|centre|center|utm.*|.*bbox.*|box_utm|.*lonlat.*|.*latlon.*)$/i;
const PUBLIC_GEO = new Set(["evidence/example-burn/analysis.json", "evidence/plot-c/analysis.json", "region/region.json"]); // public plots and the region map only
const SECRET_KEY = /pass(word|wd|phrase)|secret|private.?key|mnemonic|seed.?phrase|api.?key|\bpsk\b|^ssid$/i;
const SECRET_TEXT = /pass(word|wd|phrase)\s*["']?\s*[:=]|BEGIN [A-Z ]*PRIVATE KEY|private[_ ]?key\s*["']?\s*[:=]|mnemonic\s*["']?\s*[:=]|\bWPA\b|\bpsk\s*[:=]/i;
// A coordinate in or near Chiang Mai province written with 3 or more decimals.
const NEAR_LAT = /(?<![\d.])(1[5-9]|2[0-1])\.\d{3,}(?!\d)/, NEAR_LON = /(?<![\d.])(9[6-9]|10[0-2])\.\d{3,}(?!\d)/;
let saltKeys = 0, fixtureTrue = 0, secretHits = 0, coordHits = 0, jsonCount = 0;
let repoSalt;
try { repoSalt = readJson(path.join(SRC.upstream, "deployments/arbitrumSepolia.json"))?.["village-b"]?.salt; } catch { /* repo not on this machine */ }
for (const f of files) {
  if (!TEXT.test(f)) continue;
  const text = fs.readFileSync(P(f), "utf8");
  if (/["']salt["']\s*:/i.test(text)) { bad(`${f}: contains a "salt" key`); saltKeys++; }
  if (repoSalt !== undefined && String(repoSalt).length > 6 && text.includes(String(repoSalt))) { bad(`${f}: contains the repo's salt value`); saltKeys++; }
  if (/"fixture"\s*:\s*true/.test(text)) { bad(`${f}: contains "fixture": true`); fixtureTrue++; }
  if (SECRET_TEXT.test(text)) { bad(`${f}: text looks like a password or key`); secretHits++; }
  const geoAllowed = PUBLIC_GEO.has(f);
  if (!geoAllowed && (NEAR_LAT.test(text) && NEAR_LON.test(text))) { bad(`${f}: holds numbers that look like a latitude and a longitude`); coordHits++; }
  if (f.endsWith(".json")) {
    const j = json(f); if (j === null) continue;
    jsonCount++;
    eachKey(j, (k, v, trail) => {
      if (/salt/i.test(k)) { bad(`${f}: key ${trail.join(".")} is a salt`); saltKeys++; }
      if (k === "fixture" && v !== false) { bad(`${f}: ${trail.join(".")} is ${JSON.stringify(v)}, not false`); fixtureTrue++; }
      if (SECRET_KEY.test(k)) { bad(`${f}: key ${trail.join(".")} looks like a password or key`); secretHits++; }
      if (!geoAllowed && COORD_KEY.test(k)) { bad(`${f}: key ${trail.join(".")} looks like a coordinate`); coordHits++; }
    });
    const ownFile = !/^evidence\/village-[ab]\/evidence\.json$/.test(f); // the repo's two files carry no fixture key
    if (ownFile && j.fixture !== false) { bad(`${f}: top-level "fixture" is not false`); fixtureTrue++; }
  }
}
check(saltKeys === 0, `no salt key or salt value in any of the ${jsonCount} JSON files or the text files`);
check(fixtureTrue === 0, 'no "fixture": true anywhere; every JSON file we wrote says "fixture": false');
check(secretHits === 0, "no password, passphrase, key or Wi-Fi credential in any file");
check(coordHits === 0, "no coordinate outside the two public example plots and the region map; none for Village A or B");
for (const f of [...PUBLIC_GEO].filter((x) => exists(P(x)))) {
  const text = fs.readFileSync(P(f), "utf8");
  const j = json(f);
  const id = j?.plot?.id ?? null;
  const fine = !/village[-_ ]?[ab]\b/i.test(text) && (f.startsWith("region/") || (j?.plot?.location?.public === true && !/^village/i.test(String(id))));
  check(fine, `${f}: carries coordinates of a public ${f.startsWith("region/") ? "region" : "plot"} only and never names Village A or B`);
}
for (const v of ["village-a", "village-b"]) if (exists(P(`evidence/${v}/evidence.json`))) {
  const j = json(`evidence/${v}/evidence.json`);
  let n = 0; if (j) eachKey(j, (k) => { if (COORD_KEY.test(k)) n++; });
  check(n === 0, `evidence/${v}/evidence.json holds no coordinate (only a plot hash and an area name)`);
}

// ---------- 5. content checks ----------
const chain = exists(P("chain.json")) ? json("chain.json") : null;
if (chain) {
  const c = chain.checks || {}, A = chain.agreements?.["village-a"], B = chain.agreements?.["village-b"], D = B?.dispute;
  check(chain.schema === "fahsai.stage-chain/1" && chain.chain_id === 421614, "chain.json: schema and chain id 421614");
  check(c.all_transactions_succeeded === true && c.transaction_count === (chain.transactions || []).length && (chain.transactions || []).every((t) => t.ok === true), `chain.json: all ${c.transaction_count} recorded transactions succeeded`);
  check(c.evidence_hash_matches?.["village-a"] === true && c.evidence_hash_matches?.["village-b"] === true, "chain.json: both on-chain evidence hashes equal the repo files' SHA-256");
  for (const [v, o] of [["village-a", A], ["village-b", B]]) {
    if (!o) { bad(`chain.json: agreement ${v} is missing`); continue; }
    const local = exists(P(`evidence/${v}/evidence.json`)) ? sha256File(P(`evidence/${v}/evidence.json`)) : null;
    check(local !== null && o.evidence_hash_onchain === local && o.evidence_file_sha256 === local, `chain.json ${v}: the on-chain evidence hash equals the SHA-256 of data/evidence/${v}/evidence.json`);
    const want = v === "village-b" ? ["fund", "sign", "report", "challenge", "settle"] : ["fund", "sign", "report", "settle"];
    check(JSON.stringify((o.steps || []).map((s) => s.key)) === JSON.stringify(want), `chain.json ${v}: steps are ${want.join(", ")}`);
    check((o.steps || []).every((s) => /^0x[0-9a-f]{64}$/.test(s.tx) && s.link === `${chain.explorer}/tx/${s.tx}` && s.block > 0 && s.time_utc && s.time_ict && s.label), `chain.json ${v}: every step has a transaction, link, block and both times`);
    check((o.steps || []).every((s, i, all) => i === 0 || Date.parse(all[i - 1].time_utc) <= Date.parse(s.time_utc)), `chain.json ${v}: steps are in time order`);
    check(typeof o.amount_usdc === "number" && o.upfront_usdc + o.remainder_usdc === o.amount_usdc, `chain.json ${v}: ${o.amount_usdc} = ${o.upfront_usdc} up front + ${o.remainder_usdc} to the ${o.remainder_went_to}`);
  }
  if (D) {
    check(D.jurors?.length > 0 && D.all_seats_one_wallet === (new Set(D.jurors.map((j) => j.address.toLowerCase())).size === 1), "chain.json: all_seats_one_wallet agrees with the juror list");
    check(D.votes_total === D.jurors.filter((j) => j.voted).length && D.votes_for_burned === D.jurors.filter((j) => j.choice_label === "Burned").length, `chain.json: vote counts agree with the juror list (${D.votes_for_burned} of ${D.votes_total} for Burned)`);
    check(D.executed && D.opened && Math.abs((Date.parse(D.executed.time_utc) - Date.parse(D.opened.time_utc)) / 60000 - D.minutes_from_challenge_to_ruling) < 0.051, `chain.json: ${D.minutes_from_challenge_to_ruling} minutes from challenge to ruling agrees with the two times`);
    check((D.evidence_submissions || []).length === 3 && D.evidence_submissions.every((e) => e.after_ruling === (Date.parse(e.time_utc) > Date.parse(D.executed.time_utc))), "chain.json: three evidence submissions, each after_ruling flag agrees with its time");
  } else bad("chain.json: Village B has no dispute block");
  check(Array.isArray(chain.not_in_repo), "chain.json: not_in_repo is a list");
}
const sensor = exists(P("sensor-recorded.json")) ? json("sensor-recorded.json") : null;
if (sensor) {
  const r = sensor.rows || [];
  check(sensor.schema === "fahsai.stage-sensor-recording/1" && sensor.kind === "genuine_recording" && JSON.stringify(sensor.columns) === '["t_ms","pm25","pm10","temp_c","rh_pct","ok"]', "sensor-recorded.json: schema, kind and columns");
  check(r.length === sensor.count && r.length > 0 && r.every((x) => Array.isArray(x) && x.length === 6 && x.every((n) => typeof n === "number")), `sensor-recorded.json: ${sensor.count} rows of six numbers`);
  check(r.every((x, i) => i === 0 || x[0] >= r[i - 1][0]) && new Date(r[0]?.[0]).toISOString() === sensor.recorded_from && new Date(r[r.length - 1]?.[0]).toISOString() === sensor.recorded_to, "sensor-recorded.json: rows in time order; recorded_from and recorded_to are the first and last rows");
  const gaps = r.slice(1).filter((x, i) => x[0] - r[i][0] > 6000).length;
  check(gaps === (sensor.gaps || []).length, `sensor-recorded.json: the gap list (${(sensor.gaps || []).length}) agrees with the rows`);
  check(sensor.rejected === r.filter((x) => x[5] !== 1).length, "sensor-recorded.json: rejected equals the rows with ok = 0");
  check(!/tvoc|eco2|ech2o/i.test(JSON.stringify({ ...sensor, notes: undefined, rows: undefined })) && !/tvoc|eco2|ech2o/i.test(JSON.stringify(sensor.columns)), "sensor-recorded.json: no derived gas channel among the columns");
  if (exists(SRC.sensorLog)) {
    check(sha256File(SRC.sensorLog) === sensor.source_log_sha256, "sensor-recorded.json: source_log_sha256 equals the genuine log on this machine");
    const lines = fs.readFileSync(SRC.sensorLog, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((x) => x.fixture === false);
    const same = lines.length === r.length && lines.every((x, i) => Date.parse(x.host_ts) === r[i][0] && x.measured.pm25_ugm3 === r[i][1] && x.measured.pm10_ugm3 === r[i][2] && x.measured.temp_c === r[i][3] && x.measured.rh_pct === r[i][4] && (x.quality.ok ? 1 : 0) === r[i][5]);
    check(same, "sensor-recorded.json: every row equals the matching record of the log, none added, dropped or changed");
  } else ok("sensor-recorded.json: the source log is not on this machine; row-by-row comparison skipped");
}
const rec = exists(P("reconciliation.json")) ? json("reconciliation.json") : null;
if (rec && chain) {
  const B = chain.agreements?.["village-b"], evB = exists(P("evidence/village-b/evidence.json")) ? json("evidence/village-b/evidence.json") : null;
  check(rec.onchain?.matches_repo_file === true && rec.onchain.evidence_hash === B?.evidence_hash_onchain && rec.onchain.agreement === B?.id && rec.onchain.kleros_case === B?.dispute?.kleros_case, "reconciliation.json: the on-chain side equals chain.json and matches the repo file");
  check(evB && rec.onchain.scar_pct === evB.burnScar.sharePct && rec.onchain.image_pair[0] === evB.burnScar.before && rec.onchain.image_pair[1] === evB.burnScar.after && rec.onchain.fire_date === evB.firePoints?.[0]?.date, "reconciliation.json: fire date, image pair and scar share equal the Village B evidence file");
  check(rec.teammate_mock?.evidence_hash_in_mock && rec.teammate_mock.evidence_hash_in_mock !== rec.onchain.evidence_hash && typeof rec.teammate_mock.mock_says === "string", "reconciliation.json: the mock's evidence hash differs from the on-chain hash, and the mock's own sentence is recorded");
  check(typeof rec.conclusion === "string" && !/CHECK FAILED|not been read yet/.test(rec.conclusion), "reconciliation.json: the conclusion is final");
} else if (rec && !chain) bad("reconciliation.json cannot be checked: chain.json is missing (run `npm run snapshot`)");

// ---------- result ----------
for (const m of passed) console.log("ok    " + m);
for (const m of failures) console.error("FAIL  " + m);
console.log(`\n${passed.length} checks passed, ${failures.length} failed. Folder: ${DATA}`);
process.exit(failures.length ? 1 : 0);
