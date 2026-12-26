# E2E shard timing refresh — 25 December 2026

The default browser gate still discovers all 88 spec files, assigns each exactly once to
five serial Playwright runners, and requires every planned shard. No test, skip, retry,
project selection, workflow, browser pin or release gate changed.

## What was measured

Four successful, full (push-to-main) CI runs, in reverse chronological order:

| Use | Exact main | Run |
|---|---|---|
| Training | `03ae6e8f0a7eeb28fb9f1df1f020e5316831f16d` | [51695501137](https://github.com/Chris0Jeky/NavSentinel/actions/runs/51695501137) |
| Training | `43a4a55f6202c63025b4b90361c04bf7ed2362c9` | [51692822017](https://github.com/Chris0Jeky/NavSentinel/actions/runs/51692822017) |
| Holdout | `577f7f477e148ccd5dab344f8a089013fedb7740` | [51691755054](https://github.com/Chris0Jeky/NavSentinel/actions/runs/51691755054) |
| Holdout | `f94f55971a89e19830a0b4844302a5ecc7cb8a9e` | [51691148757](https://github.com/Chris0Jeky/NavSentinel/actions/runs/51691148757) |

All four reported 472 passing tests and two existing skips. The skips are
`doubleclick-01` and `doubleclick-04` in `phase2-detections.spec.ts`
(existing `test.fixme` entries for #496's data-URL and about:blank child
correlations respectively). The timing refresh changes neither skip.

Extracted the durations from the successful Playwright list-reporter rows in all five
job logs per run, converting milliseconds/seconds/minutes to seconds and summing by
full spec path. The skipped rows contribute no test duration. Per-file values, exact
job IDs and run IDs are retained in
[ci-e2e-shard-samples-2026-12-25.json](ci-e2e-shard-samples-2026-12-25.json).

The new weight of each of the 80 observed specs is the ceiling of its median total
duration in the two newest training runs, with a minimum observed weight of one
second. This rule was fixed before evaluating the two older held-out receipts, and
was not tuned on them. The eight specs with no default-run timing retain their existing
zero weights (corpus, demo, special Observatory and state-authority lanes); they are
still named by the planner as before. Nine newly measured filenames had no old timing.
The existing longest-first assignment and five-shard budget are unchanged.

## Coverage check

Collected every old and candidate shard with the pinned Playwright CLI using
`CI=1 playwright test --list --reporter=json <shard files>`. Exact test identities
(project, file, line/title path, expected status and annotations) matched across
both unions: 474 distinct tests, no duplicate or omitted test identity. The five
shards' collected counts were 78/136/87/91/82 before and 58/120/152/72/72 after.
Collection does not execute the runtime `test.fixme` checks; their source and the
four hosted skip receipts above are separately unchanged.

## Replay, not hosted execution

The table predicts the longest *sum of reported test durations* under each plan on the
same historical costs. Actual job walls also include setup, worker overhead, reporting,
machine load and artifact upload. Changing assignment can itself change overhead, so
these figures are estimates, not a measured post-change CI speedup or saving.
Summed test duration is unchanged by construction: this targets time to the last
shard (time-to-green) and tail imbalance, not reduced test coverage or a claim
of fewer total billed runner-minutes.

| Run | Previous longest | New longest | Reduction |
|---|---:|---:|---:|
| 51695501137 (training) | 491.51 s | 435.73 s | 55.78 s (11.3%) |
| 51692822017 (training) | 462.23 s | 438.13 s | 24.10 s (5.2%) |
| 51691755054 (holdout) | 472.10 s | 441.89 s | 30.21 s (6.4%) |
| 51691148757 (holdout) | 463.08 s | 429.32 s | 33.76 s (7.3%) |

Rounded here to the displayed precision; the raw samples are the authority.
No extra runners were added: the latest main's five shards each spent 36.8–58.5 s
in npm install and 17.9–39.6 s installing browser dependencies. Adding another worker
would repeat that setup and raise runner-minute cost.

Replay on a checkout containing the base commit:

```bash
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { listSpecs, planShards, SHARD_COUNT } from "./scripts/ci-e2e-plan.mjs";
const witness = JSON.parse(fs.readFileSync("docs/testing/ci-e2e-shard-samples-2026-12-25.json"));
const previous = JSON.parse(execFileSync("git", ["show", `${witness.base}:scripts/ci-e2e-seconds.json`], {encoding: "utf8"}));
const refreshed = JSON.parse(fs.readFileSync("scripts/ci-e2e-seconds.json"));
const specs = listSpecs();
const plans = [previous, refreshed].map(weights => planShards(specs, weights));
for (const plan of plans) {
  assert.equal(plan.length, SHARD_COUNT);
  assert.deepEqual(plan.flatMap(shard => shard.files.split(" ")).sort(), specs);
}
for (const sample of witness.runs) {
  const score = plan => plan.map(shard => shard.files.split(" ")
    .reduce((sum, spec) => sum + (sample.seconds[spec] ?? 0), 0));
  console.log(sample.run_id, ...plans.map(plan => score(plan).map(s => s.toFixed(1))));
}
JS
```

Use the next **normal** exact-head hosted full run to compare job walls, per-shard
test counts, and unchanged #496 skips. No manual CI rerun is needed for the
timing model alone. If the predicted balance does not survive runner variability,
retain the failed prediction and refresh the sample rather than changing test gates.
