# Dispute policy for jurors

**Question:** were the registered plots burned during the agreed season?

## What to look at

The evidence file (`evidence.json`) and its two images, one before and one after. The yellow square in each image is the registered plot.

## What counts

| Measure | Threshold |
|---|---|
| Burn scar | A pixel counts if its Normalised Burn Ratio (NBR) falls by at least 0.27 and ends at 0.10 or lower |
| Share of plot scarred | At least 20% |
| Images compared | No more than 35 days apart, each at least 80% cloud-free |
| Fire point | NASA VIIRS detection within 390 m of the plot centre, during the season |
| Timing | The fire point falls between the two images, or within 20 days of either |
| Coverage | At least 6 usable images in the season before a plot can be called clean |

NBR is a standard satellite measure that drops sharply when vegetation or residue burns.

## How to vote

1. Vote **Burned** if the scar covers at least 20% of the plot **and** there is a fire point that fits the timing rule.
2. Vote **Not burned** if there is no such scar and no fire point, if the scar lies outside the plot, or if the evidence shows that something else explains it, such as ploughing, harvest or cloud shadow.
3. Smoke near the plot, or a sensor reading alone, is not proof. Smoke drifts from neighbours.
4. **Refuse to arbitrate** if only one of the two signs is present and nothing explains it, or if there are too few usable images. The verifier's report then stands.

You may disagree with the verifier's result if the images don't support it.

## What the ruling does

"Burned" returns the remaining 70% to the funder. "Not burned" pays it to the village. The first 30% isn't affected.

This is an early prototype on a test network. Villages are invented and the money has no value.
