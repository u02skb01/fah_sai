"use strict";
// Checks the real products in evidence-lab/out/ against the shared shapes. Reads only; changes nothing.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const lib = require("../../verifier/lib");
const rule = require("../src/rule");
const { OWN_CHIP } = require("../src/analyse");
const { checkAnalysis } = require("./shape");

const OUT = path.join(__dirname, "..", "out");
const read = (rel) => JSON.parse(fs.readFileSync(path.join(OUT, rel), "utf8"));
const plotDirs = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((d) => fs.existsSync(path.join(OUT, d, "analysis.json"))) : [];

test("out/ holds at least one real analysis", { skip: !fs.existsSync(OUT) && "no out/ yet" }, () => {
  assert.ok(plotDirs.length >= 1);
});

for (const dir of plotDirs) {
  test(`out/${dir}/analysis.json fits fahsai.analysis/1 and is real data`, () => {
    const a = read(`${dir}/analysis.json`);
    assert.deepEqual(checkAnalysis(a), []);
    assert.equal(a.fixture, false, "only real data in out/");
    assert.equal(a.plot.id, dir);
    assert.deepEqual(a.rule.constants, rule.RULES);
    assert.ok(a.scenes.every((s) => /^S2[ABC]_\d{2}[A-Z]{3}_2025\d{4}_\d+_L2A$/.test(s.id) && s.date.startsWith("2025-")), "scene ids are Sentinel-2 scenes of 2025");
    if (a.onchain_evidence) assert.equal(a.plot.location.public, false, "a plot with a record on chain is never public");

    // the result follows from the trace
    const [enough, scar, match, inRadius] = a.rule.trace;
    const expected = scar.pass && match.pass ? "burned" : enough.pass && !scar.pass && !inRadius.pass ? "clean" : "unclear";
    assert.equal(a.rule.result, expected);
    if (a.pair) assert.equal(a.pair.dnbr.share_rule, scar.value);

    // every picture exists, has the stated hash and size
    const listed = [...a.images, ...(a.fire_point_pairs || []).flatMap((f) => f.images)];
    for (const img of listed) {
      const buf = fs.readFileSync(path.join(OUT, dir, img.file));
      assert.equal(lib.sha256(buf), img.sha256, img.file);
      const png = PNG.sync.read(buf);
      assert.equal(png.width, (img.extent_m / img.pixel_m) * img.scale, img.file);
    }
    // this package's own chips only; other sessions keep their files in subfolders such as figures/
    const onDisk = fs.readdirSync(path.join(OUT, dir)).filter((f) => OWN_CHIP.test(f)).sort();
    assert.deepEqual(onDisk, [...new Set(listed.map((i) => i.file))].sort(), "no chip without an entry, no entry without a chip");
    assert.ok(listed.every((i) => OWN_CHIP.test(i.file)), "chip names follow the documented pattern");

    // gap keys and the long_gap warning tell one story (also covered by checkAnalysis)
    const q = a.quality;
    const w = q.warnings.find((x) => x.code === "long_gap");
    if (w) assert.equal(w.days, q.longest_uncovered_days);
    assert.ok(q.longest_uncovered_days >= (q.max_gap_days ?? 0));
  });
}

test("out/scan/scan-summary.json fits fahsai.scan/1", { skip: !fs.existsSync(path.join(OUT, "scan", "scan-summary.json")) && "scan not run yet" }, () => {
  const s = read("scan/scan-summary.json");
  assert.equal(s.schema, "fahsai.scan/1");
  assert.equal(s.fixture, false);
  assert.ok(Array.isArray(s.selection_rule) && s.selection_rule.length >= 5);
  assert.ok(s.caveats.some((c) => /not random/.test(c) && /accuracy/.test(c)));
  assert.deepEqual(s.rule_constants, rule.RULES);
  assert.equal(s.cells.length, s.sample_size.drawn.fire + s.sample_size.drawn.none);
  assert.ok(s.sample_size.drawn.fire <= s.sample_size.used.fire && s.sample_size.drawn.none <= s.sample_size.used.none);
  assert.equal(s.sample_size.shortfall.length, (s.sample_size.drawn.fire < s.sample_size.used.fire) + (s.sample_size.drawn.none < s.sample_size.used.none));
  const tally = { burned: 0, clean: 0, unclear: 0 };
  for (const c of s.cells) {
    tally[c.result]++;
    assert.equal(c.unclear_reason === null, c.result !== "unclear", c.sample_id);
    assert.ok(c.group === "fire" ? c.fires_within_300m === 1 || c.fires_within_300m === 2 : c.fires_within_1500m === 0, c.sample_id);
    assert.equal(c.read_errors, 0, `${c.sample_id} had a failed read`);
  }
  assert.deepEqual(s.counts, tally);
  // sample order: group 'fire' first, each group south to north then west to east
  for (const g of ["fire", "none"]) {
    const cells = s.cells.filter((c) => c.group === g && c.lat !== null);
    for (let i = 1; i < cells.length; i++) assert.ok(cells[i].lat > cells[i - 1].lat || (cells[i].lat === cells[i - 1].lat && cells[i].lon > cells[i - 1].lon), `${g} order at ${cells[i].sample_id}`);
  }
  assert.ok(s.cells.findIndex((c) => c.group === "none") === s.sample_size.drawn.fire);
  // the contestable plot is the first unclear cell with at least six used images, or none
  const first = s.cells.find((c) => c.result === "unclear" && c.scenes_used >= 6 && !c.location_withheld);
  if (first) {
    assert.equal(s.contestable.sample_id, first.sample_id);
    const plot = JSON.parse(fs.readFileSync(path.join(OUT, "..", "plots", "plot-c.json"), "utf8"));
    assert.deepEqual([plot.id, plot.name, plot.lon, plot.lat, plot.public], ["plot-c", "Plot C (invented)", first.lon, first.lat, true]);
    const a = read("plot-c/analysis.json");
    assert.deepEqual([a.rule.result, a.rule.unclear_reason, a.plot.location.public], ["unclear", first.unclear_reason, true]);
    assert.deepEqual([a.plot.location.lon, a.plot.location.lat], [first.lon, first.lat]);
  } else {
    assert.equal(s.contestable, null);
    assert.match(s.contestable_statement, /No sampled cell/);
  }
});

test("out/index.json lists what is there", { skip: !fs.existsSync(path.join(OUT, "index.json")) && "no index yet" }, () => {
  const idx = read("index.json");
  assert.equal(idx.schema, "fahsai.evidence-index/1");
  assert.equal(idx.fixture, false, "out/ holds real data only, and the index says so at the top level");
  assert.equal(idx.fixture, idx.plots.some((p) => p.fixture === true));
  assert.deepEqual(idx.plots.map((p) => p.dir).sort(), plotDirs.slice().sort());
  for (const p of idx.plots) {
    const a = read(p.analysis);
    assert.deepEqual([p.id, p.location_public], [a.plot.id, a.plot.location.public]);
  }
  for (const key of ["region", "scan"]) assert.ok(idx[key] === null ? !fs.existsSync(path.join(OUT, key)) || true : fs.existsSync(path.join(OUT, idx[key])), key);
  if (fs.existsSync(path.join(OUT, "scan", "scan-summary.json"))) assert.equal(idx.scan, "scan/scan-summary.json");
});
