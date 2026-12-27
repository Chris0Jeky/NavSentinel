# Architecture and Data Flow

## Runtime layers

Heedline (formerly NavSentinel) is a Manifest V3 extension with four main runtime surfaces:

1. isolated-world navigation control
2. main-world navigation patching
3. isolated-world credential protection
4. service-worker state for rollback and navigation correlation

The manifest wires these together from:

- `extension/manifest.json`
- `extension/src/content/capture_isolated.ts`
- `extension/src/content/main_guard.ts`
- `extension/src/content/credential_guard.ts`
- `extension/src/sw/sw.ts`

## Maturity and release boundaries

This is the architecture of a pre-alpha development project with no established
adoption. The separation and local-first design are substantial, but several
current development paths are not production-capable:

- RI-01 remains incomplete. The #601 first vertical moves **Proceed once** for a
  suspicious isolated `_blank` navigation to the extension popup, leaving the
  injected toast warning/Dismiss-only for that path. A risky sign-in and the
  two paste warnings are now approved in Heedline's own window (below). Other navigation,
  resume, and security-relevant Undo paths still authorize through page-injected UI. AI-39 retains the real-Chrome activation gate.
- RI-02 removes the non-functional visual-sim viewport-capture path, its
  public asset, scoring hook, and persisted state. Local artifact proof is
  green; the required human Gate-3 remains before this beta blocker can close.
- The default interaction-only profile has no reputation runtime or bundled
  reputation binary. The 52-byte reserved-domain fixture is available only in
  the explicit non-release research profile.
- RI-05 removed the test-only DNR ruleset, its options toggle, and both
  `declarativeNetRequest` permissions. The extension has no network-rule
  backstop; a real hard-block design is future work (#242/#243).
- Broad JS-behavior API wrappers have not completed compatibility or runtime
  overhead measurement and should be beta-off until they do.

See [`Product_Strategy.md`](Product_Strategy.md) for product and release gates,
and [`Project_Roadmap.md`](Project_Roadmap.md) for the corrective action
register. Passing unit/E2E tests establishes regression discipline; it
does not establish security efficacy or a completed external audit.

## Content-script split

### Isolated-world navigation controller

`extension/src/content/capture_isolated.ts` is responsible for:

- reading settings and allowlist state
- capturing pointer and keyboard click context
- computing CDS and deciding whether to allow, block, or prompt
- showing blocked/prompt toasts
- coordinating rollback and forward-offer flow with the service worker

This is the main user-facing navigation decision surface.

### Main-world patch layer

`extension/src/content/main_guard.ts` runs in the page's main world so it can patch browser-facing primitives that isolated-world code cannot safely override:

- `window.open`
- `HTMLElement.prototype.click` and `EventTarget.prototype.dispatchEvent` (only clicks on links outside the document that would open a window)
- `HTMLFormElement.prototype.submit`
- `HTMLFormElement.prototype.requestSubmit`
- `History.prototype.pushState` / `History.prototype.replaceState` (observational only)
- `navigator.clipboard.writeText` (for ClickFix detection)
- `document.execCommand("copy")` (for ClickFix detection)
- `window.opener.location` writes (for DoubleClickjacking detection)

It captures blocked or replayable navigation attempts, clipboard write metadata, and opener-location-write signals, handing control back to the isolated-world logic.

#### Form-submit gate

A click the page itself sends (`button.click()` or a dispatched click) can also
submit a form. When that submit would open a window, the guard judges it at the
form's submit event by the `requestSubmit()` rule, after the click handlers ran.
Same-tab forms submitted this way are left to the worker.

`form.submit()` and `form.requestSubmit()` pass without a prompt in two cases:

- **Off mode, or a subframe submitting to itself.** "Itself" is judged on the
  target the browser will use (#688): the submitter's `formtarget`, else the
  form's `target`, and `<base target>` when that value is missing or empty. A
  child form aimed at the top page by any of these needs an allowance. An
  approved prompt replays only while action, target, method and encoding are
  unchanged.
- **A redirect allowance.** The isolated world grants it after it allows a
  trusted click (`ns-allow`, 5 s or 1.5 s in Strict, two submissions per click; a child frame may
  only spend it on the action its clicked submit control declares). That grant
  crosses the MessagePort a task late, so in the top frame the MAIN world also
  arms the same allowance for the click's own task (#864). It does so from a `document`
  capture listener, which runs after the isolated world's `window` capture
  decision:
  - Every trusted click the isolated world allows arms it, as the deferred
    grant always did.
  - Only clicks the isolated world stops never reach the listener. These are
    its `interceptBlank` and `blockSameTab` branches, which call
    `stopImmediatePropagation`.

  The in-task arm is unrestricted, like the top-frame grant, and shares the
  grant's per-click budget. It is cleared by the next timer tick (`setTimeout(0)`). A delayed
  timer can keep it alive longer, but never past 1.5 s. The
  grant carries the click's `event.timeStamp` so the MAIN world can recognise
  its own follow-up. `change` and `submit` events arm nothing because page
  script can make them trusted. A keyboard-only selection that auto-submits
  therefore stays gated, as it was even one task later.

  Child frames get no in-task arm. Their grant is bound to the action the
  clicked submit control declares, and only the isolated world's `window`
  capture read of it is trustworthy: a page `window` capture handler runs
  between that read and a MAIN `document` capture listener and can rewrite
  `action` or `formaction`. A child frame's same-task submit therefore stays
  gated, as before #864, while the same submit one task later passes.

Legacy `form.submit()` has one additional child-only path (#865): a connected
form in the current document may submit to its own named direct child without a
redirect allowance. Before calling page-owned `formdata` handlers, the guard
retires the current redirect budget even when its URL differs from the replay's.
A captured native Event timestamp also records a monotonic retirement boundary:
click arms and deferred bridge grants at or before it cannot renew the spent
budget. This includes replay before a MAIN document listener or before a child
frame's isolated grant arrives. Equal-time ambiguity fails closed; a newer click
or an explicit independent grant can still start a fresh budget.
It materializes the finalized payload without navigating, then requires the same
direct-child WindowProxy, target name, action, method, encoding and character set.
A form in an extension-owned closed shadow root replays those entries only after
one final identity/state check. The page sees its original `formdata` event once;
no top-level rollback allowance is granted for this child-only replay.

Retargeting, name theft, replacement, re-entry, unsupported state, or failed
revalidation remains blocked through the existing prompt path. `requestSubmit()`
does not get this exemption: preserving its native trusted-submit cancellation
semantics needs a separate design. The broader MAIN-world prototype/early-loader
boundary remains tracked in #896. A frame's `submit` listener can still point a
self-target form at the tab after the guard judged it. The guard cannot stop that,
so the worker undoes the move after it commits (#898, below).

#### `location.assign` / `location.replace` are deliberately NOT patched (#458)

Chromium implements `Location.assign` and `Location.replace` as
`[LegacyUnforgeable]` Web IDL members. Every `Location` instance carries them as
**own** properties with `writable: false, configurable: false`, and the matching
`Location.prototype` slots do not exist. Two things follow, both measured in this
repo's Playwright Chromium lane:

- the own methods cannot be replaced or redefined from the main world; and
- an ordinary `location.assign(url)` resolves the own method by ordinary property
  lookup and never consults `Location.prototype`, so a prototype wrapper is
  unreachable however it is installed.

NavSentinel therefore has **no pre-navigation interception** for same-window
`location.assign` / `location.replace`. Until #458 this document and
`main_guard.ts` listed `Location.prototype.assign`/`replace` as patched
primitives; those wrappers caught nothing a real page can produce (an explicit
`Location.prototype.assign.call(...)` throws `TypeError` in stock Chromium) while
adding two prototype properties the browser does not ship — a deterministic way
for a hostile page to detect the extension. They were removed.

What partly covers these navigations instead is the service worker: its
`chrome.webNavigation.onCommitted` handler observes the commit and may roll the
tab back to the previous URL, handing a recovery prompt to the isolated world.
That is **post-commit recovery**, not pre-navigation interception — the
destination page does begin to load — and it is conditional, not blanket. The
`@rollback` Playwright lane exercises this path with gym fixtures that navigate
using a plain `location.assign(...)`.

##### Exactly when the rollback layer fires

`onCommittedHandler` (`extension/src/sw/sw.ts`) queues a rollback only when
**all** of the following hold:

1. **Top frame only** — `details.frameId === 0`. Sub-frame navigations are
   never rolled back.
2. **Redirect or link transition, or a frame's form** — `transitionQualifiers`
   contains `client_redirect` or `server_redirect`, or `transitionType` is `link`.
   A `form_submit` counts only when the last form submitted in the tab, within the
   last minute, was submitted by a sub-frame without a person's Enter or approval,
   or an allowed click in that same sub-frame less than 5 s (1.5 s in Strict) before the submit
   (#898; owner decision 2026-12-23). Each frame reports its submits with `ns-submit`, and the worker uses the
   frame id Chrome supplies. A page that posts its own form, as sign-in and payment
   pages do, keeps its place until that navigation commits or fails, or for 5 s if
   none starts, so a frame's submit meanwhile does not count. A frame's own submit is not
   held like that: a later submit from another frame replaces it. Chrome 159 commits a cross-site GET form as
   `link` and a POST form as `form_submit`. Anything else returns early.
   Chromium tags a script-driven `location` navigation `client_redirect`.
3. **Not user address entry** — `transitionType` is neither `typed` nor
   `auto_bookmark`, and the qualifiers do not include `from_address_bar`.
4. **Not inside the typed-origin window** — no user-typed commit in the tab
   within the last `TYPED_ORIGIN_TTL_MS` (5 s) that is also still inside its
   `TYPED_ORIGIN_MAX_MS` (15 s) deadline.
5. **No allowance covers the commit** — the tab's `ns-allow-nav` window has
   expired, `onBeforeNavigate` did not record this move as started under an
   allowance (the same URL, or any URL the server redirected it to), no matching `ns-allow-target-nav` target allowance applies, and the
   navigation allowlist does not hold this pair of hosts in either direction. The
   journey's starting page counts as the source. "Proceed" on an undone move adds
   the pair, so a slow shop-to-payment hop and its return are interrupted once.
6. **A previous top-frame URL is known** — `lastUrlByTab` has a `prevUrl` for
   the tab. Without one there is no rollback destination, so nothing is queued
   (this covers a tab's first commit and state lost before the commit).
7. **Not a same-registrable-domain hop, nor one from a listed company's address to one of its main sites** — see the subsection below.
8. **Not inside the rollback-suppress window** — `ROLLBACK_SUPPRESS_MS` (6 s)
   after the previous rollback queued for that tab.

Delivery adds two more requirements: the isolated-world content script must be
running on the destination page (otherwise the entry stays queued in
`pendingRollbackByTab` and is retried on the next `onUpdated` / `ns-ready`), and
`defaultMode` must not be `off`.

An allowed click gives the tab 5 s, and 1.5 s in Strict (owner decision 2026-12-23), so
slow sites are not interrupted. A page that moves the tab within those 5 s is not undone.
A click Heedline holds or blocks ends the time an earlier click gave. "Proceed" and the return
after an undo still give 1.5 s.

One click pays for one move. When a click opens a tab, the old tab's allowance ends, so a page
cannot open what the person wanted and send the old tab to an ad. The worker compares the time of
the click with the time the tab opened, because the two reports arrive in either order. A site that
honestly sends the old tab to another company is undone once; "Proceed" is remembered.
A top-page form sent within 5 s of the new tab is judged the same way, after it commits. A tab the
person opens with a middle click leaves an earlier click's allowance alone. The
click times live in memory only, so a worker restart between click and move forgets them.

The accurate summary is therefore: **a top-frame script redirect is rolled back
after it commits when it crosses to a different registrable domain, no allowance
covers it and none of the suppression windows above is open.** A redirect that
stays on the same registrable domain, or goes from any address of a listed company to one of
its main sites (`extension/src/shared/company_sites.ts`), is never rolled back. A move is judged
from the page its journey started on, not from the last stop on the way; only a listed
company site reached on the way may also move on within its own site.

The `@rollback` lane's gym Level 10 is the cross-site case: the user clicks, the
5 s click allowance expires, and at 6 s the page moves the tab from
`127.0.0.1` to `localhost` (or the reverse), which is rolled back.

##### The same-registrable-domain exclusion is deliberate

Condition 7 is `if (isSameSiteNavigation(prevUrl, details.url)) return;`. It also covers
moves to a listed main site of the same company (D-2026-12-23-B). The destination must be on
the list by exact address; the source may be any address at or under a listed one, also where a
stranger can publish, such as `outlook.live.com` or a router's name under `myfritz.net`. The
"same content in place" reasoning below does not hold for those: the move is trusted because the
person lands on the company's own site. A stranger's page can therefore send people there without
an undo, but not on to another company.
Concretely, on `example.com`:

```js
setTimeout(() => location.assign("https://example.com/phish"), 5000);
```

commits and is **not** rolled back: the destination shares `example.com`'s
registrable domain (eTLD+1, PSL-derived, so `a.example.com` -> `b.example.com`
counts as same-domain too).

Until 2026-12-22 such a hop was still rolled back within 10 s of a click or an
allowed navigation. That undid ordinary slow pages, such as a checkout that
answers two seconds after the button, and the reasoning below holds after a
click just as it does without one.

This is a deliberate false-positive trade, not an oversight. In-site script
navigation is what ordinary sites do constantly: SPA bootstraps, auth handoffs,
consent and paywall interstitials, `?redirect=` bounces. Rolling those back
would fight the user on legitimate pages, and it would buy little, because a
page that can run this script already controls that registrable domain and could
serve the same content in place instead of navigating. The security-relevant hop
is the **cross-site** one, where the user's origin, TLS identity, cookie jar,
password-manager match, and address bar all change. NavSentinel accepts the
same-site blind spot — which does include subdomain-to-subdomain movement within
one registrable domain — to keep the cross-site rollback usable enough to leave
enabled. A cross-origin child frame can also move the tab within the embedding
site after a click inside it. It does not control that site, so the argument
above does not cover it; this too is accepted, because the worker cannot tell
which frame started a move.

##### Several moves in a row

Moves a page makes within 10 s of each other (`MOVE_JOURNEY_MS`) are one journey,
judged from the page the person was on before the first (`moveStartByTab`). While every
move so far stayed with that site or company, going on within the current site is left
alone too: `bbc.com` to `bbc.co.uk` to `news.bbc.co.uk`. The page before the first move
is also where a rollback returns, so an interstitial that sends the tab
straight on is not where they end up. A click, an allowed, typed or form
navigation, or Back/Forward starts afresh.

The opener's `Location` is a different object, reached through NavSentinel's own
`window.opener` accessor, so `patchOpenerLocation()` can and does proxy its
`href` setter, `assign`, and `replace` for DoubleClickjacking detection. That
proxy is observational; it does not block.

### ClickFix detector

`extension/src/content/clickfix_detector.ts` is a page-level scanner that correlates three independent signals to detect fake CAPTCHA / ClickFix attacks:

- clipboard write events (intercepted by `main_guard.ts`)
- overlay/modal presence (fixed/absolute element covering >= 25% viewport)
- CAPTCHA/instruction text patterns ("verify you are human", "press Win+R", etc.)

Detection triggers when at least 2 of 3 signals fire and the combined score reaches 25. A visible frame of a known CAPTCHA provider (reCAPTCHA, hCaptcha, Turnstile, Arkose Labs) only turns off the "verify you are human" signal.

The text read is the overlay's first 2,000 characters and the page's first 5,000. When a command-like copy happens on a longer page without an overlay, up to 1,000,000 characters are searched for fake-verification and Run-box wording, and a match counts only if those words are drawn inside the window. So filler does not hide the instructions, and the same words elsewhere on a long page stay quiet (#1234). Open and closed web components are read; frames are not.

### Credential guard

`extension/src/content/credential_guard.ts` listens for:

- `submit` on forms containing a password field
- `paste` into password inputs

It computes risk through `extension/src/shared/domain.ts` and uses `extension/src/content/credential_modal.ts` to block-and-prompt risky submits.

## Main/isolated bridge

The bridge opens in three steps:

1. the isolated world's `document_start` loader listens once for `ns-main-port` on `window`
2. the page guard, one synchronous `document_start` script that runs next, creates a `MessageChannel` and dispatches `ns-main-port` with one port. The event is delivered and finished before any page script exists
3. `capture_isolated.ts` loads and sends `ns-bridge-open` with a random per-document session over that port. The guard answers `ns-bridge-ready` and sends what it had queued

Until step 3 the guard holds popups and queues its messages. It keeps the first session for the life of the document.

The implemented constraints are:

- messages must carry the NavSentinel source marker
- messages must match the current protocol version
- messages must match the current per-document session nonce
- only a narrow allowlist of bridge message types is accepted
- the guard has no window listener for a port, so a page cannot offer one, replace one or replay a session (#186)
- the build fails unless the manifest lists the isolated loader before the page guard
- a document without a guard is reported as unguarded; the isolated world never looks for a port in the page

The session is never visible to the page. The bridge rests on two browser
properties: Chrome runs `document_start` scripts before page script, and the
guard uses natives captured at that moment. A frame that is still loading has
no extension script yet, so a page can take unguarded functions from it.
Recovery after an extension reload (#175) is an unlisted-beta gate, and a fresh
external review of the exact package is a separate public-launch gate. Do not
describe the bridge as unspoofable.

## JavaScript behavior instrumentation (beta capability, off)

`capabilities.jsBehaviorInstrumentation` in `config/release-profiles.json` is
`false` in every committed profile, including the release-eligible
`interaction-only` default. The build aliases `@navsentinel/js-behavior-monitor`
to `extension/src/content/js_behavior_monitor.disabled.ts`, a no-op, so
`window.fetch`, `XMLHttpRequest.prototype.open`/`.send`, `navigator.sendBeacon`
and the `HTMLInputElement.prototype.value` getter are never wrapped — they are
not wrapped and left inert. `npm run check:release-profile` fails the build if a
capability-off artifact still links the instrumentation.

Core navigation, credential and DoubleClickjacking protection are unaffected:
they live in `main_guard.ts` and `capture_isolated.ts` and do not route through
this capability. The isolated-world signal handlers and the
`nrs_js_behavior_suspicious` scoring factor remain in place but receive no
signals.

The capability is a build-time decision, not a stored setting: the options page
shows a read-only status row and offers no control, and stored settings cannot
turn it on (`mergeNavSettings` rebuilds nav settings from known fields only).
Turning it on requires representative-site compatibility and runtime-overhead
evidence that does not exist yet (roadmap RI-07 / EV-04).

## Domain reputation (bloom filter)

`extension/src/shared/reputation.ts` implements a build-time bloom mechanism
without runtime network calls. The release-eligible `interaction-only` profile
aliases runtime use to an inert adapter and omits `reputation_data.bin` from the
manifest and artifact. The explicit `research-reputation` profile aliases the
same seam to the enabled adapter and bundles the 52-byte reserved-domain test
fixture; its build receipt is non-release and packaging rejects it.

Key characteristics:
- MurmurHash3-based bloom filter with double hashing
- Binary format: 16-byte header (magic, version, k, m) + bit array
- Builder target false positive rate: < 0.01% (not validated on a real feed)
- Historical data-asset budget: < 150KB (incompatible with the claimed 100K
  cardinality and current aggregate package cap)
- Lookup time: < 1ms

The build script (`scripts/build-bloom-filter.mjs`) can fetch feeds and compile
the filter. A deterministic test filter can be built with
`scripts/build-test-bloom-filter.mjs`. Before real reputation ships, the project
must decide feed licensing/provenance, update cadence, cardinality, FP target,
safe sentinel checks, and a separate immutable-data/package budget.

Only the research profile loads the bundled asset via `chrome.runtime.getURL`
and can add `nrs_known_bad_domain` (+50) to the Navigation Risk Score. Default
build verification proves the asset, manifest entry, and compiled loader string
are absent. Research builds are for local unpacked experiments, not user
protection or store claims.

## DoubleClickjacking detection

Detection of the DoubleClickjacking attack pattern (January 2025) is layered across three runtime surfaces:

- `main_guard.ts`: intercepts `window.opener.location` writes via a Proxy; tracks `window.open` timestamps and double-click timing
- `capture_isolated.ts`: correlates bridge messages (`ns-dblclick-window-open`, `ns-dblclick-opener-nav`, `ns-dblclick-second-click`) and service worker notifications to set a `doubleClickHijackActive` flag
- `sw.ts`: tracks child tab creation and closure timing; notifies the opener tab's content script when a child that wrote `opener.location` closes within 5 seconds

The `nrs_double_click_hijack` factor (+40) alone reaches the prompt threshold. Combined with cross-site (+20) or new-tab (+20) it reaches the block threshold. Signals expire after 5 seconds to avoid stale false positives.

## Shared state and storage

`extension/src/shared/storage.ts` is the local persistence backbone. It stores:

- suite settings under `sentinelsuite:settings_v1`
- trusted domains under `sentinelsuite:trusted_domains_v1`
- event log under `sentinelsuite:event_log_v1`
- prompt outcomes under `sentinelsuite:prompt_outcomes_v1`

Related modules also persist:

- navigation allowlist pairs (`allowlist.ts`)
- adaptive per-domain score adjustments (`adaptive_scoring.ts`, max 200)
- domain behavior profiles (`domain_profile.ts`, max 500)
- navigation-category counts and bounded recent bursts (`nav_anomaly.ts`)
- smart-default cooldown domain pairs (`smart_defaults.ts`, max 200 / 24h)

It also provides:

- legacy NavSentinel settings migration
- trusted-domain normalization to registrable domains
- import/export helpers
- bounded event-log behavior based on `logLimit`

`exportAll()` includes settings, allowlist, trusted domains, event log, prompt
outcomes, and adaptive scores. It does not include domain/category profiles,
smart-default cooldowns, or session state. The Options → Analytics **Clear
behavioural data** control resets the event log, prompt outcomes, adaptive
scores, domain profiles, navigation-category counts, and smart-default
cooldowns in one service-worker-owned pass. Session state is separate (#176).

`extension/src/shared/allowlist.ts` manages the per-site navigation allowlist, including legacy key migration and normalization.

### Event-log page attribution (#539)

Each event keeps `site` as the hostname of the frame or page that emitted it,
so diagnostics retain their source. The service worker may additionally persist
the optional `pageSite` association, derived only from the browser-provided
`sender.tab.url` for an HTTP(S) tab. It stores the normalized hostname only —
never the URL path, query, or fragment — and ignores caller-supplied page
associations. The popup prefers `pageSite` when matching an event to the active
top-level page and falls back to `site` for legacy entries. This is a
top-level-page association, not per-navigation identity; that larger redesign
remains with #215.

## Popup and options page

### Popup

`extension/src/popup/popup.ts` is the fast per-tab control surface:

- shows in the header whether protection is on, partly on, off, not running on this
  page, or unknown (`protection_state.ts`: the stored modes plus a query the page's
  content-script loader answers)
- shows the reasons behind the current page's risk in plain words
- shows the current registrable domain
- shows whether that domain is trusted
- allows trusting or untrusting the current domain
- switches nav mode and credential mode
- shows recent event entries

### Options page

`extension/src/options/options.ts` is the durable operator surface:

- saves nav mode and debug overlay state
- saves credential thresholds and similarity settings
- inspects and clears the navigation allowlist
- manages trusted domains
- refreshes, clears, exports, and imports event-log state

## Service worker responsibilities

`extension/src/sw/sw.ts` owns short-lived browser state that cannot safely live in a page:

- tab-scoped allow TTLs
- gesture TTLs
- one-shot target allowances
- rollback suppression windows
- pending rollback and forward-offer state
- DoubleClickjacking child-window tracking
- OAuth flow state per tab
- redirect chain correlation with a latest-hop expiry and explicit user-navigation boundaries

All 15 ephemeral Maps/Sets are backed by `chrome.storage.session` via a write-through cache (`extension/src/shared/session_state.ts`). In-memory Maps are the primary sync read path; every write is mirrored to session storage (fire-and-forget). On SW restart, `hydrate()` restores state from session storage before the first event is processed (handlers gate on a hydrate-ready promise). Session storage is cleared when the browser closes.

**Consent gate (#455).** The source manifest lists the page scripts so the bundler can build them; `scripts/page-scripts.mjs` then moves that list out of the built manifest into `page-scripts.json`. `sw/consent_gate.ts` compares the stored answer (`shared/consent.ts`) with the browser on every worker start and every change:

- yes: page scripts may use `storage.local`, and the three scripts are registered with `chrome.scripting` for this and later sessions. File names carry a hash, so an update replaces the old registrations.
- no answer, or no: the scripts are unregistered, per-tab state is cleared, the badge shows "!", and after half a second `storage.local` is closed to page scripts. That half second lets open pages hear the change and switch their guards off.

Every browser-event listener is wrapped by the gate: events wait for the first read of the answer, then run in order or are dropped. Messages from Heedline's own pages always pass.

It listens to `chrome.webNavigation` events to decide when a committed navigation should be treated as legitimate, rolled back, or offered back to the user.

Redirect-chain state is pruned when it is read as well as when a new hop arrives.
Typed, bookmark, address-bar, Back, and Forward commits clear the prior journey;
a redirect qualifier on that boundary starts a fresh chain rather than extending
or discarding the old one. Content-side scoring honors the worker's absolute
latest-hop expiry and drops its cached answer on a BFCache `pageshow` restore.

### PushState guard

`extension/src/content/pushstate_guard.ts` receives `ns-pushstate-suspicious` bridge messages from `main_guard.ts` when the page uses `history.pushState` or `history.replaceState` to inject domain-like paths after a user gesture. Exposes `isPushStateAbuseActive()` (10s TTL) for NRS integration.

### Smart defaults

`extension/src/shared/smart_defaults.ts` analyzes prompt telemetry to detect repeated "Allow once" decisions for the same domain pair. After 3 consecutive allows, suggests adding the pair to the permanent allowlist. Manages 24h cooldowns for dismissed suggestions.

## Data flow examples

### Suspicious popup or `_blank` navigation

1. `capture_isolated.ts` captures the click context and computes CDS.
2. For a suspicious isolated HTTP(S) `_blank` anchor with no overlay-cleanup
   recovery action, it prevents navigation, retains the exact destination only
   in a bounded document-local slot, and asks the worker to create a 30-second
   `blank-target-blocked` decision. Interceptions carrying the existing
   security-relevant Undo action remain on the legacy prompt in this slice.
3. The worker derives tab/window/frame/document/source/top context from trusted
   browser state. Session persistence contains URL hashes, display origins,
   timestamps, and opaque capabilities — never raw paths, queries, or fragments.
4. The page toast is warning/Dismiss-only. The extension popup lists the
   URL-free origin pair and one broker-authorized **Proceed once** action.
5. Popup consumption burns the worker token before an exact
   tab/frame/document delivery. The content client requires the current visible
   source document, clears its raw-URL slot before attempting one direct open,
   and rejects replay, expiry, navigation, malformed messages, or failed opens.
6. MAIN action-ID, rollback/forward, Always-allow, trust, resume,
   and security-relevant Undo paths are outside this first vertical and retain
   their existing behavior pending later RI-01 slices.

### Risky credential submit

1. `credential_guard.ts` intercepts the form submit before it completes. Its module loads a moment after the page
   starts, so its `document_start` loader holds a password form sent before then and sends it again once the module
   listens (`CREDENTIAL_SUBMIT_HOLD` in `scripts/content-loader-contract.mjs`). If the module cannot load, the form goes out.
   A form the page itself removes in that moment is not sent, nor one whose button is gone and named its own destination or method.
2. `domain.ts` computes score and reason codes.
3. `credential_modal.ts` displays a blocking modal with the page domain, destination domain, score, and reasons.
4. That prompt sits in the page, so it can only cancel or open Heedline's own window with **Review** (#601).
   `sw.ts` opens `src/review/review.html` with the tab and document id. The window connects a port to exactly that
   document, shows the same details, and only there can the user proceed once or trust a domain. `review_prompt.ts`
   accepts a port only from that page of Heedline. The window approves after 800 ms focused and in view, never while a
   Picture-in-Picture window of the tab is open. Closing it decides nothing; leaving the page or cancelling closes it.
   The two paste warnings (a password on an untrusted site, a stopped sign-in code) are notices with only **Review**
   and **Dismiss**. The same window trusts the site or allows the code once, for one minute. There, closing it refuses.
5. `storage.ts` records the event locally.

### Redirect rollback

1. `sw.ts` sees a redirect-like top-frame commit without a valid allowance.
2. It stores rollback metadata for that tab and suppresses repeated loops briefly.
3. `capture_isolated.ts` receives or polls the rollback state.
4. The tab is returned to the previous page when possible and the user gets a proceed option for the original destination. "Proceed" also adds the pair of hosts to the navigation allowlist, which Options shows and can clear.

## OAuth consent flow monitoring

`extension/src/content/oauth_monitor.ts` detects OAuth abuse by tracking consent flow lifecycle:

- Identifies OAuth redirect patterns (URLs containing `oauth`, `authorize`, `consent` with redirect parameters)
- Tracks the full flow: initial redirect → consent page → callback
- Flags unexpected post-consent redirects (`nrs_oauth_redirect_mismatch`, +30)
- Detects `window.opener` manipulation during active OAuth flows (`nrs_oauth_opener_manipulation`, +45)
- State tracked per tab in the service worker with 60s TTL and 50-entry cap

## Redirect chain correlation

`extension/src/shared/redirect_chain.ts` and `extension/src/sw/sw.ts` correlate multi-hop redirects that were previously invisible because each navigation was scored independently.

- Per-tab navigation chains tracked with timestamps in the service worker
- Navigations within 10 seconds correlated as a chain, capped at 10 hops
- Known redirector patterns (URL shorteners, ad networks) detected via `isKnownRedirector()`
- NRS factors: `nrs_redirect_chain_depth` (+5/hop over threshold 2, cap 25) and `nrs_redirect_via_known_redirector` (+15/hop, cap 30)
- In Smart mode these two, with or without a weak content policy, do not block a real click on
  an ordinary same-tab link of the main page (`extension/src/content/honest_link.ts`): they say
  how the person reached the page, not what the link does. The link must show text or a picture
  cover at most a tenth of the window and lie on top of nothing else, and the click must show no sign of deception. Any
  other warning factor brings the block back, and so does Strict. A click let through this way
  is left out of the site's repeat-offender record.

## DOM mutation monitoring

`extension/src/content/mutation_monitor.ts` detects post-load injection attacks via MutationObserver:

- Watches for new fixed-position elements covering >= 25% of viewport added after initial load
- When auto-dismiss is enabled, runs an independently bounded immediate cleanup
  lane inside the top document and ordinary child frames. It inspects at most 64
  mutation candidates per observer delivery plus eight foreground candidates
  per settle/scroll rescan, so the 50-entry security-alert cap cannot disable the
  opt-in action or make its layout work unbounded.
- The ordinary alert lane still debounces for 100 ms, caps at 50 records, and
  stops after five minutes. An active cleanup opt-in keeps observation alive for
  long-lived/lazy media pages; child observers release when cleanup or Navigation
  mode becomes inactive.
- The settled scan checks direct `<html>` children plus body/framework candidates,
  ordered from likely foreground nodes and capped at 128 candidates
- Detects form action attribute changes and password field injection
- Reasserts a page-overwritten suppression and groups replacement layers under
  one 128-entry page-local Undo ledger. Explicit Undo exempts those exact nodes
  from automatic rescan while later replacement nodes remain eligible; switching
  cleanup off restores and resets the current group.
- Excludes cookie consent banners, chat widgets, and elements with proper ARIA markup
- Excludes only isolated-world-owned NavSentinel UI nodes through WeakSet identity;
  page-created elements cannot gain an exemption by spoofing an extension-like ID
- Keeps the cleanup Undo card beside unrelated warnings. A synchronous
  document-start fence in the generated isolated-world capture loader consumes
  trusted pointer, mouse, touch, click, and keyboard input whose composed path
  includes the extension-owned toast host before page capture listeners can
  observe it, then hands a click or keyboard activation to `ui_toast` in the
  same isolated world. Activation is accepted only for the host this module
  created (identity, never id) and only for a control held in its WeakMap, so a
  page-forged host or attribute cannot activate a real control, and the user's
  own controls never depend on the MAIN-world bridge. The toast host also lives
  in the top layer (`popover=manual`) so a page layer inserted later at the
  same maximum z-index cannot paint above it and swallow clicks; the shadow root
  remains the fallback boundary in unit DOMs.
- Records bounded cleanup outcomes in the existing local event log for review;
  no new permission, endpoint, or remote telemetry path is introduced.
- Feeds mutation alert count into the debug overlay

## CSP analysis

`extension/src/content/csp_analyzer.ts` analyzes Content Security Policy meta tags as a risk modifier:

- Parses CSP directives from `<meta>` tags only (content scripts cannot access HTTP response headers)
- Scores weakness based on `unsafe-inline`, `unsafe-eval`, wildcard sources, missing directives
- CSP weakness applied as a modifier only when base NRS already exceeds 20 (attacker-controlled meta tags can't be trusted as a safety signal)
- NRS factor: `nrs_csp_weakness` (cap 10)

## Sub-resource integrity awareness

`extension/src/content/sri_checker.ts` flags credential pages that load external scripts without SRI hashes:

- Scans `<script>` and `<link>` tags for cross-origin resources
- Checks for `integrity` attribute presence
- Integrates with credential guard to elevate risk on pages with missing SRI
- Only active on pages containing password fields

## Per-domain behavioral profiling

`extension/src/shared/domain_profile.ts` tracks per-domain navigation patterns over time:

- Records visit count, total NRS, NRS history, and timestamps per domain
- Computes domain risk assessment via `isRepeatOffender` boolean flag
- Exponential decay: counters halved every 30 days, applied lazily on read
- Async mutex for serialization safety; LRU eviction at 500 domains
- NRS factor: `nrs_domain_repeat_offender` (+10) for domains with consistently high scores

## Adaptive scoring

`extension/src/shared/adaptive_scoring.ts` adjusts per-domain thresholds based on user feedback:

- Tracks allow/block decisions per domain via prompt telemetry
- After consistent "allow" patterns, raises effective block threshold (more permissive, bounded ±15)
- Per-domain adjustments stored in `chrome.storage.local`
- Exposed in debug overlay as `AdaptiveAdj`

## Visual risk indicators

`extension/src/sw/icon_manager.ts` color-codes the browser action badge based on page risk:

- Green: safe/trusted domain
- Yellow: elevated risk detected
- Red: navigation blocked
- Gray: extension disabled
- Badge text shows active block count
- Updates on navigation, trust changes, and mode changes via `ns-tab-risk-update` messages

## Plain-English explanations

`extension/src/shared/explanations.ts` maps technical reason codes to user-friendly messages:

- All toast and credential modal messages use plain English
- Debug overlay retains technical reason codes
- Concise messages (< 80 characters)
- Its keys are also the portable reason vocabulary of the `navsentinel-evidence`
  export (the Lab importer accepts exactly these). Stored codes that no toast
  shows (credential risk, pushState, overlay cleanup) get Protection Center text
  from `extension/src/evidence/evidence_reasons.ts`; they are displayed locally
  and not exported. `tests/evidence-reasons.test.ts` fails when a stored code
  has no readable text (#867).

## Test-facing hooks and observability

The extension exposes a small amount of deterministic test state used by the Playwright suite:

- DOM readiness markers for injected controllers
- shadow-root toast rendering
- Gym-backed local fixtures for repeatable attacker and legitimate flows

Those hooks are intentional and should stay stable unless the tests are updated in the same change.
