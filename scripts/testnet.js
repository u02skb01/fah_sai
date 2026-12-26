// Runs the demo on Arbitrum Sepolia. Every step is saved, so a stopped run can be started again.
//   node scripts/testnet.js wallets    create test wallets in .env (never overwrites) and show addresses
//   node scripts/testnet.js balances   show gas and test USDC
//   node scripts/testnet.js bridge     move Sepolia ETH in VERIFIER to Arbitrum Sepolia
//   node scripts/testnet.js split      share gas from VERIFIER to the other wallets
//   node scripts/testnet.js deploy     deploy escrow, certificate and market
//   node scripts/testnet.js a          village A: clean season, paid, certificate issued
//   node scripts/testnet.js b          village B: burned, challenged, sent to Kleros
//   node scripts/testnet.js images     put the before and after images in the Kleros case (b does this too)
//   node scripts/testnet.js note       send the saved AI note to the Kleros case
//   node scripts/testnet.js dispute    move village B's Kleros case through to its ruling
// LOCAL_FORK=1 rehearses against a private copy of the chain and skips the waiting.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");
const ENV = path.join(ROOT, ".env");
require("dotenv").config({ path: ENV, quiet: true });

const FORK = process.env.LOCAL_FORK === "1";
const RPC = FORK
  ? process.env.FORK_RPC || "http://127.0.0.1:8545"
  : process.env.ARBITRUM_SEPOLIA_RPC || "https://sepolia-rollup.arbitrum.io/rpc";
const USDC = "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d"; // Circle test USDC
const REPO = "https://raw.githubusercontent.com/u02skb01/fah_sai/main/";
const ROLES = ["VERIFIER", "FUNDER", "VILLAGE", "JUROR"]; // VERIFIER also deploys
const STATE = path.join(ROOT, "deployments", FORK ? "fork.json" : "arbitrumSepolia.json");
const KLEROS = JSON.parse(fs.readFileSync(path.join(__dirname, "kleros-devnet.json"), "utf8"));
const JURORS = 3;
const CHALLENGE_WINDOW = 300;

const provider = new ethers.JsonRpcProvider(RPC, 421614, { staticNetwork: true, cacheTimeout: -1 });
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { note: "Test network only", tx: [] };
const save = () => {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
};
const U = (n) => ethers.parseUnits(String(n), 6);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const hashFile = (f) => "0x" + crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, f))).digest("hex");
const artifact = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, "artifacts", "contracts", `${n}.sol`, `${n}.json`)));

const signers = {};
const who = (role) => {
  const key = process.env[`${role}_KEY`];
  if (!key) throw new Error(`No ${role}_KEY in .env. Run: node scripts/testnet.js wallets`);
  return (signers[role] ??= new ethers.NonceManager(new ethers.Wallet(key, provider)));
};
const at = (name, address, role) => new ethers.Contract(address, artifact(name).abi, role ? who(role) : provider);
const kleros = (name, role) => new ethers.Contract(KLEROS[name].address, KLEROS[name].abi, role ? who(role) : provider);
const usdc = (role) =>
  new ethers.Contract(
    USDC,
    ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"],
    role ? who(role) : provider
  );

async function send(label, call) {
  const tx = await call;
  const receipt = await tx.wait();
  state.tx.push({ label, hash: tx.hash, link: `https://sepolia.arbiscan.io/tx/${tx.hash}` });
  save();
  console.log(`ok  ${label}  ${tx.hash}`);
  return receipt;
}
async function now() {
  return (await provider.getBlock("latest")).timestamp;
}
async function pass(seconds, why) {
  if (seconds <= 0) return;
  console.log(`... ${why}: ${Math.ceil(seconds)}s`);
  if (FORK) {
    await provider.send("evm_increaseTime", [Math.ceil(seconds)]);
    await provider.send("evm_mine", []);
  } else await sleep(seconds);
}
const event = (receipt, contract, name) =>
  receipt.logs.map((l) => { try { return contract.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === name);

function wallets() {
  let text = fs.existsSync(ENV) ? fs.readFileSync(ENV, "utf8") : "# Test wallets only. Never send real money here. Never commit this file.\n";
  for (const role of ROLES) {
    if (!process.env[`${role}_KEY`]) {
      const w = ethers.Wallet.createRandom();
      text += `${role}_KEY=${w.privateKey}\n`;
      process.env[`${role}_KEY`] = w.privateKey;
    }
    console.log(role.padEnd(9), new ethers.Wallet(process.env[`${role}_KEY`]).address);
  }
  fs.writeFileSync(ENV, text);
}

async function balances() {
  for (const role of ROLES) {
    const a = await who(role).getAddress();
    const [gas, coins] = await Promise.all([provider.getBalance(a), usdc().balanceOf(a)]);
    console.log(role.padEnd(9), a, ethers.formatEther(gas), "ETH", ethers.formatUnits(coins, 6), "USDC");
  }
}

/** Moves plain Sepolia ETH in the VERIFIER wallet to Arbitrum Sepolia through the official bridge. */
async function bridge() {
  if (FORK) throw new Error("The bridge only runs on the public testnet");
  const l1 = new ethers.JsonRpcProvider(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com", 11155111, { staticNetwork: true });
  const wallet = new ethers.Wallet(process.env.VERIFIER_KEY, l1);
  const have = await l1.getBalance(wallet.address);
  const value = have - ethers.parseEther("0.002"); // left behind to pay the bridge fee
  console.log("Sepolia ETH in VERIFIER:", ethers.formatEther(have));
  if (value < ethers.parseEther("0.01")) throw new Error(`Not enough Sepolia ETH yet. Send some to ${wallet.address}`);
  const before = await provider.getBalance(wallet.address);
  const inbox = new ethers.Contract("0xaAe29B0366299461418F5324a79Afc425BE5ae21", ["function depositEth() payable returns (uint256)"], wallet);
  const tx = await inbox.depositEth({ value });
  console.log("deposit sent", tx.hash);
  await tx.wait();
  for (let i = 0; i < 60; i++) {
    if ((await provider.getBalance(wallet.address)) > before) return balances();
    await pass(30, "waiting for the bridge (often 10 to 20 minutes)");
  }
  throw new Error("Deposit is confirmed but has not arrived yet. Check again with balances. Do not send it twice.");
}

/** Fund only VERIFIER with gas, then share it with the other wallets. */
async function split() {
  const share = ethers.parseEther("0.005");
  const need = [];
  for (const role of ROLES.slice(1)) {
    const a = await who(role).getAddress();
    if ((await provider.getBalance(a)) < share / 2n) need.push([role, a]);
  }
  const have = await provider.getBalance(await who("VERIFIER").getAddress());
  if (have < share * BigInt(need.length + 1)) throw new Error(`VERIFIER has ${ethers.formatEther(have)} ETH. Send it 0.02 Arbitrum Sepolia ETH first.`);
  for (const [role, to] of need) await send(`gas for ${role}`, who("VERIFIER").sendTransaction({ to, value: share }));
  await balances();
}

async function deploy() {
  if (state.escrow) return console.log("Already deployed:", state.escrow);
  const template = JSON.stringify({
    title: "Fah Sai: did this village burn its fields?",
    description:
      "A funder paid a village not to burn crop residue. The satellite check and the village disagree. Compare the evidence file and images with the published rules.",
    question: "Were the registered plots burned during the season?",
    answers: [
      { id: "0x1", title: "Not burned", description: "Pay the village the remaining 70%." },
      { id: "0x2", title: "Burned", description: "Return the remaining 70% to the funder." },
    ],
    policyURI: "/ipfs/bafkreigfzu2ctaxedq4dysxvbxxkaviommyl2mcyt3a24r2rq6iswvzamm", // docs/dispute-policy.md; Kleros needs IPFS
    frontendUrl: "",
    arbitratorChainID: "421614",
    arbitratorAddress: KLEROS.KlerosCore.address,
    category: "Environment",
    lang: "en_US",
    specification: "KIP99",
    version: "1.0",
  });
  const extra = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256", "uint256"], [1, JURORS, 1]);
  const make = async (name, args) => {
    const a = artifact(name);
    const c = await new ethers.ContractFactory(a.abi, a.bytecode, who("VERIFIER")).deploy(...args);
    await send(`Deploy ${name}`, Promise.resolve(c.deploymentTransaction()));
    return c.getAddress();
  };
  state.escrow = await make("FahSaiEscrow", [
    USDC, KLEROS.KlerosCore.address, extra, KLEROS.DisputeTemplateRegistry.address, template,
    await who("VERIFIER").getAddress(), CHALLENGE_WINDOW,
  ]);
  save();
  state.certificate = await at("FahSaiEscrow", state.escrow).certificate();
  state.market = await make("CertificateMarket", [USDC, state.certificate]);
  state.arbitrator = "Kleros V2 devnet on Arbitrum Sepolia";
  save();
}

/** Fund, sign and report. Skips anything already done. */
async function season(id, plan) {
  const evidenceFile = `evidence/${id}/evidence.json`;
  const evidence = JSON.parse(fs.readFileSync(path.join(ROOT, evidenceFile), "utf8"));
  if (evidence.result === "unclear") throw new Error("Unclear evidence needs a person to review it first");
  const s = (state[id] ??= {});
  const escrow = (role) => at("FahSaiEscrow", state.escrow, role);
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;
  if (!s.agreement) {
    await send(`${id}: funder approves 10 USDC`, usdc("FUNDER").approve(state.escrow, U(10)));
    const r = await send(
      `${id}: funder locks 10 USDC`,
      escrow("FUNDER").fund(
        await who("VILLAGE").getAddress(), U(10), evidence.plot.plotHash, REPO + evidenceFile,
        day(evidence.plot.seasonStart), day(evidence.plot.seasonEnd)
      )
    );
    s.agreement = event(r, escrow(), "Funded").args.id.toString();
    save();
  }
  const status = async () => Number((await escrow().agreement(s.agreement)).status);
  if ((await status()) === 1)
    await send(`${id}: village picks a residue plan, gets 3 USDC`, escrow("VILLAGE").sign(s.agreement, plan, hashFile("docs/residue-guide.md")));
  if ((await status()) === 2)
    await send(`${id}: verifier reports ${evidence.result}`, escrow("VERIFIER").report(s.agreement, evidence.result === "clean", hashFile(evidenceFile), REPO + evidenceFile));
  return { s, escrow, status };
}

async function villageA() {
  const { s, escrow, status } = await season("village-a", 4);
  if ((await status()) === 3) {
    await pass(Number((await escrow().agreement(s.agreement)).challengeDeadline) - (await now()) + 5, "challenge window");
    await send("village-a: 7 USDC released, certificate issued", escrow("VERIFIER").finalize(s.agreement));
  }
  const a = await escrow().agreement(s.agreement);
  s.certificateId = a.certificateId.toString();
  save();
  console.log("village-a status", Number(a.status), "(5 = paid) certificate", s.certificateId);
}

async function stake() {
  const juror = await who("JUROR").getAddress();
  const sortition = kleros("SortitionModule");
  if ((await sortition.getJurorBalance(juror, 1)).stakedInCourt > 0n) return;
  const pnk = kleros("PNK", "JUROR");
  if ((await pnk.balanceOf(juror)) === 0n) await send("juror: test PNK from the Kleros faucet", kleros("PNKFaucet", "JUROR").request());
  const amount = await pnk.balanceOf(juror);
  if ((await sortition.phase()) !== 0n) throw new Error("Kleros is drawing jurors, so staking is closed. Run this again in 10 minutes.");
  await send("juror: approve PNK", pnk.approve(KLEROS.KlerosCore.address, amount));
  await send("juror: stake in the General Court", kleros("KlerosCore", "JUROR").setStake(1, amount));
}

async function villageB() {
  await stake(); // stake first: staking closes while jurors are being drawn
  const { s, escrow, status } = await season("village-b", 4);
  if ((await status()) === 3) {
    const fee = await escrow().arbitrationCost();
    const r = await send("village-b: village challenges, Kleros case opened", escrow("VILLAGE").challenge(s.agreement, { value: fee }));
    s.dispute = event(r, escrow(), "Challenged").args.disputeID.toString();
    save();
    const evidence = { name: "Satellite evidence", description: "Fire points and before and after images", fileURI: REPO + "evidence/village-b/evidence.json" };
    await send("village-b: evidence sent to Kleros", kleros("EvidenceModule", "VERIFIER").submitEvidence(s.dispute, JSON.stringify(evidence)));
  }
  await images(); // jurors need to see the pictures, not only the data file
  console.log("village-b dispute", s.dispute);
}

/** Shows the before and after images inside the Kleros case. */
async function images() {
  const id = state["village-b"]?.dispute;
  if (!id) throw new Error("Run b first");
  if (state["village-b"].imagesSent) return console.log("Images already sent to case", id);
  const { images: list } = JSON.parse(fs.readFileSync(path.join(ROOT, "evidence", "village-b", "evidence.json"), "utf8"));
  const description = list
    .map((i) => {
      const label = `${i.file === "before.png" ? "Before" : "After"}, ${i.date}`;
      const url = `${REPO}evidence/village-b/${i.file}`;
      return `**${label}**\n\n![${label}](${url})\n\n[Open the ${label.toLowerCase()} image](${url})`;
    })
    .join("\n\n");
  const evidence = { name: "Satellite images, before and after", description: `The yellow square is the registered plot.\n\n${description}` };
  await send("village-b: images sent to Kleros", kleros("EvidenceModule", "VERIFIER").submitEvidence(id, JSON.stringify(evidence)));
  state["village-b"].imagesSent = true;
  save();
}

/** Sends the saved AI note to the current Kleros case. Read the note first. */
async function note() {
  const id = state["village-b"]?.dispute;
  if (!id) throw new Error("Run b first");
  const file = path.join(ROOT, "evidence", "village-b", "ai-note.md");
  if (!fs.existsSync(file)) throw new Error("No note yet. Run: node verifier/explain.js village-b");
  if (state["village-b"].noteSent) return console.log("Note already sent to case", id);
  const evidence = { name: "AI explanation (not proof)", description: fs.readFileSync(file, "utf8") };
  await send("village-b: AI note sent to Kleros", kleros("EvidenceModule", "VERIFIER").submitEvidence(id, JSON.stringify(evidence)));
  state["village-b"].noteSent = true;
  save();
}

async function dispute() {
  const s = state["village-b"];
  if (!s?.dispute) throw new Error("Run b first");
  const id = s.dispute;
  const core = kleros("KlerosCore", "JUROR");
  const kit = kleros("DisputeKitClassic", "JUROR");
  const sortition = kleros("SortitionModule", "JUROR");
  const juror = await who("JUROR").getAddress();
  const choice = Number(process.env.JUROR_VOTE || 2); // our own test juror; 2 = burned
  const reason = "The images show a burn scar between two dates with a fire point in between.";
  s.salt ??= BigInt(ethers.hexlify(ethers.randomBytes(32))).toString();
  save();
  const info = () => core.disputes(id);
  const drawn = async () => (await core.getRoundInfo(id, 0)).drawnJurors;

  let waits = 0;
  while ((await drawn()).length < JURORS) {
    const phase = Number(await sortition.phase());
    if (phase === 2) {
      await send("kleros: draw jurors", core.draw(id, 20));
      continue;
    }
    try {
      await sortition.passPhase.staticCall();
      await send(`kleros: move on from phase ${phase}`, sortition.passPhase());
    } catch (e) {
      // the random number can take 30 minutes, so give up only well after that
      if (++waits > (FORK ? 5 : 120)) throw new Error(`Kleros is stuck in phase ${phase}: ${e.shortMessage || e.message}`);
      await pass(FORK ? 1900 : 30, phase === 0 ? "minimum staking time" : "waiting for the random number (up to 30 min)");
    }
  }
  const jurors = await drawn();
  const mine = jurors.map((j, i) => (j.toLowerCase() === juror.toLowerCase() ? i : -1)).filter((i) => i >= 0);
  console.log(`our test juror holds ${mine.length} of ${jurors.length} votes`);

  const names = ["evidence", "commit", "vote", "appeal", "execution"];
  for (;;) {
    const d = await info();
    const period = Number(d.period);
    if (period === 4) break;
    if (period === 1 && mine.length && !s.committed) {
      const hash = await kit.hashVote(choice, s.salt, reason);
      await send("juror: secret vote committed", kit.castCommit(id, mine, hash));
      s.committed = true;
      save();
    }
    if (period === 2 && mine.length && !s.voted) {
      await send("juror: vote revealed", kit.castVote(id, mine, choice, s.salt, reason));
      s.voted = true;
      save();
    }
    try {
      await core.passPeriod.staticCall(id);
      await send(`kleros: ${names[period]} period finished`, core.passPeriod(id));
    } catch (e) {
      if (++waits > 200) throw new Error(`Kleros is stuck in the ${names[period]} period: ${e.shortMessage || e.message}`);
      const left = Number(d.lastPeriodChange) + Number((await core.getTimesPerPeriod(1))[period]) - (await now()) + 3;
      await pass(Math.max(left, 10), `${names[period]} period`);
    }
  }
  if (!(await info()).ruled) await send("kleros: ruling carried out by the escrow", core.executeRuling(id, { gasLimit: 1500000 }));
  // Kleros can mark a case as ruled even if the escrow ran out of gas, so check and retry
  const escrow = at("FahSaiEscrow", state.escrow, "VERIFIER");
  if (Number((await escrow.agreement(s.agreement)).status) === 4)
    await send("village-b: ruling applied by the escrow", escrow.settleRuling(s.agreement));
  const a = await escrow.agreement(s.agreement);
  s.ruling = Number((await core.currentRuling(id)).ruling);
  save();
  if (![5, 6].includes(Number(a.status))) throw new Error(`Escrow did not settle, status ${a.status}`);
  console.log("ruling", s.ruling, "status", Number(a.status), "(5 = village paid, 6 = funder refunded)");
}

const commands = { wallets, balances, bridge, split, deploy, a: villageA, b: villageB, images, note, dispute };
const run = commands[process.argv[2]];
if (!run) {
  console.log("Use one of:", Object.keys(commands).join(", "));
  process.exit(1);
}
Promise.resolve(run()).then(() => process.exit(0), (e) => {
  console.error("FAILED:", e.shortMessage || e.message);
  process.exit(1);
});
