# Handoff: read this first

Updated 26 December 2026. Submission closes around 08:00 on 27 December. Aim for 07:00.

## State
- Contracts done, 19 tests pass. Don't change them without a careful review.
- Evidence is ready for Village A (clean) and Village B (burned).
- `scripts/testnet.js` ran both lifecycles from start to finish on a private copy of Arbitrum Sepolia. **Nothing is on the public testnet yet.**

## Next: testnet run
1. `node scripts/testnet.js balances`. VERIFIER needs about 0.02 Arbitrum Sepolia ETH. If it holds plain Sepolia ETH instead, run `node scripts/testnet.js bridge` once. Then `node scripts/testnet.js split` shares it with the others. FUNDER needs 20 test USDC from faucet.circle.com.
2. Check that these open in a browser, because the contracts store links to them: `evidence/village-a/evidence.json`, `evidence/village-b/evidence.json` and `docs/dispute-policy.md` under `https://raw.githubusercontent.com/u02skb01/fah_sai/main/`.
3. Don't edit the evidence files or `docs/residue-guide.md` after deployment. Their hashes go on chain.
4. Run `deploy`, then `a`, `b` and `dispute`, one at a time. Each can be run again if it stops. `a` waits 5 minutes. `dispute` takes roughly 25 to 60 minutes.
5. Commit `deployments/arbitrumSepolia.json`, then update "Known limits" in the README.

## Traps
- On this Windows PC, Smart App Control blocks Hardhat's local chain. Leave it on. `npx hardhat compile` works. Run tests in Docker (`node:24-slim`).
- Kleros's development court can mark a case as ruled even if our escrow ran out of gas. The script sends extra gas, and `settleRuling(id)` recovers the money if it still happens.
- Kleros staking closes while jurors are being drawn. If `b` says so, wait 10 minutes.
- The Kleros step from phase 0 to 1 needs Arbitrum's own features, so it fails on a plain local copy.
- Never print or commit `.env`. Exact plot locations are in `data/private/`, which is ignored.
- Commit with the GitHub no-reply address set in this repo.

## After that
1. Dashboard: map, escrow timeline, evidence images, certificate buy and retire, air quality panel.
2. Pitch opening: "Is this fog?" photo, then the reveal with air quality figures and the live sensor.
3. AI evidence note. It explains the result and never decides payment.
4. Sensor readings to the dashboard and `flagReview`.
5. Thai residue guide, checked by a Thai speaker. If it changes, deploy again.
6. Devfolio text and a backup video.

## Say this honestly in the demo
- The villages are invented and the satellite data is real.
- If our own test wallet holds the juror votes, say so.
- Mark anything simulated as simulated.
