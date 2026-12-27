"use strict";
// The package may write only inside evidence-lab/. These tests try to break that.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cache = require("../src/cache");

const SRC = path.join(__dirname, "..", "src");
const TMP = path.join(cache.CACHE, "guard-tmp");

test("writeFile refuses every path outside evidence-lab/", () => {
  const root = cache.ROOT;
  for (const target of [
    path.join(root, "evidence", "village-b", "evidence.json"),
    path.join(root, "evidence", "village-a", "before.png"),
    path.join(root, "docs", "dispute-policy.md"),
    path.join(root, "verifier", "check.js"),
    path.join(root, "package-lock.json"),
    path.join(root, "README.md"),
    path.join(root, "data", "private", "village-a.json"),
    path.join(cache.LAB, "..", "evidence-lab-other", "x.json"),
    path.join(cache.LAB, "out", "..", "..", "evidence", "x.json"),
    path.join(os.tmpdir(), "fahsai-guard-test.json"),
    cache.LAB,
  ]) {
    const before = fs.existsSync(target) && fs.statSync(target).isFile() ? fs.readFileSync(target) : null;
    assert.throws(() => cache.writeFile(target, "x"), /Refusing to write outside evidence-lab/, target);
    assert.throws(() => cache.writeJson(target, {}), /Refusing to write outside evidence-lab/, target);
    if (before) assert.ok(before.equals(fs.readFileSync(target)), `${target} was changed`);
    else assert.ok(!fs.existsSync(target) || fs.statSync(target).isDirectory(), `${target} was created`);
  }
});

test("writeFile writes inside evidence-lab/ and refuses a link that leads out", () => {
  const inside = path.join(TMP, "a", "ok.json");
  cache.writeJson(inside, { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(inside, "utf8")), { ok: true });
  assert.deepEqual(fs.readdirSync(path.dirname(inside)), ["ok.json"], "no temporary file is left behind");

  // a link inside evidence-lab/ that leads out of it. Nothing is created at the far end.
  const link = path.join(TMP, "link");
  const name = `fahsai-guard-${process.pid}.json`;
  fs.symlinkSync(os.tmpdir(), link);
  assert.throws(() => cache.writeFile(path.join(link, name), "x"), /Refusing to write outside evidence-lab/);
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), name)));
  fs.unlinkSync(link);
});

test("the source never loads verifier/check.js and writes only through the guard", () => {
  const mine = ["analyse.js", "cache.js", "render.js", "rule.js", "scan.js"];
  for (const file of fs.readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    const text = fs.readFileSync(path.join(SRC, file), "utf8");
    assert.ok(!/require\([^)]*verifier\/check/.test(text), `${file} loads verifier/check.js, which writes into evidence/`);
    assert.ok(!/require\([^)]*verifier\/(explain|find-plots)/.test(text), `${file} loads an upstream script that runs on load`);
    // region.js and region-util.js belong to another session; the write rule below is checked for this session's files
    if (file === "cache.js" || !mine.includes(file)) continue;
    for (const call of ["writeFileSync", "appendFileSync", "createWriteStream", "copyFileSync", "renameSync", "mkdirSync"])
      assert.ok(!new RegExp(`\\b${call}\\b`).test(text), `${file} calls fs.${call} directly; use cache.writeFile`);
  }
  for (const f of mine) assert.ok(fs.existsSync(path.join(SRC, f)), `${f} is missing`);
});

test("the files with hashes on chain are unchanged in the working tree", (t) => {
  const { execFileSync } = require("child_process");
  const opt = { cwd: cache.ROOT, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, stdio: "pipe" };
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], opt);
  } catch {
    return t.skip("not a git checkout");
  }
  // read-only git commands: exit code 1 would mean a difference
  execFileSync("git", ["diff", "--quiet", "--", "evidence", "docs", "verifier", "package.json", "package-lock.json"], opt);
  const status = execFileSync("git", ["status", "--porcelain", "--", "evidence", "docs", "verifier", "contracts", "scripts", "test", "deployments"], opt).toString();
  assert.equal(status, "");
});

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
