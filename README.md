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

## On the testnet
Run on Arbitrum Sepolia on 26 December 2026. All 29 transactions are in [`deployments/arbitrumSepolia.json`](deployments/arbitrumSepolia.json).

| Contract | Address |
|---|---|
| Escrow | [`0x7eDE57A7F1370467BE32577C089A7e6875c5f9a8`](https://sepolia.arbiscan.io/address/0x7eDE57A7F1370467BE32577C089A7e6875c5f9a8) |
| Certificate | [`0x001202c28e8d8d0fCeadf1564b70e09BcC546767`](https://sepolia.arbiscan.io/address/0x001202c28e8d8d0fCeadf1564b70e09BcC546767) |
| Market | [`0x961c09F2c472A39035e8D077F0D3FD56EdB4f2A0`](https://sepolia.arbiscan.io/address/0x961c09F2c472A39035e8D077F0D3FD56EdB4f2A0) |

| Step | Village A | Village B |
|---|---|---|
| Funder locks 10 USDC | [tx](https://sepolia.arbiscan.io/tx/0xd517f873f2ad5cf57b8c3448668a090bcef29eb5212c915a431c78a269fb1b57) | [tx](https://sepolia.arbiscan.io/tx/0x9bbca85f843ff7285d45e32e93b088365b1e46fc2b3870cb3c261fee0a316ecb) |
| Village signs, gets 3 USDC | [tx](https://sepolia.arbiscan.io/tx/0x179c839160907066f65dca4c37d5abb0275d20ab4b8e9e590b26b02ccbc37e58) | [tx](https://sepolia.arbiscan.io/tx/0xc9f29c03186c97be056c114636312b4280a0f2d1e2cf49715704c0ef8e612e04) |
| Verifier reports | [clean](https://sepolia.arbiscan.io/tx/0x97ae5b0b1afa158f176a4622e3e8043af99611864c81844dbde562ab4ea04e0c) | [burned](https://sepolia.arbiscan.io/tx/0xd80e9acc8151a5192094a686503652137de2debab411b1266b3c0f2a147f3d6f) |
| Village challenges | | [Kleros case 24](https://sepolia.arbiscan.io/tx/0x0ae0432fcafd18e0b887afb8186e8887201cbebd6b0a98447994f9fea887550c) |
| Settlement | [7 USDC to village, certificate 1](https://sepolia.arbiscan.io/tx/0xd2d7fdf03f09540c65062595d10614b4dc1f642a677b786c3c6c60f2046348ce) | [ruled "Burned", 7 USDC back to funder](https://sepolia.arbiscan.io/tx/0x952a6f3279ff8d50d6f81d69c92db7a4f15148f66cbd357ffb3858bf4907b789) |

Guides: [architecture diagrams](docs/ARCHITECTURE.md) and [Kleros, wallets and dashboard](docs/KLEROS_AND_DASHBOARD.md).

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
- The testnet run covers one clean season and one dispute. The market contract is deployed, but no certificate has been listed, bought or retired on the public testnet.
- We use the Kleros **development** court, whose periods last minutes. In the testnet run, as in rehearsals, **our own test wallet held all three juror votes** and we chose how it voted, so it shows the process working, not an independent verdict.
- The Kleros web app shows our case as "dispute data is not valid", so jurors can't read the question there. See [the guide](docs/KLEROS_AND_DASHBOARD.md#known-problem-the-case-description-does-not-display).
- One trusted verifier wallet submits reports. The dispute step is the check on it.
- The burn rule can miss small or low-heat fires, and other land changes can look like a burn. Conflicting signs are marked "unclear" and need a person. We picked Village B by searching for a clear example, so it says nothing about accuracy.
- If a village burns, the first 30% isn't recovered. The 30/70 split is our assumption.
- The contracts haven't been audited.

## Data
NASA FIRMS (VIIRS S-NPP), Copernicus Sentinel-2 through Element 84 Earth Search, and ESA WorldCover 2021.
