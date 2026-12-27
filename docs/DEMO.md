# Fah Sai: 3-minute demo

3 minutes to present, 2 minutes of questions. The script below ends at 2:45, so there are 15 seconds spare.

**One step is live:** a funder locks 10 test USDC and the village gets 3 straight away. It took 9 seconds in rehearsal. Everything else already happened on the testnet, because a Kleros case takes 25 to 60 minutes.

## On stage

| Time | Show | Say |
|---|---|---|
| 0:00 | Slide 1: photo | "This is the view flying into Chiang Mai. Hands up for fog. Hands up for smoke." |
| 0:08 | Slide 2, hold up the sensor | "It's smoke. In March, one station north of Chiang Mai hit 17 times the WHO daily guideline. This sensor shows the air in this room right now." |
| 0:22 | Slide 3: health | "This is a longevity problem. People in the north could lose 2.7 years of life to this air. And where air got cleaner, older women had about 20% lower dementia risk." |
| 0:37 | Slide 4: Fah Sai | "Most longevity products help one person cope with bad air. Fah Sai, Thai for clear sky, goes to the source: we pay farmers not to burn." |
| 0:45 | Slide 5: how it works | "A hotel locks the money. The village gets 30% when it signs. Satellites check the field. If it stayed clean, the other 70% is paid. If the village disagrees, jurors decide." |
| 1:00 | **Terminal, live step** | "This is live. A funder is locking 10 test dollars. The village signs, and 3 arrive straight away. The other 7 stay locked until the season is checked." |
| 1:25 | Dashboard: Village A | "This village didn't burn. It was paid in full." |
| 1:35 | Dashboard: Village B | "Real satellite images, ten days apart. A fire was detected on 12 March, and our check found a burn scar on the plot." |
| 1:55 | Kleros case 25: Evidence, then Votes | "The village disputed it, so it went to Kleros. The case shows the satellite images. The ruling: burned, and the contract refunded the funder. We ran this earlier, and our own wallet cast the votes." |
| 2:25 | Slide 7: the ask | "Burning peaks in March. We want one village, one hotel and one university to test whether paying works, and what it does to the air. If it does, any region can run its own. Clear sky is a longevity product. Thank you." |

Two people is easier: one talks, one clicks. **Stop on slide 7.** The slides after it are for questions. Slide 6 is the backup for the dashboard.

## If you play a recording instead

Record 1:00 to 2:25 as four screen clips: the `go` command and its transaction, Village A, Village B, Kleros case 25. Join them into one 85-second video.

- Run `prep` before you press record, and `go` while recording. Don't cut or speed up the `go` clip.
- Change "This is live" to "This is a real transaction on Arbitrum's test network, recorded earlier".
- Record the screen without sound and talk over it on stage, or add a voice for the submission copy.
- Hide `.env`, other tabs, bookmarks and notifications.
- Keep the video file on the laptop, not only online.

## The live step

Run it on the laptop that holds `.env`, from the project folder. No MetaMask needed.

| When | Command | What it does |
|---|---|---|
| Any time | `node scripts/live-demo.js check` | Shows balances and says READY or NOT READY. Sends nothing |
| 10 minutes before | `node scripts/live-demo.js prep` | Moves test USDC back to the funder and approves the escrow |
| On stage | `node scripts/live-demo.js go` | Locks 10, pays 3, then opens the transaction in the browser |

Each `go` uses 10 USDC, and 7 of it stays locked. When `check` says NOT READY, get 20 more test USDC for FUNDER from [faucet.circle.com](https://faucet.circle.com) (choose Arbitrum Sepolia), then run `prep`.

**If nothing happens within 20 seconds,** say "the test network is slow" and move to the dashboard. Don't run it again on stage.

## Wallets

| Role | Address | Needed for |
|---|---|---|
| FUNDER | `0xfBc5593fD787c2fF27d2230F8fCE9387b7B4C446` | Live step: at least 10 USDC and a little test ETH |
| VILLAGE | `0xe9eE6E22B5d928f1473C2AB51b102E74f4AAaA8D` | Live step: a little test ETH |
| VERIFIER | `0x3b129Ea9264C27356610eA1DeA94aE6DFE1f1442` | Nothing on stage |
| JUROR | `0x4b59e8c7fE7F35928d264d29360a5AF852682683` | Nothing on stage |

Kleros needs no wallet on stage: you only read a finished case. Never open `.env` while the screen is shared.

## Tabs to open first, in this order

1. Slides, on slide 1
2. Terminal in the project folder, large text, with the `go` command typed but not run
3. Dashboard
4. [Kleros case 25](https://dev--kleros-v2-testnet.netlify.app/#/cases/25)

## Checklist

- [ ] `check` says READY on the venue Wi-Fi, and again on a phone hotspot
- [ ] Dashboard shows both villages
- [ ] Case 25 opens and shows the images and votes
- [ ] Sensor gives real readings, or is left out
- [ ] Full run timed twice, under 3 minutes
- [ ] Backup video on the laptop

## Say it plainly

- The villages are invented and the satellite data is real.
- Our own test wallet cast the juror votes.
- A certificate is not a carbon credit or a health claim.

## Likely questions

| Question | Answer |
|---|---|
| Why blockchain? | The money is locked before the season and released by published rules, and anyone can check it |
| Who decides if it burned? | Fixed satellite rules first, Kleros jurors if challenged |
| Can the satellite miss fires? | Yes, small or low-heat ones. Unclear cases need a person |
| Does AI decide the payment? | No. It only words the evidence for jurors |
| Does paying farmers work? | In a trial of 171 villages in Punjab, paying part upfront cut burning by about 10 percentage points. We still have to test it here |
| Isn't most of the smoke forest fires? | Yes, farmland is about 9.5% of Chiang Mai's modeled burning emissions (source slide). We start there because farmers can be paid to do something else |
| Why not carbon credits? | We only claim what we can check: this plot, these dates, no burn found |
| What else can farmers do with the residue? | Show the options slide |
| Can the certificate be sold? | The market contract is deployed and tested, but we haven't made a sale on the public testnet |
| Is the contract audited? | No. It is a prototype |
