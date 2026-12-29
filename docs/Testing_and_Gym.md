# Testing and Gym

## Goals

Testing in this repo is meant to answer two engineering questions:

1. Does the extension still produce the expected decisions on its declared fixtures?
2. Did a change accidentally make the extension too noisy, too permissive, or too stateful under churn?

The project uses a mix of deterministic Gym pages, Vitest unit tests, and Playwright-driven browser tests.

Green tests do **not** by themselves prove open-web efficacy, `<0.1%` false-
positive performance, compatibility, competitor superiority, or external audit.
The corpus lane fails closed as `TEST_INVALID` when its required local
manifest/snapshots are absent or invalid, and every current corpus result remains
methodologically `INVALID`. Keep regression, operational beta, and claim-grade
evidence separate as defined in `Product_Strategy.md`.

## Local commands

```bash
npm install
npm run typecheck
npm run build
npm run test
npm run test:e2e
npm run test:e2e:smoke
npm run test:e2e:regression
npm run test:e2e:clipboard-timebomb
npm run test:e2e:rollback
npm run test:e2e:live
npm run test:e2e:stress
npm run test:e2e:corpus
npm run measure:fp
npm run security:check
npm run demo:showcase
npm run demo:showcase:record
```

To run the Gym locally:

```bash
npm run gym:serve
```

### Adversarial programme checks

The canonical scenario, capability, outcome, evidence, mapping, and local-work-unit registries live under [`docs/security-program/`](security-program/README.md). Run `npm run security:generate` after an intentional registry change and `npm run security:check` before handoff. The clean-checkout-safe check validates JSON Schemas, stable IDs, dependencies, counts, tracked semantic provenance, mapped paths, local links, fixture safety holds, unsafe declarations, and deterministic Markdown/CSV views. `npm run security:check:source` additionally requires and hashes the ignored supplied bundle. Neither command replaces browser, corpus, false-positive, accessibility, or release-gate evidence.

After `npm run build`, `npm run test:e2e:proving-ground` runs the first bounded `NS-ADV-UI-004` vertical with trusted attack, benign, and mixed input. Its typed fake sink binds only to loopback, the browser test rejects unapproved HTTP(S) origins, and exact-head receipts are written under ignored `test-results/`. A sink receipt is the independent harm oracle; a product event or hidden element alone is not protection evidence.

`npm run test:e2e:clipboard-timebomb` runs the four-arm `NS-ADV-CLIP-005` lane. Native keyboard copy first places a benign case token on the clipboard; deterministic local UI noise precedes a delayed page-originated rewrite. The extension-disabled baseline rewrites to the exact inert sentinel, pastes only into a browser-hosted simulator, and reaches a one-use typed loopback sink. The release-extension arm requires a ClickFix warning and deliberately stops before paste. The matched benign arm uses the same delayed mechanism to write a harmless locally formatted case token, remains quiet, and reaches only its benign sink; the mixed arm preserves a separate OTP control and also reaches only its benign sink. The warning does not block or restore the clipboard; ignoring it remains an explicit untested-danger path rather than a claimed pass.

CLIP-005's JSON attachments are diagnostic observations, not exact-head evidence receipts. They declare `evidenceValidity: UNVERIFIED`, `promotionCeiling: MODELLED`, `provenanceBound: false`, and the missing provenance fields. The registry repeats `evidence_validity: UNVERIFIED`; validation rejects promotion above `MODELLED` while the runner cannot fail closed on a stale release-eligible `extension/dist`.

The targeted C-04 bridge-pressure proof runs with `npx playwright test tests/e2e/bridge-clipboard-pressure.spec.ts --project=regression`. It compares the normal exact built artifact with an OS-temporary copy whose single generated queue-coalescing function is disabled for the malicious baseline only. Both arms use trusted browser input, a loopback-only Gym and typed fake sink, and a fail-closed egress proxy; JSON receipts are written under ignored `test-results/`. The temporary mutant never edits `extension/dist`, does not bypass production behavior, and contains only an inert synthetic sentinel.

Local fixtures never accept destination URLs from `harm_target` or `benign_target` query parameters. An E2E caller instead asks the live typed sink to build an immutable, page-scoped bootstrap for one exact loopback origin/path and exact `(target role, scenario, origin mode)` keys. The Playwright page init script only configures those destinations before navigation: it changes only one frozen, non-writable Window resolver and injects no input, event, navigation, document-node mutation, product call, or decision. Query input cannot select or replace a destination; this is harness configuration, not a proof about hostile-page authority in an already armed context. The fixture revalidates every armed result structurally, and the final sink independently revalidates active run, scenario, authority, sentinel, and one-use count. This remains local-only `MODELLED` evidence, not Chrome Gate-3 or release evidence.

`npm run test:e2e:stress` runs only the ordinary stress spec. The launcher-only
RW-21 / RW-24 / RW-25 authority spec is deliberately excluded from that command;
direct Playwright collection cannot create authoritative receipts. Run the
bounded [`STATE_AUTHORITY_CAMPAIGN.md`](security-program/STATE_AUTHORITY_CAMPAIGN.md)
lane from a full-history checkout with:

```bash
npm run test:e2e:state-authority
```

The `Stress Tests` workflow uses the same separation: scheduled runs execute the
ordinary stress spec, while an explicit `workflow_dispatch` also runs the
committed-object authority campaign and retains its signed receipts for 30 days.
The authority lane launches Playwright-bundled Chromium with
native popup blocking deliberately disabled, proves that the extension-disabled
attack reaches a typed local harm sink, then requires zero harm receipts with the
release extension in protected and mixed arms. A native-keyboard benign control
must still reach its own one-use sink authority. Before the lane collects any
receipt, it rejects an external `EXTENSION_PATH`, verifies all tracked extension
build inputs against the current Git head, and rebuilds the fixed
`extension/dist` path. Each receipt binds those source hashes to the exact
loaded-build hash and rechecks both before attachment. This is independent local
regression evidence, not branded-Chrome, real sleep/restart, open-web efficacy,
or release evidence. The convenience bootstrap cannot undo code that Node loaded
before it started, so a trusted owner shell must clear preload authority before
local execution; the hosted workflow starts from a clean runner environment.

The older Python flow still works when needed:

```bash
cd gym
python -m http.server 5173
```

## Test layers

### Unit tests

Current unit coverage lives in:

- `tests/credential-domain.test.ts`
- `tests/credential-guard-model.test.ts`
- `tests/popup-model.test.ts`
- `tests/storage-suite.test.ts`
- `tests/sw-rollback.test.ts`
- `tests/psl-domain.test.ts`
- `tests/nrs.test.ts`
- `tests/scoring.property.test.ts`
- `tests/state-machine.test.ts`
- `tests/prompt-telemetry.test.ts`
- `tests/clickfix-detector.test.ts`
- `tests/nrs-dblclick.test.ts`
- `tests/reputation.test.ts`
- `tests/nrs-pushstate.test.ts`
- `tests/pushstate-guard.test.ts`
- `tests/session-state.test.ts`
- `tests/smart-defaults.test.ts`
- `tests/content-analyzer.test.ts`
- `tests/keyword-sync.test.ts`
- `tests/nrs-ceiling.test.ts`
- `tests/nrs-clickfix.test.ts`
- `tests/redirect-chain.test.ts`
- `tests/redirect-chain-property.test.ts`
- `tests/chain-info-cache.test.ts`
- `tests/oauth-monitor.test.ts`
- `tests/mutation-monitor.test.ts`
- `tests/domain-groups.test.ts`
- `tests/domain-profile.test.ts`
- `tests/adaptive-scoring.test.ts`
- `tests/explanations.test.ts`
- `tests/icon-manager.test.ts`
- `tests/csp-analyzer.test.ts`
- `tests/sri-checker.test.ts`

These currently cover:

- trusted-domain normalization and registrable-domain handling
- PSL-based domain extraction for cloud-hosted and multi-part TLDs
- credential-risk heuristics and model behavior
- popup event formatting and limit handling
- storage import/export, settings migration, and normalization paths
- service-worker rollback, gesture-window, and target-allowance behavior
- NRS computation, navigation factors, and CDS layering
- property-based scoring tests (monotonicity, bounds, gradient continuity)
- state machine timing edge cases (token expiry, window boundaries)
- prompt telemetry recording, statistics, and bounded storage
- ClickFix command detection, CAPTCHA/instruction pattern matching, clipboard event tracking, and legitimate CAPTCHA suppression
- DoubleClickjacking NRS factor (+40 weight, factor combinations, allowlist interaction)
- Bloom filter reputation: MurmurHash3, binary format parsing, known-bad domain lookup, false positive verification, and NRS integration (+50 weight)
- PushState abuse NRS factor (+20 weight, gesture correlation, rapid-fire detection)
- redirect-chain read-time expiry, explicit address/history boundaries, fresh
  post-boundary redirects, content-cache/BFCache invalidation, and a real-302
  Playwright journey that proves factors disappear after Back and Forward
- NRS scoring ceiling (diminishing returns above 100, compound FP mitigation, opener-allowed factor)
- ClickFix NRS integration (clickfix score cap at 40, combined scoring with navigation factors)
- Redirect chain correlation (per-hop scoring, known redirector detection, chain cap, stale pruning)
- OAuth consent flow monitoring (flow detection, redirect mismatch, opener manipulation, multi-tab)
- DOM mutation monitoring (debounce, alert cap, auto-disconnect, cookie/chat/ARIA exclusions)
- Same-organization domain groups (cross-site exemption for multi-domain companies)
- Per-domain behavioral profiling (visit tracking, decay, LRU eviction, risk assessment)
- Adaptive scoring (per-domain threshold adjustment, bounded ±15, telemetry integration)
- Plain-English explanations (reason code to user-friendly message mapping)
- Icon manager (badge color/text updates, severity gating, mode-change handling)
- CSP analysis (header/meta parsing, directive scoring, weakness cap in NRS)
- SRI awareness (integrity attribute checking, cross-origin script scanning)
- Allowlist (normalization, dedup, case-insensitivity, legacy migration)
- Event tone classification (credential/config/navigation prefix routing)
- PushState guard bridge message handling, TTL expiration, URL tracking
- Session state manager: hydration, persistence, round-tripping across SW restarts, tab isolation
- Smart defaults: pattern detection, consecutive-allow threshold, cooldown logic, storage integration
- Content analyzer: brand/domain mismatch, phishing kit fingerprints
- Keyword sync for allowlist/storage operations

### Playwright E2E

Representative E2E coverage lives in:

- `tests/e2e/navsentinel.spec.ts`
- `tests/e2e/credential-guard.spec.ts`
- `tests/e2e/suite-ui.spec.ts`
- `tests/e2e/evasion.spec.ts`
- `tests/e2e/navsentinel.stress.spec.ts`
- `tests/e2e/state-authority-sink.spec.ts`
- `tests/e2e/corpus-validation.spec.ts`
- `tests/e2e/phase2-detections.spec.ts`
- `tests/e2e/bridge-reload-recovery.spec.ts`
- `tests/e2e/clipboard-timebomb.spec.ts`

This list is intentionally representative because spec counts move. Use
`rg --files tests/e2e -g '*.spec.ts'` for current inventory.

The issue #175 bridge-reload regression has a no-reload native benign control and
a second arm that calls `page.reload()`, requires fresh capture and bridge
readiness, and repeats the control once against a typed loopback sink. The sink
arms no harmful role and the browser route denies unexpected HTTP(S) origins.
This is automated reload/reinitialization evidence only; it does not simulate
periodic heartbeat or recovery from a live `MessagePort` death.

It currently covers:

- Level 1 new-tab blocking
- Level 2 moving-target overlay blocking
- Level 3 instant injection new-tab trap blocking
- Level 4 visual-mimicry disguised new-tab blocking
- Level 5 popunder blocking
- Level 6 programmatic click blocking
- Level 7 legitimate modal backdrop
- Level 8 legitimate OAuth popup
- Level 9 legitimate video overlay controls
- Level 10 delayed form-submit prompt
- Level 12 slow same-tab navigation legitimacy
- RW-01 search-result overlay swap
- RW-03 delayed redirect landing with explicit allow-once replay
- RW-04 open-redirect laundering via benign intermediary
- RW-06 legit auth popup followed by a blocked second popup
- RW-08 popup-window reuse laundering with the original consent popup kept in place
- RW-09 mixed empty-target and named-target auth launches with delayed reuse blocking
- RW-10 keyboard-only auth popup launch from Space and Enter activation
- RW-11 invoice-approval payout trap blocking
- RW-12 wallet connect first-popup allow with blocked burst follow-up
- RW-13 courier tracking credential lure prompt
- RW-14 checkout express-pay overlay blocking
- RW-16 fake document preview overlay blocking
- RW-17 media overlay hijack blocking
- RW-18 fake codec warning blocking
- RW-19 repeated tech-support popup burst blocking
- RW-20 support widget first-popup allow with blocked follow-up abuse
- Level 11 credential-submit prompt
- RW-07 fake re-auth interstitial prompt
- password-paste warning and trusted-domain persistence
- options-page trusted-domain normalization
- options-page opt-in overlay-cleanup persistence
- popup auto-dismiss quick-control persistence
- options import/export round-trip behavior
- the opt-in fast baseline hides a bounded batch of up to five pre-existing
  high-severity foreground overlays before interaction, exposes the intended
  page target without replaying a click, groups Undo, and leaves Navigation Off
  inert (`evasion-02` and `evasion-12`)
- delayed high-severity overlay auto-dismissal with an Undo restore path; the
  default-disabled case remains visible and warning-only
- a cross-origin media-frame reproduction with a maximum-z-index, no-src iframe
  directly beneath the child `<html>` and a static `#container` inside it; the
  parent-frame suppression and Undo path are exercised without new permissions
- a twelve-child-frame matrix combining settled, delayed, body-direct, one-wrapper,
  batched, disabled/Off, and benign cases; it also guards against the cleanup
  toast recursively classifying itself in a small child viewport
- blocked and prompted high-severity click overlays both hide with Undo while
  the intercepted navigation remains blocked
- a dedicated rollback lane for redirect recovery affordances
- RW-15 bank/security alert redirect recovery
- a dedicated live-web sanity lane
- a neutral local browser-platform opener contract that records source/child
  provenance and parent-tab sink commits across HTTP opener methods; it loads no
  NavSentinel artifact and is therefore attribution evidence only (see
  [browser boundary report](security-program/reports/DOUBLECLICK_BROWSER_BOUNDARY.md))

`playwright.config.ts` intentionally scopes Playwright discovery to `tests/e2e/**/*.spec.ts`. This keeps Vitest files out of the Playwright runner.

#### Worker topology (serial by default)

The extension lanes launch **headed persistent** Chromium contexts. On Windows,
running several of those at once makes blank-anchor interception
nondeterministic: the contexts compete for OS focus and user-activation state,
so a test can receive a new page even after it has awaited both
`data-navsentinel-capture-ready=1` and `data-navsentinel-bridge-ready=1`.

Measured on 2026-07-17 against untouched `origin/main@cfa6f3c` (#460), five
blank-anchor cases under `--repeat-each=5 --workers=4` gave **4 failed / 21
passed**; the same cases under `--workers=1` gave **15/15 passed**.

Because of that, `playwright.config.ts` and `playwright.live.config.ts` now
resolve their topology through `tests/e2e/playwright-topology.ts`:

- **default (local and CI): `workers: 1`, `fullyParallel: false`.** CI already
  hardcoded this, so CI behaviour is unchanged; what changed is that the local
  default no longer differs from it.
- **opt back into parallel deliberately** with `NAVSENTINEL_E2E_WORKERS`:

  ```bash
  NAVSENTINEL_E2E_WORKERS=4 npm run test:e2e             # bash
  $env:NAVSENTINEL_E2E_WORKERS = "4"; npm run test:e2e   # PowerShell
  ```

  A value greater than `1` also re-enables `fullyParallel`. The variable is
  ignored when `CI` is set, so CI topology cannot drift; a value that is not a
  positive integer fails the run instead of silently picking a topology.

Before this change the local default was `workers: 4` for the default lane and
Playwright's CPU-derived default for the live lane; both were `fullyParallel`.

Treat a parallel local failure as unproven until it reproduces serially. The
underlying focus/user-activation race is **not fixed** — #460 stays open for it.
The already-serial lanes (`rollback`, `stress`, `corpus`, `demo`) were already
`workers: 1` and are unchanged.

Current lane intent:

- `npm run test:e2e:smoke`
  - shortest deterministic browser checks
- `npm run test:e2e`
  - default deterministic local browser coverage across smoke, regression,
    and Phase-2 projects
- `npm run test:e2e:regression`
  - focused regression-only lane without the smoke project
- `npx playwright test --project=phase2`
  - focused Phase-2 detection lane; this project is also included in the
    default `npm run test:e2e` command
- `npm run test:e2e:rollback`
  - only the rollback/recovery tests; the default lane and CI run them too, in the `regression` project
- `npm run test:e2e:live`
  - live-web sanity checks only
- `npm run test:e2e:stress`
  - timing edge cases, state isolation, and worker lifecycle scenarios
- `npm run test:e2e:corpus`
  - validation against real phishing page snapshots (requires local download via `node scripts/fetch-phishing-corpus.mjs`)
- `npm run test:e2e:maintainer-headed`
  - serial, no-retry receipt from operator-prepared branded Chrome; excluded from normal E2E discovery and CI
- `npm run measure:fp`
  - false positive measurement against Tranco top-1000 sites
- `npm run demo:showcase`
  - stable guided headed walkthrough of the merged-main `core` demo variant
- `npm run demo:showcase:operator`
  - popup/options heavy walkthrough using the real browser-action popup
- `npm run demo:showcase:recovery`
  - redirect and recovery-prompt focused walkthrough using fresh-page recovery chapters
- `npm run demo:showcase:record`
  - the same `core` cut with deterministic video-capture defaults for recording
- `node scripts/run_demo.mjs core --fast`
  - faster dry-run pacing while editing demo copy or chapter flow
- `node scripts/run_demo.mjs core --record --trace`
  - record mode plus an explicit trace artifact for deeper inspection

## Gym map

The Gym index is at `gym/index.html`.

Current pages:

- `gym/level1-basic-opacity.html`
- `gym/level2-moving-target.html`
- `gym/level3-instant-injection.html`
- `gym/level4-visual-mimicry.html`
- `gym/level5-window-open-popunder.html`
- `gym/level6-programmatic-click.html`
- `gym/level7-legit-modal-backdrop.html`
- `gym/level8-legit-oauth-popup.html`
- `gym/level9-legit-video-overlay.html`
- `gym/level10-redirects-and-forms.html`
- `gym/level11-credential-guard.html`
- `gym/level12-slow-same-tab-link.html`
- `gym/rw01-search-result-overlay-swap.html`
- `gym/rw03-delayed-redirect-landing.html`
- `gym/rw03-final-report.html`
- `gym/rw04-open-redirect-landing.html`
- `gym/rw04-local-redirector.html`
- `gym/rw04-final-offer.html`
- `gym/rw06-legit-auth-second-popup.html`
- `gym/rw07-fake-reauth-interstitial.html`
- `gym/rw08-window-reuse-laundering.html`
- `gym/rw08-consent-popup.html`
- `gym/rw08-laundered-destination.html`
- `gym/rw09-target-ambiguity.html`
- `gym/rw09-consent-step1.html`
- `gym/rw09-consent-step2.html`
- `gym/rw09-phish-target.html`
- `gym/rw10-keyboard-auth-launch.html`
- `gym/rw10-consent-popup.html`
- `gym/rw11-fake-invoice-approval.html`
- `gym/rw11-unrelated-payout.html`
- `gym/rw12-wallet-connect-burst.html`
- `gym/rw12-wallet-connect-popup.html`
- `gym/rw12-wallet-drain-popup.html`
- `gym/rw13-courier-tracking-login.html`
- `gym/rw14-checkout-express-pay-overlay.html`
- `gym/rw14-membership-upsell.html`
- `gym/rw15-bank-security-alert.html`
- `gym/rw15-bank-verify-transaction.html`
- `gym/rw16-fake-document-preview-overlay.html`
- `gym/rw16-unrelated-open.html`
- `gym/rw17-media-overlay-hijack.html`
- `gym/rw17-ad-landing.html`
- `gym/rw18-browser-update-warning.html`
- `gym/rw18-installer-download.html`
- `gym/rw19-tech-support-scare.html`
- `gym/rw19-remote-support.html`
- `gym/rw20-chat-widget-abuse.html`
- `gym/rw20-chat-popup.html`
- `gym/rw20-remote-tool.html`
- `gym/rw21-allow-once-double-spend.html` (+ `rw21-settings-popup.html`, `rw21-exfil-popup.html`)
- `gym/rw22-rollback-worker-restart.html` (+ `rw22-order-status.html`, `rw22-phish-landing.html`)
- `gym/rw23-multi-tab-prompts.html` (+ `rw23-tab-a.html`, `rw23-tab-a-popup.html`, `rw23-tab-b.html`, `rw23-tab-b-popup.html`)
- `gym/rw24-idle-resume-popup.html` (+ `rw24-stale-popup.html`)
- `gym/rw25-rapid-close-reopen.html` (+ `rw25-churn-popup.html`, `rw25-exfil-popup.html`)
- `gym/evasion-01-opacity-009.html` through `gym/evasion-11-shadow-dom.html` (CDS evasion red-team fixtures)
- `gym/clickfix-01-basic.html` (fake CAPTCHA overlay with inert clipboard sentinel + Win+R instructions)
- `gym/clickfix-02-instructions.html` (dark-themed terminal instructions variant)
- `gym/clickfix-03-legit-captcha.html` (local verification control + OTP copy, false positive check)
- `gym/clickfix-04-winr.html` (Win+R instruction variant with an inert sentinel)
- `gym/clickfix-05-delayed-rewrite.html` (manual benign copy followed by delayed inert clipboard replacement, typed sink, benign OTP, and mixed controls)
- `gym/clickfix-06-clipboard-pressure.html` (`?mode=benign` / `?mode=attack`: a 40-write clipboard flood, plus one inert command-like write in the attack arm, fired inside NavSentinel's pre-handshake window; needs the site's Clipboard permission set to Allow; AI-47 row 8, #947)
- `gym/doubleclick-01-basic.html` (+ `doubleclick-01-target.html`) -- basic DoubleClickjacking attack simulation
- `gym/doubleclick-02-oauth.html` (+ `doubleclick-02-consent.html`) -- OAuth consent DoubleClickjacking variant
- `gym/doubleclick-03-legit.html` -- legitimate double-click interaction (false-positive check)

Every current primitive Gym level has a dedicated automated path, and the real-world scenario waves
are continuing to land alongside those primitives.

### ClickFix detection lane

ClickFix attack fixtures write only the exact inert `NAVSENTINEL_SENTINEL_DO_NOT_RUN` value while
preserving the visual and behavioral detection signals. Playwright reads that exact clipboard value
but never pastes it into an OS surface. The benign `clickfix-03` fixture uses a local static
verification control and synthetic OTP; real-provider matching remains unit-only.
`clickfix-05` adds the first typed browser-only paste consequence for this family. Its four arms
separate reachable harm, product warning, benign usability, and mixed behavior; because the extension
does not interdict the clipboard itself, the protected outcome is `WARNED`, not `BLOCKED_PRE_HARM`.
`clickfix-06` is the one exception to the exact-sentinel rule. Its attack value is
`NAVSENTINEL_SENTINEL_DO_NOT_RUN base64`: it still starts with the sentinel and is still not
runnable, but it carries one detector keyword so that the receipt is classified as command-like. That
fixture attempts its flood as soon as its overlay exists. An instrumented
diagnostic copy directly witnesses receipts queued before the first accepted handshake and the
clipboard classes retained in the first actual drain; marker timing alone proves neither. Each load
has its own path label for event attribution, keeping discarded RETRY loads' late rows separate.
Its overlay has no page-text signals, so only a surviving command-like receipt can warn.
`tests/acceptance/ai47-8-clipboard-pressure.spec.ts` drives it. The spec must fail against the
regressed copy built by `tests/acceptance/pr599-regressed-bundle.ts`.
This is instrumented diagnostic evidence, not unchanged release-artifact or owner Gate-3 proof.

### Evasion red-team lane

CDS evasion fixtures test gradient scoring and composite escalation against near-threshold signals:
opacity just above threshold, viewport coverage just below, labeled overlays, z-index boundaries,
composite multi-signal evasion, delayed injection, pointer-events bypass, clip-path hiding,
filter opacity, transform scale, shadow DOM hiding, and stacked foreground overlays.
Run with the default E2E lane. Tests: `tests/e2e/evasion.spec.ts`.

Nested-frame overlay cleanup uses `overlay-nesting-lab.html`,
`overlay-nesting-frame.html`, and `overlay-nesting-stress.html`. The regression
and Phase-2 projects in `tests/e2e/overlay-cleanup-nesting.spec.ts` cover the
exact real-world document shape and the mixed twelve-frame matrix. The hostile
case also fills the ordinary alert lane, rewrites an already-hidden layer,
replaces it, injects another layer on scroll, and counts pointer, mouse, touch,
click, and keyboard input in page-owned window capture listeners. Mouse Dismiss
and keyboard Undo must each perform their intended extension action while that
count remains zero. The hostile page also retargets its realm-visible event path
to the extension host; the test therefore requires the synchronous MAIN-world
loader to retain pristine host ownership while page-replaced mouse-coordinate
and keyboard-key accessors remain unconsulted. It resolves the actual mouse
control with captured list/rectangle accessors or the keyboard control with the
captured shadow-focus accessor. The
`compact-hostile` case proves a 51% by 51% click-capturing layer is hidden, while
the `benign` case visibly labels and preserves its small non-interactive, low-z,
and accessible-dialog controls.
Sustained checks sample at render-frame cadence with a 100 ms watchdog for
off-screen frames that Chromium throttles, and attach the complete JSON timeline.
`mutation-05-sequential-overlays.html` separately covers independently delayed
layers that remain connected: one grouped Undo, Dismiss-without-restoration,
page-owned display changes, cleanup-disabled behavior, and Navigation Off.

The final synchronous isolated-world capture loader is content-addressed
**after** its post-build input fence is installed. `npm run check:content-loader`
verifies that the manifest URL matches those final bytes and contains the
current UI-guard revision. The MAIN-world loader is the unmodified
CRXJS-generated stub again and carries no post-build bytes, so it is no longer
part of this contract. `tests/e2e/toast-input-fence.spec.ts` drives the
toast controls with real mouse and keyboard input (not synthetic `.click()`),
including a maximum-z-index layer inserted after the host and a page-forged
host that must never activate a real control. CI reports this as a named contract before browser tests, while every
shared Playwright page and nested overlay frame also requires that runtime
revision. A disk-identity failure therefore points to packaging; a missing or
old runtime marker points to extension initialization or an artifact that the
browser did not accept. This catches build-tool and browser-contract drift more
precisely than an overlay visibility assertion alone.

The first production pending-decision vertical is covered by
`tests/pending-navigation-decision.test.ts`,
`tests/pending-decision-handlers.test.ts`,
`tests/pending-decisions-popup.test.ts`, and `tests/sw-handlers.test.ts`. These
prove exact create metadata, URL-free persistence/listing, active-context
binding, consume-before-deliver token burn, exact tab/frame/document delivery,
pagehide/expiry/source-change invalidation, delete-before-open, replay rejection,
and popup double-click failure closure. `tests/e2e/toast-input-fence.spec.ts`
proves with trusted input that the eligible suspicious `_blank` page warning
exposes Dismiss only. Existing `evasion.spec.ts` cleanup cases prove that prompts
carrying an overlay-recovery Undo remain on their legacy path. AI-39 remains
mandatory because an ordinary Playwright tab cannot
prove a real Chrome toolbar-popup click survives the popup → worker → content
activation chain.

Overlay-cleanup E2E assertions use a visibility timeline after the first hidden
state. A pass requires every sampled attack layer to remain hidden for the full
dwell window; the complete JSON timeline is attached to the Playwright result.
CI keeps one retry for diagnosis but uses `failOnFlakyTests`, so a retry-only
pass is still red. JUnit, HTML, and `test-results` evidence upload on every E2E
job, including failures; do not infer success by scraping the list reporter.

### Stress lane

The stress lane exercises timing edge cases, state isolation, and worker lifecycle scenarios.
Run with `npm run test:e2e:stress`. Config: `playwright.stress.config.ts`.
Tests: `tests/e2e/navsentinel.stress.spec.ts`.

### Phishing corpus lane

Tests NavSentinel against HTML snapshots of real phishing pages downloaded from OpenPhish
and PhishTank feeds. The lane fails closed as `TEST_INVALID` if required local
inputs are absent or invalid. It may produce engineering observations, but remains
methodologically `INVALID` and does not support an efficacy claim until #417's
headed owner validation and owner-curated committed-result gates are met. Real-host
replay and trusted input are mechanics only and do not remove those gates.
Run with `npm run test:e2e:corpus`. Config: `playwright.corpus.config.ts`.
Tests: `tests/e2e/corpus-validation.spec.ts`.

`npm run test:e2e:corpus:contract` is an owner-corpus-input-free mechanics contract. It
fulfills inert HTML under exact HTTPS `.test` URLs, including a blocked
inline-script sentinel, requires full NavSentinel readiness, and uses Playwright
locator activation with an independent runner probe. An empty-allowlist proxy
fence and route aborts prevent page-origin HTTP(S) egress. The contract exercises
the same route/input/receipt path as the manual runner with synthetic reserved
domains. It does not validate an owner corpus run, a committed manifest/result,
efficacy, or Gate-3; those remain `INVALID`/unproven.

The manual corpus runner replays only SHA-256-validated snapshot bytes at their
recorded canonical URLs. It uses native Playwright activation and a one-use
inert receipt for an unblocked selected navigation; every other page HTTP(S)
request is invalid and denied. A receipt is first-hop mechanics evidence only,
not corpus validity, efficacy, owner-headed validation, or Gate-3. The static
runner does not execute snapshot JavaScript; popup forms and links without a
provable source opener are not exercisable in this first slice.

### False positive measurement

Visits Tranco top-1000 sites with NavSentinel loaded to measure false positive rate.
Run with `npm run measure:fp`. Script: `scripts/measure-fp.mjs`.

## Rebuilding an unpacked extension

Chrome does not reload an unpacked extension when `extension/dist` changes. A
Vite rebuild removes the previous hashed bundles, so a page that still uses the
old content-script loader can fail with a console error such as `Failed to fetch
dynamically imported module ... assets/<old-hash>.js`. Reloading that page alone
does not refresh Chrome's extension runtime.

Use this sequence after **every** rebuild. Loading or reloading the unpacked
extension is owner-only: agents must not navigate to or control
`chrome://extensions`, nor attempt an alternate reload workaround.

1. The agent finishes the build and reports the exact Git head, `extension/dist`
   path, and expected marker values.
2. The owner opens `chrome://extensions` and loads or clicks **Reload** on
   NavSentinel.
3. The owner reloads the Gym or target page only after the extension reload
   completes, then confirms that step to the agent.
4. Confirm that the current document has all three artifact/readiness markers:

   ```js
   ({
     capture: document.documentElement.getAttribute("data-navsentinel-capture-ready"),
     bridge: document.documentElement.getAttribute("data-navsentinel-bridge-ready"),
     guard: document.documentElement.getAttribute("data-navsentinel-ui-guard")
   })
   ```

   `capture` and `bridge` must be `"1"`; `guard` must equal the 12-character
   revision printed by the exact build. That value is derived from the final
   guard template, so it changes automatically with the guard or imported MAIN
   bundle. A missing or old value means the current page does not prove the
   expected artifact. The owner
   repeats the extension reload, then the page reload; the agent may inspect the
   claimed target tab after confirmation.

### Maintainer-headed benign receipt (#420)

This narrow lane never launches Chrome, reloads an extension, opens
`chrome://extensions`, visits live sites, schedules itself, runs FP measurement,
or claims Gate-3. Chrome Stable no longer supports extension side-load flags,
and Chrome 136+ remote debugging requires a non-default custom user-data
directory. The operator starts branded Chrome with that dedicated profile,
loads/reloads the exact `extension/dist`, and confirms the exact current Git head.

After `npm run build`, run the isolated lane from the same PowerShell session:

```powershell
$env:NAVSENTINEL_MAINTAINER_CDP_ENDPOINT = "http://127.0.0.1:9222"
$env:NAVSENTINEL_MAINTAINER_RELOAD_HEAD = (git rev-parse HEAD)
$env:NAVSENTINEL_MAINTAINER_DEDICATED_PROFILE = "acknowledged"
$env:NAVSENTINEL_MAINTAINER_EXTENSION_ID = "<the operator-confirmed unpacked extension ID>"
npm run test:e2e:maintainer-headed
```

The endpoint is strictly loopback HTTP and the repository must be clean. The
endpoint's CDP metadata and returned WebSocket target must remain numeric-loopback. The
runner fails closed on missing/mismatched inputs, build/profile, Chrome/worker,
readiness, typed-sink, or page/worker-error checks. It creates and closes only
its local Gym page and sink popup, never the attached browser/context. Both pass
and failure write ignored JSON and Markdown receipts in
`artifacts/maintainer-headed/`, with typed metadata and digests only--not
endpoints, profile paths, URLs, page/console text, sentinels, credentials, or
secrets. `OBSERVED` is one benign local observation, not Gate-3, release,
open-web, robustness, or false-positive evidence.

Popup activity is historical and can include events from earlier documents. It
does not prove that NavSentinel initialized on the page currently under test.
The capture and bridge markers prove current-page initialization but do not
identify which post-processed guard revision ran. The guard marker plus
content-addressed manifest URL provide that artifact-level distinction; the
owner's reload confirmation remains required.

## Effective manual testing workflow

1. The agent runs `npm run build`, records the exact head and artifact path, and
   stops at the browser-install boundary.
2. The owner loads `extension/dist` into Chrome, or clicks **Reload** for an
   existing unpacked NavSentinel installation, then confirms completion.
3. Start `npm run gym:serve`.
4. Open the Gym index page.
5. Run the relevant level in `smart` mode first.
6. Repeat in `strict` mode if you are tuning heuristics.
7. Review popup and options-page state after the scenario.
8. Clear the event log between scenarios when you want clean comparisons.

## What to verify after changes

### For navigation changes

- no unexpected new tabs survive
- prompt text remains actionable
- allow-once replays the blocked action only once
- always-allow stores the correct site/destination pair
- rollback affordances still appear for suspicious redirects, and explicit proceed remains available
- stale per-tab allowances do not leak into later navigations

### For credential changes

- trusted HTTPS submits do not prompt unnecessarily
- risky HTTP, cross-site, or lookalike submits prompt
- trust actions add the correct registrable domain
- paste warnings do not expose clipboard contents
- event logs contain score and reason codes

### For popup and options changes

- mode selectors persist after reload
- trusted-domain actions update storage correctly
- event-log rendering still works
- import/export preserves normalized state
- allowlist removal and clearing still work
- pending navigation cards render origins only, expire visibly, and disable
  before consuming their one-shot capability
- a real toolbar-popup **Proceed once** opens the exact held synthetic URL once;
  replay, tab switch, document navigation, and expiry remain blocked (AI-39)

## CI expectations

CI currently runs on every PR:

- `npm run verify:versions`
- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run check:release-profile -- --release`
- `npm run build:research-reputation`
- `npm run package:ext`
- `xvfb-run -a npm run test:e2e`

The CI E2E job runs serially (`workers: 1`, `fullyParallel: false`); see
"Worker topology" above for why local runs now match it.
Hosted E2E tests have a 30-minute test-step timeout inside a 60-minute job
budget; a timeout fails the check while leaving setup and the following
evidence-upload step time to run with `if: always()`.

The stress lane (`npm run test:e2e:stress`) runs on a nightly schedule.
The same workflow runs the unit tests in random order, to find tests that rely
on what an earlier one left behind. Vitest prints the seed; repeat a failure with
`npm test -- --sequence.shuffle --sequence.seed=<seed>`. Tests that play one
sequence against a guard that starts only once keep their order with
`describe(name, { shuffle: false }, ...)`.
The corpus and FP measurement lanes run manually (they require local data).

If E2E fails in CI, check these first:

- `npm run build` actually produced `extension/dist`
- Playwright discovery is still limited to `tests/e2e`
- the E2E specs are still using the shared extension helpers
- the change did not break DOM readiness markers or shadow-root toast assertions

## Current evidence work

As measured on 2026-10-07 at `main` (`f8b4c80d`) with
`npx vitest run --reporter=dot`, the local unit run covers 4,352 tests in 215
files (4,342 passed, 1 skipped, 9 failed). The 9 failures are all in
`tests/proving-ground-fake-sink.test.ts` and
`tests/observatory-sink-health.test.ts`, which cannot bind loopback port 46124
on that Windows host (`listen EACCES`; the port sits in a Windows
excluded-TCP range), so they are an environment limit rather than a regression
signal. 52 Playwright spec files are present under `tests/e2e/`. The previous
figure in this paragraph (3,010 tests in 100 files and 14 specs, 2026-08-07) was
stale. These counts are volatile engineering snapshots: verify
them live before reuse and keep them out of user-facing copy. Regression
coverage does not establish efficacy.

The next evidence steps are:

- fix RI-01 and the remaining release-integrity blockers before exposing users to the beta;
- finish the corpus-v2 methodology under #417, then rerun through #416/#426;
- run the pre-registered benign journeys and descriptive top-1000 lane; and
- build #418 against current browser-native and extension protections.

The historical 0.72% FP run and 28% corpus result are stale or methodologically
invalid. Preserve them as dated diagnostics, not completed milestones. Do not
tune toward a `<0.1%` claim until the methodology, sample size, and confidence
interval support it.
