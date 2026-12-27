import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { it } from "vitest";

it("lists a completed build directory once and measures each matched asset once", () => {
  const root = mkdtempSync(join(tmpdir(), "ns-budget-inventory-"));
  try {
    const scripts = join(root, "scripts");
    const assets = join(root, "extension/dist/assets");
    mkdirSync(scripts);
    mkdirSync(assets, { recursive: true });
    copyFileSync(resolve("scripts/check-perf-budget.mjs"), join(scripts, "check-perf-budget.mjs"));
    copyFileSync(resolve("LICENSE"), join(root, "LICENSE"));
    const target = join(assets, "options.html-alpha.js");
    writeFileSync(target, "abcd");
    const log = join(root, "calls.json");
    const preload = join(root, "profile.cjs");
    writeFileSync(preload, `const fs = require('node:fs');
let reads = 0, stats = 0;
for (const method of ['readdirSync', 'statSync']) {
  const orig = fs[method];
  fs[method] = function(p, ...args) {
    if (method === 'readdirSync' && p === ${JSON.stringify(assets)}) reads++;
    if (method === 'statSync' && p === ${JSON.stringify(target)}) stats++;
    return orig.call(this,p,...args);
  };
}
process.on('exit', () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({reads, stats})));
`);
    const run = spawnSync(process.execPath, ["--require", preload, join(scripts, "check-perf-budget.mjs")], { encoding: "utf8" });
    assert.ifError(run.error);
    // Missing unrelated chunks must still fail; a matching options chunk still passes.
    assert.equal(run.status, 1);
    assert.match(run.stdout, /^options JS.* PASS$/m);
    assert.match(run.stdout, /^service worker.* MISS$/m);
    assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), { reads: 1, stats: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
