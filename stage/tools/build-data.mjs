// Builds everything under stage/data except chain.json, from files on this machine. No network.
// Order: sensor recording, evidence copies, region, reconciliation, README, manifest, DATA-READY.
// chain.json is written by chain-snapshot.mjs; if it is missing, the on-chain fields of
// reconciliation.json are null and DATA-READY.txt says so.
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, SRC, sha256, sha256File, readJson, writeJson, writeFileAtomic, walk, exists, ict, repoCommit } from "./lib.mjs";

const COMMIT = repoCommit() ?? "unknown commit";

const origins = new Map(); // data-relative path -> where it came from
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const fail = (msg) => { console.error("BUILD FAILED: " + msg); process.exit(1); };
const note = (m) => console.log(m);

function copyExact(from, toRel, origin) {
  const to = path.join(DATA, toRel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  if (sha256File(from) !== sha256File(to)) fail(`copy of ${from} is not byte-identical`);
  origins.set(toRel, origin || `${rel(from)} (byte-identical copy)`);
}
function putJson(toRel, obj, origin) {
  writeJson(path.join(DATA, toRel), obj);
  origins.set(toRel, origin);
}

// ---------- 1. sensor recording ----------
function buildSensor() {
  const buf = fs.readFileSync(SRC.sensorLog);
  const lines = buf.toString("utf8").split("\n").filter((l) => l.trim() !== "");
  const rows = [];
  const flagCounts = {};
  let fixtureSkipped = 0, notOk = 0, prev = null;
  const gaps = [], sites = new Set(), kinds = new Set(), boards = new Set(), sensors = new Set();
  const flagRuns = [], openRun = {}; // contiguous runs of each quality flag, as written in the log
  for (const [i, line] of lines.entries()) {
    let r;
    try { r = JSON.parse(line); } catch { fail(`sensor log line ${i + 1} is not JSON`); }
    if (r.schema !== "fahsai.telemetry/1") fail(`sensor log line ${i + 1}: unexpected schema ${r.schema}`);
    if (r.fixture !== false) { fixtureSkipped++; continue; }
    const t = Date.parse(r.host_ts);
    if (!Number.isFinite(t)) fail(`sensor log line ${i + 1}: bad host_ts`);
    const m = r.measured;
    for (const k of ["pm25_ugm3", "pm10_ugm3", "temp_c", "rh_pct"]) if (typeof m[k] !== "number") fail(`sensor log line ${i + 1}: ${k} is not a number`);
    const ok = r.quality.ok === true ? 1 : 0;
    if (!ok) notOk++;
    for (const f of r.quality.flags) {
      flagCounts[f] = (flagCounts[f] || 0) + 1;
      if (openRun[f]) { openRun[f].to = r.host_ts; openRun[f].to_ms = t; openRun[f].count++; }
      else { openRun[f] = { flag: f, from: r.host_ts, to: r.host_ts, from_ms: t, to_ms: t, count: 1 }; flagRuns.push(openRun[f]); }
    }
    for (const f of Object.keys(openRun)) if (!r.quality.flags.includes(f)) delete openRun[f];
    if (prev !== null) {
      if (t < prev) fail(`sensor log line ${i + 1}: time goes backwards`);
      if (t - prev > 6000) gaps.push({ from: new Date(prev).toISOString(), to: new Date(t).toISOString(), seconds: (t - prev) / 1000 });
    }
    prev = t;
    sites.add(JSON.stringify({ label: r.site.label, indoor: r.site.indoor }));
    kinds.add(r.source.kind); boards.add(r.source.board); sensors.add(r.source.sensor);
    rows.push([t, m.pm25_ugm3, m.pm10_ugm3, m.temp_c, m.rh_pct, ok]);
  }
  if (!rows.length) fail("sensor log holds no real record");
  if (sites.size !== 1) fail("sensor log holds more than one site: " + [...sites].join(" / "));
  if ([...kinds].join() !== "live_device") fail("sensor log holds records that are not from the live device: " + [...kinds].join());
  if ([...boards].join() !== "uno_r4" || [...sensors].join() !== "M702-UART") fail("sensor log: unexpected board or sensor " + [...boards] + " " + [...sensors]);
  const deltas = rows.slice(1).map((r, i) => r[0] - rows[i][0]).sort((a, b) => a - b);
  const medianMs = deltas.length ? deltas[Math.floor(deltas.length / 2)] : null;
  const out = {
    schema: "fahsai.stage-sensor-recording/1", fixture: false, kind: "genuine_recording",
    site: JSON.parse([...sites][0]),
    device: "YYS M702 sensor on an Arduino UNO R4 WiFi, over USB",
    recorded_from: new Date(rows[0][0]).toISOString(), recorded_to: new Date(rows[rows.length - 1][0]).toISOString(),
    count: rows.length, interval_s: medianMs === null ? null : Math.round(medianMs / 1000), rejected: notOk,
    source_log_sha256: sha256(buf),
    columns: ["t_ms", "pm25", "pm10", "temp_c", "rh_pct", "ok"],
    rows, gaps,
    // Extra keys, not in the contract; a reader may ignore them.
    notes: {
      rejected_means: "records whose quality.ok is false in the log (kept in rows with ok = 0)",
      interval_median_ms: medianMs,
      gap_rule: "a gap is listed when two consecutive records are more than 6 s apart",
      quality_flag_counts: flagCounts,
      quality_flag_ranges: flagRuns, // rows carry only ok; a flagged record can still be ok (for example during warm-up)
      fixture_records_left_out: fixtureSkipped,
      left_out_on_purpose: ["indicative.tvoc_ugm3", "estimated.eco2_ppm", "estimated.ech2o_ugm3"],
      source_log: rel(SRC.sensorLog),
    },
  };
  // One row per line keeps the file small and easy to diff; the content is plain JSON.
  const text = JSON.stringify({ ...out, rows: "@@ROWS@@" }, null, 2).replace('"@@ROWS@@"', "[\n" + rows.map((r) => "    " + JSON.stringify(r)).join(",\n") + "\n  ]") + "\n";
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(out)) fail("sensor-recorded.json: compact writing changed the content");
  writeFileAtomic(path.join(DATA, "sensor-recorded.json"), text);
  origins.set("sensor-recorded.json", `${rel(SRC.sensorLog)} (every record with fixture false, in order; gas channels left out)`);
  note(`sensor-recorded.json: ${rows.length} rows, ${out.recorded_from} to ${out.recorded_to}, ${gaps.length} gaps over 6 s, ${notOk} not ok`);
  return out;
}

// ---------- 2. village evidence (hashes are on chain) ----------
function buildVillage(v) {
  const dir = path.join(SRC.upstream, "evidence", v);
  const ev = readJson(path.join(dir, "evidence.json"));
  for (const img of ev.images) {
    const got = sha256File(path.join(dir, img.file));
    if (got !== img.sha256) fail(`${v}/${img.file}: SHA-256 ${got} does not match evidence.json ${img.sha256}`);
  }
  // Exactly the files the data contract names: evidence.json and the pictures it lists. Anything else in the
  // repo folder (Village B has an ai-note.md that is NOT the text sent to the Kleros case) is left out.
  for (const f of ["evidence.json", ...ev.images.map((i) => i.file)]) copyExact(path.join(dir, f), `evidence/${v}/${f}`, `team repo at ${COMMIT}, evidence/${v}/${f} (byte-identical copy)`);
  note(`evidence/${v}: ${ev.images.length} pictures match evidence.json`);
  return ev;
}

// ---------- 3. evidence lab plots (public locations, no agreement) ----------
const BAND_WORDS = { swir22: "short-wave infrared", swir16: "short-wave infrared", nir08: "near infrared", nir: "near infrared", red: "red", green: "green", blue: "blue" };
function buildLabPlot(srcName, outName, label) {
  const dir = path.join(SRC.lab, srcName);
  const a = readJson(path.join(dir, "analysis.json"));
  if (a.fixture !== false) fail(`${srcName}/analysis.json is not marked fixture false`);
  if (a.plot?.location?.public !== true) fail(`${srcName}: the plot location is not marked public`);
  if (a.onchain_evidence !== null) fail(`${srcName}: analysis says it has on-chain evidence; it cannot be shown as a plot with no agreement`);
  copyExact(path.join(dir, "analysis.json"), `evidence/${outName}/analysis.json`, `evidence lab, out/${srcName}/analysis.json (byte-identical copy)`);
  const { before, after } = a.pair;
  const want = { truecolor_before: null, truecolor_after: null, falsecolor_before: null, falsecolor_after: null, nbr_before: null, nbr_after: null, dnbr: null };
  for (const img of a.images) {
    let key = null;
    if (img.kind === "dnbr" && img.date === before && img.date_b === after) key = "dnbr";
    else if (img.date === before && img.date_b === null) key = `${img.kind}_before`;
    else if (img.date === after && img.date_b === null) key = `${img.kind}_after`;
    if (key === null || !(key in want)) continue;
    const from = path.join(dir, img.file);
    const got = sha256File(from);
    if (got !== img.sha256) fail(`${srcName}/${img.file}: SHA-256 ${got} does not match analysis.json ${img.sha256}`);
    want[key] = img;
    copyExact(from, `evidence/${outName}/${key}.png`, `evidence lab, out/${srcName}/${img.file} (byte-identical copy, renamed)`);
  }
  const missing = Object.entries(want).filter(([, v]) => v === null).map(([k]) => k);
  if (missing.length) fail(`${srcName}: pictures of the rule's image pair are missing: ${missing.join(", ")}`);
  const scar = a.pair?.dnbr?.share_rule;
  const landNote = (a.limits || []).find((s) => /worldcover|land cover|tree cover|cropland/i.test(s))
    ?? (a.quality?.warnings || []).map((w) => w.text).find((s) => /worldcover|land cover|tree cover|cropland/i.test(s)) ?? null;
  const fc = want.falsecolor_before.bands.split(",").map((b) => b.trim());
  const meta = {
    fixture: false, label, not_a_village: true, no_agreement: a.onchain_evidence === null,
    before, after,
    scar_share: typeof scar === "number" ? scar : null,
    rule_result: a.rule.result,
    land_cover_note: landNote,
    picked_as_clear_example: (a.quality?.warnings || []).some((w) => w.code === "picked_as_clear_example"),
    picture_m: want.falsecolor_before.extent_m, plot_m: a.plot.size_m,
    false_colour_bands: fc.every((b) => BAND_WORDS[b]) ? fc.map((b) => BAND_WORDS[b]).join(", ") : null,
    // Extra keys, not in the contract; all read from analysis.json.
    false_colour_bands_as_named: want.falsecolor_before.bands,
    unclear_reason: a.rule.unclear_reason ?? null,
    rule_pixels: a.pair?.dnbr?.rule_pixels ?? null, compared_pixels: a.pair?.dnbr?.compared_pixels ?? null,
    scar_threshold: a.rule.constants.scarShare,
    plot_name_in_analysis: a.plot.name,
    pictures: Object.fromEntries(Object.entries(want).map(([k, v]) => [`${k}.png`, { from: v.file, date: v.date, date_b: v.date_b, sha256: v.sha256 }])),
    source: `evidence lab, out/${srcName}/analysis.json`,
  };
  putJson(`evidence/${outName}/meta.json`, meta, `made by build-data.mjs from evidence lab out/${srcName}/analysis.json`);
  note(`evidence/${outName}: ${before} to ${after}, scar share ${meta.scar_share}, rule ${meta.rule_result}, land cover note ${landNote ? "present" : "null"}`);
  return meta;
}

// ---------- 4. region ----------
function buildRegion() {
  const r = readJson(path.join(SRC.lab, "region/region.json"));
  if (r.fixture !== false) fail("region.json is not marked fixture false");
  copyExact(path.join(SRC.lab, "region/region.json"), "region/region.json", "evidence lab, out/region/region.json (byte-identical copy)");
  copyExact(path.join(SRC.lab, "region/basemap.png"), "region/basemap.png", "evidence lab, out/region/basemap.png (byte-identical copy)");
  note("region: region.json and basemap.png copied");
}

// ---------- 5. reconciliation: case 25 evidence against the teammate's mock ----------
function parseMock() {
  const html = fs.readFileSync(SRC.mock, "utf8");
  const at = html.indexOf("window.ENGINE");
  if (at < 0) fail("teammate mock: window.ENGINE not found");
  // The assignment is one JSON object literal; read exactly that object.
  const open = html.indexOf("{", at);
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = open; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === "{") depth++; else if (c === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) fail("teammate mock: window.ENGINE object does not close");
  const engine = JSON.parse(html.slice(open, end));
  const B = engine.B;
  if (!B || B.run?.village !== "village-b") fail("teammate mock: ENGINE.B is not village-b");
  const code = html.slice(0, at) + html.slice(end);
  const find = (re) => { const m = code.match(re); return m ? m[0].trim() : null; };
  return {
    html_sha256: sha256(Buffer.from(html, "utf8")),
    fire_date: B.run.rules.fireDate ?? null,
    fire_points: (B.firePoints || []).map((f) => f.date),
    image_pair: [B.burnScar?.before ?? null, B.burnScar?.after ?? null],
    run_image_pair: [B.run.imagePair?.before ?? null, B.run.imagePair?.after ?? null],
    scar_pct: B.burnScar?.plotPct ?? null,
    evidence_hash: B.run.evidenceHash ?? null,
    run_mode: B.run.runMode ?? null,
    says_different_field: find(/Real case 25 used a different field/),
    says_different_field_full: find(/[^<>`]*Real case 25 used a different field[^<>`]*/),
    says_payments: find(/simulated payments/),
    says_nothing_sent: find(/Simulated\. Nothing is sent to a blockchain\./),
    says_other_field: find(/The same payment steps ran on Arbitrum Sepolia on 26 December 2026, with evidence from another field\./),
  };
}
function buildReconciliation(evB) {
  const mock = parseMock();
  const chainPath = path.join(DATA, "chain.json");
  const chain = exists(chainPath) ? readJson(chainPath) : null;
  const b = chain?.agreements?.["village-b"] ?? null;
  const fileHash = sha256File(path.join(SRC.upstream, "evidence/village-b/evidence.json"));
  const onchainHash = b?.evidence_hash_onchain ?? null;
  const matches = onchainHash === null ? null : onchainHash.toLowerCase() === fileHash.toLowerCase();
  const fire = evB.firePoints?.length === 1 ? evB.firePoints[0].date : null;
  const onchain = {
    agreement: b?.id ?? null, kleros_case: b?.dispute?.kleros_case ?? null,
    evidence_hash: onchainHash, matches_repo_file: matches,
    fire_date: fire, image_pair: [evB.burnScar.before, evB.burnScar.after], scar_pct: evB.burnScar.sharePct,
    repo_file: "evidence/village-b/evidence.json", repo_file_sha256: fileHash,
    fire_points_in_file: (evB.firePoints || []).map((f) => f.date),
    chain_read_at: chain?.fetched_at ?? null,
  };
  const teammate_mock = {
    source: "reference/teammate-dashboard/index.html",
    fire_date: mock.fire_date, image_pair: mock.image_pair, scar_pct: mock.scar_pct,
    evidence_hash_in_mock: mock.evidence_hash,
    mock_says: mock.says_different_field,
    payments: mock.says_payments || mock.says_nothing_sent ? "simulated" : null,
    // Extra keys: the mock's own words, copied from its page code.
    mock_says_in_full: mock.says_different_field_full,
    mock_statements: [mock.says_payments, mock.says_nothing_sent, mock.says_other_field].filter(Boolean),
    run_mode: mock.run_mode,
    evidence_hash_equals_onchain: onchainHash === null || mock.evidence_hash === null ? null : mock.evidence_hash.toLowerCase() === onchainHash.toLowerCase(),
    source_sha256: mock.html_sha256,
  };
  let conclusion;
  if (matches === true && teammate_mock.evidence_hash_equals_onchain === false) {
    conclusion = `The evidence hash stored on chain for agreement ${onchain.agreement} (Kleros case ${onchain.kleros_case}) equals the SHA-256 of the repo's Village B evidence file, so the case-${onchain.kleros_case} evidence is the fire point of ${onchain.fire_date}, the images of ${onchain.image_pair[0]} and ${onchain.image_pair[1]}, and a scar on ${onchain.scar_pct}% of the plot. `
      + `The teammate's mock shows a different field for its Village B (fire ${teammate_mock.fire_date}, images ${teammate_mock.image_pair[0]} and ${teammate_mock.image_pair[1]}, ${teammate_mock.scar_pct}%) with simulated payments and a different evidence hash, and says so itself, so its figures must never be shown next to case ${onchain.kleros_case}.`;
  } else if (matches === null) {
    conclusion = `The on-chain evidence hash has not been read yet (chain.json is missing), so this file cannot yet say which evidence matches case 25. `
      + `The repo's Village B evidence file gives fire ${onchain.fire_date}, images ${onchain.image_pair[0]} and ${onchain.image_pair[1]}, ${onchain.scar_pct}%; the teammate's mock gives fire ${teammate_mock.fire_date}, images ${teammate_mock.image_pair[0]} and ${teammate_mock.image_pair[1]}, ${teammate_mock.scar_pct}%.`;
  } else {
    conclusion = `CHECK FAILED: the on-chain evidence hash of agreement ${onchain.agreement} ${matches ? "matches" : "does NOT match"} the repo's Village B evidence file, and the mock's hash ${teammate_mock.evidence_hash_equals_onchain ? "EQUALS" : "differs from"} the on-chain hash. `
      + `Do not present either set of figures as the case-25 evidence until this is resolved.`;
  }
  putJson("reconciliation.json", { fixture: false, onchain, teammate_mock, conclusion },
    "made by build-data.mjs from chain.json, the team repo's evidence/village-b/evidence.json and reference/teammate-dashboard/index.html");
  note(`reconciliation.json: on-chain hash ${onchainHash ? (matches ? "matches" : "DOES NOT MATCH") + " the repo file" : "not read yet"}; mock ${mock.fire_date} / ${mock.image_pair.join(" to ")} / ${mock.scar_pct}%`);
  return { matches, chain };
}

// ---------- run ----------
fs.mkdirSync(DATA, { recursive: true });
const sensor = buildSensor();
const evA = buildVillage("village-a");
const evB = buildVillage("village-b");
buildLabPlot("public-burned", "example-burn", "Example plot, public location");
buildLabPlot("plot-c", "plot-c", "Plot C, public location");
buildRegion();
const { matches, chain } = buildReconciliation(evB);

const chainFinal = chain !== null;
if (chainFinal) origins.set("chain.json", "Arbitrum Sepolia RPC, read-only (chain-snapshot.mjs)");
const now = new Date();

const readme = [
  "# stage/data",
  "Real data only, for the offline stage page. Made by `stage/tools` (`npm run snapshot`, `npm run build`, `npm run verify`); do not edit by hand.",
  `- \`chain.json\`: receipts, contract reads and Kleros case 25, read from Arbitrum Sepolia (test network, test USDC) ${chainFinal ? "at " + chain.fetched_at : "NOT FETCHED YET"}.`,
  `- \`evidence/village-a/\`, \`evidence/village-b/\`: byte-identical copies from the team repo at ${COMMIT}; their hashes are on chain. The AI note actually sent to case 25 is in \`chain.json\`, not here.`,
  "- `evidence/example-burn/`, `evidence/plot-c/`: evidence lab output (`out/public-burned`, `out/plot-c`, made 26 Dec 2026): public plots with no agreement and no payment. `meta.json` is filled from `analysis.json`.",
  "- `region/region.json`, `region/basemap.png`: evidence lab output (`out/region`, made 26 Dec 2026), copied unchanged.",
  `- \`sensor-recorded.json\`: the genuine venue sensor log of 26 Dec 2026 (${sensor.count} records, ${sensor.recorded_from} to ${sensor.recorded_to}), indoors; it says nothing about any plot. Gas channels left out.`,
  "- `reconciliation.json`: the case-25 evidence (on chain and in the repo) against the figures in the teammate's dashboard mock.",
  "- `manifest.json`: SHA-256 and origin of every file here. `DATA-READY.txt`: when the folder was last built and which files are final.",
  `Built ${now.toISOString()} (${ict(now)} ICT). Villages, funders and agreements are invented; satellite data is real, 2025 season.`,
  "",
].join("\n");
writeFileAtomic(path.join(DATA, "README.md"), readme);
origins.set("README.md", "made by build-data.mjs");

// manifest: every file under data/ except the manifest itself and the ready marker
const SKIP = new Set(["manifest.json", "DATA-READY.txt"]);
const all = walk(DATA).filter((f) => !SKIP.has(f) && !/\.tmp-\d+$/.test(f));
const unknown = all.filter((f) => !origins.has(f));
if (unknown.length) fail("files under data/ that this build did not write (remove them or add them to the build): " + unknown.join(", "));
const files = all.map((f) => ({ path: f, sha256: sha256File(path.join(DATA, f)), bytes: fs.statSync(path.join(DATA, f)).size, origin: origins.get(f) }));
writeJson(path.join(DATA, "manifest.json"), { schema: "fahsai.stage-manifest/1", fixture: false, generated_at: now.toISOString(), files });

const ready = [
  `stage/data built ${now.toISOString()} (${ict(now)} ICT)`,
  chainFinal
    ? `chain.json: FINAL, read from Arbitrum Sepolia at ${chain.fetched_at}`
    : "chain.json: NOT WRITTEN YET (run `npm run snapshot` in stage/tools). reconciliation.json has null on-chain fields until then.",
  `reconciliation.json: ${matches === null ? "PROVISIONAL (no chain.json yet)" : matches ? "FINAL" : "CHECK FAILED, see its conclusion"}`,
  "All other files: FINAL.",
  "",
  ...files.map((f) => `${String(f.bytes).padStart(9)}  ${f.path}`),
  `${String(fs.statSync(path.join(DATA, "manifest.json")).size).padStart(9)}  manifest.json`,
  "",
].join("\n");
writeFileAtomic(path.join(DATA, "DATA-READY.txt"), ready);
note(`manifest.json: ${files.length} files. DATA-READY.txt written. chain.json ${chainFinal ? "present" : "MISSING"}.`);
if (matches === false) fail("the on-chain evidence hash does not match the repo's Village B evidence file");
