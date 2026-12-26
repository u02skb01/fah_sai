# Handoff: read this first

Updated 26 December 2026. Submission closes around 08:00 on 27 December. Aim for 07:00.

## State
- Contracts done, 19 tests pass. Don't change them without a careful review.
- Evidence is ready for Village A (clean) and Village B (burned).
- `scripts/testnet.js` ran both lifecycles from start to finish on a private copy of Arbitrum Sepolia. **The public testnet run is done** (README, "On the testnet"). Village A paid, Village B refunded after Kleros case 25.

## Testnet run: done
- Don't edit the evidence files or `docs/residue-guide.md`. Their hashes are on chain.
- Addresses and transaction links are in `deployments/arbitrumSepolia.json`. The deploy and season commands skip what is already done.

**Policy:** the live case reads the IPFS copy of `docs/dispute-policy.md`. If the policy changes, upload it again, update `policyURI` in `scripts/testnet.js` and redeploy.

## Traps
- On this Windows PC, Smart App Control blocks Hardhat's local chain. Leave it on. `npx hardhat compile` works. Run tests in Docker (`node:24-slim`).
- Kleros's development court can mark a case as ruled even if our escrow ran out of gas. The script sends extra gas, and `settleRuling(id)` recovers the money if it still happens.
- Kleros staking closes while jurors are being drawn. If `b` says so, wait 10 minutes.
- The Kleros step from phase 0 to 1 needs Arbitrum's own features, so it fails on a plain local copy.
- Never print or commit `.env`. Exact plot locations are in `data/private/`, which is ignored.
- Commit with the GitHub no-reply address set in this repo.

## Next
1. Dashboard: map, escrow timeline, evidence images, certificate buy and retire, air quality panel.
2. Pitch opening: "Is this fog?" photo, then the reveal with air quality figures and the live sensor.
3. ~~AI evidence note~~ done: `verifier/explain.js`. The note on case 25 was sent after the ruling.
4. Sensor readings to the dashboard and `flagReview`.
5. Thai residue guide, checked by a Thai speaker. If it changes, deploy again and redo the testnet run.
6. Devfolio text and a backup video.

## Say this honestly in the demo
- The villages are invented and the satellite data is real.
- If our own test wallet holds the juror votes, say so.
- Mark anything simulated as simulated.
