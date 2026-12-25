# E2E shard browser download cache

The five isolated Ubuntu 24.04 Chromium shards restore the same **browser-only**
cache after their locked dependency installation, before the existing unconditional
`playwright install --with-deps chromium`. Its exact key includes CPU architecture,
Ubuntu image family, installed Playwright-core version and the SHA-256 of the
installed browser-revision manifest. It deliberately has no fallback/restore prefix.
An unexpected image, architecture, custom browser path or non-release package version
skips caching, not installation or tests.

Both Chromium and its headless shell remain installed: some extension tests need a
headed persistent browser, while other fixtures run headless. OS libraries and fonts
still get checked on a cache hit. Every shard still runs its own npm install, version,
extension build, content-loader and performance checks, original planned files and
serial display, and uploads the same test evidence. No extension bytes, npm package
tree, user profile, browser state or prior test results are cached by this action.
The owner-approved supply-chain pin policy applies to the new action too.

## Measured motivation, 2026-12-25

Successful [main CI run 51695501137](https://github.com/Chris0Jeky/NavSentinel/actions/runs/51695501137)
on `03ae6e8f0a7eeb28fb9f1df1f020e5316831f16d`. Logs show the existing npm tarball cache
restored, but each shard separately downloaded the same Playwright Chromium 143
(revision 1200), FFmpeg 1011 and headless shell 1200.

| Shard/job ID | Locked npm install (s) | Build + content-loader/perf preflight (s) | Browser binary download span (s) |
|---|---:|---:|---:|
| 1 / 159804119979 | 36.59 | 1.47 | 5.08 |
| 2 / 159804119906 | 40.88 | 1.58 | 6.83 |
| 3 / 159804119973 | 40.19 | 1.55 | 6.83 |
| 4 / 159804119932 | 58.23 | 2.08 | 8.30 |
| 5 / 159804119940 | 57.23 | 2.20 | 7.39 |

These are timestamp spans, not hosted billed savings. The total repeated browser
download span was about 34.4 runner-seconds; the cache restores also cost time and
a new key is cold once. OS dependency installation remains. This is primarily
a bandwidth/repeated-download reduction on warm runs after the first save.
Measure hosted restore/transfer cost and hit rate before expanding the cache.
The browser install's `--dry-run` from the locked local dependencies lists all three
binary directories within the cached path, matching the observed CI downloads.

The build/preflight itself was only about 1.5–2.2 s per shard; a new shared build job
would add another npm setup/download round and could delay existing parallel lanes.
Do not feed the final Build/Unit `dist` to shards: that job deliberately switches
to the research-only reputation profile after packaging the release-eligible extension.
The observed slow npm setup warrants separate profiling; a warm-cache
`npm ci --prefer-offline` experiment under the VM proxy was inconclusive, so no
install/audit behavior is changed here. Shard timing/rebalance is a separate lane.

## Larger follow-up candidate: share same-run dependency setup, not a cache of node_modules

The sampled five shards spent a total of about 233 runner-seconds on locked npm
installation despite warm npm tarball caches. A separate installed-dependency
artifact experiment may be worth more than sharing the approximately two-second
extension builds. It is **not implemented here**: changing this topology deserves
evidence because a stale/mixed installed dependency tree could invalidate security
test results.

A shadow-only candidate would install once after a non-empty plan on the same
Ubuntu 24.04 image and architecture, record the exact checked-out merge SHA,
package-lock hash, Node version/ABI and installed-tree manifest (including modes
and relative symlink targets), and publish an immutable, same-run-ID tar artifact.
Each consuming shard must check out the same merge SHA, use the exact Node runtime,
validate the archive transport/source/tree digest and refuse missing/extra/tampered
files before executing any dependency. A tar preserves executable modes; reject
absolute/traversal paths, symlinks escaping the tree and unexpected file kinds.
Never restore this installed tree from a previous PR/run or from an attacker-selected
artifact. Build/Unit and release remain independently locked installs.
The source checkout, extension build and profile/content-loader/performance checks
still run on each shard, along with its exact serial browser test list. An install
failure or failed artifact verification must fail the existing E2E verdict, not
produce a skipped-green gate. A successful none-plan must still avoid browser jobs.

Qualification before proposing a change: compare identical enumerated tests,
exit/failure behavior, installed dependency identities and fresh extension build
bytes on the original versus artifact route, with five paired runs under the
same runner image and warm/cold state. Deliberate wrong-SHA/lock/ABI, missing or
changed entry and traversal/symlink cases must fail before a shard executes the
bundle. Preserve npm audit/reporting in the single fresh install and never
substitute a cache hit for it. Measure total runner-seconds, artifact upload/
restore/verification overhead and critical path separately: the install was
parallel originally, so removing four repetitions is a compute opportunity, not
a fourfold wall-clock improvement. Do not add a wait for the unrelated Build/Unit
research-profile job or trigger a real release in the shadow experiment.
