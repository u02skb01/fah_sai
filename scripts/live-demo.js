// The live step on stage: a funder locks 10 test USDC and the village gets 3 straight away.
//   node scripts/live-demo.js check   show whether the wallets are ready (sends nothing)
//   node scripts/live-demo.js prep    before the pitch: move test USDC back to FUNDER and approve the escrow
//   node scripts/live-demo.js go      on stage: lock 10 USDC, sign, pay 3 USDC
// Test network only. Uses the wallets in .env. It doesn't change the deployments file.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");
require("dotenv").config({ path: path.join(ROOT, ".env"), quiet: true });
const read = (f) => fs.readFileSync(path.join(ROOT, f));
const json = (f) => JSON.parse(read(f));

const U = (n) => ethers.parseUnits(String(n), 6);
const F = (n) => ethers.formatUnits(n, 6);
const LOCK = U(10);
const KEEP = U(3); // left in VILLAGE when prep moves money back
const MIN_GAS = ethers.parseEther("0.0005");
const EVIDENCE = "evidence/village-a/evidence.json";

const run = json("deployments/arbitrumSepolia.json");
const provider = new ethers.JsonRpcProvider(process.env.ARBITRUM_SEPOLIA_RPC || "https://sepolia-rollup.arbitrum.io/rpc", 421614, { staticNetwork: true });
const signer = (role) => {
  if (!process.env[`${role}_KEY`]) throw new Error(`No ${role}_KEY in .env. Run this on the laptop that holds the test wallets`);
  return new ethers.NonceManager(new ethers.Wallet(process.env[`${role}_KEY`], provider));
};
const funder = signer("FUNDER");
const village = signer("VILLAGE");
const usdc = new ethers.Contract("0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
], provider);
const escrow = new ethers.Contract(run.escrow, json("docs/abi/FahSaiEscrow.json"), provider);
const link = (tx) => `https://sepolia.arbiscan.io/tx/${tx.hash}`;

async function check() {
  const [f, v] = await Promise.all([funder.getAddress(), village.getAddress()]);
  const [fGas, vGas, fUsd, vUsd, allowed] = await Promise.all([
    provider.getBalance(f), provider.getBalance(v), usdc.balanceOf(f), usdc.balanceOf(v), usdc.allowance(f, run.escrow),
  ]);
  const runs = (fUsd < allowed ? fUsd : allowed) / LOCK;
  console.log(`FUNDER   ${F(fUsd)} USDC, ${ethers.formatEther(fGas)} ETH, escrow may take ${F(allowed)} USDC`);
  console.log(`VILLAGE  ${F(vUsd)} USDC, ${ethers.formatEther(vGas)} ETH`);
  const ready = runs > 0n && fGas > MIN_GAS && vGas > MIN_GAS;
  console.log(ready ? `READY for ${runs} live run(s)` : "NOT READY: run prep, or get test USDC from faucet.circle.com");
  return { f, vUsd };
}

async function prep() {
  const { f, vUsd } = await check();
  if (vUsd > KEEP) {
    await (await usdc.connect(village).transfer(f, vUsd - KEEP)).wait();
    console.log(`moved ${F(vUsd - KEEP)} test USDC from VILLAGE to FUNDER`);
  }
  await (await usdc.connect(funder).approve(run.escrow, await usdc.balanceOf(f))).wait();
  await check();
}

async function go() {
  const started = Date.now();
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;
  const guide = "0x" + crypto.createHash("sha256").update(read("docs/residue-guide.md")).digest("hex");
  const plotURI = "https://raw.githubusercontent.com/u02skb01/fah_sai/main/" + EVIDENCE;

  console.log("\n  Funder is locking 10 USDC for Village A, 2027 season...");
  const lock = await escrow.connect(funder).fund(
    await village.getAddress(), LOCK, json(EVIDENCE).plot.plotHash, plotURI, day("2027-01-01"), day("2027-05-31")
  );
  const id = (await lock.wait()).logs
    .map((l) => { try { return escrow.interface.parseLog(l); } catch { return null; } })
    .find((e) => e?.name === "Funded").args.id;
  console.log(`  LOCKED  10 USDC  agreement ${id}\n  ${link(lock)}`);

  console.log("\n  Village picks biochar and signs...");
  const sign = await escrow.connect(village).sign(id, 4, guide); // 4 = biochar
  await sign.wait();
  console.log(`  PAID    3 USDC to the village. 7 USDC stays locked until the season is checked\n  ${link(sign)}`);
  console.log(`\n  Done in ${((Date.now() - started) / 1000).toFixed(1)} seconds`);
  if (process.platform === "win32" && !process.env.NO_OPEN) execFile("cmd", ["/c", "start", "", link(sign)]);
}

const command = { check, prep, go }[process.argv[2]];
if (!command) {
  console.log("Use one of: check, prep, go");
  process.exit(1);
}
command().then(() => setTimeout(() => process.exit(0), 500), (e) => {
  console.error("FAILED:", e.shortMessage || e.message);
  process.exit(1);
});
