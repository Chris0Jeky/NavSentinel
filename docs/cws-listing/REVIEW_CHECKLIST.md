# Heedline — Chrome Web Store Review Preparation Checklist

## Pre-Submission Checklist

### Release Integrity
- [ ] AI-19 product-name search/domain/CWS/legal clearance recorded
- [ ] RI-01 injected UI is warn/cancel only; tab-bound extension-origin UI owns
  every proceed/allow/trust/resume action and resists redressing/tampering
- [x] RI-02 visual-sim viewport capture and placeholder assets removed (local
  source, artifact, package, and E2E proof; pre-merge Gate-3 remains)
- [ ] RI-07 beta capability profile proves fetch/XHR/beacon/password-value
  wrappers are off while core navigation protection remains active
- [ ] RI-08/#175/#186 authenticates and recovers the MAIN/isolated bridge;
  hostile page code cannot become or suppress the trusted peer
- [ ] PM-03/#455 keeps fresh installs passive until prominent disclosure and
  affirmative activation, with revocation/reset and no early data handling
  (built and tested 2026-12-22; listing text drafted, submission evidence remains)
- [x] AI-9 selected interaction-only; package, claims, privacy text, and profile receipt agree
- [x] MAIN-world compatibility repair #356 merged and issue #349 closed
- [ ] Decide whether to recreate or defer closed #273 from current `main`;
  require a new Gate-3 guide only if the browser-surface change is recreated
- [ ] Persistent data is fully inventoried; URLs are minimized by purpose;
  exact session URLs have tab binding/TTL/tests; one complete reset exists

### Manifest Compliance
- [x] manifest_version: 3
- [x] No `unsafe-eval` in CSP
- [x] No remote code loading
- [ ] All permissions are used and justified in the exact beta package
- [x] `host_permissions: <all_urls>` justified (content scripts for click monitoring)
- [x] Icons at 16, 32, 48, 128px exist
- [ ] Version number bumped for submission
- [x] GitHub private vulnerability reporting enabled; `SECURITY.md` links the
  verified private advisory route

### Content Scripts
- [x] `capture_isolated.ts` — ISOLATED world, all URLs (navigation monitoring)
- [x] `main_guard.ts` — MAIN world, all URLs (API patching for interception)
- [x] `credential_guard.ts` — ISOLATED world, all URLs (form submit monitoring)
- [x] No eval(), no dynamic script injection, no Function() constructor
- [ ] Verify all content script paths resolve in built extension

### Privacy Compliance
- [x] No data transmitted externally
- [x] No telemetry or analytics
- [x] No developer or third-party tracking/advertising
- [ ] Exact CWS categories/uses disclose local browsing activity, URL/domain and
  bounded page text/HTML, transient clipboard content, structural signals,
  interaction/decision history, credential/form context, settings/profiles,
  and ephemeral state
- [ ] Before installation, CWS listing/Privacy Practices prominently disclose
  every category/use; dated evidence confirms the actual CWS install flow
  obtains affirmative informed consent, or CWS support confirms the mapping
- [x] After installation, the extension remains passive until in-product
  disclosure and affirmative activation; revocation/reset and update migration
  are tested
- [x] Privacy policy and CWS disclosure contain the affirmative Chrome Web
  Store User Data Policy Limited Use declaration
- [x] OAuth callback `code`, `access_token`, and `id_token` values are redacted
  before storage and export while host/target binding still works (debug logging,
  off by default, still prints a page's addresses to that page's own console)
- [x] PRIVACY.md re-verified against the exact local release package after
  visual-sim excision
- [ ] Re-verify PRIVACY.md and the privacy disclosure against the final local
  release package after #528's fake-DNR removal
- [x] Single-purpose description prepared

### Store Listing
- [x] Short description drafted (under 132 chars)
- [ ] Put it in `description` in `extension/manifest.json`, which the store shows
- [ ] Detailed description re-verified after final name/release profile
- [x] Category selected: Privacy & Security
- [ ] 1-5 screenshots captured (see SCREENSHOTS.md)
- [ ] Promotional tile (440x280)
- [ ] Promotional marquee tile (1400x560)

### Functionality
- [ ] Extension loads without errors on fresh install
- [ ] Onboarding page displays on first install
- [ ] Before consent, document-start scripts remain passive and create no
  browsing/content/interaction history; after consent, protection activates
- [ ] Popup shows current site and controls
- [ ] Options page saves/loads settings
- [ ] Smart mode produces expected decisions on the declared core Gym scenarios
- [ ] Extension-origin proceed-once and persistent allow/trust flows work and
  stale/tab-switched pending actions fail closed
- [ ] Credential guard prompts on risky submits
- [ ] Representative normal-site journeys record no unexplained breakage or page
  errors and meet the declared startup/action latency and CPU budgets
- [ ] No console errors during normal browsing

### Manifest Pre-Submission
- [ ] Derive the oldest supported Chrome version from the exact APIs/features
  used, test that version, then set `minimum_chrome_version` in the manifest
- [x] Remove the test-only DNR ruleset, options toggle, and both DNR permissions
  from the beta (RI-05); redesign #242/#243 only when an exact bounded rule
  product exists

### Known Limitations to Document
- Oldest supported Chrome version remains unverified until the compatibility
  derivation/test above is complete
- Reputation coverage is absent from the release-eligible interaction-only profile
- Public Suffix List is build-time snapshot
- Some CSP-restricted pages may prevent main-world patches
- The extension is complementary to built-in browser protection and does not
  validate every OAuth flow, app identity, or permission scope

## Post-Submission
- [ ] Monitor review status; timing can range from days to weeks, especially for
  broad host permissions—see the [official review guidance](https://developer.chrome.com/docs/webstore/review-process)
- [ ] Respond to any reviewer questions about permissions
- [ ] Update PRIVACY.md if reviewer requests changes
