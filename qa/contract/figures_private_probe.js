// QA probe: can the evidence-lab figure code draw a NON-PUBLIC plot that has a fire point,
// and does what it draws give the offset away?
//
//   node figures_private_probe.js <evidence-lab dir> <public plot dir with fire points>
//
// Takes a real public analysis, withholds what src/analyse.js withholds for a non-public plot
// (offset_m, distance_m, rule_offset_m null, offset_withheld true, no context detections, no
// coordinates), marks the copy "fixture": true (it is a QA test input, not a result), and
// calls plotFigures() in memory. Nothing is written anywhere. Prints one JSON line.
"use strict";
const fs = require("fs");
const path = require("path");
const lab = path.resolve(process.argv[2]);
const dir = path.resolve(process.argv[3]);
const out = { ok: false, threw: null, figures: [], leaks: [] };
try {
  const figures = require(path.join(lab, "src", "figures.js"));
  const a = JSON.parse(fs.readFileSync(path.join(dir, "analysis.json"), "utf8"));
  const real = (a.fire_points || []).filter((p) => p.used_by_rule && p.offset_m);
  a.fixture = true;
  a.plot.id = "qa-private-probe";
  a.plot.name = "QA probe, non-public copy (invented)";
  a.plot.location = { public: false };
  a.fire_points = (a.fire_points || []).filter((p) => p.used_by_rule).map((p) => ({ ...p, offset_m: null, distance_m: null, rule_offset_m: null, offset_withheld: true }));
  const strip = (im) => { const c = { ...im }; delete c.bbox_lonlat; return c; };
  a.images = (a.images || []).map(strip);
  for (const fp of a.fire_point_pairs || []) fp.images = (fp.images || []).map(strip);
  out.fire_points = a.fire_points.length;
  const loadChip = (f) => { const p = path.join(dir, path.basename(f)); return fs.existsSync(p) ? fs.readFileSync(p) : null; };
  let figs;
  try {
    figs = figures.plotFigures(a, loadChip);
  } catch (err) {
    out.threw = String(err && err.stack ? err.stack.split("\n").slice(0, 3).join(" | ") : err);
  }
  if (figs) {
    out.ok = true;
    for (const f of figs) {
      if (!f.svg) { out.figures.push({ file: f.file || f.name, skipped: true }); continue; }
      out.figures.push({ file: f.file, bytes: f.svg.length, watermark: f.svg.includes("DEVELOPMENT FIXTURE") });
      // the withheld offsets must not come back through a drawing or a text
      for (const p of real) {
        for (const v of [p.offset_m.east, p.offset_m.north, p.distance_m, p.rule_offset_m]) {
          if (typeof v === "number" && Math.abs(v) >= 20 && new RegExp(`(?<![\\d.])${String(Math.abs(v)).replace(".", "\\.")}(?![\\d])`).test(f.svg.replace(/data:image[^"']*/g, ""))) {
            out.leaks.push(`${f.file}: the withheld figure ${Math.abs(v)} appears in the SVG text`);
          }
        }
      }
      if (f.file === "fire-footprint.svg" && /class="fire-px"/.test(f.svg)) out.leaks.push("fire-footprint.svg draws a fire pixel at a position although the offset is withheld");
    }
  }
} catch (err) {
  out.threw = out.threw || `probe setup: ${err && err.message}`;
}
process.stdout.write(JSON.stringify(out) + "\n");
