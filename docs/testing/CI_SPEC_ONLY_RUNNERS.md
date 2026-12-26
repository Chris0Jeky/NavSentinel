# Runner count for spec-only pull requests

The browser gate on main, tags, manual runs, unknown changes and untagged
specs still uses the usual five-runner assignment. This policy applies **after**
the existing planner has selected a narrower set of changed specs plus smoke
spec files. Every chosen file still runs in its entirety with the same default
Playwright projects, retries, environment, and serial worker setting.

The planner compares two through five longest-first assignments of the **same
files**. It chooses fewer runners only if the longest predicted sum of spec
durations is no worse than before. An absent, nonpositive or invalid timing
disables compaction for that selection. The check summary reports the planned
runner count. This saves repeated setup, not test assertions.

The E2E aggregate still requires a successful plan and a successful matrix
for every nonempty selection; only an explicit `none` plan accepts a skipped
matrix. The release depends on that aggregate. Evidence artifacts already use
the actual matrix index, with no repository consumer requiring five artifacts.
On 25 December 2026 the live `main` rules prohibited deletion and non-fast-forward
updates; no individual shard status was required. No workflow or protection rule changed.

## Evidence at timing revision `d520055`

Each row below models one edit to one existing spec, **not** the historical
frequency of those edits:

| Single-spec PR scenarios | Before | After | Files selected |
|---|---:|---:|---|
| 79 default-project specs | 5 jobs each | 2 each | Unchanged in every case |
| `phase2-detections.spec.ts` | 5 jobs | 3 | Unchanged |
| 8 specs outside the default projects | Full gate, 5 jobs each | Identical full gate | All 88 |

Across the 80 narrowed scenarios, this means 400 → 161 planned runner setups.
Replaying both assignments with the **actual per-spec test durations** from
[four previous hosted runs](ci-e2e-shard-samples-2026-12-25.json), including
two held out from the timing fit, yielded identical longest-shard sums in all
320 comparisons. This is not measured new hosted wall time or billed minutes.

Two independent Playwright `test --list --reporter=json <files>` comparisons
on every old and new shard checked the union of project, test ID, source,
title, expected status and annotations. Each contained the same distinct
identities and no duplicates:

| Spec changed | Test counts by shard, before | After | Distinct tests |
|---|---|---|---:|
| `adaptive-mode-settings.spec.ts` | 45, 9, 2, 5, 2 | 45, 18 | 63 |
| `phase2-detections.spec.ts` | 45, 64, 9, 2, 6 | 45, 64, 17 | 126 |

The collector did not launch Chromium. For an eventual hosted comparison, use
a normal, qualifying spec-only PR: check the planner summary, selected files,
browser test counts, aggregate job time and time to the last shard. A PR that
changes the planner itself must use the full gate; it cannot measure this saving.
