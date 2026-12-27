#!/usr/bin/env node
/**
 * Plans the browser tests of `.github/workflows/ci.yml`: which specs a pull
 * request needs, and how they are spread over runners.
 *
 * A pull request runs the full suite unless every changed path is known not to
 * reach it. Pushes to main, tags (releases) and manual runs are always full.
 *
 * The spec list is read from disk on every run, so a new spec always lands in
 * exactly one shard. `ci-e2e-seconds.json` (measured on hosted CI) only balances
 * the shards: a missing or stale entry costs time, never coverage.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Keep five serial-runner shards. Refresh the weights before adding runners:
// another shard repeats dependency/browser setup and increases runner-minute cost.
// See docs/testing/CI_E2E_SHARD_TIMINGS_2026-12-25.md for the held-out comparison.
export const SHARD_COUNT = 5;
const UNKNOWN_SPEC_SECONDS = 30;

export function listSpecs(directory = path.join(root, "tests", "e2e")) {
  return fs.readdirSync(directory, { recursive: true })
    .map((file) => `tests/e2e/${String(file).replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".spec.ts"))
    .sort();
}

/**
 * Paths that neither the extension build nor the browser tests read. This is an
 * allowlist: anything not matched here, new folders included, means a full run.
 * `tests/ci-e2e-plan.test.ts` checks it against what the specs really read.
 */
const NO_BROWSER_EFFECT = [
  /^[^/]+\.md$/,
  /^(docs|site|autodoc|\.claude|\.agents|\.agent-harness|experiments\/vision-lab)\//,
  /^\.github\/(?!workflows\/ci\.yml$)/,
  /^tests\/(?!e2e\/).*\.test\.ts$/,
  /^tests\/(acceptance|maintainer-headed)\/.*\.spec\.ts$/, // Their helpers are shared with tests/e2e.
  /^scripts\/check-site\.mjs$/,
  /^playwright\.(acceptance|demo|live|maintainer|rollback|stress)\.config\.ts$/,
];
const SPEC = /^tests\/e2e\/.+\.spec\.ts$/;

export const hasNoBrowserEffect = (file) => NO_BROWSER_EFFECT.some((pattern) => pattern.test(file));

/**
 * @param {string[] | null} changed paths changed by a pull request; null when
 *   this is not a pull request or the paths are unknown.
 * @param {string[]} specs every spec on disk.
 * @param {string[]} smoke specs holding @smoke tests.
 * @param {string[]} tagged specs holding a tag the default Playwright projects
 *   select; alone on a runner, any other spec fails with "No tests found".
 */
export function selectSpecs(changed, specs, smoke, tagged) {
  return selectWithTags(changed, specs, () => ({ smoke, tagged }));
}

// File names are enough to decide unconditional full and no-browser plans.
// Only a spec-only diff needs tag evidence. Collect both tag lists in the same
// pass, using the exact same matching rules as the previous two disk scans.
export function selectFromSources(changed, specs, readSpec) {
  return selectWithTags(changed, specs, () => {
    const smoke = [], tagged = [];
    for (const spec of specs) {
      const source = readSpec(spec);
      if (/@smoke/.test(source)) smoke.push(spec);
      if (/@(smoke|regression|rollback|phase2)/.test(source)) tagged.push(spec);
    }
    return { smoke, tagged };
  });
}

function selectWithTags(changed, specs, getTags) {
  if (!changed?.length) return { mode: "full", specs, reason: "no pull-request diff" };
  const rest = changed.filter((file) => !hasNoBrowserEffect(file));
  const unknown = rest.find((file) => !SPEC.test(file));
  if (unknown) return { mode: "full", specs, reason: `${unknown} can affect any browser test` };
  if (!rest.length) return { mode: "none", specs: [], reason: "no changed path reaches the browser tests" };
  const { smoke, tagged } = getTags();
  const untagged = rest.find((file) => specs.includes(file) && !tagged.includes(file));
  if (untagged) return { mode: "full", specs, reason: `${untagged} has no test in the default projects` };
  // Only specs changed: a spec cannot affect another one, so run these plus smoke.
  const wanted = new Set([...rest, ...smoke]);
  const chosen = specs.filter((spec) => wanted.has(spec));
  if (!chosen.length) return { mode: "full", specs, reason: "no smoke spec left to run" };
  return { mode: "specs", specs: chosen, reason: "only browser specs changed" };
}

/** GitHub checks a pull request out as a merge commit whose first parent is the base. */
function changedPaths() {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request") return null;
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("rev-parse", "--verify", "HEAD^2");
    // --no-renames lists the old path of a moved file too.
    return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0").filter(Boolean);
  } catch (error) {
    console.log(`Could not read the pull-request diff, so the full suite runs: ${error}`);
    return null;
  }
}

/** Longest spec first, each into the currently shortest shard. */
function balance(specs, seconds, count) {
  const cost = (spec) => seconds[path.posix.basename(spec)] ?? UNKNOWN_SPEC_SECONDS;
  const shards = Array.from({ length: Math.min(count, specs.length) }, () => ({ total: 0, files: [] }));
  for (const spec of [...specs].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    // Fewest files breaks ties, so specs timed at 0 s never leave a shard empty.
    const shortest = shards.reduce((best, shard) =>
      (shard.total < best.total || (shard.total === best.total && shard.files.length < best.files.length) ? shard : best));
    shortest.files.push(spec);
    shortest.total += cost(spec);
  }
  return shards;
}

const toMatrix = (shards) => shards.map((shard, index) => ({ shard: index + 1, files: shard.files.sort().join(" ") }));
const longest = (shards) => Math.max(...shards.map((shard) => shard.total));

export function planShards(specs, seconds, count = SHARD_COUNT) {
  return toMatrix(balance(specs, seconds, count));
}

// Full/default gates keep their exact assignment. For a measured, spec-only PR,
// don't start a fresh runner (npm, browser and extension setup) just to move work
// off a shard that would already finish before the longest one. The durations
// are estimates: keep at least two runners if available and never compact using
// missing, zero (not collected), or invalid weights.
export function planSelectedShards({ mode, specs }, seconds) {
  const baseline = balance(specs, seconds, SHARD_COUNT);
  if (mode !== "specs" || baseline.length <= 2 || !specs.every((spec) => {
    const weight = seconds[path.posix.basename(spec)];
    return Number.isFinite(weight) && weight > 0;
  })) return toMatrix(baseline);
  const budget = longest(baseline);
  for (let count = 2; count < baseline.length; count++) {
    const candidate = balance(specs, seconds, count);
    if (longest(candidate) <= budget) return toMatrix(candidate);
  }
  return toMatrix(baseline);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const seconds = JSON.parse(fs.readFileSync(path.join(root, "scripts", "ci-e2e-seconds.json"), "utf8"));
  const all = listSpecs();
  const { mode, specs, reason } = selectFromSources(changedPaths(), all, (spec) => fs.readFileSync(path.join(root, spec), "utf8"));
  const shards = planSelectedShards({ mode, specs }, seconds);
  console.log(`${mode}: ${reason}\n${JSON.stringify(shards, null, 2)}`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nshards=${JSON.stringify(shards)}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Browser tests: **${mode}** (${specs.length} of ${all.length} spec files, ${shards.length} shards): ${reason}\n`);
  }
}
