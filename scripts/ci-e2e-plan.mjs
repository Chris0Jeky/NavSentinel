#!/usr/bin/env node
/**
 * Plans the browser-test shards of `.github/workflows/ci.yml`.
 *
 * The spec list is read from disk on every run, so a new spec always lands in
 * exactly one shard. `ci-e2e-seconds.json` (measured on hosted CI) only balances
 * the shards: a missing or stale entry costs time, never coverage.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// issue593-hidden-media-layer.spec.ts alone takes about 296 s of 1,450 s, so a
// sixth shard would not finish any sooner.
export const SHARD_COUNT = 5;
const UNKNOWN_SPEC_SECONDS = 30;

export function listSpecs(directory = path.join(root, "tests", "e2e")) {
  return fs.readdirSync(directory, { recursive: true })
    .map((file) => `tests/e2e/${String(file).replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".spec.ts"))
    .sort();
}

/** Longest spec first, each into the currently shortest shard. */
export function planShards(specs, seconds, count = SHARD_COUNT) {
  const cost = (spec) => seconds[path.posix.basename(spec)] ?? UNKNOWN_SPEC_SECONDS;
  const shards = Array.from({ length: Math.min(count, specs.length) }, () => ({ total: 0, files: [] }));
  for (const spec of [...specs].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    // Fewest files breaks ties, so specs timed at 0 s never leave a shard empty.
    const shortest = shards.reduce((best, shard) =>
      (shard.total < best.total || (shard.total === best.total && shard.files.length < best.files.length) ? shard : best));
    shortest.files.push(spec);
    shortest.total += cost(spec);
  }
  return shards.map((shard, index) => ({ shard: index + 1, files: shard.files.sort().join(" ") }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const seconds = JSON.parse(fs.readFileSync(path.join(root, "scripts", "ci-e2e-seconds.json"), "utf8"));
  const shards = planShards(listSpecs(), seconds);
  console.log(JSON.stringify(shards, null, 2));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shards)}\n`);
}
