# Portal demo script

For an audience with no background in farming, AI or blockchain. Aim for under 3 minutes, and time it once before you go on stage.

**The story:** Village A didn't burn and got paid. Village B burned, disagreed, and a court decided.

## Before you go on stage

1. Open `mock-ui/index.html` and click **Reset**. No setup is needed.
2. Take Village A to the end: **Fund 10 USDC**, **Review and sign**, **Skip to 31 May**, **Approve 7 USDC**, **Close challenge window**. It should say **Completed**.
3. Don't refresh the page after that, or you'll have to do it again.
4. Check the internet. The portal works offline, but the blockchain and Kleros links don't. Open one of each in spare tabs.

**Green buttons are the product.** The dark bar at the bottom is only for the demo: it moves time forward.

## On stage

| # | Do | Say |
|---|---|---|
| 1 | Open **Village A** | "Farmers burn leftover crops because it's cheap. The smoke makes people sick. So we pay villages not to burn. This village didn't burn, so it got paid." |
| 2 | **Agreements**, then **Village B**. Click **Fund 10 USDC**, then **Review and sign**, and confirm each one | "Here's another village. The money is locked before the season starts, so nobody can back out. The village gets 3 now, and 7 later if it doesn't burn." |
| 3 | **Skip to 21 Mar** | "A NASA satellite spots a fire nearby. But was it this field, or the neighbour's? We don't know yet." |
| 4 | **Skip to 24 Mar**. The check takes about 9 seconds | "Now the system investigates. It compares photos from space, fire records, plant health and air quality." Then add the AI line below |
| 5 | Point at the dark patch | "This is before, and this is after. That dark patch is new." |
| 6 | Point at the **Assessment** card | "It doesn't just say 'burned'. It asks: was it a fire here? A fire next door? Or just ploughing? Then it checks each one against the evidence." |
| 7 | **Withhold 7 USDC**, then **Withhold** | "It only recommends. A person makes the decision." |
| 8 | **Contest decision**, then **Open dispute**, then **Skip to ruling** | "What if the village says that's wrong? It goes to Kleros, an online court where jurors vote. Here they ruled that it burned, so the 7 goes back." |
| 9 | **View on blockchain** | "This part isn't a mockup. We ran these same steps on a public test network, with another field. This is the record, and nobody can edit it." |
| 10 | **Open Kleros case 25** | "And this is our real test case at Kleros. We cast the votes ourselves to test that it works." |

### The AI line in step 4

The **Assessment** card shows which one applies, next to "Assessed by".

| It says | Say |
|---|---|
| **AI stand-in** | "Today a simple program does this step. The AI connection is built, but we haven't run it yet." |
| **AI**, with a model name | "An AI looks at the photos and the data, and explains its reasoning. We recorded this run earlier." |

To switch to real AI, see the [AI engine README](../ai-engine/README.md#switch-to-real-ai).

## The three moments that matter

| Moment | Step | What it shows |
|---|---|---|
| **Reasoning** | 4 to 6 | Several kinds of evidence are weighed together, not just one photo |
| **Blockchain** | 9 | The payment steps really ran |
| **Kleros** | 10 | A dispute really went from start to ruling |

## If something goes wrong

| Problem | Do |
|---|---|
| A link doesn't load | Use the spare tab, or say "the record is public, I can share the link" |
| You're running late | Skip step 10 |
| The page was refreshed | Do Village B only. Start with the first line from step 1 |

## Always be clear about

- The villages are invented. The satellite data is real.
- Payments in the portal are simulated.
- The blockchain and Kleros records come from an earlier test run on different fields.
- Our own wallet cast all three Kleros votes, so it isn't an independent verdict.
- Until a real AI run is saved, don't say "our AI found".

## Likely questions

| Question | Answer |
|---|---|
| **Does the AI decide who gets paid?** | "No. It weighs the evidence. Fixed rules make the recommendation, and a person decides." |
| **What if the satellite is wrong?** | "It can miss small fires. That's why we use several sources, and why the village can challenge the result." |
| **Why not just use the smoke sensor?** | "Smoke rose near both villages on the same day, but only one field burned. A sensor far away can't tell you which." |
| **Why blockchain?** | "The money is locked before the season, and anyone can check where it went." |
| **What if the village burns anyway?** | "It keeps the first 3. The other 7 goes back to the funder." |
| **Is this running live?** | "The portal replays real 2025 data. The blockchain and Kleros steps were run earlier." |
