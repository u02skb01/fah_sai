# Fah Sai demo plan

Draft. Assumes about 3 minutes on stage; adjust to the real slot.

## Where things stand

| Piece | State |
|---|---|
| Contracts and one full run on Arbitrum Sepolia | Done |
| Kleros ruling (case 24) | Done, but the question doesn't display in the web app |
| Website / dashboard | **Not in the repo yet.** A teammate is working on it |
| Slides | Not started |
| Air sensor | Nothing in the repo |
| Certificate sale and retirement | Tested locally, not yet run on the testnet |

There is no Fah Sai website yet. Today you interact with it through the script, the explorer links and the Kleros web app.

## Stage script (3 minutes)

| Time | Show | Say |
|---|---|---|
| 0:00 | "Is this fog?" photo | Burning season smoke looks like fog |
| 0:20 | The problem | Villages burn residue because it is the cheapest way to clear a field. Fah Sai pays them not to |
| 0:40 | Architecture slide | Funder locks money, satellites check, escrow pays, jurors settle disputes |
| 1:00 | Dashboard: Village A | No fire point, no burn scar. Village paid in full, funder gets a certificate |
| 1:30 | Dashboard: Village B images, before and after | Fire point on 12 March 2025, burn scar on 93.5% of the plot |
| 2:00 | Kleros case 24, Votes tab | The village disagreed. Jurors ruled, and the escrow refunded the funder |
| 2:25 | **Live:** buy and retire certificate 1 | A hotel buys the certificate and retires it in its name |
| 2:50 | Limits and next steps | Test network, invented villages, real satellite data |

If the dashboard isn't ready, replace its parts with the evidence images and the transaction links in the README.

## What is live and what is recorded

- **Recorded:** funding, reports, the dispute. A dispute takes 25 to 60 minutes, so it can't run on stage. Say "we ran this earlier today".
- **Live:** reading the chain in the dashboard, and buying and retiring the certificate.

## The live wallet step

Needs the dashboard buttons (or a small script, not written yet).

**Before going on stage**
1. Use a separate browser profile with only test wallets. Install MetaMask and add Arbitrum Sepolia (chain ID 421614).
2. **Buyer:** a new wallet with a little Arbitrum Sepolia ETH and test USDC from [faucet.circle.com](https://faucet.circle.com).
3. **Seller:** whoever holds the FUNDER key imports it privately and lists certificate 1 (approve, then list). Never show the key on screen.

**On stage**
1. Switch to the buyer wallet.
2. Approve the USDC, then buy.
3. Retire it with a name such as "Demo Hotel".
4. Open the transaction on `sepolia.arbiscan.io`.

Retiring works **once**. Rehearsing it uses up certificate 1, so rehearse up to the wallet confirmation and cancel. A second certificate needs another clean season.

## Testing on devices

Do this on the actual presentation laptop and one phone:

- [ ] Dashboard loads on venue Wi-Fi and on a phone hotspot
- [ ] Both villages, images and links show
- [ ] Kleros case 24 opens
- [ ] Wallet connects and is on Arbitrum Sepolia
- [ ] Text is readable on the projector

For phones, the dashboard has to be hosted (GitHub Pages works). Wallet buttons on a phone need the MetaMask in-app browser.

**Sensor:** show it only if it really produces readings at the venue. It never moves money. Label any sample data "simulated".

## Backup

Record the whole demo as a video, including the live step on a rehearsal setup if possible. Keep it on the laptop, with screenshots of case 24 and the dashboard. If a transaction hangs for more than 20 seconds, switch to the video.

## Slides

1. "Is this fog?" photo
2. The problem, with sourced air quality figures
3. How it works (from [ARCHITECTURE.md](ARCHITECTURE.md))
4. Demo
5. Why Kleros
6. Limits and next steps

## Say this out loud

- The villages are invented and the satellite data is real.
- Our own test wallet held all three juror votes.
- A certificate is not a carbon credit or a health claim.

## Likely questions

| Question | Answer |
|---|---|
| Why blockchain? | The money is locked before the season and released by published rules, and anyone can check it |
| Who decides if it burned? | Fixed satellite rules first, Kleros jurors if challenged |
| Can the satellite miss fires? | Yes, small or low-heat ones. Unclear cases need a person |
| Is AI deciding payment? | No. No AI is used in the current result |
| Is the contract audited? | No. It is a prototype |

## Order of work before 07:00

1. Fix the Kleros case text and redeploy, if we are doing it (new addresses and certificate)
2. Connect the dashboard
3. Add buy and retire
4. Slides
5. Rehearse twice, then record the video
6. Devfolio text and submit
