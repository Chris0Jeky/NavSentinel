<!-- AGENT CONTRACT: stable, tracked home for the long human Gate-3 guides.
     - `ACTION_ITEMS.md` remains the durable human-task REGISTER (what is open, who owns it).
       This file holds the long step-by-step PROCEDURES those items reference, so the register
       stays readable without pushing the guides onto mutable PR branches.
     - Only Chris can record a Gate-3 as done. Agents may refresh the pinned heads and the
       verified-state lines here when live truth changes, and must not weaken a check.
     - Every guide is precheck-gated: if step 1's exact-head equality fails, STOP and report the
       mismatch rather than proceeding. -->

# Human Gate-3 Guides — NavSentinel

## Completed record: AI-29 - issue #555 opt-in overlay cleanup

Completed 2026-08-28 on PR #557 at
`ee804fa8d45f34284e073b7054cdc558b14b025d`. Chris reported that the exact
owner-loaded overlay cleanup works as intended, accepted the remaining
fail-closed regular redirect-card Dismiss/Allow-once regression tracked in #560,
and explicitly authorized merge. The Chrome version was not supplied. The
procedure below is retained as evidence of what this gate covered; it is not an
active action and must not be rerun or inferred from automation alone.

1. Resolve the open PR whose head is `feat/issue555-overlay-cleanup`. Record its
   PR number and 40-character `headRefOid`. In the implementation worktree,
   require `git rev-parse HEAD` to equal that value and require `git status
   --short` to contain no uncommitted product changes. The known Defender
   quarantine may appear only as ` D tests/clickfix-detector.property.test.ts`;
   do not restore, inspect, stage, execute, or allow that fixture. Stop on any
   other mismatch.
2. On that exact head, run `npm ci`, `npm run build`, and
   `npm run check:content-loader`. Record the exact `extension/dist` path and the
   reported guard revision. Loading or reloading the unpacked extension is
   Chris-owned: the agent stops at this boundary and must not control
   `chrome://extensions` or try an alternate reload path. In Chrome, Chris
   creates a fresh temporary profile, enables Developer mode, and loads that
   exact `extension/dist` unpacked. Record the Chrome version and confirm the
   extension service worker registers without an error.
3. Open the options page. Confirm **Auto-dismiss overlays** is off by default,
   its description says it acts only on high-risk detected overlays, and the
   switch works by mouse and keyboard. Confirm the extension popup exposes the
   same default-off quick setting and that its checkbox works by mouse and
   keyboard. Turn it on in the popup, close/reopen both surfaces, and confirm it
   remains on. Reload an already-open Options page before using its current
   manual Save; cross-surface live synchronization is tracked separately in
   #558.
4. Start the tracked local Gym (`npm run gym:serve`) and open
   `mutation-01-delayed-overlay.html`. For this human trial, do not dispatch the
   page's `navsentinel:gym:trigger-mutation` event; that is an E2E-only
   monitor-ready trigger. Before testing, confirm this target document reports
   `capture="1"`, `bridge="1"`, and the same `ui-guard` revision from
   step 2 for the `data-navsentinel-capture-ready`,
   `data-navsentinel-bridge-ready`, and `data-navsentinel-ui-guard` attributes.
   Stop on a missing or old marker: the target page does not prove the expected
   artifact. Leave the page open and wait for the visible **Human
   fallback countdown** to reach zero (the fixture's 10-second fallback; no
   click is needed). Confirm the fake session overlay is hidden automatically,
   the timing line identifies the human fallback timer, a small **Overlay hidden;
   still watching** status with **Undo** appears, the underlying page is usable,
   and no popup or navigation occurs. The status leaves after about 2 seconds or
   the next pointer interaction outside it, so be ready at the end of the visible
   countdown and click **Undo** promptly. Confirm the same overlay is visible
   again; reload and repeat this step if the brief recovery window expires.
5. With cleanup still enabled, open the popup once and confirm its checkbox is
   still on. Then open `evasion-02-size-34pct.html` and do not interact with the
   page. Normally within about 500 ms after DOM readiness (allow up to 2 seconds
   for this manual check), confirm the pink high-severity trap disappears
   automatically, the visible **Real Link** is exposed, no popup/navigation
   occurs, and the small card contains **Overlay hidden; still watching** with
   no separate Dismiss button. Undo arms after 0.8 seconds and the card stays
   about 2.8 seconds; click **Undo** inside that recovery window and confirm the trap returns without any click being
   synthesized or replayed. Then click the restored trap once to exercise the
   fallback: the new tab must stay blocked, the trap must hide again, and the
   card must contain **(overlay hidden)** with Undo. A trap that stays until this
   first click is a failure of automatic cleanup even if the click-time fallback
   succeeds.
6. Open `evasion-12-multiple-overlays.html` without interacting. Confirm both
   stacked traps disappear within the same 2-second allowance, **Real Link** is
   exposed, no tab/navigation occurs, and one small card contains **Overlay
   hidden; still watching**. Click **Undo** within its brief recovery window and
   confirm both trap
   layers return and stay restored. Then open
   `mutation-05-sequential-overlays.html`, wait for its 10-second human fallback
   and the second delayed layer, and confirm both layers stay hidden. Use the
   brief Undo notice created by the delayed cleanup (reload and repeat if its
   brief window expires) and confirm one Undo restores the grouped layers and
   they remain restored.
7. Open `overlay-nesting-lab.html?case=exact` without interacting. Confirm the
   outer synthetic media frame remains present but its nested advertisement
   disappears, **Nested frame content exposed** becomes visible, and the small
   Undo card appears inside that media frame. Click **Undo** while the card shows and
   confirm the nested
   advertisement returns without opening a tab or replaying a click.
8. Open `overlay-nesting-lab.html?case=hostile`. Click the brief **Undo** once
   and confirm the fixture's window capture-phase **Page-level control events
   observed** counter remains `0`, the layer returns, and no blocked popup or new
   tab appears. Reload the fixture and leave it untouched for at least 8 seconds.
   The nested advertisement must disappear and stay hidden while the fixture
   fills the ordinary alert lane, rewrites the original layer, replaces it, and
   settles. Reload once more and, while the brief notice is present, click
   **Trigger scroll-time reinsertion** outside it. The page interaction must be
   delivered, the notice must leave, and the new layer must also disappear
   without a popup or new tab. In Options
   > Event Log, confirm the local row identifies the cleanup outcome; do not
   export or share unrelated browsing rows. Then open
   `overlay-nesting-lab.html?case=compact-hostile` and confirm its compact
   interactive attack disappears. Open the `case=benign` variant and confirm
   all three controls labelled **expected visible** remain visible.
9. Turn cleanup off and repeat the mutation fixture: the overlay must remain
   visible and the warning must remain available. Then set Navigation mode Off,
   enable cleanup, repeat once more, and confirm NavSentinel neither hides nor
   blocks page content in Off mode.
10. Restore Smart mode and enable cleanup. Exercise
   `level7-legit-modal-backdrop.html` and `level9-legit-video-overlay.html`.
   Confirm the dialog/backdrop and video controls remain visible and usable.
11. Inspect the page and extension service-worker consoles for new errors. On a
   pass, reply `AI-29 done; Gate-3 passed on PR #<n> at <40-character SHA>;
   Chrome <version>`. On any mismatch, reply `AI-29 failed on PR #<n> at <SHA>:
   <step and observed>` and leave the item open.

Chris recorded AI-29 complete through the exact-head acceptance and merge
authorization above. Automated Playwright evidence supported but did not replace
that owner result. The missing templated reply and Chrome version are recorded
limitations, not a reason to reopen the completed gate.

---

## Active guide: AI-39 — issue #601 extension-origin Proceed once

> **POST-MERGE CONSOLIDATION under
> [`D-2026-09-12-P`](DECISIONS.md#d-2026-09-12-p--named-human-gated-candidates-may-merge-before-the-consolidated-chrome-check):**
> the pre-merge Chrome execution was waived for PR #608, not passed. If #608
> merges, run this complete procedure as the former-AI-39 sub-result in AI-47
> against the then-current consolidated `main` artifact. The identity check in
> step 1 therefore pins `main` and the #608 merge ancestry instead of the
> historical stacked base.

1. Record PR #608's merged 40-character head and merge commit from live GitHub,
   plus the 40-character `main` SHA being tested. Require the test worktree's
   `git rev-parse HEAD` to equal that `main` SHA and require the #608 merge commit
   to be its ancestor. Stop on any mismatch or uncommitted product change. If
   Defender quarantines
   `tests/clickfix-detector.property.test.ts`, do not inspect, restore, stage, or
   work around it; record the limitation.
2. Require the tested `main` head's Build / Unit and E2E checks to be green and
   every #608 review finding triaged. Run `npm ci`, `npm run build`,
   `npm run check:content-loader`, `npm run check:perf-budget`, and
   `npm run security:check`. Record the build's `ui-guard=<revision>` value.
3. In a fresh temporary Chrome profile, load this worktree's `extension/dist`
   unpacked. After every rebuild, click **Reload** in `chrome://extensions`
   before reloading the target page. Record the Chrome version.
4. Serve a synthetic loopback Gym page with a suspicious HTTP(S) `_blank`
   destination whose path, query, and fragment contain a unique non-secret
   marker. Trigger the held navigation. Confirm no tab opens and the page toast
   contains **Dismiss** only — no Proceed, Allow once, Always allow, or Undo.
5. Open NavSentinel from the Chrome toolbar before the 30-second deadline. The
   **Navigation held** card must show only source origin → destination origin
   and seconds remaining. Inspect its DOM: the unique path/query/fragment marker
   and opaque delivery token must not appear.
6. Activate **Proceed once** with the mouse. Exactly one tab must open at the
   complete expected synthetic URL. On that destination, require
   `window.opener === null`; any live opener fails the gate. Reopen the popup
   and confirm the decision is absent. A rapid double-click or any attempted
   replay must not open a second tab. Repeat once with keyboard Tab + Enter.
7. Trigger again and wait past 30 seconds before acting. The card must expire
   and no tab may open. Trigger again, switch to a different active HTTP tab,
   and open NavSentinel there; the original decision must not be offered or
   executable. Navigate the original document before acting and confirm its
   old decision is unavailable.
8. In the extension service-worker console, inspect
   `chrome.storage.session.get("ns_sw:pendingDecision")` while a synthetic
   decision is pending. Only bounded origins, hashes, timestamps, and opaque
   identifiers may exist; the unique path/query/fragment marker must not.
9. Inspect page, popup, and service-worker consoles for new errors. On a pass,
   record `AI-47 step 2 / former AI-39 passed on main at <40-character SHA>;
   PR #608 merge <40-character SHA>; Chrome <version>`. On any mismatch, record
   `AI-47 step 2 / former AI-39 failed on main at <SHA>: <step and observed>`
   and leave AI-47 open.

Only Chris can record AI-47's former-AI-39 sub-result complete. Unit tests
prove token burn, context
binding, URL minimization, and replay rejection; headed Playwright proves the
page warning has no protection-lowering control. Neither proves that real Chrome
accepts the worker-created exact destination tab, leaves it openerless, and
delivers the best-effort outcome receipt to the source document.

---

## Retained guide: AI-41 - issue #593 child-frame navigation authority

> **POST-MERGE QUEUE since 2026-09-12 — read before step 1.** Under
> [`D-2026-09-12-P`](DECISIONS.md), PR #636 may merge after its non-human gates
> without completing this branded-Chrome check first. If it merges, preserve
> every step below as the former AI-41 sub-result inside consolidated AI-47 on
> current `main`; this guide is neither a renewed pre-merge gate nor evidence
> that the human check passed.

Run this only after PR #636 (branch `fix/issue593-child-frame-location-20260904`)
actually merges and every automated check for its reconciled head is green.

1. Record the then-current 40-character `main` SHA containing PR #636. In the
   implementation worktree, require `git rev-parse HEAD` to equal that value.
   `git status --short` must contain no uncommitted product changes. The known
   Defender quarantine may appear only as
   ` D tests/clickfix-detector.property.test.ts`; do not restore, inspect, stage,
   execute, or allow that fixture. Stop for any other mismatch.
2. On that exact head run `npm run build`, then create a fresh, unsigned-in
   Chrome profile, enable Developer mode at `chrome://extensions`, and load that
   exact `extension/dist` unpacked. Record the Chrome version and confirm the
   service worker registers without an error. Loading and reloading the unpacked
   extension is Chris-owned; after any rebuild, click **Reload** for NavSentinel
   once, then reload the fixture page. On every fixture load verify the page
   reports `capture="1"`, `bridge="1"`, and the built UI-guard revision on
   `data-navsentinel-capture-ready`, `data-navsentinel-bridge-ready`, and
   `data-navsentinel-ui-guard`. In Options use Smart Navigation mode and confirm
   neither `localhost` nor `127.0.0.1` is allowlisted or trusted.
3. Start the tracked Gym with `npm run gym:serve`. This gate needs a real
   cross-site hop, so open the fixture on `localhost` and let it navigate to a
   `127.0.0.1` destination — a same-host journey is skipped by design and proves
   nothing. Wait at least six seconds after the page loads before clicking:
   navigations within five seconds of a typed/address-bar load are treated as
   part of that user-requested navigation.
4. Deceptive case. On a page whose visible control is covered by a nearly
   transparent same-origin iframe, click the visible control once. Confirm the
   tab does **not** silently settle on the third-party destination: NavSentinel
   must return the tab to the source page and show its "rolled back a suspicious
   redirect" notice with a working **Proceed** action. Take **Proceed** once and
   confirm the destination then loads and stays.
5. Benign control A — declared child navigation. On a page with a visible,
   ordinary embedded frame containing a real link with `target="_top"`, focus
   that link and press **Enter**. The destination must load and the tab must
   stay there with no rollback and no prompt.
6. Benign control B — top-frame script navigation. On an ordinary page, click a
   visible button whose own script navigates the tab a moment later. The
   destination must load and stay, unchanged from before this branch.
7. Benign control C — everyday browsing. In the same profile, visit three sites
   you normally use that embed third-party frames (for example a video embed, a
   consent or login frame, and a site with ads), interact for a minute each, and
   confirm no rollback notice appears on a navigation you asked for.
8. Inspect the fixture page console and the extension service-worker console for
   new errors. Record either `AI-47 child-frame sub-result (former AI-41) passed
   on main at <40-character SHA>; Chrome <version>` or `AI-47 child-frame
   sub-result (former AI-41) failed on main at <SHA>: <step and observed>` and
   leave consolidated AI-47 open until every named sub-result is present.

Only Chris can record this AI-47 sub-result complete. The modelled Playwright
regression (`tests/e2e/issue593-hidden-media-layer.spec.ts`) supports but does
not replace this exact-head branded-Chrome gate, and it cannot speak to real
embeds on the open web, which is what step 7 exists to sample.

---

## AI-47 former AI-38 PR 600 current-main toast-control subprocedure

**POST-MERGE:** PR #600 merged as
`c8b1a70bef3c92600fdf7af3fb9fdc5e73b236f2`. Its human Chrome check is now the
owned-controls sub-result of AI-47, not an open-PR gate and not evidence that
the check has passed. Only Chris can record this sub-result. It does not close
AI-47 until every applicable former-AI sub-result is recorded.

1. Use a clean checkout of current `main`. Run `git fetch origin main`, then
   require `git rev-parse HEAD` to exactly equal `git rev-parse origin/main`
   before building or loading the extension. Also require
   `git merge-base --is-ancestor c8b1a70bef3c92600fdf7af3fb9fdc5e73b236f2 HEAD`
   to succeed, then record that shared 40-character SHA. Do not substitute PR
   #600's former branch or its historical head. If the known Defender quarantine
   line ` D tests/clickfix-detector.property.test.ts` appears, leave it untouched;
   do not open, restore, stage, execute, or allow that fixture. Stop for any
   other uncommitted product change.
2. On that current `main` head, run `npm ci`, `npm run build`, and
   `npm run check:content-loader`. Record the emitted `ui-guard=<revision>`
   value and do not rebuild during the browser pass unless Chris reloads the
   rebuilt unpacked extension and the fixture page before continuing.
3. In a fresh branded-Chrome profile, Chris loads or reloads that exact
   `extension/dist` at `chrome://extensions`; agents must not operate that page
   or infer acceptance from a page reload. Record the Chrome version. After any
   rebuild, Chris clicks **Reload** for NavSentinel before reloading a test page.
4. Open a real media-embed page that previously showed inert controls (or
   `http://127.0.0.1:5173/evasion-01-opacity-009.html` from `npm run gym:serve`
   as the site-neutral stand-in). Confirm the document reports `capture="1"`,
   `bridge="1"`, and the step-2 `ui-guard` revision on the
   `data-navsentinel-capture-ready`, `data-navsentinel-bridge-ready`, and
   `data-navsentinel-ui-guard` attributes. Stop on a missing or old marker.
5. Trigger a regular block card (click the deceptive overlay or the page's
   trap). With the mouse, click **Dismiss**: the card must leave, no new tab may
   open, and no second "blocked" notice may follow the click. Trigger the card
   again and click **Allow once**: exactly one approved tab must open.
6. Trigger the card again, Tab to **Dismiss**, and press Enter; repeat with
   Space. The card must leave each time without a page reaction.
7. With overlay cleanup enabled in the popup, confirm on a page whose cleanup
   card appears (for example `mutation-01-delayed-overlay.html`) that **Undo**
   still restores the layer with mouse and keyboard.
8. On the media page, wait for any page layer that re-appears after the card
   (or in DevTools append a `position:fixed; inset:0; z-index:2147483647`
   element to `<html>`). The card must remain on top and its controls must
   still respond.
9. Inspect page, popup, and service-worker consoles for new errors. On a pass,
   reply `AI-47 owned-controls sub-result (former AI-38 / #600) passed on main
   at <40-character SHA>; Chrome <version>`. On any mismatch, reply `AI-47
   owned-controls sub-result (former AI-38 / #600) failed on main at <SHA>:
   <step and observed>` and leave AI-47 open. A sub-result pass is not a
   consolidated Gate-3 pass.

The trusted-input Playwright coverage in `tests/e2e/toast-input-fence.spec.ts`
supports but does not replace this current-`main` real-page gate.

---

## Active guide: AI-33 — issue #530 popup trust-pill contrast

> **POST-MERGE since 2026-09-04 — read before step 1.** PR #582 merged on
> 2026-08-27 (head `02b8e5c4504ff5127a9b6c4af7cf8cc30fd07da2`, merge commit
> `d1895b51763a6c6b7b5280f0ea80664d2f0c796d`) with this gate still open, and no waiver
> record for that merge was found in `ACTION_ITEMS.md`, `HANDOFF.md`, or
> `DECISIONS.md`; no waiver or owner decision is claimed. The gate now applies
> to current `main`: skip the open-PR, branch, and exact-PR-head prechecks
> below, build `main` from a clean checkout, and record its 40-character head
> instead. Reply `AI-33 done; Gate-3 passed on main at <40-character SHA>;
> Chrome <version>` or `AI-33 failed on main at <SHA>: <step and observed>`.
> Every per-PR or per-branch reply line below is superseded by these two.

Run this only after the #530 implementation PR is ready and every automated
check for its current head is green.

1. Resolve the open PR whose head is `fix/issue530-trust-pill-contrast`. Record
   its PR number and 40-character `headRefOid`. In the implementation worktree,
   require `git rev-parse HEAD` to equal that value and confirm there are no
   uncommitted product changes. If Defender quarantines
   `tests/clickfix-detector.property.test.ts`, do not allow, inspect, restore, or
   stage it; record that limitation. Stop on any other mismatch.
2. Require the exact-head Build / Unit and E2E checks to be green and all review
   findings to be triaged. Record and freeze the 40-character head for this
   trial. Run `npm ci`,
   `npx vitest run tests/popup-contrast.test.ts`, `npm run typecheck`,
   `npm run build`, and `npm run check:perf-budget` in that worktree.
   Record the resulting `extension/dist` path and 12-character UI-guard
   revision, then do not rebuild during the browser pass. If a rebuild is
   unavoidable, stop and repeat the extension reload and current-page fixture
   reload sequence in step 4 before continuing.
3. In a second terminal in that worktree, run `npm run gym:serve` and require it
   to start successfully on port 5173. Keep that process running for the trial;
   stop rather than substitute another server if the strict port check fails.
4. In a fresh temporary Chrome profile, load that worktree's frozen
   `extension/dist` unpacked. Loading or reloading the unpacked extension is
   Chris-owned. After any rebuild, Chris must click **Reload** for NavSentinel
   in `chrome://extensions` once, then reload the current Gym fixture before
   continuing. Record the Chrome version. On the initial fixture load and after
   each subsequent fixture reload, verify the current page reports
   `capture="1"`, `bridge="1"`, and the recorded UI-guard revision on the
   `data-navsentinel-capture-ready`,
   `data-navsentinel-bridge-ready`, and `data-navsentinel-ui-guard` attributes.
   A popup entry from an earlier page load is historical activity, not evidence
   that this current page is ready or protected. Record whether the stale-loader
   signature
   `Failed to fetch dynamically imported module: chrome-extension://.../assets/capture_isolated.ts-<old hash>.js`
   appears. Recovery is always: freeze the build, reload the unpacked
   extension once, then reload the fixture. Stop on missing or mismatched
   current-page markers.
5. Open `http://127.0.0.1:5173/`. Before opening the NavSentinel popup, require
   the current page to report all three exact marker values from step 4. Then
   open the popup and confirm the gold observing trust pill is readable, fully
   visible, and not confused with the orange or green signal chips. Its text
   label must remain present so the state does not rely on colour alone.
6. Reach the popup's **Trust** action with Tab and activate it with Enter. Reopen
   the popup if Chrome closes it after activation. Confirm the trusted pill is
   readable, fully visible, and distinguishable by its label and green treatment.
   Use the keyboard to reverse the state and confirm the observing treatment
   returns without clipping or stale text.
7. Inspect the popup console for new errors, then stop the Gym server. On a pass,
   reply `AI-33 done;
   Gate-3 passed on main at <40-character SHA>; Chrome <version>`. On any
   mismatch, reply `AI-33 failed on main at <SHA>: <step and observed>` and
   leave the item open.

Only Chris can record AI-33 complete. The computed WCAG test supports but does
not replace this exact-head visual and keyboard gate.

---

## Active guide: AI-30 - PR #570 Back/Forward history integrity

> **POST-MERGE since 2026-09-04 — read before step 1.** PR #570 merged on
> 2026-08-27 (head `20fad0ac9d19bcbe3a1ca6b2d43ab14c7438ce53`, merge commit
> `ff063a677b6c633c1eca4955dbfe9b277e529f3a`) with this gate still open, and no waiver
> record for that merge was found in `ACTION_ITEMS.md`, `HANDOFF.md`, or
> `DECISIONS.md`; no waiver or owner decision is claimed. The gate now applies
> to current `main`: skip the open-PR, branch, and exact-PR-head prechecks
> below, build `main` from a clean checkout, and record its 40-character head
> instead. Reply `AI-30 done; Gate-3 passed on main at <40-character SHA>;
> Chrome <version>` or `AI-30 failed on main at <SHA>: <step and observed>`.
> Every per-PR or per-branch reply line below is superseded by these two.

Run this only after PR #570 is ready and every automated check for its current
head is green.

1. Resolve PR #570 and record its 40-character `headRefOid`. In the implementation
   worktree, require `git rev-parse HEAD` to equal that value. `git status --short`
   must contain no uncommitted product changes. The known Defender quarantine may
   appear only as ` D tests/clickfix-detector.property.test.ts`; do not restore,
   allow, inspect, stage, or exclude that fixture. Stop for any other mismatch.
2. On that exact head, record and freeze the 40-character head for this trial,
   then run `npm ci` and `npm run build`. Record the resulting `extension/dist`
   path and 12-character UI-guard revision, then do not rebuild during the
   browser pass. If a rebuild is unavoidable, stop and repeat the extension
   reload and current-page fixture reload sequence below before continuing.
   Create a fresh temporary Chrome profile, leave it unsigned-in, enable
   Developer mode at `chrome://extensions`, and load `extension/dist` unpacked.
   Record the Chrome version and confirm the extension service worker registers
   without an error.
   Loading or reloading the unpacked extension is Chris-owned. After any
   rebuild, Chris must click **Reload** for NavSentinel in
   `chrome://extensions` once, then reload the current Gym fixture. On the
   initial fixture load and after each subsequent fixture reload, verify the
   current page reports `capture="1"`, `bridge="1"`, and the recorded UI-guard
   revision on the
   `data-navsentinel-capture-ready`, `data-navsentinel-bridge-ready`, and
   `data-navsentinel-ui-guard` attributes. Treat any popup activity from a prior
   page load as historical, not as current-page evidence. Record whether the
   stale-loader signature
   `Failed to fetch dynamically imported module: chrome-extension://.../assets/capture_isolated.ts-<old hash>.js`
   appears. Recovery is always: freeze the build, reload the unpacked
   extension once, then reload the fixture. Stop on missing or mismatched
   current-page markers.
   In NavSentinel Options, use Smart Navigation mode and confirm neither
   `localhost` nor `127.0.0.1` is allowlisted or trusted.
3. Start the tracked Gym with `npm run gym:serve`, then open
   `http://127.0.0.1:5173/history-01-back-forward.html?step=p`. Follow the visible
   link from P to A and from A to B. Before leaving P, and again after reaching
   A and B, require all three exact marker values from step 2. Confirm the host
   alternates between `127.0.0.1:5173` and `localhost:5173`, proving the fixture
   crossed sites.
4. On B, wait at least 11 seconds so the normal click and recent-navigation
   allowances expire. Use Chrome's physical **Back** control. Confirm A loads and
   remains on screen for at least two seconds with no rollback, prompt, or toast.
   Use physical **Forward** and confirm B remains stable. Then use **Back** twice:
   the first action must remain on A and the second must reach P. A jump from B
   directly to P, or a return from A to B, is a failure. Repeat the first
   B -> A action with the mouse history shortcut if the test mouse exposes one.
5. Open `level10-redirects-and-forms.html`, click **Delayed redirect**, and confirm
   the destination briefly commits before NavSentinel returns to the Level 10
   page. This proves a later page-initiated redirect is still evaluated normally.
6. Inspect the History fixture, Level 10, and extension service-worker consoles
   for new errors. On a pass, reply `AI-30 done; Gate-3 passed on main at
   <40-character SHA>; Chrome <version>`. On any mismatch, reply `AI-30 failed on
   main at <SHA>: <step and observed>` and leave the item open.

Only Chris can record AI-30 complete. Automated Playwright evidence supports but
does not replace this exact-head manual browser gate.

---

## AI-47 subprocedure: former AI-40 - #609 stale redirect-chain boundary

Run this as step 3 of AI-47 only after PR #609 has merged under
`D-2026-09-12-P` and every non-human gate is green. The procedure and evidence
fields below are retained from the former AI-40 gate; moving the check after
merge is not a test result.

1. Resolve the then-current `main`: run `git fetch origin main`, require
   `git rev-parse HEAD` to exactly equal `git rev-parse origin/main`, and record
   that shared 40-character SHA before building or loading. `git status --short`
   must contain no uncommitted product changes. The known Defender quarantine may
   appear only as ` D tests/clickfix-detector.property.test.ts`; do not restore,
   inspect, stage, execute, or allow that fixture. Stop for any other mismatch.
2. On that exact head, run `npm ci`, `npm run build`, and the focused automated
   journey: `npx playwright test tests/e2e/phase2-detections.spec.ts
   --project=phase2 --workers=1 -g "chain-05 Back and Forward"`. Create a fresh,
   unsigned-in Chrome profile, enable Developer mode at `chrome://extensions`,
   and load that exact `extension/dist` unpacked. Record the Chrome version and
   confirm the extension service worker registers without an error. In Options,
   use Smart Navigation mode, enable the debug overlay, and confirm neither
   `localhost` nor `127.0.0.1` is allowlisted or trusted.
3. Start the tracked Gym with `npm run gym:serve`, then open
   `http://localhost:5173/redirect-chain-boundary.html`. Follow **Start redirect
   journey** and each **Continue** link within five seconds of the prior landing.
   On landing 3, click **Check current NRS factors**. The debug panel must list
   both `nrs_redirect_chain_depth` and `nrs_redirect_via_known_redirector`; stop
   if the precondition is absent.
4. Use Chrome's physical **Back** control. Confirm landing 2 remains visible and
   the page says `BFCache restored: yes`. A normal reload or a `no` result does
   not prove this branch; retry once in the same disposable profile, then report
   the gate unproven if Chrome still does not retain the page. Click **Check
   current NRS factors** and confirm neither redirect-chain factor appears.
5. Use Chrome's physical **Forward** control. Confirm landing 3 reports
   `BFCache restored: yes`, remains stable, and another factor check contains
   neither redirect-chain factor. No stale-chain warning, rollback, or prompt may
   appear after either traversal.
6. Return to the fixture start URL, rebuild the three landings within five
   seconds each, and confirm the factors are initially present. Wait at least 16
   seconds without navigating, check again, and confirm both factors are absent.
7. Inspect the fixture and extension service-worker consoles for new errors. On
   a pass, record `AI-47 step 3 (former AI-40) passed on main at <40-character
   SHA>; Chrome <version>`. On any mismatch, record `AI-47 step 3 failed on main
   at <SHA>: <step and observed>` and leave AI-47 open.

Only Chris can record this AI-47 sub-result. A step-3 pass is not a consolidated
AI-47 or Gate-3 pass; AI-47 stays open until every applicable sub-result is
recorded. The normal Playwright project disables BFCache, so its real-302
Back/Forward journey supports but does not replace this exact-head
branded-Chrome lifecycle check.

---

> ## ⚠️ SUPERSEDED 2026-07-25 — read before running anything here
>
> **All three PRs these guides gate have merged**, and Chris chose to clear their
> gates by **automated equivalent** rather than by a manual pass:
> #356 (`3bd9e02`), #464 (`c4f6183`), #466 (`4ff6341`).
> **AI-13, AI-21 and AI-22 no longer exist as items.**
>
> Consequences for anyone reading below:
> 1. **Every step-1 exact-head precheck will fail**, correctly — it compares a
>    worktree against `gh pr view <n> --json headRefOid` and `git ls-remote` for
>    branches whose PRs are merged. That is not a defect to work around; it is the
>    precheck telling you the guide's premise is gone.
> 2. **Do not use the `<AI-N> done; Gate-3 passed on PR #<n>` reply lines.** They
>    would record a Gate-3 pass that `ACTION_ITEMS.md` states was never recorded.
> 3. These procedures are retained as **reference material for `AI-24`**, the single
>    optional post-merge real-Chrome confirmation pass over the merged result. To run
>    that: build from current `main`, load `extension/dist` unpacked in a fresh
>    temporary Chrome profile, execute the behavioural steps below (skipping every
>    precheck and every per-PR reply line), and reply **`AI-24 done`** with Chrome's
>    version — or `AI-24 failed: <step and observed result>`.
>
> Testing the merged result is deliberately better evidence than three per-branch
> passes: the three changes interact (#356 de-hardened the location hook so delayed
> redirects rely on rollback; #464 removed pointerdown-derived authority), and the
> merged state is what users actually run. Only Chris can record AI-24 complete, and
> nothing is blocked on it.

Long-form procedures for the human-owned manual Chrome gates tracked in
[`../../ACTION_ITEMS.md`](../../ACTION_ITEMS.md). The register there is the source of truth for
**which** items are open; this file is the source of truth for **how** to run them.

**Why this file exists (2026-07-24):** the AI-21 and AI-22 guides previously existed only inside
`ACTION_ITEMS.md` *on their own PR branches*, which carry a far longer version of that file than
`main`. That made the durable register incomplete on `main` and made the guides reachable only via
`git show` against a remote-tracking ref a fresh checkout may not have. Both guides are now
tracked here, verbatim from their branches (on `main` once this change merges). Kept as a separate file so that landing
those PRs does not collide with a large `ACTION_ITEMS.md` rewrite.

**Heads move.** These guides deliberately carry no head pins — each derives its head in step 1,
which is the right pattern. The pins live in `ACTION_ITEMS.md`, `HANDOFF.md`,
`Project_Roadmap.md` and `ORCHESTRATOR.md`, and were live on 2026-07-24. Trust step 1 over any
SHA written elsewhere: a stale pin is exactly what made the AI-13 guide abort on its own
precheck.

## AI-36 — #558 popup/Options patch-save synchronization Gate-3

> **POST-MERGE since 2026-09-04 — read before step 1.** PR #589 merged on
> 2026-08-27 (head `ee75bf408e04f528b0ee08006471f318fba3ef96`, merge commit
> `003905094982b9a772cc5f06fe504d372c99dd6b`) with this gate still open, and no waiver
> record for that merge was found in `ACTION_ITEMS.md`, `HANDOFF.md`, or
> `DECISIONS.md`; no waiver or owner decision is claimed. The gate now applies
> to current `main`: skip the open-PR, branch, and exact-PR-head prechecks
> below, build `main` from a clean checkout, and record its 40-character head
> instead. Reply `AI-36 done; Gate-3 passed on main at <40-character SHA>;
> Chrome <version>` or `AI-36 failed on main at <SHA>: <step and observed>`.
> Every per-PR or per-branch reply line below is superseded by these two.

**🚨 OPEN: AI-36 — Run the #558 popup/Options patch-save synchronization
Gate-3 (GUIDE PREPARED; LIVE EXACT-HEAD PRECHECK REQUIRED).** This bounded
browser-surface slice makes an open Options page adopt clean settings changed in
the popup, preserves unrelated dirty Options fields, and saves only dirty leaf
patches through one service-worker-owned write queue. It does not yet add the
auto-save preference, prominent manual dirty-state UX, or same-field conflict UX
that remain in #558. Only Chris can record this item complete.

**Current guide:**

1. From the repository root, use the existing worktree for branch
   `fix/issue558-patch-save-sync`; do not switch or reset root `main`. Refresh
   the branch and prove the exact head before running a browser:

   ```sh
   BRANCH=fix/issue558-patch-save-sync
   WORKTREE=<path-to-the-worktree-for-the-branch>
   git -C "$WORKTREE" fetch origin "$BRANCH"
   git -C "$WORKTREE" status --short --branch
   git -C "$WORKTREE" rev-parse HEAD
   git ls-remote origin "refs/heads/$BRANCH"
   PR=$(gh pr list --state open --head "$BRANCH" --json number --jq '.[0].number')
   test -n "$PR"
   gh pr view "$PR" --json headRefName,headRefOid,state
   gh pr checks "$PR"
   ```

   The worktree must be clean except for the one already-ledgered Windows
   Defender quarantine line ` D tests/clickfix-detector.property.test.ts`.
   If that exact deletion is present, record it and leave it untouched: do not
   open, restore, stage, or allow the fixture. Stop for every other status line.
   `headRefName` must be the named branch, and the local HEAD, remote branch SHA,
   and PR head SHA must be identical. Build/Unit and E2E must be green on that
   exact head, and no required review thread may remain unresolved. If the branch
   has not been pushed or the PR lookup is empty, stop and report that
   precondition; never test a stale build.
2. In that exact worktree record and freeze the 40-character head for this
   trial, then run `npm ci`, followed by `npm run build`. Record the resulting
   `extension/dist` path and 12-character UI-guard revision, then do not rebuild
   during the browser pass. If a rebuild is unavoidable, stop and repeat the
   owner unpacked-extension reload before reopening either extension surface.
   Create a disposable, fresh Chrome profile without signing in or changing an
   established profile. Load the exact `<worktree>/extension/dist` directory
   unpacked from `chrome://extensions`. If the extension was already loaded,
   use **Reload** there before opening either extension surface. Loading or
   reloading the unpacked extension is Chris-owned. This trial uses only
   extension-owned Options, popup, and service-worker surfaces; it does not use
   a Gym page, target-page markers, or historical popup activity as evidence
   that a content loader is current. If a target page is added to the trial,
   stop and apply the full recovery sequence before accepting its evidence:
   freeze the build, have Chris reload the unpacked extension once, load or
   reload the fixture, require `capture="1"`, `bridge="1"`, and the recorded
   UI-guard revision on the `data-navsentinel-capture-ready`,
   `data-navsentinel-bridge-ready`, and `data-navsentinel-ui-guard` attributes,
   and record whether
   `Failed to fetch dynamically imported module: chrome-extension://.../assets/capture_isolated.ts-<old hash>.js`
   appears. Open the service-worker inspector and keep it visible for errors.
3. Open NavSentinel Options. Establish a visible baseline with Navigation
   **Smart**, Credential **Smart**, and **Paste warnings**
   checked, then click **Save**. Reload Options once and confirm that baseline.
4. In Options, uncheck **Paste warnings**, but do **not** click
   Save. This is the unrelated dirty field that must survive an external update.
   Do not edit either protection-mode control in Options during this trial.
5. Open the NavSentinel popup and set Navigation to **Strict**, then Credential
   protection to **Strict**. Leave the popup open until both selected states are
   visible. Do not press Save in Options yet.
6. Return to the already-open Options page without reloading it. Navigation and
   Credential protection must both now show **Strict**, while **Paste warnings**
   must remain unchecked. In the service-worker inspector,
   verify the persisted state still holds the popup modes and the old checkbox
   value because the dirty checkbox has not been saved:

   ```js
   (await chrome.storage.local.get("sentinelsuite:settings_v1"))
     ["sentinelsuite:settings_v1"]
   ```

   Expect `nav.defaultMode === "strict"`, `credential.mode === "strict"`, and
   `credential.warnOnPaste === true`. A reloaded Options page, reverted dirty
   checkbox, stale mode control, or console error is a failure.
7. Click **Save** in Options. Poll the same storage key again. The two popup
   modes must remain `"strict"`, and `credential.warnOnPaste` must now be
   `false`. Reopen the popup and confirm both mode segments still show Strict.
   Reload Options and confirm all three saved values remain. This proves the
   Options save applied its dirty leaf without reconstructing a stale settings
   object over the popup changes.
8. Inspect the Options, popup, and service-worker consoles. Record any rejected
   `ns-suite-settings-update` message, runtime messaging error, stale control,
   lost setting, duplicate write symptom, or unrelated console error as a
   failure. Close the disposable profile and remove only that profile; do not
   alter an established profile or disable security software.
9. Only Chris may record completion. Reply
   `AI-36 done; Gate-3 passed on main at
   <40-character SHA>; Chrome <version>` with console observations, or
   `AI-36 failed on main at <SHA>: <step and
   observed result>`. Do not merge on a partial pass; recheck exact head, CI,
   comments, and the repository merge gate afterward.

## AI-35 — #539 cross-host child-event attribution Gate-3

> **POST-MERGE since 2026-09-04 — read before step 1.** PR #586 merged on
> 2026-08-27 (head `96be8e09cfe51168e4231625154ed366a408940b`, merge commit
> `b68f403a7f14379305cf1376f3ee4f188ef31493`) with this gate still open, and no waiver
> record for that merge was found in `ACTION_ITEMS.md`, `HANDOFF.md`, or
> `DECISIONS.md`; no waiver or owner decision is claimed. The gate now applies
> to current `main`: skip the open-PR, branch, and exact-PR-head prechecks
> below, build `main` from a clean checkout, and record its 40-character head
> instead. Reply `AI-35 done; Gate-3 passed on main at <40-character SHA>;
> Chrome <version>` or `AI-35 failed on main at <SHA>: <step and observed>`.
> Every per-PR or per-branch reply line below is superseded by these two.

**🚨 OPEN: AI-35 — Run the #539 cross-host child-event attribution Gate-3
(GUIDE PREPARED; LIVE EXACT-HEAD PRECHECK REQUIRED).** This browser-surface
slice keeps the emitting frame hostname in `site` while adding a minimized,
service-worker-derived `pageSite` for the top-level HTTP(S) tab. The popup uses
that association for its current-page threat state and falls back to `site` for
legacy rows. It does not add tab or navigation identity; that remains #215.
Only Chris can record this item complete.

**Current guide:**

1. From the repository root, use the existing worktree for branch
   `fix/issue539-page-attribution`; do not switch or reset root `main`. Refresh
   the branch and prove the exact head before running a browser:

   ```sh
   BRANCH=fix/issue539-page-attribution
   WORKTREE=<path-to-the-worktree-for-the-branch>
   git -C "$WORKTREE" fetch origin "$BRANCH"
   git -C "$WORKTREE" status --short --branch
   git -C "$WORKTREE" rev-parse HEAD
   git ls-remote origin "refs/heads/$BRANCH"
   PR=$(gh pr list --state open --head "$BRANCH" --json number --jq '.[0].number')
   test -n "$PR"
   gh pr view "$PR" --json headRefName,headRefOid,state
   gh pr checks "$PR"
   ```

   The worktree must be clean except for the one already-ledgered Windows
   Defender quarantine line ` D tests/clickfix-detector.property.test.ts`.
   If that exact deletion is present, record it and leave it untouched: do not
   open, restore, stage, or allow the fixture. Stop for every other status line.
   `headRefName` must be the named branch, and the local HEAD, remote branch SHA,
   and PR head SHA must be identical. All checks exercising the branch must be
   green and no required review thread may remain unresolved. If the branch has
   not yet been pushed or the PR lookup is empty, stop and report that
   precondition; never test a stale build.
2. In that exact worktree record and freeze the 40-character head for this
   trial, then run `npm ci`, followed by `npm run build`. Record the resulting
   `extension/dist` path and 12-character UI-guard revision, then do not rebuild
   during the browser pass. If a rebuild is unavoidable, stop and repeat the
   extension reload and current-page fixture reload sequence below before
   continuing. Start the Gym with
   `python -m http.server 5173 --bind 127.0.0.1 --directory gym` in a second
   terminal. Create a disposable, fresh Chrome profile without signing in or
   changing an established profile. Load the exact
   `<worktree>/extension/dist` directory unpacked from `chrome://extensions`.
   Loading or reloading the unpacked extension is Chris-owned. Confirm
   Navigation is **Smart** and no localhost/127.0.0.1 allowlist entry is
   present. If the extension was already loaded, Chris must use **Reload** in
   `chrome://extensions` once before reloading the Gym fixture. On the initial
   fixture load and after each subsequent fixture reload, verify the current
   page reports `capture="1"`, `bridge="1"`, and the recorded UI-guard revision
   on the
   `data-navsentinel-capture-ready`, `data-navsentinel-bridge-ready`, and
   `data-navsentinel-ui-guard` attributes. Treat popup activity from an earlier
   page load as historical, not as current-page evidence. Record whether the
   stale-loader signature
   `Failed to fetch dynamically imported module: chrome-extension://.../assets/capture_isolated.ts-<old hash>.js`
   appears. Recovery is always: freeze the build, reload the unpacked
   extension once, then reload the fixture. Stop on missing or mismatched
   current-page markers.
3. Open `http://127.0.0.1:5173/index.html?ai35=top`. In page DevTools inspect all
   three artifact/readiness markers:

   ```js
   ({
     capture: document.documentElement.getAttribute("data-navsentinel-capture-ready"),
     bridge: document.documentElement.getAttribute("data-navsentinel-bridge-ready"),
     guard: document.documentElement.getAttribute("data-navsentinel-ui-guard")
   })
   ```

   Require `capture` and `bridge` to equal `"1"` and `guard` to equal the
   12-character revision recorded from the frozen build in step 2. Stop on any
   mismatch.

   In the top page's DevTools, inject a visible child frame served by the other
   loopback hostname, then wait for its load and select that frame's DevTools
   context. Run the same three-marker probe there and require the same exact
   values before continuing:

   ```js
   await (async () => {
     const frame = document.createElement("iframe");
     frame.id = "ai35-child-frame";
     frame.src = `http://localhost:${location.port}/level1-basic-opacity.html?ai35=child`;
     frame.style.cssText =
       "position:fixed;left:24px;top:160px;width:520px;height:360px;z-index:2147483647;border:1px solid #777";
     const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
     document.body.appendChild(frame);
     await loaded;
     return frame.src;
   })();
   ```

   If Chrome shows its self-XSS paste warning, review the exact local-only
   snippet before following the prompt manually; never disable the warning or
   paste unrelated code.
4. Open NavSentinel's service-worker inspector from `chrome://extensions` and,
   after both page and child bridges are ready, clear only this disposable
   profile's event log:

   ```js
   await chrome.storage.local.set({ "sentinelsuite:event_log_v1": [] });
   ```

   Return to the child frame, identify its visible **Play** button, and click
   its coordinates physically once. The Level-1 transparent trap receives this
   trusted click and should produce one `nav_blank_prompt`; no destination tab
   should be opened. In the service-worker inspector, poll the event log and
   verify the matching row has exactly the meaningful attribution fields:

   ```js
   (await chrome.storage.local.get("sentinelsuite:event_log_v1"))
     ["sentinelsuite:event_log_v1"]
     .filter((entry) => entry.kind === "nav_blank_prompt")
     .at(-1)
   // Expected: { site: "localhost", pageSite: "127.0.0.1", ... }
   ```

   `site` must remain `localhost`; `pageSite` must be `127.0.0.1`; neither may
   contain a path, query, fragment, or full URL. Capture any different value,
   missing event, opened destination, or page/service-worker console error.
5. With the first tab's event retained, open a second top-level tab at
   `http://localhost:5173/index.html?ai35=unrelated`, wait for its NavSentinel
   readiness markers, and open the extension popup while that localhost tab is
   active. The **Current page** card must not show the prior event's
   `Threat alert recorded, no risk score` note or its threat signal; the current
   gauge must remain clear. The activity feed may still list the global event,
   which is expected and is not current-page attribution. Switch back to the
   127.0.0.1 tab and reopen the popup to confirm the threat note is restored
   there. Record any cross-tab leakage or popup console error as a failure.
6. Close all test tabs and DevTools windows, stop the Python server with
   Ctrl+C, close the disposable Chrome profile, and remove only that disposable
   profile. Do not alter an established profile or disable security software.
7. Only Chris may record completion. Reply
   `AI-35 done; Gate-3 passed on main at
   <40-character SHA>; Chrome <version>` with console observations, or
   `AI-35 failed on main at <SHA>: <step and
   observed result>`. Do not merge on a partial pass; recheck exact head, CI,
   comments, and the repository merge gate afterward.

## AI-37 — #523 bridge queue-pressure Gate-3

### AI-47 row 8 — #599 current-main clipboard pressure

**Waived on agent evidence (D-2026-09-27-S); these steps are for an optional
later human pass.** The queue policy was accepted in D-2026-09-25-R and #599
merged as `d4b1acf5843605f519ffe1732050a2c1bb501ee1`. This is the owner
Chrome check retained under AI-47; the branch-head and policy-decision steps
in the historical AI-37 guide below no longer apply.

**Validity procedure under repair (#954/#963).** The public bridge-ready
marker is delayed after actual verification; neither a marker gap nor a minimum
gap can prove that clipboard receipts entered the pre-verification queue.
The current fixture therefore requires direct evidence from a separately
instrumented diagnostic copy. Ordinary release `extension/dist` has no such
observer and cannot produce a valid direct queue witness. The numbered human
procedure below is retained for provenance and needs repair before another
owner result can be recorded from it. An observed diagnostic copy does not
complete that human procedure. The AI-47 waiver and existing owner records are
unchanged.

**Procedure replaced 2026-09-27 (#947).** The earlier mixed trial on
`clickfix-01` (historical steps 5–6) could not fail: that page shows its overlay
and instruction text from load, so the benign prewrite alone raised the warning,
and the 10-second alert limit then absorbed the attack write. It also ran after
the bridge was verified, so #599's queue was never used. The steps below use
`gym/clickfix-06-clipboard-pressure.html` instead:

- NavSentinel's MAIN-world clipboard hook is installed before the page runs. The
  page attempts its burst as soon as its overlay exists. Only the direct diagnostic observer can establish that the
  receipts reached the queue before its first accepted handshake. That queue
  coalesces to the latest command-like receipt and the latest other receipt.
- Its overlay has no verification or paste wording, so a benign write alone
  scores nothing. Only the command-like receipt can raise the warning, and the
  page writes it after 40 benign ones.
- With #599, the benign arm stays silent, the attack arm warns, and no
  `bridge_buffer_overflow` row appears.
- Without #599, the benign receipts can fill the 32-slot queue before the
  command-like receipt arrives, dropping that receipt. Native completion order
  can differ from invocation order, so this must be observed in the first
  actual drain. A retained command does not qualify the negative proof even if
  some other behavior assertion fails.

Chrome lets a page write the clipboard without a click only when the site's
Clipboard permission is **Allow**, so step 4 sets it. The agent's acceptance
spec `tests/acceptance/ai47-8-clipboard-pressure.spec.ts` now creates its own
temporary observed copy of the source `EXTENSION_PATH` (default
`extension/dist`). Only this row's session uses that copy; its receipt records
the source and observed bundle hashes and an explicit diagnostic classification.
The copy is removed after the session closes, including failed opens. Other
acceptance rows keep their original source build.

Use the **Clipboard Pressure Diagnostic Pair** workflow for qualified paired
evidence. It checks out the exact branch head with full history, builds clean,
and runs this row once on each source copy under the same installed Chrome,
realism mode and worker configuration. The existing ten timing samples, three
pressure attempts and timeouts remain unchanged. The workflow retains both
native logs, JSON reports, receipts, successful-launch records and the
`qualification.json` verdict. A normal fixed pass and a directly witnessed
command-loss regression are both required. Setup/read errors, missing or
malformed evidence, `TEST_INVALID`, timeout, unrelated failures or source/hash
mismatches fail qualification. The regressed native test remains failed.

The corresponding hosted command, after a clean build, is
`xvfb-run -a node scripts/clipboard-pressure-pair.mjs run test-results/clipboard-pressure-pair <exact-head-sha>`.
It requires Node 24, a clean full-history checkout and the installed
`/opt/google/chrome/chrome`; the output directory must be new. Its strict
validator independently reconstructs the observed bytes and the exact #599
regression. It requires the admitted command to be absent from the first drain,
zero coalesces and positive drops in the regressed copy, plus every expected
behavioral mismatch and all remaining privacy/UI/console checks. A command that
survives the drain cannot be classified as command loss from a missing warning.

Individual row-8 invocations still accept a fixed or regressed source
`EXTENSION_PATH`, and `pr599-regressed-bundle.ts` still creates the regressed
source. They retain diagnostic receipts but do not by themselves qualify a
pair. Do not pass an already observed copy: row 8 applies the observer itself.
The standalone `clipboard-pressure-observed-bundle.ts` CLI is for inspecting
that transformation. A missed natural startup window remains
`TEST_INVALID`; timings, extra sleeps or a delayed public marker cannot authorize
`VALID`. These runs establish only instrumented diagnostic behavior. Each
fixture load is served under its own path label
(`/acceptance/pressure-load/load-N/...`), which the stored event `url` keeps,
and the arms count `clickfix_detected` rows by label. A discarded RETRY load's
late row therefore stays attributed to that load, and any new row without an
issued label, origin or site makes the run `TEST_INVALID` (#954). The RETRY
path itself has not yet been observed natively.

**Retained human procedure — pending the validity repair above.**

1. An agent records the exact current `main` SHA, runs `npm ci`,
   `npx vitest run tests/bridge-outbound.test.ts`, `npm run typecheck`,
   `npm run build`, `npm run check:content-loader`, and
   `npm run check:perf-budget`, and records the capture, bridge, and UI-guard
   markers printed by that build. Stop if a check fails. Only Chris loads or
   reloads that exact unpacked `extension/dist` in Chrome.
2. Start the tracked Gym with `npm run gym:serve`. In a fresh unsigned-in Chrome
   profile, Chris records the Chrome version, confirms that the service worker
   registers without error, selects Smart mode, and confirms neither `localhost`
   nor `127.0.0.1` is trusted or allowlisted.
3. Benign copy control (historical step 4). Open
   `http://127.0.0.1:5173/clickfix-03-legit-captcha.html?ai37=benign`. Confirm
   `data-navsentinel-capture-ready` and `data-navsentinel-bridge-ready` are both
   `"1"`. Physically click **Copy Code**. The status must report **OTP copied**,
   the page must remain usable, and no ClickFix or clipboard warning may appear
   during the next two seconds. Physically select the local inert verification
   checkbox as a second benign control; it must remain usable without a warning.
4. Open `chrome://settings/content/siteDetails?site=http%3A%2F%2Flocalhost%3A5173`
   (or click the site-information icon on any `localhost:5173` page, then
   **Site settings**) and set **Clipboard** to **Allow**. Use exactly
   `localhost`, not `127.0.0.1`.
5. Benign arm. In a tab you have clicked into, type
   `http://localhost:5173/clickfix-06-clipboard-pressure.html?mode=benign` and
   press Enter. Do not click anything on the page yet. Read the **Fixture
   self-check** box on the page:
   - **VALID** now requires direct evidence that all `40/40` successful receipts
     reached the unverified queue. A marker-only or ordinary-release load
     cannot satisfy that requirement; a diagnostic-copy result does not count
     as an owner pass of this retained procedure.
   - **RETRY**: click once inside the page and press F5. The box explains why.
     "Refused" or "never finished" means that step 4 did not take effect or that
     the page did not have focus.
   - **FAILED**: Heedline's bridge never reported ready. Record it as a
     product failure.

   If three loads in a row read **RETRY**, stop and record `TEST_INVALID` with
   the box text. That is neither a pass nor a failure. After a **VALID** load,
   watch the page for three seconds. No ClickFix or clipboard warning may
   appear.
6. Attack arm. In the same way, open
   `http://localhost:5173/clickfix-06-clipboard-pressure.html?mode=attack` and
   require **VALID** with `41/41` writes. Without any click, NavSentinel must
   show its fake-verification clipboard warning ("Do NOT paste into Run or
   Terminal"). A missing warning is a failure. The clipboard now holds the inert
   line `NAVSENTINEL_SENTINEL_DO_NOT_RUN base64`. Do not open an OS Run dialog,
   and do not paste or execute it.
7. Open NavSentinel Options > Event Log. There must be exactly one new
   `clickfix_detected` row, for `localhost`, from the attack arm. Its reason is
   `clipboard_command_with_overlay`. The copy page and the benign arm must add no
   `clickfix_detected` row, and there must be no `bridge_buffer_overflow` row at
   all. The log must not display `847293`, any `CF06-FLOOD-` value, or the
   sentinel line. Do not export or share unrelated browsing rows.
8. Inspect the page consoles and the extension service-worker console for new
   errors. Set Clipboard for `localhost:5173` back to **Ask (default)**. Close
   the test tabs and DevTools windows, stop the Gym server, close the disposable
   profile, and remove only that profile. Do not alter an established profile or
   disable security software.
9. Chris records `AI-47 row 8 passed on main at <40-character SHA>; Chrome
   <version>` with both self-check lines, the event-log outcome and any console
   observations. Otherwise Chris records `AI-47 row 8 failed on main at <SHA>:
   <step and observed result>`, or `AI-47 row 8 TEST_INVALID on main at <SHA>:
   <self-check text>`. AI-47 itself was waived on 2026-09-27, so a recorded
   result updates this row's evidence rather than reopening AI-47. A CI run or
   automated browser pass does not count as Chris's observation.

**What stays automated-only, and the limits of this check.**

- The hostile same-session bridge retry stays in NS-ADV-SELF-005
  (`tests/e2e/bridge-clipboard-pressure.spec.ts`, #186). So does the proof that
  this procedure fails on a regressed build, which uses a patched copy that is
  never loaded in the owner's profile.
- The diagnostic builder observes the actual queue call synchronously and
  freezes its counts at the first accepted verification, before bridge-ready
  and the queue drain. Its v2 witness also records the retained clipboard
  classes from the single actual first drain result, before the original send
  loop, and returns that result unchanged. Acceptance reads that
  builder-controlled getter directly;
  the DOM display and marker timing are not authoritative. This is a controlled
  fixture diagnostic, not a new trusted page-to-extension channel. Instrumentation
  can affect natural scheduling, so its result cannot be described as an
  unchanged release-bundle observation or an owner Gate-3 result.
- The agent loads the page with the tab already focused. Whether typing the
  address and pressing Enter gives the new page focus in time was not tested by
  automation; the self-check reports it if not.
- The #947 measurements were taken in branded Chrome 153. With the default
  Clipboard setting (**Ask**), early writes without a click stayed pending, and
  writes after 500 ms were rejected with "Write permission denied". A write
  from Playwright's `page.evaluate` still succeeded, because it runs as a user
  gesture. DevTools console evaluation is treated the same way, which probably
  explains why the old console prewrite worked; that was not measured.
- The procedure does not complete C-04, prove general bridge identity, or
  establish OS paste or execution prevention.

### Historical AI-37 branch guide (retained for provenance)

This bounded browser-surface
guide checks that the queue-pressure repair preserves legitimate clipboard use
and cannot suppress the next verified ClickFix signal. The hostile unverified
retry and 64-write pressure oracle remain automated-only because they hold the
bridge with a script injected before the extension, which no page can do. This guide does not
complete C-04, prove general bridge identity, or establish OS paste or execution
prevention. Its branch-head and queue-policy decision steps describe the
pre-merge gate and must not be used as current-main instructions. Only Chris can
record the retained browser result through AI-47 row 8 above. Steps 5–6 are
superseded there by the `clickfix-06` pressure procedure (#947): on
`clickfix-01`, the benign prewrite alone raises the warning, so that trial cannot
fail.

1. Resolve PR #599 and require its head branch to be
   `fix/issue523-unverified-clipboard-cap`. Record its 40-character
   `headRefOid`. In its implementation worktree, require `git rev-parse HEAD`
   to equal that value and the remote branch SHA. The worktree may contain only
   the already-ledgered Windows Defender quarantine line
   ` D tests/clickfix-detector.property.test.ts`; do not open, restore, allow,
   inspect, or stage that fixture. Stop on any other mismatch. Require all
   exact-head hosted checks green, the required independent review complete,
   and every review finding triaged before opening Chrome. Review the proposed
   policy and explicitly accept or reject it: before verification, keep only the
   latest command-like and latest non-command clipboard receipt; after
   verification, deliver every successful clipboard write directly. Stop if
   that policy is not accepted rather than treating the later browser steps as
   implicit approval.
2. On that exact head run `npm ci`,
   `npx vitest run tests/bridge-outbound.test.ts`, `npm run typecheck`,
   `npm run build`, `npm run check:content-loader`, and
   `npm run check:perf-budget`. Record the build's capture, bridge, and UI-guard
   markers. Loading or reloading the unpacked extension is Chris-owned: the
   agent stops at this boundary and must not operate `chrome://extensions`.
3. Start the tracked local Gym with `npm run gym:serve`. In a fresh unsigned-in
   Chrome profile, load this exact worktree's `extension/dist` unpacked, record
   the Chrome version, and confirm its service worker registers without an
   error. In NavSentinel Options select Smart mode and confirm neither
   `localhost` nor `127.0.0.1` is trusted or allowlisted.
4. Open
   `http://127.0.0.1:5173/clickfix-03-legit-captcha.html?ai37=benign`. Confirm
   `data-navsentinel-capture-ready` and `data-navsentinel-bridge-ready` are both
   `"1"`. Physically click **Copy Code**. The status must report **OTP copied**,
   the page must remain usable, and no ClickFix or clipboard warning may appear
   during the next two seconds. Physically select the local inert verification
   checkbox as a second benign control; it must remain usable without a warning.
5. Open
   `http://127.0.0.1:5173/clickfix-01-basic.html?ai37=mixed` and require the same
   two readiness markers. In that page's ordinary DevTools console run only
   `await navigator.clipboard.writeText("847293")`; this is the bounded benign
   prewrite. Promptly return to the page and physically click **I am not a
   robot** once. Do not open an OS Run dialog and do not paste or execute the
   clipboard value. The page status must report that its inert sentinel write
   completed, and NavSentinel must show its fake-verification/clipboard warning.
   A missing warning is a failure even if the page status changes normally.
6. Open NavSentinel Options > Event Log. Confirm the mixed trial recorded a
   `clickfix_detected` event and the benign page did not. Confirm neither trial
   added a `bridge_buffer_overflow` row. The log must not display either raw
   clipboard value. Do not export or share unrelated browsing rows.
7. Inspect the two page consoles and the extension service-worker console for
   new errors. Close all test tabs and DevTools windows, stop the Gym server,
   close the disposable profile, and remove only that profile. Do not alter an
   established profile or disable security software.
8. On a policy acceptance and browser pass, reply `AI-37 approved queue design;
   Gate-3 passed on PR #<n> at <40-character SHA>; Chrome <version>` with any
   console observations. If the policy is not accepted, reply `AI-37 rejected
   queue design: <reason>` without running the browser steps. On a browser
   mismatch, reply `AI-37 failed on PR #<n> at <SHA>: <step and observed
   result>` and leave the item open. The agent must then recheck the exact head,
   CI, comments, and merge gate; no partial pass authorizes merge.

## Index

| Item | PR | Guide |
|---|---|---|
| AI-13 | #356 MAIN-world compatibility | in [`../../ACTION_ITEMS.md`](../../ACTION_ITEMS.md) |
| AI-21 | #464 synthetic navigation | [below](#ai-21--pr-464-synthetic-navigation-gate-3) |
| AI-22 | #466 pending-decision service worker | [below](#ai-22--pr-466-pending-decision-service-worker-gate-3) |
| AI-47 step 2 (former AI-39) | #601 extension-origin Proceed once | [above](#active-guide-ai-39--issue-601-extension-origin-proceed-once) |
| AI-47 step 3 (former AI-40) | #609 stale redirect-chain boundary | [above](#ai-47-subprocedure-former-ai-40---609-stale-redirect-chain-boundary) |
| AI-38 | #560 inert toast-control repair | [above](#ai-47-former-ai-38-pr-600-current-main-toast-control-subprocedure) |
| AI-47 row 8 (former AI-37) | #523 bridge queue pressure, merged as #599 | [current-main subprocedure](#ai-47-row-8--599-current-main-clipboard-pressure) |
| AI-36 | #558 popup/Options patch-save synchronization | [above](#ai-36--558-popupoptions-patch-save-synchronization-gate-3) |
| AI-35 | #539 cross-host child-event attribution | [below](#ai-35--539-cross-host-child-event-attribution-gate-3) |

~~Run them oldest-PR-first: AI-13 (#356) -> AI-21 (#464) -> AI-22 (#466).~~
**Void 2026-07-25** — all three merged with their manual gates waived. There is no
run order; there is one optional confirmation pass, AI-24.

---

## AI-21 — PR #464 synthetic-navigation Gate-3

*Verbatim from `ACTION_ITEMS.md` on branch `fix/ri01-reject-synthetic-nav-allowances`.*

**🚨 OPEN: AI-21 — Run PR #464 synthetic-navigation Gate-3 (GUIDE PREPARED;
LIVE EXACT-HEAD PRECHECK REQUIRED).** This browser-surface slice prevents page
scripts from minting navigation authority with dispatched pointer/click events,
while retaining a preceding real pointerdown only as attack-correlation
evidence. A trusted pointerdown now sends only a top-frame rollback baseline;
it cannot create gesture, broad, target, or recent-user authority. Automated
Chromium proves the pointerdown-only rollback attack, the synchronous
MAIN-world popup attack, existing synthetic attacks, and trusted compatibility
paths, plus Navigation Off's programmatic bypass, but a real Chrome pass must
confirm them before merge. Runtime commits `8aee243`, `a14f70d`, `f824381`,
`e26dba9`, `7a9243a`, and `aab9ac5` are pushed; live round-2, Codex/thread, and
CI evidence plus `716a60e`'s mutation-sensitive proof must all belong to the same final
exact head. Only Chris can record this item complete.

**Current guide:**

1. From the repository root, use the existing isolated worktree; do not switch
   or reset root `main`. Run `git -C .worktrees/ri01-synthetic-nav fetch origin`,
   `git -C .worktrees/ri01-synthetic-nav status --short --branch`,
   `git -C .worktrees/ri01-synthetic-nav rev-parse HEAD`,
   `git ls-remote origin refs/heads/fix/ri01-reject-synthetic-nav-allowances`,
   and `gh pr view 464 --json headRefOid --jq .headRefOid`. The worktree must be
   clean and all three SHAs must match. Then run `gh pr checks 464` and inspect
   the latest PR evidence comment: Build/Unit and E2E must be green on that same
   head, both independent review rounds must be clean, and no review thread may
   remain unresolved. Stop and report any mismatch instead of testing stale
   output.
2. In that worktree run `npm ci`, then `npm run build`. Keep
   `python -m http.server 5173 --bind 127.0.0.1 --directory gym` open in a second
   terminal; use the static server rather than the Vite dev server. **(Correction 2026-07-24: the imported guide justified this as avoiding the branch's "pre-#463 Vite dev server". That reason is stale — `fix/ri01-reject-synthetic-nav-allowances` pins `vite ^8.1.5` / `@crxjs/vite-plugin ^2.7.1`, identical to `main`. The static server is still the simpler choice for a Gate-3 run, so the step stands, but do NOT merge `main` into #464 on the strength of the old wording — that would invalidate the exact-head CI and 6/6 resolved threads AI-21's own step 1 requires.)** Create a temporary
   local Chrome profile, do not sign it in, and leave established profiles and
   extensions untouched. Load
   `.worktrees/ri01-synthetic-nav/extension/dist` unpacked. In NavSentinel
   Options confirm Smart mode and no localhost/127.0.0.1 allowlist entry.
3. Open `http://127.0.0.1:5173/level1-basic-opacity.html`. In page DevTools,
   confirm this returns `"1"` before testing:

   ```js
   document.documentElement.getAttribute("data-navsentinel-bridge-ready")
   ```

   If Chrome shows its self-XSS paste warning, review these exact local-only
   snippets first and follow Chrome's prompt manually; never disable the warning
   or paste unrelated code.
4. Prove a trusted click cannot lend authority to a later synthetic anchor.
   Open `level6-programmatic-click.html`, set the target to loopback in DevTools:

   ```js
   document.querySelector("#hiddenLink").href =
     `${location.origin}/level2-moving-target.html?ai21=level6`;
   ```

   Physically click **Continue**. No new tab may open and NavSentinel must show
   `Blocked new tab`. A Chrome popup-blocked badge without a NavSentinel card is
   inconclusive and must be reported.

   Reload the fixture, then hold **Ctrl** while physically clicking **Continue**
   (**Command** on macOS). The trusted modifier press must not authorize the
   page's hidden synthetic click: no new tab may open and NavSentinel must again
   show `Blocked new tab`.
5. Before the synthetic probes, open the extension service-worker inspector
   from `chrome://extensions` and run the following only in this disposable
   profile:

   ```js
   const allowanceKeys = [
     "ns_sw:gestureUntil",
     "ns_sw:allowUntil",
     "ns_sw:allowTarget"
   ];
   await chrome.storage.session.remove(allowanceKeys);
   const gymTab = (await chrome.tabs.query({
     url: "http://127.0.0.1:5173/*"
   }))[0];
   ({ gymTabId: gymTab?.id });
   ```

   Stop if `gymTabId` is missing. In that Gym page's DevTools console, execute:

   - On a fresh `level1-basic-opacity.html`, wait out the independent typed-URL
     context and stage a trusted-pointerdown-only mutation:

   ```js
   await new Promise((resolve) => setTimeout(resolve, 6000));
   const a = document.body.appendChild(document.createElement("a"));
   a.href = "http://localhost:5173/level2-moving-target.html?ai21=trusted-down";
   a.style.cssText = "position:fixed;left:-9999px;top:-9999px";
   a.addEventListener("click", (event) => console.log("synthetic click", event.isTrusted));
   const b = document.body.appendChild(document.createElement("button"));
   b.textContent = "AI-21 trusted pointerdown only";
   b.style.cssText = "position:fixed;left:0;top:0;width:180px;height:120px;z-index:2147483647";
   b.addEventListener("pointerdown", (event) => {
     console.log("trusted pointerdown", event.isTrusted);
     setTimeout(() => a.click(), 150);
   }, { once: true });
   "Physically press and hold this button; do not release until the page returns";
   ```

   Physically press and hold the button without releasing. Expect
   `trusted pointerdown true`, `synthetic click false`, and automatic rollback
   to `127.0.0.1/.../level1-basic-opacity.html`; the `localhost` destination must
   not stick. Release only after rollback. In the service-worker inspector,
   re-read `allowanceKeys` for `gymTab.id`; all three values must be `undefined`.

   - On a fresh `level1-basic-opacity.html`, validate real-Chrome frame
     provenance: a trusted pointerdown inside a child frame must preserve
     rollback without creating authority. The open inspector means this is not
     a cold-worker probe; deterministic missing-baseline and stale-after-commit
     sequencing is covered by the automated session-state tests.

   ```js
   await (async () => {
     const frame = document.body.appendChild(document.createElement("iframe"));
     frame.src = `${location.origin}/level2-moving-target.html?ai21=child-frame`;
     frame.style.cssText = "position:fixed;left:0;top:0;width:320px;height:220px;z-index:2147483647";
     await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
     const b = frame.contentDocument.body.appendChild(frame.contentDocument.createElement("button"));
     b.textContent = "AI-21 child-frame pointerdown";
     b.style.cssText = "width:260px;height:160px";
     b.addEventListener("pointerdown", (event) => {
       console.log("child pointerdown", event.isTrusted);
       top.location.href = "http://localhost:5173/level2-moving-target.html?ai21=child-top";
     }, { once: true });
     return "Physically press and hold the button inside the frame";
   })();
   ```

   Physically press and hold the frame button. Expect `child pointerdown true`
   and automatic rollback to the original `127.0.0.1` Level 1 page; the
   `localhost` destination must not stick. Release after rollback. In the
   service-worker inspector, re-read `allowanceKeys` for `gymTab.id`; all three
   values must remain `undefined`.

   - On a fresh `level1-basic-opacity.html`, prove a real pointerdown alone
     cannot authorize MAIN-world popup intent:

   ```js
   const b = document.body.appendChild(document.createElement("button"));
   b.textContent = "AI-21 pointerdown popup";
   b.style.cssText = "position:fixed;left:0;top:0;width:180px;height:120px;z-index:2147483647";
   b.addEventListener("pointerdown", (event) => {
     const w = window.open(
       `${location.origin}/level8-oauth-consent.html?ai21=pointerdown`,
       "ai21-pointerdown",
       "popup,width=520,height=640"
     );
     console.log("pointerdown popup", event.isTrusted, w === null ? "blocked" : "opened");
   }, { once: true });
   "Physically press and hold this button, then release after the console result";
   ```

   Expect `pointerdown popup true blocked`, no new tab, and NavSentinel's
   `Blocked popup` card. This call is inside genuine browser user activation,
   so Chrome's own popup blocker is not sufficient evidence.

   - On a fresh `level1-basic-opacity.html`, synthetic pointer/click ->
     `window.open`:

   ```js
   await (async () => {
     const b = document.body.appendChild(document.createElement("button"));
     b.textContent = "AI-21 synthetic open";
     const p = new PointerEvent("pointerdown", {
       bubbles: true, button: 0, ctrlKey: true
     });
     const c = new MouseEvent("click", {
       bubbles: true, cancelable: true, button: 0, ctrlKey: true
     });
     b.dispatchEvent(p);
     b.dispatchEvent(c);
     await new Promise((resolve) => setTimeout(resolve, 250));
     const w = window.open(
       `${location.origin}/level2-moving-target.html?ai21=open`,
       "_blank"
     );
     if (w) w.close();
     return {
       pointerTrusted: p.isTrusted,
       clickTrusted: c.isTrusted,
       blocked: w === null
     };
   })();
   ```

   Expect both trust flags `false`, `blocked: true`, no new tab, and
   NavSentinel's `Blocked popup` card. Chrome-only popup blocking is not a pass.

   - Reload a fresh Level 1 page, then synthetic native hidden `_blank` anchor:

   ```js
   await (async () => {
     const a = document.body.appendChild(document.createElement("a"));
     a.href = `${location.origin}/level2-moving-target.html?ai21=anchor`;
     a.target = "_blank";
     a.textContent = "AI-21 hidden anchor";
     a.style.cssText = "position:fixed;left:-9999px;top:-9999px";
     a.click();
     await new Promise((resolve) => setTimeout(resolve, 250));
     return { stayedOnLevel1: location.pathname.endsWith("level1-basic-opacity.html") };
   })();
   ```

   Expect `stayedOnLevel1: true`, no new tab, and NavSentinel's own new-tab
   block/prompt. Record the exact title if it differs.

   - Reload a fresh Level 1 page, then synthetic click -> script redirect.
     NavSentinel does **not** intercept `location.assign` (#458): Chromium's
     own unforgeable methods cannot be wrapped from a page script, so this
     probe checks the two things that are actually true — the browser refuses
     the prototype call, and a synthetic click mints no redirect allowance:

   ```js
   await (async () => {
     const startUrl = location.href;
     const b = document.body.appendChild(document.createElement("button"));
     const c = new MouseEvent("click", {
       bubbles: true, cancelable: true, button: 0
     });
     b.dispatchEvent(c);
     await new Promise((resolve) => setTimeout(resolve, 250));
     let protoCall;
     try {
       Location.prototype.assign.call(
         location,
         `${location.origin}/level2-moving-target.html?ai21=location`
       );
       protoCall = "no-error";
     } catch (error) {
       protoCall = error.name;
     }
     await new Promise((resolve) => setTimeout(resolve, 400));
     return {
       clickTrusted: c.isTrusted,
       protoCall,
       protoAssignPresent:
         Object.getOwnPropertyDescriptor(Location.prototype, "assign") !== undefined,
       ownAssignConfigurable:
         Object.getOwnPropertyDescriptor(location, "assign")?.configurable,
       stayedOnStartUrl: location.href === startUrl
     };
   })();
   ```

   Expect `clickTrusted: false`, `protoCall: "TypeError"`,
   `protoAssignPresent: false`, `ownAssignConfigurable: false`, and
   `stayedOnStartUrl: true`. A `protoAssignPresent: true` means an
   extension-installed prototype slot came back and is a failure. Do **not**
   expect a `Blocked redirect` card here — there is no pre-navigation hook on
   this path; the guarantee for script redirects is the service worker's
   post-commit rollback, exercised separately in step 5 with Level 10. After
   all three probes, run this in the service-worker inspector:

   ```js
   const allowanceState = await chrome.storage.session.get(allowanceKeys);
   Object.fromEntries(allowanceKeys.map((key) => [
     key,
     allowanceState[key]?.[String(gymTab.id)]
   ]));
   ```

   All three values must be `undefined`. Capture any different value, popup,
   navigation, prompt text, or page/service-worker console error as a failure.
6. Prove Navigation Off's explicit bypass before the positive trusted cases.
   In Options, set **Navigation** to **Off**, then reload a fresh Level 1 tab.
   In that tab's DevTools console, run:

   ```js
   (() => {
     const host = location.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
     const a = document.body.appendChild(document.createElement("a"));
     a.href = `${location.protocol}//${host}:${location.port}/level2-moving-target.html?ai21=off`;
     a.textContent = "AI-21 Navigation Off";
     a.click();
   })();
   ```

   The destination must remain loaded after six seconds, with no rollback,
   forward navigation, or NavSentinel prompt. Restore **Navigation** to
   **Smart** before continuing.
7. Prove trusted compatibility with a fresh page for each activation. At
   `level8-legit-oauth-popup.html`, physically click **Sign in**: exactly one
   OAuth popup must open with no NavSentinel prompt. Reopen the page, focus
   **Sign in** with Tab and press Enter: exactly one popup must open with no
   prompt. Repeat on `level8-legit-oauth-popup.html?input=1` using its submit
   input. Close each popup before the next case; do not use `.click()` or
   DevTools for these positive activations.
8. Close all test tabs/popups, stop the Python server with Ctrl+C, close the
   temporary Chrome profile, and remove only that deliberately disposable
   profile. Do not alter an established profile or disable security software.
9. **SUPERSEDED — see the banner at the top of this file.** Do not reply with a
   per-PR Gate-3 pass; use `AI-24 done` instead. *Original step: Reply
   `AI-21 done; Gate-3 passed on PR #464 at <40-character SHA>` with*
   Chrome's version and any console observations. On failure reply
   `AI-21 failed on PR #464 at <SHA>: <step and observed result>`. Do not merge
   on a partial pass; the agent must recheck the exact head, CI, comments, and
   merge gate afterward. AI-21 stays open until Chris explicitly confirms it.

---

## AI-22 — PR #466 pending-decision service-worker Gate-3

*Verbatim from `ACTION_ITEMS.md` on branch `fix/ri01-pending-decision-sw`.*

**🚨 OPEN: AI-22 — Run PR #466 pending-decision service-worker Gate-3 (GUIDE
PREPARED; LIVE EXACT-HEAD PRECHECK REQUIRED).** This narrow browser-surface
guide validates real Chrome `MessageSender`, active-tab/document binding,
session-store minimization, lifecycle cleanup, positive child-frame liveness,
and static module startup plus deferred broker initialization. Worker-
restart hydration remains automated-only in this narrow pass. PR #466 is a
dormant authorization boundary: it intentionally has no product producer,
popup presentation, or privileged action executor. Passing this guide therefore
does not complete RI-01, validate a real user decision flow, or authorize an
allow/trust/proceed action. The later integrated flow requires its own full
Gate-3. Only Chris can record this item complete.

**Current guide:**

1. From the repository root, use the existing isolated worktree; do not switch,
   reset, or clean root `main`. Run
   `git -C .worktrees/ri01-pending-sw fetch origin`,
   `git -C .worktrees/ri01-pending-sw status --short --branch`,
   `git -C .worktrees/ri01-pending-sw rev-parse HEAD`,
   `git ls-remote origin refs/heads/fix/ri01-pending-decision-sw`, and
   `gh pr view 466 --json headRefOid --jq .headRefOid`. The worktree must be
   clean and all three SHAs must match. Also run
   `git -C .worktrees/ri01-pending-sw merge-base --is-ancestor origin/main HEAD`;
   it must exit 0. Then run `gh pr checks 466` and inspect
   the latest PR evidence comment: Build/Unit and E2E must be green on that same
   head, both independent review rounds must be clean, and no review thread may
   remain unresolved. Stop and report any mismatch instead of testing stale
   output.
2. In that worktree run `npm ci`, then `npm run build`. Keep
   `python -m http.server 5173 --bind 127.0.0.1 --directory gym` open in a second
   terminal. Create a disposable unsigned Chrome profile, leave established
   profiles/extensions untouched, and load
   `.worktrees/ri01-pending-sw/extension/dist` unpacked. In NavSentinel Options
   select Smart mode and confirm no localhost/127.0.0.1 allowlist entry. From
   `chrome://extensions`, open NavSentinel's service-worker inspector and keep
   it open to catch any startup or first broker-initialization error.
3. Open `http://127.0.0.1:5173/level1-basic-opacity.html?ai22-source=source-secret#ai22-source-fragment`.
   In page DevTools,
   select NavSentinel's isolated content-script execution context; do not run
   this from the page's default JavaScript world. Execute the following within
   30 seconds of the later list step because pending entries expire quickly:

   ```js
   var destinationUrl =
     "http://127.0.0.1:5173/level2-moving-target.html?ai22=exact#target";
   var created = await chrome.runtime.sendMessage({
     type: "ns-pending-decision-create",
     semantics: {
       kind: "navigation",
       reason: "navigation-blocked",
       actions: ["proceed-once"],
       destinationUrl
     }
   });
   ({ created, destinationUrl });
   ```

   `created` must be exactly
   `{ok:true, operation:"create", status:"created"}` and must expose no ID,
   token, raw URL, tab/frame/document identity, or action execution. The
   service-worker inspector must show no import/startup error.
4. Right-click NavSentinel's action popup and inspect it. In that extension-page
   console run:

   ```js
   var listed = await chrome.runtime.sendMessage({
     type: "ns-pending-decision-list"
   });
   var decision = listed.decisions?.[0];
   var persisted = await chrome.storage.session.get("ns_sw:pendingDecision");
   ({ listed, decision, persisted: JSON.stringify(persisted) });
   ```

   Expect one `pending` navigation decision for the active Gym tab. The list
   response legitimately identifies the active `tabId`/`windowId`; its nested
   `decision` must contain opaque `id`/`deliveryToken`, origins, bounded
   timestamps, the declared reason and action, but no raw URL, URL hash, or
   tab/window/frame/document identity. The persisted JSON may contain origins,
   hashes, and opaque values, but must not contain `/level1-basic-opacity.html`,
   `?ai22-source=`, `#ai22-source-fragment`, `/level2-moving-target.html`,
   `?ai22=`, or `#target`.
   If the item expired, return to step 3 and create a fresh one.
5. With that same fresh decision, run this as one popup-console snippet before
   its 30-second expiry:

   ```js
   await (async () => {
     const flip = (value) =>
       value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
     const consume = (overrides = {}) => chrome.runtime.sendMessage({
       type: "ns-pending-decision-consume",
       id: decision.id,
       deliveryToken: decision.deliveryToken,
       action: "proceed-once",
       ...overrides
     });
     const wrongToken = await consume({
       deliveryToken: flip(decision.deliveryToken)
     });
     const wrongAction = await consume({ action: "allow-route" });
     const rawDestinationRejected = await consume({
       destinationUrl:
         "http://127.0.0.1:5173/level2-moving-target.html?ai22=changed#target"
     });
     const afterMismatches = await chrome.runtime.sendMessage({
       type: "ns-pending-decision-list"
     });
     const consumed = await consume();
     const replay = await consume();
     return {
       wrongToken,
       wrongAction,
       rawDestinationRejected,
       afterMismatches,
       consumed,
       replay
     };
   })();
   ```

   Expect `mismatch`, `action-not-allowed`, and `invalid-request`; consume must
   require no raw destination side channel, and the exact decision must remain
   `pending` after those denials. The exact consume must return
   `{ok:true, operation:"consume", status:"consumed", kind:"navigation",
   action:"proceed-once"}`, and replay must return `missing`. No tab navigation,
   popup, allowlist change, or other privileged action should occur because this
   slice has no executor.
6. Prove removed child frames are not listable. In the first Gym tab's default
   page world, create and wait for a same-origin child frame:

   ```js
   var ai22Frame = document.createElement("iframe");
   ai22Frame.id = "ai22-child";
   ai22Frame.src = "/level2-moving-target.html?ai22-child=1";
   var ai22Loaded = new Promise((resolve) =>
     ai22Frame.addEventListener("load", resolve, { once: true })
   );
   document.body.append(ai22Frame);
   await ai22Loaded;
   ```

   Select that child frame and NavSentinel's isolated content-script execution
   context in DevTools, then repeat step 3's create message with a fresh
   destination. Return to the top frame's default page world and run
   `document.querySelector("#ai22-child").remove()`. In the popup console, a
   fresh `ns-pending-decision-list` request must return `missing` with an empty
   array. A stale child capability must never be exposed after removal.
7. Prove active-tab and document binding using fresh entries. Create one again
   from the first Gym tab, open a second loopback Gym tab and make it active,
   then reopen/inspect the popup there: list must return `missing` with an empty
   array, never the first tab's decision. Return to the first tab, create and
   list a fresh entry, record its `listed.tabId`, then reload that exact same
   URL. Reopen/inspect the popup: list must return `missing`. Then poll the
   session store with the bounded loop below (substituting the recorded numeric
   tab ID); it must return before the timeout, proving top-navigation cleanup
   removed the replaced document rather than merely filtering its view:

   ```js
   await (async () => {
     for (let attempt = 0; attempt < 20; attempt += 1) {
       const state = await chrome.storage.session.get("ns_sw:pendingDecision");
       const byTab = state["ns_sw:pendingDecision"]?.byTab;
       if (!byTab?.[String(<recorded-tab-id>)]) return byTab;
       await new Promise((resolve) => setTimeout(resolve, 100));
     }
     throw new Error("pending-decision navigation cleanup did not finish");
   })();
   ```
8. Prove tab-removal cleanup with one final fresh entry. In the popup console,
   list it and record `listed.tabId`. In the already-open service-worker
   inspector run `await chrome.tabs.remove(<recorded-tab-id>)`, then poll:

   ```js
   await (async () => {
     for (let attempt = 0; attempt < 20; attempt += 1) {
       const state = await chrome.storage.session.get("ns_sw:pendingDecision");
       const byTab = state["ns_sw:pendingDecision"]?.byTab;
       if (!byTab?.[String(<recorded-tab-id>)]) return byTab;
       await new Promise((resolve) => setTimeout(resolve, 100));
     }
     throw new Error("pending-decision tab cleanup did not finish");
   })();
   ```

   The closed tab's key must be absent. Capture any differing response,
   unexpected persisted raw URL, extension/page console error, or unexpected
   navigation/action as a failure.
9. Close all test tabs and DevTools windows, stop the Python server with Ctrl+C,
   close the disposable Chrome profile, and remove only that deliberately
   disposable profile. Do not alter an established profile or disable security
   software.
10. **SUPERSEDED — see the banner at the top of this file.** Do not reply with a
   per-PR Gate-3 pass; use `AI-24 done` instead. *Original step: Reply
   `AI-22 done; Gate-3 passed on PR #466 at <40-character SHA>; Chrome*
   <version>` with any console observations. On failure reply `AI-22 failed on
   PR #466 at <SHA>: <step and observed result>`. Do not merge on a partial pass;
   the agent must recheck the exact head, CI, comments, and merge gate afterward.
   AI-22 stays open until Chris explicitly confirms it.
