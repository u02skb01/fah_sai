"use strict";
// The sampling order of the scan, on SYNTHETIC cells. No network.
const test = require("node:test");
const assert = require("node:assert/strict");
const scan = require("../src/scan");

const cell = (lon, lat, inside, near) => ({ lon, lat, crop: 0.6, inside, near, fixture: true });

test("sample: south to north, then west to east; 1 or 2 fire points within 300 m; none within 1.5 km", () => {
  const cells = [
    cell(98.5, 18.7, 1, 4), // fire
    cell(98.3, 18.4, 3, 9), // three fire points: in neither group
    cell(98.4, 18.4, 2, 2), // fire
    cell(98.3, 18.5, 0, 0), // none
    cell(98.2, 18.4, 1, 1), // fire, same latitude as the one above it, further west
    cell(98.6, 18.3, 0, 0), // none, southernmost
    cell(98.3, 18.6, 0, 1), // a fire point within 1.5 km but not within 300 m: in neither group
  ];
  const got = scan.sample(cells, { fire: 24, none: 12 });
  assert.deepEqual(got.map((c) => [c.sample_id, c.group, c.lon, c.lat]), [
    ["f01", "fire", 98.2, 18.4],
    ["f02", "fire", 98.4, 18.4],
    ["f03", "fire", 98.5, 18.7],
    ["n01", "none", 98.6, 18.3],
    ["n02", "none", 98.3, 18.5],
  ]);
  // the size limits cut the sorted lists and never reorder them
  assert.deepEqual(scan.sample(cells, { fire: 2, none: 1 }).map((c) => c.sample_id), ["f01", "f02", "n01"]);
  assert.deepEqual(cells[0], cell(98.5, 18.7, 1, 4), "the input is not reordered");
});

test("the planned sizes and the selection rule are fixed in the source", () => {
  assert.deepEqual(scan.PLANNED, { fire: 24, none: 12 });
  assert.deepEqual(scan.BOX, [98.2, 18.3, 98.6, 18.8]);
  assert.equal(scan.STEP, 0.004);
  assert.deepEqual(scan.SEASON, { start: "2025-01-01", end: "2025-05-31" });
  const words = scan.SELECTION_RULE.join(" ");
  for (const part of ["first 24", "first 12", "300 m", "1.5 km", "50% cropland", "first cell in sample order", "not loosened"]) assert.ok(words.includes(part), part);
});

test("a sampled cell becomes a 400 m plot at the cell centre for the same season", () => {
  assert.deepEqual(scan.plotOf({ sample_id: "f07", lon: 98.3, lat: 18.5 }), { id: "scan-f07", lon: 98.3, lat: 18.5, seasonStart: "2025-01-01", seasonEnd: "2025-05-31" });
});

test("a cell that gives exactly the output of a committed evidence file is treated as that private plot", () => {
  const fs = require("fs");
  const path = require("path");
  const cache = require("../src/cache");
  // a stand-in evidence folder with SYNTHETIC content, under evidence-lab/cache/
  const dir = path.join(cache.CACHE, "scan-test-tmp", "evidence");
  const ev = { fixture: true, result: "clean", firePoints: [], burnScar: { sharePct: 0.3, before: "2025-03-12", after: "2025-03-14", found: false }, imagesUsed: ["2025-01-01", "2025-03-12", "2025-03-14"] };
  cache.writeJson(path.join(dir, "village-x", "evidence.json"), ev);
  const row = { result: "clean", fire_points_in_radius: 0, scar_share_pct: 0.3, pair_before: "2025-03-12", pair_after: "2025-03-14", images_used: ev.imagesUsed };
  assert.equal(scan.sameAsPrivatePlot(row, dir), "village-x");
  assert.equal(scan.sameAsPrivatePlot({ ...row, images_used: ev.imagesUsed.slice(1) }, dir), null);
  assert.equal(scan.sameAsPrivatePlot({ ...row, scar_share_pct: 1.3 }, dir), null);
  assert.equal(scan.sameAsPrivatePlot({ ...row, result: "unclear" }, dir), null);
  fs.rmSync(path.join(cache.CACHE, "scan-test-tmp"), { recursive: true, force: true });
});
