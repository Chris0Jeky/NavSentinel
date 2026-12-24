# Heedline repository guide

Heedline (formerly NavSentinel) is a local-first Chrome MV3 extension built with
TypeScript, Vite, Vitest, and Playwright. It protects abuse-heavy browser surfaces including
deceptive navigation, risky credential submits, DoubleClickjacking, and
ClickFix/fake-CAPTCHA overlays. The project is a pre-release private alpha and
has zero runtime network calls by design.

Internal identifiers keep the former name on purpose, so existing installs keep
their data and older exports still import: storage keys, DOM ids and
`data-navsentinel-*` markers, export format identifiers, the `[NavSentinel]`
console-log prefix, `NAVSENTINEL_*` environment variables and the repository name.

Owner decision #499 (2026-07-31) retired the repository-local agent harness.
There is no lifecycle hook, command floor, agent-validation script, or Harness
CI job. Do not recreate those surfaces without a new explicit owner decision.
The tier declaration alone was restored on 2026-09-27 by owner decision:
`.agent-harness/tier.json` declares T2 with push and merge free. It adds no
hook or check. User- or runtime-level settings outside this
repository are separate and are not described or verified here. `.mcp.json`
contains optional credential-free tooling, not an enforcement layer.

## Start here

- `autodoc/AGENT_INDEX.md` maps product seams to focused verification.
- `docs/Project_Roadmap.md` and live GitHub issues hold execution truth.
- `ACTION_ITEMS.md` holds human-owned decisions and manual checks; use stable
  `AI-N` identifiers when working that queue.
- Source is under `extension/src/`; `extension/dist/` is generated output.

Avoid bulk-reading `node_modules/`, generated output, `test-results/`,
`playwright-report/`, `artifacts/`, `RESOURCES/`, `HistoryDump.txt`, and
`docs/archive/` unless the task needs their provenance.

## Product invariants

- No runtime telemetry, remote fetch, credential exfiltration, or password-value
  storage. Bundled resources loaded with `chrome.runtime.getURL(...)` remain
  local and are allowed.
- Keep MAIN-world patches narrow, validate every bridge message, persist
  short-lived critical state in `chrome.storage.session`, and cover every
  required frame.
- Do not edit `extension/dist/` or generated reputation/top-site artifacts.
- Keep navigation, credential, service-worker, and UI changes separate unless
  the behavior crosses those seams.
- The default interaction-only profile has no reputation runtime or bundled
  asset. `research-reputation` uses a reserved-domain fixture, is unpacked-only,
  and must never be packaged or described as user protection.

## Focused verification

| Changed seam | Proving command |
| --- | --- |
| TypeScript | `npm run typecheck` and `npm run lint` |
| One unit seam | `npx vitest run tests/<name>.test.ts` |
| Quick pass over what a branch touched | `npx vitest run --changed origin/main`; it misses tests that read files with `fs`, so it never replaces `npm test` (CI always runs every unit test) |
| Shared/content/service-worker logic | `npm test` |
| Manifest, worker imports, bundling | `npm run build` |
| Content-loader identity, MV3 worker imports | `npm run check:content-loader` and `npm run check:mv3-worker` |
| MAIN-world guard, bridge, detections | `npm run build` then `npm run test:e2e` |
| Service-worker lifecycle/rollback | `npm run build` then `npm run test:e2e:rollback` |
| Behavior on current branded Chrome | `npm run build` then `npm run test:e2e:branded` (`NAVSENTINEL_REALISTIC_CHROME=1` enables the back/forward cache and Chrome's popup blocker). Runs without windows; `NAVSENTINEL_HEADED=1` shows them and adds the tests that need real window focus, which CI always runs |
| Owner browser procedures (automated evidence, never a Gate-3 result) | `npm run build` then `npm run test:acceptance`; see `docs/testing/BRANDED_CHROME_VALIDATION_2026-09-24.md` |
| Release profiles | `npm run build`, `npm run check:release-profile -- --release`, then `npm run build:research-reputation` |
| Reputation/corpus research data | `npm run check:topsites`, `npm run build:bloom:test`, `npm run check:bloom-size` |
| Security-programme registry/views | `npm run security:check` |
| Performance-sensitive code | `npm run build` then `npm run check:perf-budget` |
| Version or manifest bump | `npm run verify:versions` |
| Package/release code | `npm run package:ext` |

`.github/workflows/ci.yml` runs product `build-and-unit` and `e2e` jobs, plus a
tag-only release job. `e2e` is the result of five parallel shards planned by
`scripts/ci-e2e-plan.mjs`: a pull request runs all browser tests unless every changed path
is on its allowlist (then none) or only specs changed (then those plus smoke). Pushes to
`main`, tags and manual runs (`gh workflow run ci.yml --ref <branch>`) always run them all. Every Playwright lane needs a build first; the default and branded lanes fail
fast when `extension/dist/` is absent. `NAVSENTINEL_ALLOW_MISSING_BUILD=1` opts out,
but every extension spec then skips, so such a run is never a passing proving command.
Specs in the other lanes may still skip without a build. The default Playwright run selects smoke,
regression, and Phase-2 coverage; PR #504 repaired the `@phase2` project that
had previously been unreachable under issue #488.

## Known pitfalls

- Local e2e under contention gives false toast timeouts: confirm with
  `CI=1 npm run test:e2e`; exact-head CI is the authority
  (`docs/agentic/FAILURE_LEDGER.md`).
- Bundle budgets run close to their limits: re-measure `npm run check:perf-budget`
  after every size-growing merge.
- Windows Defender flags literal ClickFix payload samples in source and fixtures:
  build obfuscated samples at runtime (see `tests/clickfix-detector.test.ts`), and
  never stage a Defender-quarantine deletion.

## Browser-surface release check

Human Gate-3 applies only when a change alters shipped browser behavior:
MAIN-world interception, credential submits, service-worker navigation,
MutationObserver detection, or visible UI. Test/Gym-only, documentation, and
dependency-only changes do not require it. The current human queue and guides
are in `ACTION_ITEMS.md` and `docs/agentic/GATE3_GUIDES.md`.

Loading or reloading an unpacked extension at `chrome://extensions` is always
human-owned. Agents build the exact `extension/dist`, report its Git head and
expected runtime markers, and may inspect a claimed target tab only after the
owner confirms the reload; they must not control that page or attempt reload
workarounds. A target-page reload or partial readiness signal is not proof that
Chrome accepted the intended artifact.

## Optional workflow aids

The remaining `.claude/skills/` and `.agents/skills/` files are optional domain
references. They are not hooks, gates, or a parity contract, and the two
runtimes may evolve independently. Product commands and observed behavior are
authoritative when a workflow note is stale.
