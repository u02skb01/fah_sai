# Kleros, wallets and connecting the dashboard

Test network only. The money has no value and the villages are invented. See also the [architecture diagrams](ARCHITECTURE.md).

## 1. Kleros in plain words

Kleros is a court run by smart contracts. Our verifier says "burned" or "not burned". If the side that loses disagrees, it pays a fee, and randomly drawn jurors decide. Our escrow then pays whoever the jurors chose.

| Term | Meaning |
|---|---|
| PNK | The token jurors stake to be eligible. More stake, more chance of being drawn |
| Court | A pool of jurors. We use the General Court (ID 1) |
| Arbitration fee | ETH paid by the challenger. Here 0.0000003 test ETH (3 jurors) |
| Commit and reveal | Jurors first submit a hidden vote, then reveal it, so they can't copy each other |
| Appeal | A time window to ask for a new round with more jurors |
| Ruling | 1 = not burned (village paid), 2 = burned (funder refunded), 0 = refused (the report stands) |

A case moves through four periods, then execution:

| Period | Length on this devnet | What happens |
|---|---|---|
| Evidence | 2 min | Files are submitted |
| Commit | 4 min | Hidden votes |
| Vote | 4 min | Votes revealed |
| Appeal | 10 min | Anyone can fund an appeal |
| Execution | | The ruling is sent to the escrow |

A period can end early. Someone has to send a transaction to move the case on, and our `dispute` command does that. Before the draw, Kleros also waits for a random number, which can take up to 30 minutes.

**This is the development court.** It is for testing. In our run, our own wallet held all three juror votes, so it shows the process working, not an independent verdict.

## 2. Where the Kleros parts are

| What | Where |
|---|---|
| Opening a case | `challenge` in [`contracts/FahSaiEscrow.sol`](../contracts/FahSaiEscrow.sol) |
| Receiving the ruling | `rule`, and `settleRuling` as a fallback, same file |
| Interfaces | [`contracts/interfaces/IKleros.sol`](../contracts/interfaces/IKleros.sol) |
| Kleros addresses and ABIs | [`scripts/kleros-devnet.json`](../scripts/kleros-devnet.json) |
| Staking, evidence, voting | `stake`, `villageB` and `dispute` in [`scripts/testnet.js`](../scripts/testnet.js) |
| Case text and juror count | `deploy` in `scripts/testnet.js` |
| Rules for jurors | [`docs/dispute-policy.md`](dispute-policy.md) |
| Our case | [Kleros devnet case 25](https://dev--kleros-v2-testnet.netlify.app/#/cases/25) |

In the web app, look at the **Evidence** and **Votes** tabs. No wallet connection is needed to read them.

### The juror policy is on IPFS

Kleros only accepts an IPFS policy link. Ours is `/ipfs/bafkreigfzu2ctaxedq4dysxvbxxkaviommyl2mcyt3a24r2rq6iswvzamm`, a copy of [`dispute-policy.md`](dispute-policy.md). Editing the file on GitHub does not change that copy. A new version has to be uploaded again, then deployed again.

Our first run (case 24) used a GitHub link, so its description did not display.

### The AI note

`node verifier/explain.js village-b` asks a local model (Ollama, `gemma3:4b`) for an opening and a closing in the voice of a TV lawyer. The code writes the facts between them, and saves [`ai-note.md`](../evidence/village-b/ai-note.md). Someone reads it, then `node scripts/testnet.js note` sends it to the case as evidence. It rejects model lines that contain digits, "guilty" or "burned", but that doesn't catch every slant, so the read matters. Set `NOTE_SEED` to another number for a different draft.

The note on case 25 is the earlier, plain version. The file in the repo is the new one.

The note on case 25 was added **after the votes and the ruling**, so it did not influence them.

The before and after images are shown in the case's Evidence tab (`node scripts/testnet.js images`, which `b` now runs itself). On case 25 they were also added after the ruling.

## 3. How to test it

**Contract tests** (no wallet, no testnet, uses a stand-in for Kleros). Needs Node 24:

```
npm install
npx hardhat test
```

19 tests should pass. The dispute tests are under "Lifecycle B" in [`test/escrow.test.js`](../test/escrow.test.js). On Windows with Smart App Control, run them in Docker (`node:24-slim`) instead.

**Look at the real run:** open case 25 above, or the transaction links in the [README](../README.md#on-the-testnet).

**Run your own copy on the testnet:**

1. First move `deployments/arbitrumSepolia.json` somewhere else. Otherwise the script reuses our contracts, and your wallet is not their verifier. Don't commit that change.
2. `node scripts/testnet.js wallets` makes four new test wallets in `.env`.
3. Send about 0.02 Arbitrum Sepolia ETH to VERIFIER and 20 test USDC ([faucet.circle.com](https://faucet.circle.com)) to FUNDER.
4. Run `balances`, `split`, `deploy`, `a`, `b`, `dispute`, one at a time.

## 4. Wallets

These are public addresses. The private keys are only in `.env` on the machine that ran the demo. **Never put a key in the repo, the dashboard code or a chat.**

| Role | Address | What it does | USDC after the run |
|---|---|---|---|
| VERIFIER | `0x3b129Ea9264C27356610eA1DeA94aE6DFE1f1442` | Deploys, reports results, submits evidence | 0 |
| FUNDER | `0xfBc5593fD787c2fF27d2230F8fCE9387b7B4C446` | Locks USDC, owns certificate 1 | 14 |
| VILLAGE | `0xe9eE6E22B5d928f1473C2AB51b102E74f4AAaA8D` | Signs, gets paid, challenges | 26 |
| JUROR | `0x4b59e8c7fE7F35928d264d29360a5AF852682683` | Our test juror | 0 |

## 5. The whole process

| Step | Who | Contract call | Village A | Village B |
|---|---|---|---|---|
| 1. Check satellite data | us, off chain | `verifier/check.js` | clean | burned |
| 2. Lock 10 USDC | Funder | `fund` | done | done |
| 3. Sign, get 3 USDC | Village | `sign` | done | done |
| 4. Report | Verifier | `report` | clean | burned |
| 5. Challenge | Village | `challenge` | no | case 25 |
| 6. Settle | Anyone, or Kleros | `finalize` or `rule` | 7 to village, certificate 1 | 7 to funder |

The demo seasons are January to May 2025, so the satellite data already existed when the agreements were made.

## 6. Connecting the dashboard

**Reading needs no wallet, no keys and no backend.**

| Setting | Value |
|---|---|
| Chain ID | 421614 (`0x66eee`) |
| RPC | `https://sepolia-rollup.arbitrum.io/rpc` |
| Explorer | `https://sepolia.arbiscan.io` |
| Test USDC (6 decimals) | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` |
| Repo files | `https://raw.githubusercontent.com/u02skb01/fah_sai/main/` |

**Load the contract addresses from `deployments/arbitrumSepolia.json`** instead of typing them in. They will change if we deploy again. The ABIs are in [`docs/abi/`](abi/).

### Working starting point

Save as `index.html` and open it:

```html
<!doctype html>
<meta charset="utf-8">
<title>Fah Sai</title>
<pre id="out">Loading...</pre>
<script type="module">
import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6/dist/ethers.min.js";

const REPO = "https://raw.githubusercontent.com/u02skb01/fah_sai/main/";
const STATUS = ["None", "Funded", "Active", "Reported", "Disputed", "Paid", "Refunded", "Cancelled"];
const json = async (path) => (await fetch(REPO + path)).json();

const run = await json("deployments/arbitrumSepolia.json");
const provider = new ethers.JsonRpcProvider("https://sepolia-rollup.arbitrum.io/rpc");
const escrow = new ethers.Contract(run.escrow, await json("docs/abi/FahSaiEscrow.json"), provider);

const lines = [];
for (const village of ["village-a", "village-b"]) {
  const a = await escrow.agreement(run[village].agreement);
  const evidence = await json(`evidence/${village}/evidence.json`);
  lines.push(`${evidence.plot.name}: ${STATUS[Number(a.status)]}, ${ethers.formatUnits(a.amount, 6)} USDC, satellite says ${evidence.result}`);
}
document.getElementById("out").textContent = lines.join("\n");
</script>
```

### Where each panel gets its data

| Panel | Source |
|---|---|
| Agreement status and amounts | `escrow.agreement(id)`, IDs 1 and 2 |
| Escrow timeline and links | `tx` list in the deployments JSON (`label`, `link`) |
| Evidence | `evidence/village-a/evidence.json` (and `village-b`) |
| Images | `before.png` and `after.png` in the same folder |
| AI note | `evidence/village-b/ai-note.md`, shown with its "not proof" label |
| Certificate | `certificate.record(1)` and `certificate.ownerOf(1)` |
| Market listing | `market.listings(1)`, where price 0 means not listed |
| Dispute | `run["village-b"].dispute` and `.ruling`, plus a link to the Kleros case |
| Map | **Approximate area only** (Chiang Mai province). Exact plot locations are private and not in the repo |
| Air quality and sensor | **Nothing built yet.** Label any sample data "simulated" |

### Buy and retire a certificate

These send transactions, so the user needs a browser wallet such as MetaMask on Arbitrum Sepolia, with a little test ETH.

```js
const browser = new ethers.BrowserProvider(window.ethereum);
await browser.send("wallet_switchEthereumChain", [{ chainId: "0x66eee" }]); // add the network in the wallet first
const signer = await browser.getSigner();
```

| Action | Who | Calls, in order |
|---|---|---|
| List for sale | Certificate owner (FUNDER) | `certificate.approve(market, 1)`, then `market.list(1, price)` |
| Buy | Any wallet with test USDC | `usdc.approve(market, price)`, then `market.buy(1, price)` |
| Retire | New owner | `certificate.retire(1, "Name of hotel")` |

Price is in USDC units: `ethers.parseUnits("5", 6)`. After each call, `await tx.wait()`.

Selling certificate 1 is covered by the contract tests but **has not been done on the public testnet**. Listing it needs the FUNDER wallet, so that step stays with whoever holds that key. Retiring can't be undone.

The dashboard should **not** report results, sign for a village or challenge. Those need the demo wallets.

### Wording to keep

- "Test network only" should be visible.
- The villages are invented and the satellite data is real.
- A certificate records checked plots and dates. It is not a carbon credit or a health claim.
