"use strict";
// SYNTHETIC TEST DATA. Nothing in this file is a satellite measurement, a fire detection or a real place.
// Every analysis built from it carries "fixture": true and is never written to evidence-lab/out/.
const lib = require("../../verifier/lib");
const rule = require("../src/rule");

const PLOT = { id: "fixture-plot", name: "Fixture plot (synthetic test data)", area: "nowhere", lon: 98.4321, lat: 18.5678, seasonStart: "2025-01-01", seasonEnd: "2025-05-31", fixture: true };

/** A date `n` days after 2025-01-01. */
const day = (n) => new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10);

/**
 * Stand-ins for the fire file, the scene search and the band reads.
 *   dates       image dates
 *   burnFrom    from this date on, a strip of the plot `burnWidthM` wide (from its west edge) has a low burn ratio
 *   cloudy      dates on which the whole plot is classed as cloud
 *   firePoints  [{date, east, north}] in metres from the plot centre
 */
function makeDeps({ plot = PLOT, dates, burnFrom = null, burnWidthM = 400, cloudy = [], firePoints = [], boaOffsetApplied = true, outsideTile = [], failing = [] }) {
  const { cx, cy } = rule.plotBox(plot.lon, plot.lat, lib.toUtm);
  const [lon0, lat0] = [plot.lon, plot.lat];
  // metres to degrees, good enough for a fixture: the test only needs the points to land near the offsets
  const fires = firePoints.map((f) => ({
    lat: lat0 + f.north / 110700,
    lon: lon0 + f.east / 105500,
    date: f.date,
    time: "0630",
    confidence: "n",
    frp: 5.5,
    scan: 0.39,
    track: 0.36,
    fixture: true,
  }));
  const scenes = dates.map((d) => ({
    id: `FIXTURE_${d.replace(/-/g, "")}`,
    fixture: true,
    properties: { datetime: `${d}T03:50:00Z`, "eo:cloud_cover": 5, "earthsearch:boa_offset_applied": boaOffsetApplied },
    assets: Object.fromEntries(["nir08", "swir22", "scl", "red", "visual"].map((k) => [k, { href: `fixture://${d}/${k}` }])),
  }));
  const add = boaOffsetApplied ? 0 : 1000;
  const readBox = async (url, box) => {
    const [, d, band] = url.match(/^fixture:\/\/([^/]+)\/(.+)$/);
    if (failing.includes(d)) throw new Error("synthetic read failure");
    if (outsideTile.includes(d)) return null;
    const res = band === "red" || band === "visual" ? 10 : 20;
    const width = (box[2] - box[0]) / res, height = (box[3] - box[1]) / res;
    const samples = band === "visual" ? 3 : 1;
    const data = band === "scl" || band === "visual" ? new Uint8Array(width * height * samples) : new Uint16Array(width * height);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const x = box[0] + (i + 0.5) * res, y = box[3] - (j + 0.5) * res;
        const inPlot = Math.abs(x - cx) < 200 && Math.abs(y - cy) < 200;
        const burned = burnFrom && d >= burnFrom && inPlot && x < cx - 200 + burnWidthM;
        const k = j * width + i;
        if (band === "nir08") data[k] = (burned ? 1400 : 3000) + add;
        else if (band === "swir22") data[k] = (burned ? 2400 : 1200) + add;
        else if (band === "red") data[k] = (burned ? 900 : 600) + add;
        else if (band === "scl") data[k] = cloudy.includes(d) ? 9 : 4;
        else data.set(burned ? [70, 50, 40] : [60, 90, 50], k * 3);
      }
    }
    return { data, width, height };
  };
  return { toUtm: lib.toUtm, fires: async () => fires, scenes: async () => scenes, readBox };
}

module.exports = { PLOT, day, makeDeps };
