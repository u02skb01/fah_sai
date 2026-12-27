// Reads the recorded Fah Sai test run from Arbitrum Sepolia and writes stage/data/chain.json.
// Read-only: eth_chainId, eth_blockNumber, eth_getTransactionReceipt, eth_getTransactionByHash,
// eth_getBlockByNumber, eth_getLogs and eth_call. It holds no key and sends no transaction.
// If the RPC cannot be reached, the existing chain.json is left as it is and the exit code is 1.
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";
import { DATA, SRC, readJson, writeJson, sha256File, ict, utc, eachKey, readRoles, exists, repoCommit } from "./lib.mjs";

const RPC = process.env.FAHSAI_RPC || "https://sepolia-rollup.arbitrum.io/rpc";
const CHAIN_ID = 421614;
const EXPLORER = "https://sepolia.arbiscan.io";
const OUT = path.join(DATA, "chain.json");
const DEBUG = process.argv.includes("--debug");

const up = (p) => readJson(path.join(SRC.upstream, p));
const run = up("deployments/arbitrumSepolia.json");
const kl = up("scripts/kleros-devnet.json");
const roles = readRoles(); // address -> "verifier" | "funder" | "village" | "juror (team test wallet)"

// ---------- network, with retries (the machine may be on a phone hotspot) ----------
class RpcDown extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const req = new ethers.FetchRequest(RPC);
req.timeout = 20000;
const provider = new ethers.JsonRpcProvider(req, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
let calls = 0, retries = 0;
const TRIES = Math.max(1, Number(process.env.FAHSAI_RPC_TRIES) || 6);
async function rpc(label, fn, tries = TRIES) {
  let delay = 1000;
  for (let i = 1; ; i++) {
    try { calls++; return await fn(); }
    catch (e) {
      if (e?.code === "CALL_EXCEPTION" || e?.code === "BAD_DATA" || e?.code === "INVALID_ARGUMENT") throw e; // the node answered
      if (i >= tries) { const down = new RpcDown(`${label}: ${e.shortMessage || e.message}`); down.answered = Boolean(e?.error || e?.info?.error || e?.info?.responseStatus); throw down; }
      retries++;
      console.error(`  retry ${i}/${tries - 1} for ${label} in ${delay} ms (${(e.shortMessage || e.message).slice(0, 80)})`);
      await sleep(delay); delay = Math.min(delay * 2, 16000);
    }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ---------- contracts and names ----------
const escrow = new ethers.Contract(run.escrow, up("docs/abi/FahSaiEscrow.json"), provider);
const cert = new ethers.Contract(run.certificate, up("docs/abi/CleanAirCertificate.json"), provider);
const market = new ethers.Contract(run.market, up("docs/abi/CertificateMarket.json"), provider);
const core = new ethers.Contract(kl.KlerosCore.address, kl.KlerosCore.abi, provider);
const kit = new ethers.Contract(kl.DisputeKitClassic.address, kl.DisputeKitClassic.abi, provider);
const evidenceModule = new ethers.Interface(kl.EvidenceModule.abi);
const erc20 = new ethers.Interface(["event Transfer(address indexed from, address indexed to, uint256 value)", "event Approval(address indexed owner, address indexed spender, uint256 value)"]);
// The repo's Kleros file lists functions only. These event signatures are from the Kleros v2 contracts;
// a log is decoded only when its topic matches the signature hash, otherwise it is kept as "not decoded".
const klerosEvents = {
  KlerosCore: new ethers.Interface([
    "event DisputeCreation(uint256 indexed _disputeID, address indexed _arbitrable)",
    "event NewPeriod(uint256 indexed _disputeID, uint8 _period)",
    "event Draw(address indexed _address, uint256 indexed _disputeID, uint256 _roundID, uint256 _voteID)",
    "event AppealPossible(uint256 indexed _disputeID, address indexed _arbitrable)",
    "event AppealDecision(uint256 indexed _disputeID, address indexed _arbitrable)",
    "event Ruling(address indexed _arbitrable, uint256 indexed _disputeID, uint256 _ruling)",
    "event TokenAndETHShift(address indexed _account, uint256 indexed _disputeID, uint256 indexed _roundID, uint256 _degreeOfCoherencyPnk, uint256 _degreeOfCoherencyFee, int256 _amountPnk, int256 _amountFee, address _feeToken)",
    "event LeftoverRewardSent(uint256 indexed _disputeID, uint256 indexed _roundID, uint256 _amountPnk, uint256 _amountFee, address _feeToken)",
  ]),
  DisputeKitClassic: new ethers.Interface([
    "event DisputeCreation(uint256 indexed _coreDisputeID, uint256 _numberOfChoices, bytes _extraData)",
    "event CommitCast(uint256 indexed _coreDisputeID, address indexed _juror, uint256[] _voteIDs, bytes32 _commit)",
    "event VoteCast(uint256 indexed _coreDisputeID, address indexed _juror, uint256[] _voteIDs, uint256 indexed _choice, string _justification)",
  ]),
  EvidenceModule: new ethers.Interface(["event Evidence(uint256 indexed _externalDisputeID, address indexed _party, string _evidence)"]),
  SortitionModule: new ethers.Interface([
    "event StakeLocked(address indexed _address, uint256 _relativeAmount, bool _unlock)",
    "event NewPhase(uint8 _phase)",
  ]),
};
const STATUS = ["None", "Funded", "Active", "Reported", "Disputed", "Paid", "Refunded", "Cancelled"]; // enum Status in FahSaiEscrow.sol
const PLAN = ["None", "BaleAndSell", "PloughIn", "CompostOrMushrooms", "Biochar", "BiomassPower", "MixedCrops"]; // enum ResiduePlan
const PERIOD = ["evidence", "commit", "vote", "appeal", "execution"]; // Kleros dispute periods
const ZERO = ethers.ZeroAddress;
const lc = (a) => String(a).toLowerCase();
const named = new Map(); // lower-case address -> short name used in "from"/"to"
for (const [a, r] of Object.entries(roles)) named.set(lc(a), r);
named.set(lc(run.escrow), "escrow"); named.set(lc(run.certificate), "certificate"); named.set(lc(run.market), "market");
for (const k of ["KlerosCore", "DisputeKitClassic", "EvidenceModule", "SortitionModule", "DisputeTemplateRegistry", "PNK"]) if (kl[k]?.address) named.set(lc(kl[k].address), "Kleros " + k);
named.set(lc(ZERO), "zero address");
const who = (a) => named.get(lc(a)) || ethers.getAddress(a);
const usdcNum = (v) => Number(ethers.formatUnits(v, 6)); // test USDC has 6 decimals
const link = (h) => `${EXPLORER}/tx/${h}`;
const plain = (v) => typeof v === "bigint" ? v.toString() : Array.isArray(v) ? v.map(plain) : v;

function decodersFor(address) {
  const a = lc(address);
  if (a === lc(run.escrow)) return [["escrow", escrow.interface]];
  if (a === lc(run.certificate)) return [["certificate", cert.interface]];
  if (a === lc(run.market)) return [["market", market.interface]];
  for (const k of Object.keys(klerosEvents)) if (kl[k] && a === lc(kl[k].address)) return [["Kleros " + k, klerosEvents[k]]];
  return [];
}
function decodeLogs(logs, usdc) {
  const events = [], transfers = [], notDecoded = [];
  for (const log of logs) {
    if (lc(log.address) === lc(usdc)) {
      let p = null; try { p = erc20.parseLog(log); } catch {}
      if (p?.name === "Transfer") transfers.push({ amount: usdcNum(p.args.value), from: who(p.args.from), to: who(p.args.to), raw: p.args.value.toString() });
      else if (p?.name === "Approval") events.push({ contract: "usdc", name: "Approval", args: { owner: who(p.args.owner), spender: who(p.args.spender), value: usdcNum(p.args.value) } });
      continue;
    }
    let done = false;
    for (const [cname, iface] of decodersFor(log.address)) {
      let p = null; try { p = iface.parseLog(log); } catch {}
      if (!p) continue;
      const args = {};
      p.fragment.inputs.forEach((inp, i) => { args[inp.name] = inp.type === "address" ? who(p.args[i]) : plain(p.args[i]); });
      events.push({ contract: cname, name: p.name, args });
      done = true; break;
    }
    if (!done) notDecoded.push({ contract: who(log.address), topic0: log.topics[0] });
  }
  return { events, transfers, notDecoded };
}

async function readTx(hash, usdc, blockCache) {
  const r = await rpc("receipt " + hash.slice(0, 10), () => provider.getTransactionReceipt(hash));
  if (!r) throw new Error(`transaction ${hash} was not found on chain ${CHAIN_ID}`);
  if (!blockCache.has(r.blockNumber)) blockCache.set(r.blockNumber, rpc("block " + r.blockNumber, () => provider.getBlock(r.blockNumber)));
  const b = await blockCache.get(r.blockNumber);
  const d = decodeLogs(r.logs, usdc);
  return {
    tx: hash, link: link(hash), block: r.blockNumber, index_in_block: r.index, time_s: b.timestamp,
    time_utc: utc(b.timestamp), time_ict: ict(b.timestamp), ok: r.status === 1,
    from: r.from, from_role: who(r.from), to: r.to, to_name: r.to ? who(r.to) : "contract creation",
    events: d.events, usdc: d.transfers, logs_not_decoded: d.notDecoded,
  };
}
const after = (a, b) => a.block > b.block || (a.block === b.block && a.index_in_block > b.index_in_block);

// The repo keeps an ai-note.md beside the Village B evidence. Is it the text that was sent to the case?
function aiNoteCheck(subs) {
  const sent = subs.find((e) => e.label === "AI note")?.sent?.description ?? null;
  const p = path.join(SRC.upstream, "evidence/village-b/ai-note.md");
  if (sent === null || !fs.existsSync(p)) return { repo_file: "evidence/village-b/ai-note.md", repo_file_equals_text_sent_to_case: null };
  const file = fs.readFileSync(p, "utf8");
  return {
    repo_file: "evidence/village-b/ai-note.md", repo_file_sha256: sha256File(p),
    repo_file_equals_text_sent_to_case: file.trim() === sent.trim(),
    note: file.trim() === sent.trim() ? "The repo's AI note file is the text sent to the case." : "The repo's AI note file is a different text from the one sent to the case. The text sent is in evidence_submissions.",
  };
}

async function getLogsChunked(address, from, to) {
  try { return await rpc(`logs ${address.slice(0, 8)} ${from}-${to}`, () => provider.getLogs({ address, fromBlock: from, toBlock: to }), Math.min(3, TRIES)); }
  catch (e) {
    if (!e.answered || to - from < 2000) throw e; // split the range only when the node answered and refused it
    const mid = Math.floor((from + to) / 2);
    return [...(await getLogsChunked(address, from, mid)), ...(await getLogsChunked(address, mid + 1, to))];
  }
}

async function main() {
  const t0 = Date.now();
  const chainId = Number(await rpc("eth_chainId", () => provider.send("eth_chainId", [])));
  if (chainId !== CHAIN_ID) throw new Error(`the RPC answers for chain ${chainId}, expected ${CHAIN_ID}`);
  const latest = await rpc("eth_blockNumber", () => provider.getBlockNumber());
  const usdc = await rpc("escrow.usdc", () => escrow.usdc());
  named.set(lc(usdc), "usdc");
  console.log(`chain ${chainId}, latest block ${latest}, test USDC ${usdc}`);

  // ----- the recorded transactions -----
  const blockCache = new Map();
  const txs = await pool(run.tx, 4, async (t, i) => ({ n: i, repo_label: t.label, ...(await readTx(t.hash, usdc, blockCache)) }));
  const known = new Set(run.tx.map((t) => lc(t.hash)));
  console.log(`read ${txs.length} recorded transactions; ${txs.filter((t) => t.ok).length} succeeded`);

  // ----- contract reads -----
  const R = async (label, f) => rpc(label, f);
  const upfrontBps = await R("UPFRONT_BPS", () => escrow.UPFRONT_BPS());
  const nextId = await R("nextId", () => escrow.nextId());
  const rulingBurned = await R("RULING_BURNED", () => escrow.RULING_BURNED());
  const rulingNotBurned = await R("RULING_NOT_BURNED", () => escrow.RULING_NOT_BURNED());
  const verifierAddr = await R("verifier", () => escrow.verifier());
  const arbitratorAddr = await R("arbitrator", () => escrow.arbitrator());
  const challengeWindow = await R("challengeWindow", () => escrow.challengeWindow());
  const rulingLabel = (n) => BigInt(n) === rulingBurned ? "Burned" : BigInt(n) === rulingNotBurned ? "Not burned" : BigInt(n) === 0n ? "No ruling (refused or tied)" : "Unknown choice";
  const agreementReads = {};
  for (let id = 1n; id < nextId; id++) {
    const a = await R("agreement " + id, () => escrow.agreement(id));
    agreementReads[id.toString()] = {
      id: Number(id), status: STATUS[Number(a.status)] ?? `unknown (${a.status})`, status_code: Number(a.status),
      funder: a.funder, funder_role: who(a.funder), village: a.village, village_role: who(a.village),
      amount_usdc: usdcNum(a.amount), remaining_usdc: usdcNum(a.remaining),
      plot_hash: a.plotHash, season_start_utc: utc(a.seasonStart), season_end_utc: utc(a.seasonEnd),
      signed_at_utc: a.signedAt > 0n ? utc(a.signedAt) : null, signed_at_ict: a.signedAt > 0n ? ict(a.signedAt) : null,
      challenge_deadline_utc: a.challengeDeadline > 0n ? utc(a.challengeDeadline) : null,
      plan: PLAN[Number(a.plan)] ?? `unknown (${a.plan})`, reported_clean: a.reportedClean,
      evidence_hash: a.evidenceHash, evidence_uri: a.evidenceURI,
      dispute_id: a.disputeID.toString(), certificate_id: a.certificateId.toString(),
    };
  }
  const certNext = await R("certificate.nextId", () => cert.nextId());
  const certReads = {};
  for (let t = 1n; t < certNext; t++) {
    const owner = await R("ownerOf " + t, () => cert.ownerOf(t));
    const rec = await R("record " + t, () => cert.record(t));
    const listing = await R("listings " + t, () => market.listings(t));
    certReads[t.toString()] = {
      id: Number(t), owner, owner_role: who(owner),
      record: {
        agreement_id: Number(rec.agreementId), plot_hash: rec.plotHash, season_start_utc: utc(rec.seasonStart), season_end_utc: utc(rec.seasonEnd),
        evidence_hash: rec.evidenceHash, evidence_uri: rec.evidenceURI, retired_by: rec.retiredBy === ZERO ? null : who(rec.retiredBy), retired_for: rec.retiredFor === "" ? null : rec.retiredFor,
      },
      retired: rec.retiredBy !== ZERO,
      market_listing: { listed: listing.seller !== ZERO, seller: listing.seller === ZERO ? null : who(listing.seller), price_usdc: usdcNum(listing.price) },
    };
  }

  // ----- agreements A and B: steps from the events in the recorded transactions -----
  const stepOf = (id, ev) => txs.find((t) => t.events.some((e) => e.contract === "escrow" && e.name === ev && e.args.id === String(id)));
  const evOf = (t, name) => t?.events.find((e) => e.contract === "escrow" && e.name === name) ?? null;
  const step = (key, label, t) => t ? { key, label, tx: t.tx, link: t.link, block: t.block, time_utc: t.time_utc, time_ict: t.time_ict, from_role: t.from_role, usdc: t.usdc.map(({ amount, from, to }) => ({ amount, from, to })) } : null;
  const fileHash = { "village-a": sha256File(path.join(SRC.upstream, "evidence/village-a/evidence.json")), "village-b": sha256File(path.join(SRC.upstream, "evidence/village-b/evidence.json")) };
  const one = (list) => (list.length === 1 ? list[0] : null);

  function buildAgreement(v) {
    const id = Number(run[v].agreement);
    const read = agreementReads[String(id)];
    if (!read) throw new Error(`agreement ${id} (${v}) does not exist on the escrow`);
    const tFund = stepOf(id, "Funded"), tSign = stepOf(id, "Signed"), tReport = stepOf(id, "Reported"), tChallenge = stepOf(id, "Challenged"), tSettle = stepOf(id, "Settled");
    const locked = one((tFund?.usdc ?? []).filter((x) => x.to === "escrow"));
    const upfront = one((tSign?.usdc ?? []).filter((x) => x.from === "escrow"));
    const remainder = one((tSettle?.usdc ?? []).filter((x) => x.from === "escrow"));
    const reported = evOf(tReport, "Reported"), settled = evOf(tSettle, "Settled"), challenged = evOf(tChallenge, "Challenged");
    const certId = settled && settled.args.certificateId !== "0" ? Number(settled.args.certificateId) : null;
    const report = reported ? (reported.args.clean ? "clean" : "burned") : null;
    const steps = [
      step("fund", locked ? `Funder locks ${locked.amount} test USDC` : "Funder locks the payment", tFund),
      step("sign", upfront ? `Village signs and receives ${upfront.amount} test USDC up front` : "Village signs", tSign),
      step("report", `Verifier reports ${report ?? "a result"}`, tReport),
      tChallenge ? step("challenge", `Village challenges the report; Kleros case ${challenged.args.disputeID} opens`, tChallenge) : null,
      step("settle", !remainder ? "Agreement settled"
        : remainder.to === "village" ? `${remainder.amount} test USDC released to the village${certId ? `; certificate ${certId} issued` : ""}`
        : `Kleros ruling carried out: ${remainder.amount} test USDC back to the ${remainder.to}`, tSettle),
    ].filter(Boolean);
    const out = {
      id, status: read.status,
      amount_usdc: locked?.amount ?? null, upfront_usdc: upfront?.amount ?? null, remainder_usdc: remainder?.amount ?? null,
      remainder_went_to: remainder?.to ?? null, report, certificate_id: certId,
    };
    if (certId !== null) {
      out.certificate_owner_role = certReads[String(certId)]?.owner_role ?? null;
      out.certificate_retired = certReads[String(certId)]?.retired ?? null;
    }
    out.evidence_hash_onchain = read.evidence_hash;
    out.evidence_file_sha256 = fileHash[v];
    out.evidence_uri_onchain = read.evidence_uri;
    out.plan = read.plan;
    out.season = { start_utc: read.season_start_utc, end_utc: read.season_end_utc };
    out.steps = steps;
    return { out, read, tChallenge, tSettle, challenged, settled };
  }
  const A = buildAgreement("village-a");
  const B = buildAgreement("village-b");

  // ----- Kleros case of Village B -----
  const d = BigInt(run["village-b"].dispute);
  if (!B.challenged || B.challenged.args.disputeID !== d.toString()) throw new Error(`the challenge transaction does not show Kleros case ${d}`);
  const dispute = await R("core.disputes", () => core.disputes(d));
  const ruling = await R("core.currentRuling", () => core.currentRuling(d));
  const nRounds = await R("core.getNumberOfRounds", () => core.getNumberOfRounds(d));
  const round = await R("core.getRoundInfo", () => core.getRoundInfo(d, 0));
  const drawn = Array.from(round.drawnJurors);
  const jurors = [];
  for (let i = 0; i < drawn.length; i++) {
    const v = await R("kit.getVoteInfo " + i, () => kit.getVoteInfo(d, 0, i));
    if (lc(v.account) !== lc(drawn[i])) throw new Error(`vote ${i}: the dispute kit names ${v.account}, the core drew ${drawn[i]}`);
    jurors.push({ seat: i + 1, address: v.account, role: who(v.account), choice: v.voted ? Number(v.choice) : null, choice_label: v.voted ? rulingLabel(v.choice) : "Did not vote", voted: v.voted });
  }
  const evidenceTxs = txs.filter((t) => t.to && lc(t.to) === lc(kl.EvidenceModule.address));
  const exec = B.tSettle;
  const EV_LABEL = [[/AI note/i, "AI note"], [/images/i, "Before and after pictures"], [/evidence sent/i, "Evidence file link"]];
  const evidence_submissions = [];
  for (const t of evidenceTxs) {
    const full = await rpc("tx " + t.tx.slice(0, 10), () => provider.getTransaction(t.tx));
    const call = evidenceModule.parseTransaction({ data: full.data });
    if (call?.name !== "submitEvidence") throw new Error(`${t.tx} is not a submitEvidence call`);
    let sent = null; try { sent = JSON.parse(call.args[1]); } catch {}
    evidence_submissions.push({
      label: (EV_LABEL.find(([re]) => re.test(t.repo_label)) ?? [null, t.repo_label])[1],
      time_ict: t.time_ict, after_ruling: exec ? after(t, exec) : null,
      time_utc: t.time_utc, tx: t.tx, link: t.link, block: t.block, from_role: t.from_role,
      for_kleros_case: Number(call.args[0]), repo_label: t.repo_label,
      minutes_after_ruling: exec ? Math.round((t.time_s - exec.time_s) / 6) / 10 : null,
      seconds_after_ruling: exec ? t.time_s - exec.time_s : null,
      sent: sent && typeof sent === "object" ? { name: sent.name ?? null, description: sent.description ?? null, fileURI: sent.fileURI ?? null, fileTypeExtension: sent.fileTypeExtension ?? null } : { text: String(call.args[1]).slice(0, 400) },
    });
  }
  const secs = exec && B.tChallenge ? exec.time_s - B.tChallenge.time_s : null;
  const votesBurned = jurors.filter((j) => j.voted && BigInt(j.choice) === rulingBurned).length;
  B.out.dispute = {
    kleros_case: Number(d), court_id: Number(dispute.courtID), court_note: "Kleros development court on a test network",
    url: `https://dev--kleros-v2-testnet.netlify.app/#/cases/${d}`,
    opened: B.tChallenge ? { tx: B.tChallenge.tx, time_ict: B.tChallenge.time_ict, link: B.tChallenge.link, block: B.tChallenge.block, time_utc: B.tChallenge.time_utc } : null,
    jurors,
    votes_for_burned: votesBurned, votes_total: jurors.filter((j) => j.voted).length,
    all_seats_one_wallet: drawn.length > 0 && new Set(drawn.map(lc)).size === 1,
    ruling: Number(ruling.ruling), ruling_label: rulingLabel(ruling.ruling),
    executed: exec ? { tx: exec.tx, link: exec.link, block: exec.block, time_utc: exec.time_utc, time_ict: exec.time_ict, usdc: exec.usdc.map(({ amount, from, to }) => ({ amount, from, to })) } : null,
    minutes_from_challenge_to_ruling: secs === null ? null : Math.round(secs / 6) / 10,
    evidence_submissions,
    // Extra keys, not in the contract.
    seconds_from_challenge_to_ruling: secs,
    seats: drawn.length, rounds: Number(nRounds), ruling_tied: ruling.tied, ruling_overridden: ruling.overridden,
    kleros_state: { period: PERIOD[Number(dispute.period)] ?? String(dispute.period), ruled: dispute.ruled, executed: dispute.executed, arbitrated: who(dispute.arbitrated) },
    court_hidden_votes: round.hiddenVotes, fees_for_jurors_wei: round.totalFeesForJurors.toString(),
    arbitrator_as_named_in_repo: run.arbitrator ?? null,
    vote_justification: txs.flatMap((t) => t.events).find((e) => e.name === "VoteCast")?.args._justification ?? null,
    ai_note_check: aiNoteCheck(evidence_submissions),
    timeline: txs.filter((t) => t.n >= B.tChallenge.n && t.n <= Math.max(exec?.n ?? 0, ...evidenceTxs.map((t) => t.n))).map((t) => ({ repo_label: t.repo_label, tx: t.tx, time_ict: t.time_ict, time_utc: t.time_utc, from_role: t.from_role, to: t.to_name })),
  };

  // ----- activity on our three contracts that the repo's deployment file does not record -----
  const deployTx = txs.find((t) => /Deploy FahSaiEscrow/.test(t.repo_label));
  const fromBlock = deployTx.block;
  const extraLogs = [];
  const eventCounts = { certificate: {}, market: {}, escrow: {} };
  for (const [cname, c] of [["escrow", run.escrow], ["certificate", run.certificate], ["market", run.market]]) {
    const logs = await getLogsChunked(c, fromBlock, latest);
    for (const log of logs) {
      const dec = decodeLogs([log], usdc);
      const nm = dec.events[0]?.name ?? "not decoded";
      eventCounts[cname][nm] = (eventCounts[cname][nm] || 0) + 1;
      if (!known.has(lc(log.transactionHash))) extraLogs.push(log.transactionHash);
    }
  }
  const extraHashes = [...new Set(extraLogs)];
  const extraTxs = (await pool(extraHashes, 3, (h) => readTx(h, usdc, blockCache))).sort((a, b) => a.block - b.block || a.index_in_block - b.index_in_block);
  const byAgreement = new Map(), other = [];
  for (const t of extraTxs) {
    const ids = [...new Set(t.events.filter((e) => e.contract === "escrow" && e.args.id !== undefined).map((e) => e.args.id))];
    if (ids.length === 1) { if (!byAgreement.has(ids[0])) byAgreement.set(ids[0], []); byAgreement.get(ids[0]).push(t); }
    else other.push(t);
  }
  const WORD = { Funded: "funded", Signed: "signed", Reported: "reported", Challenged: "challenged", Settled: "settled", Cancelled: "cancelled", ReviewFlagged: "flagged for review" };
  const slim = (t) => ({ tx: t.tx, link: t.link, block: t.block, time_utc: t.time_utc, time_ict: t.time_ict, ok: t.ok, from_role: t.from_role, events: t.events, usdc: t.usdc });
  const not_in_repo = [];
  for (const [id, list] of byAgreement) {
    const read = agreementReads[id];
    const words = [...new Set(list.flatMap((t) => t.events.filter((e) => e.contract === "escrow" && WORD[e.name]).map((e) => WORD[e.name])))];
    const y0 = read.season_start_utc.slice(0, 4), y1 = read.season_end_utc.slice(0, 4);
    not_in_repo.push({
      what: `Agreement ${id} on the same escrow, ${words.join(" and ")}, season ${y0 === y1 ? y0 : `${y0} to ${y1}`}, ${read.status.toLowerCase()}`,
      txs: list.map((t) => t.tx),
      agreement_id: Number(id), status: read.status, amount_usdc: read.amount_usdc, remaining_usdc: read.remaining_usdc,
      funder_role: read.funder_role, village_role: read.village_role, season: { start_utc: read.season_start_utc, end_utc: read.season_end_utc },
      evidence_hash: read.evidence_hash === ethers.ZeroHash ? null : read.evidence_hash,
      same_plot_hash_as_agreements: Object.values(agreementReads).filter((o) => String(o.id) !== id && o.plot_hash === read.plot_hash).map((o) => o.id),
      details: list.map(slim),
      note: "Found by reading the escrow's logs from its deployment block. A USDC approval made before funding leaves no log on the escrow and is not listed.",
    });
  }
  for (const t of other) not_in_repo.push({ what: `Transaction on our contracts that the repo does not record: ${t.events.map((e) => `${e.contract} ${e.name}`).join(", ") || "no decoded event"}`, txs: [t.tx], details: [slim(t)] });
  // agreements that exist on the escrow but are neither A nor B and left no unrecorded log (should not happen)
  for (const id of Object.keys(agreementReads)) if (![String(A.out.id), String(B.out.id)].includes(id) && !byAgreement.has(id)) not_in_repo.push({ what: `Agreement ${id} on the same escrow, ${agreementReads[id].status.toLowerCase()}; no log found for it`, txs: [] });

  const count = (c, n) => eventCounts[c][n] || 0;
  const marketNever = count("market", "Listed") === 0 && count("market", "Sold") === 0 && count("certificate", "Retired") === 0;
  const cert1 = certReads["1"] ?? null;
  const marketOut = {
    certificate_1_listed: cert1 ? cert1.market_listing.listed : null,
    note: marketNever ? "Sale and retirement were never run on the public test network" : "The market or the certificate shows listing, sale or retirement events; see event_counts",
    event_counts: { listed: count("market", "Listed"), sold: count("market", "Sold"), unlisted: count("market", "Unlisted"), retired: count("certificate", "Retired"), issued: count("certificate", "Issued") },
    checked_from_block: fromBlock, checked_to_block: latest,
  };

  // ----- checks -----
  const bpsOk = (o) => o.amount_usdc !== null && o.upfront_usdc !== null && BigInt(Math.round(o.upfront_usdc * 1e6)) === (BigInt(Math.round(o.amount_usdc * 1e6)) * upfrontBps) / 10000n;
  const checks = {
    all_transactions_succeeded: txs.every((t) => t.ok), transaction_count: txs.length,
    evidence_hash_matches: { "village-a": lc(A.out.evidence_hash_onchain) === lc(fileHash["village-a"]), "village-b": lc(B.out.evidence_hash_onchain) === lc(fileHash["village-b"]) },
    // Extra checks.
    chain_id_is_421614: chainId === CHAIN_ID,
    repo_ids_match_chain: String(A.out.certificate_id) === String(run["village-a"].certificateId) && B.read.dispute_id === String(run["village-b"].dispute) && Number(ruling.ruling) === Number(run["village-b"].ruling),
    upfront_equals_bps_share: { "village-a": bpsOk(A.out), "village-b": bpsOk(B.out) },
    amounts_add_up: { "village-a": A.out.upfront_usdc + A.out.remainder_usdc === A.out.amount_usdc, "village-b": B.out.upfront_usdc + B.out.remainder_usdc === B.out.amount_usdc },
    roles_match_contract: lc(verifierAddr) === lc(Object.keys(roles).find((a) => roles[a] === "verifier")) && lc(arbitratorAddr) === lc(kl.KlerosCore.address),
    logs_not_decoded: txs.reduce((n, t) => n + t.logs_not_decoded.length, 0),
  };

  const out = {
    schema: "fahsai.stage-chain/1", fixture: false,
    fetched_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), chain_id: chainId, network: "Arbitrum Sepolia (test network)",
    explorer: EXPLORER,
    contracts: { escrow: run.escrow, certificate: run.certificate, market: run.market, usdc },
    roles,
    checks,
    agreements: { "village-a": A.out, "village-b": B.out },
    not_in_repo,
    market: marketOut,
    // Everything below is extra to the contract: the raw material the fields above were made from.
    reads: {
      at_block: latest, upfront_bps: Number(upfrontBps), next_id: Number(nextId), agreements_on_escrow: Number(nextId) - 1,
      ruling_burned: Number(rulingBurned), ruling_not_burned: Number(rulingNotBurned), challenge_window_s: Number(challengeWindow),
      verifier_role: who(verifierAddr), arbitrator: who(arbitratorAddr),
      agreements: agreementReads, certificates: certReads,
    },
    kleros_contracts: { core: kl.KlerosCore.address, dispute_kit: kl.DisputeKitClassic.address, evidence_module: kl.EvidenceModule.address },
    transactions: txs.map(({ time_s, ...t }) => t),
    source: { rpc: RPC, repo_commit: repoCommit(), deployment_file: "deployments/arbitrumSepolia.json", method: "read-only JSON-RPC; no key, no transaction", rpc_calls: calls, rpc_retries: retries,
      kleros_events_note: "The repo's Kleros file lists functions only. Kleros event and argument names are from the Kleros v2 contract sources; a log is decoded only when its topic equals the signature hash, otherwise it is counted in checks.logs_not_decoded." },
  };

  // Never copy a salt, whatever its source.
  eachKey(out, (k, _v, trail) => { if (/salt/i.test(k)) throw new Error("refusing to write a salt field: " + trail.join(".")); });
  const repoSalt = run["village-b"]?.salt;
  if (repoSalt !== undefined && JSON.stringify(out).includes(String(repoSalt))) throw new Error("refusing to write: the output contains the repo's salt value");

  if (DEBUG) for (const t of txs) for (const u of t.logs_not_decoded) console.log(`  not decoded: tx ${t.n} (${t.repo_label}) ${u.contract} ${u.topic0}`);
  writeJson(OUT, out);
  console.log(`wrote ${OUT} in ${((Date.now() - t0) / 1000).toFixed(1)} s (${calls} calls, ${retries} retries)`);
  console.log(`  A: ${A.out.status}, ${A.out.amount_usdc} locked, ${A.out.upfront_usdc} up front, ${A.out.remainder_usdc} to ${A.out.remainder_went_to}, certificate ${A.out.certificate_id} owned by ${A.out.certificate_owner_role}`);
  console.log(`  B: ${B.out.status}, ${B.out.amount_usdc} locked, ${B.out.upfront_usdc} up front, ${B.out.remainder_usdc} to ${B.out.remainder_went_to}`);
  const D = B.out.dispute;
  console.log(`  case ${D.kleros_case}: court ${D.court_id}, ${D.seats} seats, one wallet ${D.all_seats_one_wallet}, ${D.votes_for_burned}/${D.votes_total} for Burned, ruling ${D.ruling} (${D.ruling_label}), ${D.minutes_from_challenge_to_ruling} min`);
  for (const e of D.evidence_submissions) console.log(`  evidence "${e.label}": ${e.time_ict}, after ruling ${e.after_ruling} (${e.minutes_after_ruling} min)`);
  console.log(`  checks: ${JSON.stringify(checks)}`);
  for (const n of not_in_repo) console.log(`  not in repo: ${n.what} (${n.txs.length} tx)`);
}

main().catch((e) => {
  if (e instanceof RpcDown) console.error(`RPC NOT REACHABLE (${RPC}): ${e.message}`);
  else console.error("SNAPSHOT FAILED: " + (e.shortMessage || e.message));
  console.error(exists(OUT) ? `The existing ${OUT} was left untouched.` : "No chain.json was written.");
  process.exit(1);
});
