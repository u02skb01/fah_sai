# Fah Sai AI engine

Checks one village's satellite evidence and recommends what the operator should do. It never moves money.

## Run it

```bash
cd ai-engine
npm install
npm run assess   # runs both villages and updates the portal
npm test
```

Then open `mock-ui/index.html`. For the demo, follow the [demo script](../docs/PORTAL_DEMO.md).

## Switch to real AI

By default no key is needed: a **stand-in program compares the image pixels and measured numbers in place of the AI**. The portal labels it "AI stand-in".

1. Copy `.env.example` to `.env`.
2. Set `AI_PROVIDER=claude`.
3. Run `ant auth login`, or put your key after `ANTHROPIC_API_KEY=`. API use is billed to that account.
4. Run `npm run assess`. The portal then shows "AI" and the model's name.

Git ignores `.env`. Model, effort, step limit and time limit are set there too.

## How a check works

1. **Start:** the first clear image after a fire point, or the end of the season.
2. **Fixed rules** check the fire points and burn scar.
3. **The AI looks at the images** and records what it sees. It can't get any measurements before this, and it's never told the rule result.
4. **The AI reads three more sources:** fire points, plant health and air quality.
5. **The AI weighs all four sources together** against each explanation, such as a fire on this plot or ploughing.
6. **Fixed rules** work out the conclusions and the recommendation. Code can lower one of the AI's verdicts if the records don't support it, but never raise one.

Air quality never counts for or against one field, because the sensor is up to 50 km away. Plant health comes from the same satellite as the images, so it isn't an independent witness.

If the AI fails or reaches a limit, nothing is approved. The failed run is saved separately and the portal keeps the last good one.

| File | Job |
|---|---|
| `src/rules.js` | Fixed rules, start conditions, final recommendation |
| `src/tools.js` | The AI's instructions and tools, and the checks on its answers |
| `src/engine.js` | Runs the steps and writes the log |
| `src/claude.js` | Connection to Claude |
| `src/standin.js` | The stand-in. Not AI |
| `src/portal.js` | Writes `mock-ui/engine-data.js` |
| `runs/` | Saved results, each with a hash |
