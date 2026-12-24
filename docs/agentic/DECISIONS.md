# NavSentinel — Standing Decisions

Durable register of resolved cross-cutting decisions (process, posture, and
product-sequencing). One place so the current operating docs (`CLAUDE.md`,
`AGENTS.md`, `Project_Roadmap.md`, and `HANDOFF.md`) can point here instead of
duplicating rationale. `ORCHESTRATOR.md` is a retired historical cycle ledger.
When a decision changes, edit it in place and date the change.

> **Authority:** Chris explicitly ratified the July 3, July 10, and July 13
> decisions on 2026-08-01, including headed Chrome as the primary Gate-3 once
> operational with manual spot-checks retained. The decisions remain
> reversible through a later explicit amendment. Where they refine the
> autonomous-loop prompt or older rules, they win.

---

## 2026-12-24 — Approval window, guard level choices and the false-alarm bar

### D-2026-12-24-A — What moves to Heedline's window, how levels are chosen, when step-up may start

**Decisions (Chris):**

- **Approval window (#601):** it offers Cancel, Proceed once, Trust site and, when the password goes
  elsewhere, Trust destination. The two paste warnings (a password on an unknown site, a sign-in code)
  move to the same window as well.
- **Company list:** moves between a company's main sites are free both ways. Landing on an
  address where strangers can publish is still checked, from any page. Such an address is not listed.
- **Choosing a level:** in the popup, one level for all sites and an optional different one for the
  current site. Lowering to Watch or Off asks for confirmation and says what stops working. Moves
  between Light, Smart and Strict are instant.
- **Step-up may start** once a fresh count of 500 sites has zero real false alarms left: each one
  found is fixed and its site checked again first.
- **Order:** paste warnings and the 500-site count, then the guard levels, then the step-up. At most
  two sessions at a time, each in its own files.
- **Hand checks of looks and wording:** all together, just before the beta.
- **Browser tests run without visible windows** on Chris's PC. The few that need real window focus
  run in CI, or with `NAVSENTINEL_HEADED=1` when Chris agrees.

**Evidence:** Chris's answers to three rounds of questions on 2026-12-24. On the company list Chris
first chose "Allow both ways", then "Keep checking it" for the publishable addresses once the
difference was explained. The code already did both.

**To reverse:** Chris says so; record it as a new entry.

---

## 2026-12-23 — Guard levels, frame moves, approvals and the next work

### D-2026-12-23-A — Frame moves, stored addresses, approvals and the next work

**Decisions (Chris):**

- **Guard levels, navigation only:** add two, so they become Off, Watch, Light, Smart
  (default) and Strict. Watch only warns, with no exceptions. Passwords keep Off, Smart
  and Strict.
- **#898, a frame moves the whole page without a click:** Smart and Strict undo it and
  offer to continue. Light undoes it only when it looks risky. Watch only warns.
  Added later that day: a form sent from a frame within 5 seconds of a click in that same
  frame is left alone, so slow payment forms work. A bad frame gets those 5 seconds too.
- **Sudden danger:** when several independent signs agree, a Watch or Light tab steps up
  to Smart for that site, never to Strict, so a mistake costs no more than today's
  normal behaviour. One small note in the page says why and offers the way back.
- **False alarms come first:** Chris said the step-up solves this only "somewhat" and
  that better false-alarm numbers would be "even better". Measure and lower them before
  building the step-up.
- **#176, full addresses kept until Chrome closes:** some trade-off is accepted,
  because they never leave the PC. Trim them where that is cheap, and do not weaken
  undo or the sign-in checks for it. This is the owner's answer RI-06 was waiting for.
- **#601, approvals:** risky ones (passwords and sign-ins) move to Heedline's own
  window before the beta: a small separate window opened from a Review button in the
  page's warning. The others stay in the page for the beta, which narrows RI-01 in the
  roadmap; #601 stays open for them.
- **Order:** after #898, the next version of the interactive gym and the known
  protection gaps, then the step-up. There is no rush to release the beta. The gym gains more fake sites
  and attacks, harmless lookalikes, scores over time and difficulty levels.
  Scores show in the gym's own debrief page and stay in a local file on this PC.

**Evidence:** Chris's answers to four rounds of questions in the Heedline session on
2026-12-23.

### D-2026-12-23-B — False alarms on slow and related sites

**Decisions (Chris):**

- **Slow sites:** a click counts for 5 seconds in Light and Smart and for 1.5 in Strict,
  on the page itself and inside a frame.
- **One company, several addresses:** all three together. "Proceed" stays remembered, a
  count shows how often it happens, and a short built-in list ships with well-known
  companies as well as proven cases. An entry covers all of a company's main sites.
  An address where anyone can publish does not go on it (decided in D-2026-12-24-A). Such an
  address may still send people to the company's listed main sites, as outlook.live.com does
  to microsoft.com: only the page they land on has to be on the list.
- **Next count:** 500 sites. Sign-ins and payments are covered by Chris's own browsing.
- **Service worker size:** trim first, then raise the limit up to 25 KB. Code moves out later.
- **Hand checks:** automate what we can first. Looks and wording stay with Chris, live in Chrome.
- **Next work:** the known protection gaps.

**Evidence:** Chris's answers to three more rounds the same day. On that date only the 5
seconds inside a frame was built, in every mode.

**To reverse:** Chris says so; record it as a new entry.

---

## 2026-12-22 — Hand checks with exact automated coverage are waived

### D-2026-12-22-A — Waive a Gate-3 row when an automated test runs its exact steps

**Decision (Chris):** "Waive what can be automated with more certainty and leave
the rest". A row is waived only when a test of its exact steps passes in
installed Chrome on the current build. It is recorded as waived on agent
evidence, never as "Gate-3 passed". Checks of looks, wording or feel stay with
Chris.

**Evidence:** installed Chrome 159.0.8154.112, 2026-12-22, extension tree
`eb1351f45575871fe42ccf4a9c74819a8cde3098` (PR #1305), clean build, one worker,
no retries: 77 tests passed, 0 failed, 0 skipped.

| Row | What the test does | Spec |
| --- | --- | --- |
| AI-54 | A login form written with `document.open()` still prompts; Cancel sends nothing; Proceed once sends once; a normal login still goes through | `tests/e2e/credential-document-open.spec.ts`, `credential-modal-visibility.spec.ts` |
| AI-56 | A background form into the page's own iframe is neither blocked nor announced; a faked `baseURI` does not steer the guard | `tests/acceptance/fp-iframe-target-form.spec.ts`, `tests/e2e/blocked-submit-action-swap.spec.ts` |
| AI-87 | Focusing the password field warns on the risky page and stays quiet on the benign one | `tests/e2e/credential-focus-warning.spec.ts` |
| AI-90 | Real clicks on buttons, links and elements inside links open their popups; deceptive ones are blocked | `tests/e2e/navsentinel.spec.ts` (popup and new-tab tests), `tests/acceptance/fp-link-child.spec.ts`, `tests/e2e/main-native-call-capture.spec.ts` |
| AI-91 | Prompts arm while hovered; a click-through cover refuses approval until it is removed; a cross-site iframe prompt works | `tests/e2e/credential-modal-visibility.spec.ts`, `credential-modal-hover.spec.ts` (now `approval-covers.spec.ts`), `credential-modal-iframe.spec.ts` |
| AI-93 | The off-site refresh is named in the prompt; the same-site one is not | `tests/e2e/meta-refresh-credential.spec.ts` |
| AI-96 | A deceptive popup and a sign-in still warn, a real popup opens, no `[NavSentinel]` console errors | `tests/e2e/hand-check-smoke.spec.ts` |
| AI-97 | A late lure's command is replaced; the user's own later copy survives | `tests/e2e/hand-check-smoke.spec.ts` |

**Limits:** AI-87 runs the Gym pages on a mapped test host, because the warning
depends on the address. AI-56's spec could then mark a blocked iframe post as an
expected failure; the run receipt shows both of its steps passed, and that marking
is now removed. Every run used a fresh test profile, not an everyday one.

**To reverse:** set the row back to OPEN in `ACTION_ITEMS.md`; its steps are kept.

---

## 2026-10-26 — Browser-facing PRs land on automated gates

### D-2026-10-26-A — Standing rule: Gate-3 runs afterwards, on the merged build

**Decision:** Chris answered agent-hq decision
`navsentinel-browser-pr-retroactive-gate3-20261024` in chat on 2026-10-26 with
option a: "standing rule: land browser-facing PRs on automated gates and do my
Gate-3 check afterwards on the merged build." A browser-facing PR may merge once:
- its exact-head CI is green, after a refresh onto current `main`;
- it has one independent review;
- its branded-Chrome E2E and acceptance lanes are green (known reds with open
  issues excepted, D-2026-09-27-S).

Each merged PR gets an AI row in `ACTION_ITEMS.md` "Retroactive Gate-3 checks",
naming its merge commit. A failed check gets a revert PR for that merge commit.
The rule extends the 2026-10-16 answer for AI-48 to AI-56 to every later
browser-facing PR.

**Not covered:** a perf-budget change (still a gate change, for example
`navsentinel-main-guard-budget-20261023`), and a PR whose automated gates are
red.

**Why:** browser fixes, including security fixes such as #1140, stopped waiting
on Chris's browser time, with the same evidence bar AI-48 to AI-56 used.

---

## 2026-09-27 — After the v0.5.0 pre-release

### D-2026-09-27-T — The product is renamed Heedline (user-facing surfaces only)

**Decision:** Chris asked for the name to be thought through against the
product's direction, then chose **Heedline** from the researched shortlist in
[`NAMING_SCREEN_2026-09-27.md`](NAMING_SCREEN_2026-09-27.md). Of the 18 names
screened, it had the fewest conflicts and the best fit. The rename covers
user-facing surfaces only:
- the extension name, UI, notices and prompts;
- export filenames and the release zip;
- the main docs.

Internal identifiers keep the former name, so existing installs keep their data
and older exports still import: storage keys, DOM ids and `data-navsentinel-*`
markers, export format identifiers, the `[NavSentinel]` log prefix,
`NAVSENTINEL_*` environment variables and the repository name. AI-19 stays
open for formal trademark clearance, the repository name and the store listing.

**Why:** "NavSentinel" collides with a GNSS anti-spoofing product, and "Nav" no
longer covers what the extension guards. "Heedline" says careful attention at
the line a click is about to cross, in a calm, non-alarmist voice.

### D-2026-09-27-S — AI-47 waived on agent evidence; known acceptance reds do not block; row 8 redesigned; v0.5.1 waits; AI-19 goes the rename route

**Decision:** after using the v0.5.0 build, Chris asked the agent to run as much
of the AI-47 owner check as it could. In answer to four explicit questions on
2026-09-27 Chris chose the following; item 5 came with the v0.5.1 answer:

1. **AI-47: waived on agent evidence.** The manual Chrome pass is waived on the
   agent run recorded in
   [`docs/testing/AI47_V050_AGENT_PASS_2026-09-26.md`](../testing/AI47_V050_AGENT_PASS_2026-09-26.md):
   all eight rows' acceptance specs passed on the exact release build. Record it
   as **"manual gate waived on agent evidence"**, never "Gate-3 passed". The
   subjective checks that report lists remain unverified by a human: wording,
   visual look, a screen reader, and opening the popup from the toolbar icon.
2. **Acceptance lane: known reds do not block.** A browser-facing PR passes
   D-2026-09-25-Q's acceptance lane if it adds no new acceptance failures
   relative to `main`, and every known red has an open issue. Today the only
   known red is #865's `fp-iframe-target-form`. This confirms how #895, #910,
   #920, #921 and #946 merged.
3. **AI-47 row 8 (#947): redesign.** The row-8 procedure cannot fail on a #599
   regression, because the benign prewrite alone warns. Replace it with a
   procedure that can fail.
4. **v0.5.1: wait for more fixes** before cutting the next pre-release.
5. **AI-19: rename.** Chris asked for a researched shortlist of replacement
   names, based on the product's direction. The final choice is Chris's.

**Why:** Chris did not want to spend time on the manual pass, and the automated
acceptance lane covers every row on the exact artifact (row 8 only weakly, see
#947). The acceptance rule
keeps an unrelated, tracked red from freezing unrelated fixes, without letting a
new failure through.

## 2026-09-25 — v0.5.0 release integration

### D-2026-09-25-R — AI-37 accepted; AI-19 deferred to the store submission; AI-23 retirements approved

**Decision:** in a second batch of explicit questions on 2026-09-25, Chris chose:

1. **AI-37 (#599, issue #523): accepted.** Until the MAIN-world bridge has
   verified its isolated peer, queued `ns-clipboard-write` receipts collapse to
   the latest command-like receipt and the latest other receipt. A flood of
   benign clipboard writes then cannot crowd out the trusted fake-verification
   signal. The accepted cost is that earlier receipts from that unverified
   window are dropped. #599 may merge on D-2026-09-25-Q's automated gates, and
   its owner Chrome check joins the AI-47 pass on the release build.
2. **AI-19 (product name): decide later.** The planned GitHub pre-release will keep the
   working name. AI-19 stays open and still gates the Chrome Web Store
   submission.
3. **AI-23 (housekeeping): approved.** The `nav-floor-sync` worktree (branch
   `chore/deny-floor-v1.6.3`, which targets the harness removed by #499) and the
   local `fix/cooldown-map-cap` branch were retired with a plain
   `git worktree remove` and `git branch -d`. Both commits stay on `origin`
   (`chore/deny-floor-v1.6.3` at `f438b530`, and
   `archive/fix-cooldown-map-cap-308` at `d682f144`). The RI-01 and issue-496
   worktrees and `fix/user-activation-neutral-chip` are kept.

**Why:** #599 was the last reviewed security fix held only by a policy choice,
and the two housekeeping retirements had waited on named approval since
2026-08-08.

### D-2026-09-25-Q — Browser-facing PRs merge on automated gates for the v0.5.0 release; rollback Proceed stays

**Decision:** Chris asked the agent to advance development as far as possible
and cut the next release so he can use the newest build. In answer to three
explicit questions on 2026-09-25 he chose:

1. **Merge rule.** Browser-facing PRs (D-2026-07-03-D's browser-surface
   class) may merge once exact-head CI is green, one review is complete, review
   comments are triaged, and the branded-Chrome realistic E2E and acceptance
   lanes (`npm run test:e2e:branded`, `npm run test:acceptance` with
   `NAVSENTINEL_REALISTIC_CHROME=1`) pass on the integrated tree. Chris's manual
   Chrome checks become one consolidated pass on the release build (AI-47).
   A red check, a confirmed CRITICAL/HIGH defect, or an open owner decision
   still parks a PR. At this decision's time, #599 (AI-37) remained parked
   pending Chris's choice; D-2026-09-25-R later accepted it and #599 merged.
   #572 (SP-F-013) remains parked.
2. **Release.** Tag `v0.5.0` on `main` and publish it as a GitHub
   **pre-release**. The Chrome Web Store unlisted beta keeps every gate it has
   (AI-19 name clearance, #455 consent, external review) and ships later as a
   `v0.5.x` version.
3. **#872.** AI-47 row 4 holds: the same-tab rollback notice keeps its
   page-injected **Proceed**, which accepts only trusted input (#784/#827). It
   is post-commit containment, not a pre-commit allow. Rows 2 and 5 are
   reworded to exempt that notice; every other page-injected surface stays
   warn/dismiss only.

Like D-2026-09-12-P, this applies to the v0.5.0 integration, not as a standing
relaxation of D-2026-07-03-D/H. Automated branded-Chrome runs are evidence, never
a Gate-3 result: every AI-47 Human result stays **OPEN — not run** until Chris
records it.

**Why:** the reviewed fix queue had grown to about 45 open PRs behind the
manual gate, while the branded-Chrome lanes merged in #871 now reproduce the
owner procedures in real Chrome. Waiting for per-PR manual passes would keep
the fixes, including the #783/#826 synthetic-control fix, out of the build
Chris uses.

## 2026-09-12 — One-time September browser-queue consolidation

### D-2026-09-12-P — Named human-gated candidates may merge before the consolidated Chrome check

**Decision:** Chris explicitly directed the agent to merge the current open PRs
that are gated behind human testing and retain that testing as a consolidated
human TODO. This is a one-time authorization for the named September queue, not
a standing relaxation of D-2026-07-03-D/H and not a claim that any manual check
passed.

The authorization applies to #600, #608, #609, #636, #640, #641, #643, #644,
#649, #655, #657, and #658 only when the candidate still has no blocker other
than its owner/browser gate or stack ordering. Every candidate still needs current-base
conflict resolution, exact-head proving checks, one bounded review, resolved or
triaged review comments, the three-minute pushed-head age, and oldest-parent-first
stack handling. A landed parent changes the child's base: retarget and re-prove
the child before merge.

PR #599 is outside this waiver because AI-37 also requires an explicit owner
accept/reject choice on the candidate queue-pressure policy; moving human testing
does not infer that semantic decision. PR #572 is also outside because its
retained SP-F-013 rollback survivor is a pre-Gate-3 containment failure, not
missing human testing. Draft PR #662 is unrelated to this browser queue. Any new red check, confirmed
CRITICAL/HIGH defect, unresolved conflict, or changed risk boundary parks that
candidate rather than borrowing authority from this decision.

The manual checks for candidates that actually merge move to **AI-47** in
`ACTION_ITEMS.md`. AI-47 remains open until Chris tests the consolidated current
`main` artifact in owner-loaded branded Chrome and reports the exact head and
browser version. Automated Chromium and green CI remain regression evidence,
not a substitute for that result.

**Why:** the old per-branch human queue exceeded its WIP cap and prevented
otherwise reviewed work from consolidating. The explicit owner direction trades
pre-merge browser evidence for one coherent post-merge pass while preserving all
code, review, CI, conflict, and known-defect gates.

---

## 2026-07-03 — Deferred decisions resolved (maintainer delegated the calls)

Chris delegated: *"take a stance yourself and call the shots in the best way possible."* The stances below adopt and operationalize the 2026-07-02 strategic review (`docs/Course_Correction.md`, `docs/Strategic_Outlook.md`). Reversible; flag any you'd change.

### D-2026-07-03-A — Adopt the ship/measure direction (was: Phase A row 1 "confirm or amend")
**Decision:** Adopt the strategic review as the standing priority order. **No hardening PR outranks a release-path task while the product is unreleased.** The release umbrella (#415) is the top standing priority until v0.5.0 ships. Measure before publishing claims; improve only what measurement justifies.
**Why:** the review's evidence is decisive — never shipped, 0 users, the checked-in "reputation layer" contains a 15-domain test stub, every efficacy number is stale/invalid, ~27% of throughput was docs-sync. The inner loop (harden/review/merge) ran at max while the outer loop (ship→users→feedback) ran at zero.

### D-2026-07-03-B — Discovery is milestone-gated; LOW residue goes to the icebox (#422)
**Decision:** Replace the old *"Never stop → run a Discovery pass"* rule with the **Priority Ladder** (below). Discovery passes resume **only after the next release milestone**. LOW-severity residue and speculative hardening go to `docs/agentic/ICEBOX.md`, not the active backlog.
**Priority Ladder** (highest first):
1. **Unblock:** broken default branch / red CI / a release-path blocker.
2. **Ship:** release-umbrella (#415) tasks — top standing priority until v0.5.0 ships.
3. **Measure & serve day-one users:** the measurement-enablement set (#416/#417/#418/#426) and the North-Star spine slices that serve first users (#232, #237, explanations, #239/#240).
4. **Correctness/security bugs** *backed by a current measurement or a clear user-impact story* (not speculative).
5. **Structural gates:** #374 chunk split; #175/#186 before beta; a fresh
   security review of the exact package before public launch.
6. **Everything else → icebox.**
**Why:** the marginal discovery finding is now `slice(-0)`-class trivia; each drain seeded more LOWs than it closed (self-feeding). The loop is a superb fix-machine pointed at an exhausted seam.

### D-2026-07-03-C — Collapse the status-doc system (#421)
**Amended 2026-07-31 by owner decision #499.**

**Decision:** One **live** snapshot + one **append-only** log; fold docs-sync into the code PR that changed the truth (no standalone docs-sync PRs by default).
- `ACTION_ITEMS.md` = contract + AI-N human items + **one** current snapshot. Historical snapshots archived to `docs/archive/ACTION_ITEMS_snapshots.md`.
- `docs/agentic/ORCHESTRATOR.md` = retired append-only cycle history after
  owner decision #499 removed the repository-local harness; it is not an
  operating loop or current-state authority.
- `docs/agentic/HANDOFF.md` = a short, always-current next-loop entry point.
**Why:** the append-only-snapshot pattern made every session pay ~30k tokens of mandatory reading and ~27% of throughput on bookkeeping, and the docs still conflicted.

### D-2026-07-03-D — Risk-tier by runtime blast radius + WIP cap (#419)
**Decision:**
- **Browser-surface (HOLD for Gate-3)** = MAIN-world / isolated-world patches, credential/submit path, service-worker navigation/rollback handlers, MutationObserver lifecycle, and any user-visible popup/options/onboarding change — **regardless of unit coverage**.
- **Non-browser** = shared pure logic, scripts, build config, tests, docs,
  dependency maintenance, and CI. Owner decision #499 (2026-07-31) retired the
  repository-local tier, hooks, agent gate, and Harness CI. Use the focused
  product check and hosted product CI; no NavSentinel-specific review or aging
  layer is added here. Active user/runtime rules outside the repository remain
  outside this decision.
- **WIP cap: ≤ 3 open human-gated PRs.** At the cap, do **not** open more browser-surface PRs — surface to Chris and switch to non-browser work.
**Dependency (stated plainly):** the stricter tier only works if Gate-3 has a cadence — either a committed periodic maintainer sitting *or* the headed lane (D-2026-07-03-E). Until then, **the stricter tier is still enforced** — browser-surface work simply queues for Gate-3, and we accept that the North-Star spine (much of which is browser-surface) throttles through this gate as the known cost. This is **not** a licence to keep auto-merging MAIN-world changes.
**Why:** the old classification keyed on surface *visibility* (a chip color waited 13 days while MAIN-world global patches auto-merged) — backwards vs. actual risk.

### D-2026-07-03-E — Headed verification is the primary Gate-3 mechanism once operational (#420); RATIFIED 2026-08-01
**Decision:** Adopt a scheduled headed-Chrome lane on the maintainer's machine as the **primary** Gate-3 mechanism once operational (agent builds the runner/checklist; Chris schedules it — the sandbox cannot run headed Chrome), with manual spot-checks retained. Until the lane is operational, manual Chrome Gate-3 remains the primary mechanism.
**Why:** human activation-energy, not human time, is the bottleneck (13 days for a 10-minute check). Automating the class is the structural fix.

### D-2026-07-03-F — Excise the dead visual-sim capture path (#424); the logo-embedding pivot is a fresh future feature
**Decision:** **Excise**, don't fund the pivot now. Remove the dead visual-sim capture path (placeholder templates, the never-firing NRS hook, the e2e that asserts it never matches) and reclaim its budget. This is an independent beta blocker; #374 may coordinate nearby chunk work but must not delay removal. The logo-embedding pivot (P5-D6 / #246) is built **fresh when a user base justifies it**, not carried as dead scaffolding. Seeded as a concrete slice `feat/excise-visual-sim`; roadmap P4-01 status already corrected to "non-functional" (#429).
**Why:** it is detection theater shipping inside one of the two tightest chunks; ship-don't-polish. (This is a code change with real regression risk in `capture_isolated` — done as its own reviewed slice, not rushed.)

### D-2026-07-03-G — Distribution sequence (#425); daily-profile dogfood follows integrity preflight
**Decision:** use only an isolated development profile while RI-01–RI-08,
PM-03/#455, and
agent preflight remain open. Chris may start daily-browser dogfood after prompt
authority, wrong-tab capture, trusted bridge identity/recovery, and
pre-collection disclosure/consent are complete, the selected beta profile is
implemented, and a current real-Chrome regression sweep passes → **unlisted**
CWS beta (15 invitations, target 10 activated daily-use installs) → **public
launch** only after a fresh external security review of the exact beta package.
Chris-led; agent implements the release-path pieces. #425 must be re-bodied to
this integrity-gated, manual D14/D30 sequence before use.
**Why:** a security product shouldn't invite Show-HN-grade adversarial attention while its self-declared highest-risk seam carries a stale review.

### D-2026-07-03-H — Autonomous merge authority is standing for non-browser PRs
**Decision:** The agent may autonomously merge non-browser PRs (per D-2026-07-03-D) after the gates. Confirmed by the maintainer's delegation this session (and consistent with the 2026-06-19 posture). Browser-surface PRs still hold for Gate-3.

---

## 2026-07-10 — Product-posture review amendments

These working decisions come from the full product, architecture, release,
roadmap, and current-market review in `docs/Product_Strategy.md`. Chris ratified
them on 2026-08-01; they remain reversible through an explicit amendment.

### D-2026-07-10-I — Release integrity precedes the old human batch

**Decision:** AI-15 is blocked until agent preflight moves prompt decision
authority to extension-origin UI, recreates or explicitly defers #273 from
current `main`, excises visual-sim, removes fake DNR, completes #175/#186
bridge integrity and #455 pre-collection consent, and prepares the chosen
release profile. #356 is complete and PR #509 implemented the chosen profile;
do not spend human Gate-3 time on closed or stale branches.

**Why:** page script can currently activate protection-lowering prompt actions,
and even trusted events can be induced through page-controlled host redressing;
visual-sim can process the wrong active tab; stale #273/#399 were closed rather
than merged. Manual verification before the remaining repairs would be wasted
and could create false confidence. PR #356 removed its compatibility block on
2026-07-25 and is retained only as regression coverage.

### D-2026-07-10-J — Interaction-only is the default unlisted-beta profile

**Decision:** Prefer a narrow beta containing core navigation/credential/
interaction protections, explanations, rollback, and local decision history.
Remove visual-sim and fake DNR; default-disable unmeasured JS behavior; omit or
disable reputation and all reputation claims unless AI-9 authorizes a fully
specified real-filter profile.

**Explicit selection 2026-08-01 (AI-9):** Chris chose interaction-only. The
release-eligible default now omits the reputation runtime, asset, and claim.
The reserved-domain fixture is available only through an explicit deterministic
research profile that is marked non-release and rejected by package/release
checks. A real-filter release profile requires a new explicit decision.

**Amends D-2026-07-03-G:** a real bloom filter is no longer an unconditional
unlisted-beta gate. Its current package/cardinality/provenance model is
contradictory, and commodity reputation should not block testing the intended
interaction-level differentiator.

### D-2026-07-10-K — Evidence and one user-visible loop before architecture expansion

**Decision:** Freeze North-Star/Horizon implementation and new feature-issue
seeding. After release integrity, ship to a 10-user cohort, measure additive
protection/quietness/comprehension/retention, then fund at most one visible loop:
Decision Journal plus narrowly scoped recovery guidance.

**Why:** 75 unmilestoned issues and 15 new epics are strategy-shaped backlog
inflation while distribution and validation remain zero.

### D-2026-07-10-L — Position as a complementary local interaction guard

**Decision:** Do not use "only", "other extensions miss", "Safe Browsing cannot
see", or broad OAuth-abuse claims. The initial retention cohort is privacy-
conscious technical users running the beta in a daily profile. Security
researchers are a separate design-partner/adversarial cohort and are excluded
from retention/comprehension metrics. Comparative claims require #418 against
current browser-native and extension protections.

**Why:** Chrome, Edge, and Opera now provide local/on-device interaction or scam
protections. Named detectors and local execution are features, not a moat.

### D-2026-07-10-M — Product-name clearance before submission

**Decision:** `NavSentinel` is a working name until AI-19 records a keep/rename
decision after appropriate search/domain/CWS/legal review. No CWS submission or
external beta branding precedes that decision.

**Why:** a publicly announced, coming-soon GNSS anti-spoofing receiver uses
the exact name; rebranding is cheapest before distribution.

---

## 2026-07-13 — Merge-gate corrections

### D-2026-07-13-N — Bridge identity and informed activation precede beta

**Decision:** Complete #175/#186 so hostile page code cannot become or suppress
the trusted bridge peer, and complete #455 so fresh installs remain passive
until prominent local-data disclosure and affirmative activation. Both are
unlisted-beta gates. The independent external review remains a separate
public-launch gate.

**Why:** document-start ordering is not peer authentication. Chrome's 2026 CWS
policy update also requires prominent disclosure for all collected data,
including local handling; enforcement begins 2026-08-01. The current
onboarding cannot truthfully say protection is already active before informed
activation exists.

---

## 2026-08-27 - Overlay-cleanup capability and future boundary triage

### D-2026-08-26-O - Opt-in cleanup may reuse existing interaction evidence

**Decision:** Owner direction authorizes issue #555 as the first overlay-cleanup
vertical under D-2026-07-10-K. Add an off-by-default setting that may hide a
page overlay after NavSentinel's existing classifier marks it high severity,
either on post-load injection or on an already-blocked click. The cleanup stays
local, offers Undo, replays no click, adds no permission or runtime call, and
requires Gate-3 because it changes extension page/UI behavior.

Product direction is capability-first: preventing or removing unwanted
foreground overlays is in scope even when the result or implementation overlaps
with conventional ad-blocking behavior. NavSentinel is pre-alpha and has no
established adoption, so that overlap is not a design constraint. Filter lists,
cosmetic rules, proactive nuisance heuristics, per-site exceptions, and tab
cleanup are possible future mechanisms to triage by safety, efficacy, user
control, and compatibility evidence. This decision records their eligibility;
it does not add them to the current #555 vertical or bypass normal prioritization
under D-2026-07-10-K.

**Why:** current popup/redirect defenses can stop a dangerous navigation while
leaving the obstructing element in place, forcing repeated user interaction on
abusive pages. The product should state and validate the relief it provides
instead of defining the capability by a category it must avoid.

---

## Earlier resolved (carried forward)

- **Q1–Q6 (answered 2026-06-26):** Q1 OAuth FP cluster = implement + HOLD for `measure:fp`; **Q2** capture_isolated = split (#374) **and** bump 66→70KB; Q3 = prefer unit-testable extraction over CI-only e2e (CI-verified e2e acceptable when unavoidable); Q4 merge cadence confirmed; **Q5** Gate-3 = manual Chrome, revised by the 2026-08-01 ratification of D-2026-07-03-E to headed Chrome as primary once operational with manual spot-checks retained; Q6 = extract-to-testable + e2e for `main_guard`.
- **Decision log D01–D20:** see `docs/Project_Roadmap.md`. **D21–D26** (North-Star): see `docs/NORTHSTAR_ROADMAP.md`. D26 is a historical concept approval only; the 2026-07-10 beta boundary defers any runtime refresh until a renewed explicit product/privacy/release decision.
- **Gate-3 waiver (2026-06-05) + non-browser auto-merge authority (2026-06-19):** standing; superseded/formalized by D-2026-07-03-D/H.
