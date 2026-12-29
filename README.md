# Fah Sai (ฟ้าใส, "clear sky")

> 3rd prize, ETHChiangmai & Longevity Hackathon 2026. Built in two days (26 to 27 December) by a team of three.

**Clean air is longevity.** If pollution persists, it could cut the average life in northern Thailand by 2.7 years ([AQLI 2025](https://aqli.epic.uchicago.edu/files/Thailand%20FactSheet_2025_FINAL.pdf), 2023 data). Crop burning is one source of that smoke, and we pay villages to stop it.

City residents, hotels and wellness businesses pay village groups not to burn crop residue. Satellites check the fields, an escrow contract pays, Kleros jurors settle disputes, and the funder gets a Clean Air Certificate.

**[Try the portal online](https://claude.ai/artifact/84SDfJzf6NA97MWGayQWRY)** · [Kleros case 25](https://dev--kleros-v2-testnet.netlify.app/#/cases/25) · [Escrow contract](https://sepolia.arbiscan.io/address/0x3026982b5c236d6894A14659d6FDda6BA727297c)

![Fah Sai portal: before and after satellite images of Village B with a burn mark, 7 USDC returned to the funder, and the dispute ruled burned](docs/images/portal-village-b.png)

*Real satellite images, invented village, simulated payment. Transaction links open our test run on another field.*

> **Early prototype, test network only.** The satellite data is real. The villages, funders and agreements are invented, and the money has no value. A Clean Air Certificate records checked plots and dates. It is not a carbon credit or a health claim.

## The system in three layers
```mermaid
flowchart TB
  subgraph HW["HARDWARE LAYER: sees"]
    SAT["Satellites<br/>field images, fire points"]
    AIR["Our own air sensor<br/>PM2.5, PM10, temperature,<br/>humidity, gases (TVOC)"]
  end
  subgraph AI["AI LAYER: checks"]
    ENG["AI engine + fixed rules<br/>compare the evidence, recommend"]
  end
  OP(["A person decides<br/>what to report"])
  subgraph CH["CHAIN LAYER: pays"]
    ESC["Escrow contract<br/>holds the money"]
    KLE["Kleros jurors<br/>settle disputes"]
    PAY["Payout<br/>clean: village paid<br/>burned: rest back to funder"]
  end
  SAT --> AI
  AIR -.->|"context only"| AI
  AI --> OP --> CH
  ESC <-->|"if challenged"| KLE
  ESC --> PAY
  classDef hw fill:#d5f5ec,stroke:#1f9d84,color:#10302a
  classDef ai fill:#ffe6c7,stroke:#e08a1e,color:#3a2408
  classDef ch fill:#dfe5ff,stroke:#4a63d8,color:#141d4a
  classDef person fill:#ffffff,stroke:#666666,color:#222222
  class SAT,AIR hw
  class ENG ai
  class ESC,KLE,PAY ch
  class OP person
  style HW fill:none,stroke:#1f9d84
  style AI fill:none,stroke:#e08a1e
  style CH fill:none,stroke:#4a63d8
```

*This is the design. Today each layer runs on its own: the testnet run used the fixed rules, the AI engine runs on a stand-in program, and the air sensor feeds the portal's live strip, not the AI engine.* More detail: [architecture diagrams](docs/ARCHITECTURE.md).

**We built the air sensor.** Here it is running at the hackathon:

![Our air sensor wired to an Arduino board, with live PM2.5 on a laptop: median 13 µg/m³ in a room with an air purifier, 30 µg/m³ outside the venue](docs/images/air-station.jpg)

*Real readings from one prototype, not calibrated against a reference instrument. [How it works](station/README.md).*

## How it works
1. **Fund:** a funder locks test USDC in the escrow.
2. **Choose and sign:** the village sees the [residue guide](docs/residue-guide.md), picks an alternative to burning, signs, and gets 30%.
3. **Check:** `verifier/check.js` looks for NASA fire points and Sentinel-2 burn scars, and saves an evidence file with images.
4. **Settle:** if the season was clean, the village gets the other 70% and the funder gets a certificate. If it burned, the 70% goes back to the funder.
5. **Dispute:** whoever loses from the report can challenge it. Kleros jurors decide using the [dispute policy](docs/dispute-policy.md).

Fixed rules decide the result. A local AI model can introduce the evidence to jurors in the voice of a TV lawyer, while the code writes the facts (`verifier/explain.js`). It doesn't decide anything and can't move money.

In the portal, the AI engine goes further: it compares images, fire points, plant health and air quality, and weighs other causes such as a neighbour's fire or ploughing. It only recommends. A person, the operator, decides what to report.

## See it
| What | Open it |
|---|---|
| **Portal:** Village A gets paid, Village B goes to dispute | [Open it online](https://claude.ai/artifact/84SDfJzf6NA97MWGayQWRY), or open `mock-ui/index.html?station=off` from this repo. No setup needed. Follow the [portal demo script](docs/PORTAL_DEMO.md) |
| **Stage view:** four-scene presentation | `cd stage && node serve.mjs`, then open `http://127.0.0.1:4173/` |
| **AI engine:** compares images, fire points, plant health and air quality | [How it works](ai-engine/README.md) |
| **Air station:** PM2.5, PM10, temperature, humidity and gases (TVOC) from a physical sensor, every 2 seconds. It also estimates CO2 and formaldehyde from the TVOC reading | [Set it up](station/README.md), then open the portal without `?station=off` |

**What is real:** the satellite and air-quality data, the test-network transactions and Kleros case 25. **What is simulated:** payments in the portal, and its AI steps, which run on a stand-in program. The Claude connection is built but hasn't been run. The portal's fields are different from the fields in the testnet run below.

## The two demo villages
These are the fields used in the testnet run.

| | Satellite evidence | Expected ending |
|---|---|---|
| Village A | No fire points, no burn scar | Village paid in full, certificate issued |
| Village B | Fire point on 12 March 2025, burn scar found on the plot | Village disputes, jurors decide |

## On the testnet
Run on Arbitrum Sepolia on 26 December 2026. All 23 transactions, including the two pieces of evidence added after the ruling, are in [`deployments/arbitrumSepolia.json`](deployments/arbitrumSepolia.json).

| Contract | Address |
|---|---|
| Escrow | [`0x3026982b5c236d6894A14659d6FDda6BA727297c`](https://sepolia.arbiscan.io/address/0x3026982b5c236d6894A14659d6FDda6BA727297c) |
| Certificate | [`0xEF1a192900F1434D68028DCb567B72D3a9D3fBBF`](https://sepolia.arbiscan.io/address/0xEF1a192900F1434D68028DCb567B72D3a9D3fBBF) |
| Market | [`0xbAB95Ae51B1Bd485ef75b1eF0FD12c1d98C99492`](https://sepolia.arbiscan.io/address/0xbAB95Ae51B1Bd485ef75b1eF0FD12c1d98C99492) |

| Step | Village A | Village B |
|---|---|---|
| Funder locks 10 USDC | [tx](https://sepolia.arbiscan.io/tx/0xcb139fc885e8426878e415b6352e2ca1154dbc6633fdd69e95ef8e6c6c03946a) | [tx](https://sepolia.arbiscan.io/tx/0x5fc5eccf5c708abd36f9a84ca080411caf81f2132fa44aaa34df8cff539bc561) |
| Village signs, gets 3 USDC | [tx](https://sepolia.arbiscan.io/tx/0xfc3f477dd67eaa6c60f8ab9e3811073edebffcfd6a9dd9e1b2cef045e95be707) | [tx](https://sepolia.arbiscan.io/tx/0xf423ae7491249f434bd4f2ccd1407a62fbe4ea01ab99b46cf9a27e74f1a377e4) |
| Verifier reports | [clean](https://sepolia.arbiscan.io/tx/0xc7137e913432159f33a2db046cc0c01138561a9beac19ce01c13ebbaba2a7e3a) | [burned](https://sepolia.arbiscan.io/tx/0xc2286c8cab6b63db7ce840322a2e040271e6bcbdc336e9c5cbde79fdd448f893) |
| Village challenges | | [Kleros case 25](https://sepolia.arbiscan.io/tx/0x107408b71a552479b01a1c10cb14bc914867440d7d4c365dca3b128ec6953a37) |
| Settlement | [7 USDC to village, certificate 1](https://sepolia.arbiscan.io/tx/0xfe4e3945f6d9e24999025e32fa4d6dede86687cf2a03b7311fd5a0a72985593c) | [ruled "Burned", 7 USDC back to funder](https://sepolia.arbiscan.io/tx/0x5080cf373e97cc3eed2deaa02c450fc52a3876c77515fb242b57d33cb84582d3) |

See the case in the Kleros web app: [case 25](https://dev--kleros-v2-testnet.netlify.app/#/cases/25).

Guides: [architecture diagrams](docs/ARCHITECTURE.md), [Kleros, wallets and dashboard](docs/KLEROS_AND_DASHBOARD.md), the [demo script](docs/DEMO.md) and the [portal demo script](docs/PORTAL_DEMO.md).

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

`wallets` writes new test keys to `.env`, which is never committed. Transactions are saved in `deployments/arbitrumSepolia.json`, and steps already recorded there are skipped, so move that file aside for a fresh run.

`node scripts/live-demo.js check` shows whether the wallets are ready for the live step in the demo. `node verifier/explain.js village-b` writes the AI note and needs [Ollama](https://ollama.com) with `gemma3:4b`.

## Folders
- `contracts/`: escrow, certificate and USDC marketplace
- `verifier/`: satellite check and AI note
- `evidence/`: public evidence for the demo villages
- `scripts/`: testnet run and live demo step
- `test/`: contract tests
- `deployments/`: contract addresses and every testnet transaction
- `mock-ui/`: the portal
- `ai-engine/`, `ai-engine-data/`: evidence assessment and the data it uses
- `station/`: air sensor firmware and the laptop service that reads it
- `stage/`: presentation view, works offline
- `evidence-lab/`: the satellite rule with pictures, tried on public plots
- `qa/`, `verifier-diff/`: test records
- `docs/`: residue guide, dispute policy, demo script, guides and contract ABIs
- `HANDOFF.md`: working notes for the team

## Known limits
- The testnet run covers one clean season and one dispute. The market contract is deployed, but no certificate has been listed, bought or retired on the public testnet.
- We use the Kleros **development** court, whose periods last minutes. In the testnet run, as in rehearsals, **our own test wallet held all three juror votes** and we chose how it voted, so it shows the process working, not an independent verdict.
- The satellite images and the AI note on case 25 were added **after** the ruling. At the time of the vote the case had the evidence file only. The note on the case is an earlier, plain version of the one now in the repo.
- An earlier run (`deployments/arbitrumSepolia-run1.json`, case 24) didn't display in the Kleros web app because the policy link wasn't on IPFS. Case 25 does.
- One trusted verifier wallet submits reports. The dispute step is the check on it.
- The burn rule can miss small or low-heat fires, and other land changes can look like a burn. Conflicting signs are marked "unclear" and need a person. We picked Village B by searching for a clear example, so it says nothing about accuracy.
- If a village burns, the first 30% isn't recovered. The 30/70 split is our assumption.
- The air sensor shows the air where it stands. It can't say who burned, and it never affects a payment.
- The contracts haven't been audited.

## Data
NASA FIRMS (VIIRS S-NPP), Copernicus Sentinel-2 through Element 84 Earth Search, and ESA WorldCover 2021. Air quality in the portal: OpenAQ.
