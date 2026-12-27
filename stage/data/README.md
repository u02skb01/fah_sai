# stage/data
Real data only, for the offline stage page. Made by `stage/tools` (`npm run snapshot`, `npm run build`, `npm run verify`); do not edit by hand.
- `chain.json`: receipts, contract reads and Kleros case 25, read from Arbitrum Sepolia (test network, test USDC) at 2026-12-26T18:52:52Z.
- `evidence/village-a/`, `evidence/village-b/`: byte-identical copies from the team repo at 26b50b7; their hashes are on chain. The AI note actually sent to case 25 is in `chain.json`, not here.
- `evidence/example-burn/`, `evidence/plot-c/`: evidence lab output (`out/public-burned`, `out/plot-c`, made 26 Dec 2026): public plots with no agreement and no payment. `meta.json` is filled from `analysis.json`.
- `region/region.json`, `region/basemap.png`: evidence lab output (`out/region`, made 26 Dec 2026), copied unchanged.
- `sensor-recorded.json`: the genuine venue sensor log of 26 Dec 2026 (1874 records, 2026-12-26T14:36:15.389Z to 2026-12-26T15:39:01.668Z), indoors; it says nothing about any plot. Gas channels left out.
- `reconciliation.json`: the case-25 evidence (on chain and in the repo) against the figures in the teammate's dashboard mock.
- `manifest.json`: SHA-256 and origin of every file here. `DATA-READY.txt`: when the folder was last built and which files are final.
Built 2026-12-26T18:52:52.217Z (27 Dec 2026, 01:52:52 ICT). Villages, funders and agreements are invented; satellite data is real, 2025 season.
