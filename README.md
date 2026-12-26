# Fah Sai (ฟ้าใส, "clear sky")

City residents, hotels and wellness businesses pay village groups not to burn crop residue. Satellites check the fields, an escrow contract pays, Kleros jurors settle disputes, and the funder gets a Clean Air Certificate.

Built at the ETHChiangmai & Longevity Hackathon, 26 to 27 December 2026.

> **Early prototype, test network only.** The satellite data is real. The villages, funders and agreements are invented, and the money has no value. A Clean Air Certificate records checked plots and dates. It is not a carbon credit or a health claim.

## How it works
1. **Fund:** a funder locks test USDC in the escrow.
2. **Choose and sign:** the village sees the [residue guide](docs/residue-guide.md), picks an alternative to burning, signs, and gets 30%.
3. **Check:** `verifier/check.js` looks for NASA fire points and Sentinel-2 burn scars, and saves an evidence file with images.
4. **Settle:** if the season was clean, the village gets the other 70% and the funder gets a certificate. If it burned, the 70% goes back to the funder.
5. **Dispute:** whoever loses from the report can challenge it. Kleros jurors decide using the [dispute policy](docs/dispute-policy.md).

Fixed rules decide the result. AI will only explain evidence and flag unclear cases. It can't move money.

## The two demo villages

| | Satellite evidence | Expected ending |
|---|---|---|
| Village A | No fire points, no burn scar | Village paid in full, certificate issued |
| Village B | Fire point on 12 March 2025, burn scar on 93.5% of the plot | Village disputes, jurors decide |

## Run it
Needs Node 24.

```
npm install
npx hardhat test
node scripts/testnet.js wallets
node scripts/testnet.js balances
node scripts/testnet.js split
node scripts/testnet.js deploy
node scripts/testnet.js a
node scripts/testnet.js b
node scripts/testnet.js dispute
```

`wallets` writes new test keys to `.env`, which is never committed. Transactions are saved in `deployments/arbitrumSepolia.json`.

## Folders
- `contracts/`: escrow, certificate and USDC marketplace
- `verifier/`: satellite check
- `evidence/`: public evidence for the demo villages
- `scripts/`: testnet run
- `docs/`: residue guide and dispute policy

## Known limits
- Nothing is on the public testnet until `deployments/arbitrumSepolia.json` exists. So far both lifecycles have run on a private copy of Arbitrum Sepolia, with a stand-in for Kleros's random number.
- We use the Kleros **development** court, whose periods last minutes. In our rehearsals **our own test wallet held all three juror votes**, so it shows the process working, not an independent verdict.
- One trusted verifier wallet submits reports. The dispute step is the check on it.
- The burn rule can miss small or low-heat fires, and other land changes can look like a burn. Conflicting signs are marked "unclear" and need a person. We picked Village B by searching for a clear example, so it says nothing about accuracy.
- If a village burns, the first 30% isn't recovered. The 30/70 split is our assumption.
- The contracts haven't been audited.

## Data
NASA FIRMS (VIIRS S-NPP), Copernicus Sentinel-2 through Element 84 Earth Search, and ESA WorldCover 2021.
