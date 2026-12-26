import { getAllowlist, isAllowlisted, onAllowlistChange, type Allowlist } from "../shared/allowlist";
import { getRegistrableDomain, normalizeHost } from "../shared/domain";
import { isSameCompany } from "../shared/company_sites";
import {
  getReputationStatus,
  loadReputationFilter,
} from "@navsentinel/reputation-runtime";
import {
  getNavSettings,
  appendEvent,
  handleEventLogAppendMessage,
  handleEventLogControlMessage,
  handleSuiteImportMessage,
  handleAllowlistMutationMessage,
  handleSuiteSettingsUpdateMessage,
  handlePromptOutcomeStorageMessage,
  isEventLogAppendMessage,
  isEventLogControlMessage,
  isEventLogMigrationMessage,
  isPromptOutcomeStorageMessage,
  isSuiteImportMessage,
  migrateStoredEventLogUrls,
  migrateStoredPromptOutcomes,
  normalizeStoredSuiteSettings,
  SUITE_SETTINGS_KEY,
} from "../shared/storage";
// RI-06 (#474): the clear-all lives in its own module so the domain-profile
// chunk boundary survives bundling. Static import — MV3 module workers cannot
// resolve a runtime `import()`.
import {
  handleBehaviouralResetMessage,
  isBehaviouralResetMessage,
  resumeInterruptedBehaviouralReset,
} from "../shared/behavioural_reset";
import { handleSmartDefaultCooldownMessage } from "../shared/smart_defaults";
import { CHAIN_STALE_MS, RedirectChainTracker } from "../shared/redirect_chain";
import type { PendingDecisionRuntimeMessage } from "../shared/pending_decision";
import { REVIEW_PAGE, REVIEW_PORT } from "../shared/review_protocol";
import {
  isOAuthUrl,
  extractRedirectUri,
  hasOAuthResponseParams,
  hasCorroboratedOAuthResponse,
  isUnexpectedCallback,
  type OAuthFlowState,
} from "../content/oauth_monitor";
import { swState, type TabnabPendingEntry } from "../shared/session_state";
import { updateTabIcon, updateTabIconWhen, clearTabIcon, setAllTabsGray } from "./icon_manager";
import { askOnInstall, onceConsented, startConsentGate, whenConsented, whenConsentedMessage } from "./consent_gate";
import {
  createDefaultPendingDecisionRuntimeBroker,
  type PendingDecisionRuntimeBroker,
} from "./pending_decision_handlers";

/** Cached defaultMode for synchronous access in navigation handlers. */
let cachedDefaultMode = "smart";
// Set once storage.onChanged delivers a mode, so the slower async startup read
// (loadCachedDefaultMode, especially after its retry) cannot resolve LATE and clobber a
// newer onChanged value with the stale value it read at startup. (#362)
let modeUpdatedByOnChanged = false;

// Before anything else: nothing below may read a page event without consent (#455).
startConsentGate();
void loadReputationFilter();
// RI-06: scrub legacy full/opaque event URLs in the same serialized service-
// worker write lane used by appends, so an installed user's on-disk corpus is
// minimized without racing a concurrent event.
onceConsented(() => {
  void migrateStoredEventLogUrls().catch((err) => {
    console.warn("[NavSentinel] event-log URL migration failed; will retry on worker restart:", err);
  });
  void migrateStoredPromptOutcomes().catch((err) => {
    console.warn("[NavSentinel] prompt-outcome migration failed; will retry on worker restart:", err);
  });
});
// RI-06 (#474): a clear-all behavioural reset records its remaining lanes in
// storage.local before the first destructive write, so a worker termination or
// browser restart mid-reset resumes here instead of leaving residue behind.
void resumeInterruptedBehaviouralReset().catch((err) => {
  console.warn("[NavSentinel] behavioural reset resume failed; will retry on worker restart:", err);
});
const NAV_ALLOW_TTL_MS = 1500;
const NAV_GESTURE_TTL_MS = 1500;
const NAV_TARGET_ALLOW_TTL_MS = 10000;
const MAX_TTL_MS = 30_000;
const MAX_GESTURE_TTL_MS = 3_000;

function clampTtl(raw: unknown, fallback: number, ceiling = MAX_TTL_MS): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(raw, ceiling);
}
const ROLLBACK_SUPPRESS_MS = 6000;
const ROLLBACK_RETURN_TTL_MS = 5000;
const TYPED_ORIGIN_TTL_MS = 5_000;
const TYPED_ORIGIN_MAX_MS = 15_000;
/** Script moves closer together than this are one journey, judged from where it began. */
const MOVE_JOURNEY_MS = 10_000;
// #898: a form inside a frame can take the whole tab after the page guard judged it.
// Which frame submitted last tells that apart from a page posting its own form, as
// sign-in and payment pages do. A frame's submit that the person made (Enter, an approved
// prompt, or a click in that frame) counts as the page's own. After Enter or an approval
// the frame's script may submit again for 5 s, as a page that fetches a token first does.
// After a click every submit is judged by the content script, so that one is recorded as
// 5 s old (`own` is then a number) and covers nothing after it.
const FRAME_SUBMIT_MS = 60_000;
const TOP_SUBMIT_MS = 5_000;
const lastSubmitByTab = swState.lastSubmitByTab;
const DBLCLICK_CHILD_MAX_AGE_MS = 5_000;
const DBLCLICK_CHILD_PRUNE_LIMIT = 50;
const TABNAB_MAX_AGE_MS = 30 * 60_000;
const TABNAB_PRUNE_LIMIT = 50;
const OAUTH_FLOW_MAX_AGE_MS = 60_000;
const OAUTH_FLOW_PRUNE_LIMIT = 50;

// --- Session-backed state (write-through cache) ---
// In-memory Maps are the primary read path (synchronous).
// Writes are mirrored to chrome.storage.session for SW restart resilience.
// On startup, hydrate() populates these from session storage.
const allowUntilByTab = swState.allowUntilByTab;
const gestureUntilByTab = swState.gestureUntilByTab;
const allowStartedByTab = swState.allowStartedByTab;
const allowTargetByTab = swState.allowTargetByTab;

// One click, one move: a click that opened a tab may not also send the old tab to an ad.
// Messages and browser events arrive in either order, so compare when things happened.
const clickAtByTab = new Map<number, number>();
const clickSpentAtByTab = new Map<number, number>();
/** The last middle click: the tab it opens is the person's own, not an earlier click's. */
const ownTabAtByTab = new Map<number, number>();
/** When Heedline last took this tab back, and to which site. */
const takenBackAtByTab = new Map<number, [at: number, site: string]>();
/** A page that moves the tab again this soon does so on every load: a second undo would go round in circles. */
const MOVES_AGAIN_MS = 1_500;
const moveBeganAtByTab = new Map<number, number>();
const SPENT_CLICK_MS = 5_000;
const OWN_TAB_MS = 1_000;
const CLOCK_SLACK_MS = 20;
/** True when this click already opened a tab; otherwise remembers it as the latest one. */
function isSpentClick(tabId: number, ts: unknown): boolean {
  if (typeof ts !== "number") return false;
  if (ts <= (clickSpentAtByTab.get(tabId) ?? 0)) return true;
  if (ts > (clickAtByTab.get(tabId) ?? 0)) clickAtByTab.set(tabId, ts);
  return false;
}
/** The move under way began under a click that had opened, or was about to open, a tab. */
function isSpentMove(tabId: number): boolean {
  const spentAt = clickSpentAtByTab.get(tabId) ?? 0;
  const clickAt = clickAtByTab.get(tabId) ?? 0;
  const beganAt = moveBeganAtByTab.get(tabId) ?? 0;
  return spentAt > 0 && clickAt <= spentAt && beganAt >= clickAt && beganAt - spentAt < SPENT_CLICK_MS;
}
function spendClick(tabId: number, openedAt: number): void {
  const clickAt = clickAtByTab.get(tabId) ?? 0;
  const ownTabAt = ownTabAtByTab.get(tabId) ?? 0;
  const isOwnTab = ownTabAt > clickAt && ownTabAt <= openedAt + CLOCK_SLACK_MS && openedAt - ownTabAt < OWN_TAB_MS;
  if (!isOwnTab) clickSpentAtByTab.set(tabId, openedAt);
  if (clickAt > openedAt) return;
  typedOriginByTab.delete(tabId);
  if (!isOwnTab) {
    allowUntilByTab.delete(tabId);
    gestureUntilByTab.delete(tabId);
    allowTargetByTab.delete(tabId);
    // The move may be reported before the tab. One that an earlier click began stays allowed.
    if ((moveBeganAtByTab.get(tabId) ?? 0) >= clickAt) allowStartedByTab.delete(tabId);
  }
  swState.persistAll();
}
const suppressUntilByTab = swState.suppressUntilByTab;
const typedOriginByTab = swState.typedOriginByTab;
const moveStartByTab = swState.moveStartByTab;
const readyTabs = swState.readyTabs;
const pendingRollbackByTab = swState.pendingRollbackByTab;
const pendingForwardByTab = swState.pendingForwardByTab;
const rollbackReturnByTab = swState.rollbackReturnByTab;
const lastUrlByTab = swState.lastUrlByTab;
const lastCommittedByTab = swState.lastCommittedByTab;
const trailByTab = swState.trailByTab;

// --- Redirect chain correlation ---
// Pass the session-backed Map so the tracker persists via swState.
const redirectChainTracker = new RedirectChainTracker(swState.redirectChainData);

// --- OAuth flow tracking per tab ---
const oauthFlowByTab = swState.oauthFlowByTab;

// --- Hydrate ephemeral state from session storage on SW startup ---
// Event listeners are registered synchronously (required by MV3), but handler
// bodies await this promise so the first event after a restart sees restored state.
// Read before the session state, so a handler that finds that state ready can also trust this
// list. If it cannot be read it stays empty, and moves are undone as if nothing was approved.
let allowlist: Allowlist | undefined;
onAllowlistChange((list) => { allowlist = list; });
const hydrateReady = getAllowlist()
  .then((list) => { allowlist ??= list; }, () => {})
  .then(() => swState.hydrate());

/** Whether the person approved moving between these two sites, in either direction. */
function isApprovedPair(from: string, to: string): boolean {
  if (!allowlist) return false;
  try {
    const a = new URL(from).hostname;
    const b = new URL(to).hostname;
    return isAllowlisted(allowlist, a, b) || isAllowlisted(allowlist, b, a);
  } catch {
    return false;
  }
}
let pendingDecisionRuntimePromise: Promise<PendingDecisionRuntimeBroker> | null = null;
const pendingDecisionLifecycleGenerationByTab = new Map<number, number>();

function getPendingDecisionLifecycleGeneration(tabId: number): number {
  return pendingDecisionLifecycleGenerationByTab.get(tabId) ?? 0;
}

function advancePendingDecisionLifecycleGeneration(tabId: number): void {
  const current = getPendingDecisionLifecycleGeneration(tabId);
  pendingDecisionLifecycleGenerationByTab.set(
    tabId,
    current === Number.MAX_SAFE_INTEGER ? 1 : current + 1,
  );
}

function loadPendingDecisionRuntime(): Promise<PendingDecisionRuntimeBroker> {
  if (!pendingDecisionRuntimePromise) {
    const attempt = Promise.resolve().then(() =>
      createDefaultPendingDecisionRuntimeBroker({
        getLifecycleGeneration: getPendingDecisionLifecycleGeneration,
      }),
    );
    pendingDecisionRuntimePromise = attempt;
    void attempt.catch(() => {
      if (pendingDecisionRuntimePromise === attempt) pendingDecisionRuntimePromise = null;
    });
  }
  return pendingDecisionRuntimePromise;
}

function isPendingDecisionRuntimeMessage(
  value: unknown,
): value is PendingDecisionRuntimeMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "ns-pending-decision-create" ||
    type === "ns-pending-decision-list" ||
    type === "ns-pending-decision-consume"
  );
}

// Refresh the synchronously-read cachedDefaultMode on every worker start. MV3
// restarts the SW on any waking event (navigation/message), not just install or
// browser start, so onInstalled/onStartup do not fire on a mid-session restart.
// Without this, cachedDefaultMode would stay at the "smart" default until the
// next storage change and onCommittedHandler would paint the toolbar badge green
// even when the user's persisted mode is "off". Running it here subsumes the
// install/startup paths too (the listeners only fire if this module evaluated).
// (#303)
async function loadCachedDefaultMode(): Promise<void> {
  try {
    const mode = (await getNavSettings()).defaultMode;
    // Don't clobber a newer value an onChanged delivered while this read was in flight.
    if (!modeUpdatedByOnChanged) cachedDefaultMode = mode;
  } catch (err) {
    // Rare (storage quota / context invalidated mid-read). Retry once — a transient
    // failure usually succeeds immediately, which avoids a stale-"smart" green badge for
    // an "off" user. cachedDefaultMode is the BADGE-paint value only (not enforcement); on
    // a double failure it stays at its current value and self-heals on the next
    // storage.onChanged / worker restart, so we surface the failure rather than flip to a
    // different (also-possibly-wrong) mode. (#362)
    console.warn("[NavSentinel] cachedDefaultMode read failed, retrying:", err);
    try {
      const mode = (await getNavSettings()).defaultMode;
      if (!modeUpdatedByOnChanged) cachedDefaultMode = mode;
    } catch (retryErr) {
      console.warn(
        "[NavSentinel] cachedDefaultMode retry failed; keeping",
        cachedDefaultMode,
        retryErr,
      );
    }
  }
}
const cachedModeReady = loadCachedDefaultMode();

// onCommittedHandler paints the toolbar badge from the synchronously-read
// cachedDefaultMode. That read (cachedModeReady, local storage) is a separate concern
// from session hydration, so ONLY the icon paint inside onCommittedHandler awaits
// cachedModeReady; the handler itself gates on swState.hydrated like every other nav
// handler (#327). A later storage.onChanged can still briefly race the startup read (its
// read may resolve after the change and write back the pre-change value), exactly as the
// historical onStartup refresh could; that window is transient and self-heals on the next
// change. (#303)

// Prune stale / over-cap OAuth flows. `activeTabId`, when given, is NEVER pruned:
// the flow currently being created or updated must survive even if it is itself
// past max-age (the user lingered on a consent page) or the oldest under the size
// cap — pruning it would drop expectedCallbackDomain (#324), weakening
// redirect-mismatch detection. Does NOT persist; the caller owns the
// single persistMap so an authorize commit writes session storage once. (#366)
function pruneStaleOAuthFlows(activeTabId?: number): void {
  const now = Date.now();
  for (const [tabId, flow] of oauthFlowByTab) {
    if (tabId !== activeTabId && now - flow.startedAt > OAUTH_FLOW_MAX_AGE_MS) {
      oauthFlowByTab.delete(tabId);
    }
  }
  if (oauthFlowByTab.size > OAUTH_FLOW_PRUNE_LIMIT) {
    const sorted = [...oauthFlowByTab.entries()]
      .filter(([tabId]) => tabId !== activeTabId)
      .sort((a, b) => a[1].startedAt - b[1].startedAt);
    const excess = oauthFlowByTab.size - OAUTH_FLOW_PRUNE_LIMIT;
    for (let i = 0; i < excess && i < sorted.length; i++) {
      oauthFlowByTab.delete(sorted[i]![0]);
    }
  }
}

function processOAuthNavigation(
  tabId: number,
  url: string,
  isUserTyped: boolean,
): void {
  const existingFlow = oauthFlowByTab.get(tabId);

  // --- Callback detection (runs REGARDLESS of isOAuthUrl) ---
  // A commit that carries an OAuth RESPONSE (code/error in query, or access_token/
  // id_token in query or fragment) during an active flow IS the callback. This is
  // checked BEFORE the isOAuthUrl gate on purpose: an attacker callback can be
  // crafted to ALSO satisfy isOAuthUrl — an oauth-keyword path segment (e.g.
  // "/oauth/cb") plus an OAuth request param such as `scope` — and when the callback
  // logic lived inside the `!isOAuthUrl` branch, such a callback skipped mismatch
  // detection entirely and fell through to fresh-flow creation, so no +30
  // ns-oauth-redirect-mismatch fired. (#222)
  //
  // Gates that keep this from firing on legitimate traffic (preserved from #207):
  //   (a) Only an active flow in redirect/consent can have a callback.
  //   (b) Excludes user-typed/bookmarked navigations — a real callback arrives via a
  //       redirect, link click, or form submit — so a benign typed page carrying a
  //       generic ?code= (e.g. a coupon) does not trip.
  //   (c) Requires an OAuth RESPONSE payload (code/error/token), NOT merely `state`,
  //       so genuine intermediate provider authorization hops (e.g.
  //       login.live.com/oauth20_authorize.srf?...&state=...) are not mis-classified.
  //   (d) Only fires the +30 mismatch when the registrable domain differs from the
  //       redirect_uri host recorded at flow start (isUnexpectedCallback).
  //
  //   (e) Fires the mismatch ONLY when the response is CORROBORATED — a code/error
  //       co-occurs with a `state` echo in the same location, or an access_token/id_token
  //       is present at all (hasCorroboratedOAuthResponse). A benign cross-domain page
  //       carrying just a generic ?code=/?error= (a coupon/tracking code) has no `state`,
  //       so it no longer trips a false mismatch. A real callback — benign or malicious-
  //       to-an-unexpected-domain — echoes the `state` the request sent, because the
  //       relying party validates it. Residual FN: a code/error callback that omits
  //       `state` loses mismatch coverage (state is recommended-but-optional); this
  //       tradeoff is NOT quantified by measure:fp. Flow COMPLETION is unaffected — it
  //       still gates on hasOAuthResponseParams, so such a callback still ends the
  //       flow, it just does not score +30. (#223)
  //
  // An abandoned flow lingers in redirect/consent until the 60s age-prune rather than
  // being force-completed (bounded by OAUTH_FLOW_MAX_AGE_MS).
  if (
    existingFlow &&
    (existingFlow.phase === "redirect" || existingFlow.phase === "consent") &&
    !isUserTyped &&
    hasOAuthResponseParams(url)
  ) {
    existingFlow.phase = "callback";
    if (isUnexpectedCallback(existingFlow, url) && hasCorroboratedOAuthResponse(url)) {
      chrome.tabs.sendMessage(
        tabId,
        { type: "ns-oauth-redirect-mismatch", callbackUrl: url },
        () => { if (chrome.runtime.lastError) { /* tab may not be ready */ } },
      );
    }
    existingFlow.phase = "complete";
    // The flow is finished: drop it so completed (semantically-dead) entries don't
    // linger in the map and session storage until the tab closes or the age-pruner
    // happens to run on the next new flow. `existingFlow` is a local reference, so the
    // terminal update below still carries the 'complete' phase to the content script. (#366)
    oauthFlowByTab.delete(tabId);
    swState.persistMap(oauthFlowByTab, "oauthFlow");
    chrome.tabs.sendMessage(
      tabId,
      { type: "ns-oauth-flow-update", flow: existingFlow },
      () => { if (chrome.runtime.lastError) { /* ignore */ } },
    );
    return;
  }

  // Not a callback. A non-OAuth commit has nothing further to do here; an
  // authorization REQUEST (isOAuthUrl) continues to flow-creation below.
  if (!isOAuthUrl(url)) return;

  // Size/age-cap OTHER tabs' stale flows here — on an OAuth-authorize commit, not
  // on every navigation — so BOTH the in-place-update and new-flow paths below
  // benefit. A provider chaining multiple /authorize hops updates a flow in place
  // and would otherwise never trigger cleanup. `tabId` is passed so THIS tab's flow
  // is never pruned, even if it is itself past max-age (lingering consent) — so the
  // in-place update below keeps its expectedCallbackDomain. (#366)
  pruneStaleOAuthFlows(tabId);

  const redirectUri = extractRedirectUri(url);
  let expectedCallbackDomain = "";
  if (redirectUri) {
    try {
      expectedCallbackDomain = normalizeHost(new URL(redirectUri).hostname);
    } catch {
      // malformed redirect_uri
    }
  }

  if (existingFlow && (existingFlow.phase === "redirect" || existingFlow.phase === "consent")) {
    // A second authorization URL within an active (pre-callback) flow updates it
    // IN PLACE rather than overwriting it with a fresh flow. Critically, the
    // expectedCallbackDomain is only overwritten when the new URL actually carries
    // one (the `if` below), so a second /authorize WITHOUT a redirect_uri cannot
    // WIPE the domain the first URL established. Without this, an injected second
    // OAuth URL would reset expectedCallbackDomain to "" and isUnexpectedCallback
    // would then pass any callback unconditionally. (#324 / disc#4)
    existingFlow.phase = "consent";
    if (expectedCallbackDomain) {
      existingFlow.expectedCallbackDomain = expectedCallbackDomain;
    }
    // startedAt is intentionally kept from the original flow: a second
    // authorization URL is treated as a continuation of the same flow.
  } else {
    const flow: OAuthFlowState = {
      expectedCallbackDomain,
      startedAt: Date.now(),
      phase: "redirect",
    };
    oauthFlowByTab.set(tabId, flow);
  }
  swState.persistMap(oauthFlowByTab, "oauthFlow");

  const flow = oauthFlowByTab.get(tabId);
  if (flow) {
    chrome.tabs.sendMessage(
      tabId,
      { type: "ns-oauth-flow-update", flow },
      () => { if (chrome.runtime.lastError) { /* ignore */ } },
    );
  }
}

// --- DoubleClickjacking: track child windows opened by tabs ---
// Maps child tabId -> { openerTabId, createdAt, openerNavObserved }
// openerNavObserved is set when the child tab sends ns-dblclick-opener-nav,
// confirming it wrote to opener.location.
const childWindowByTab = swState.childWindowByTab;

function pruneStaleChildWindows(): void {
  const now = Date.now();
  // Always prune entries older than 2x the max age to prevent stale
  // correlations from tab ID reuse, regardless of map size.
  for (const [tabId, entry] of childWindowByTab) {
    if (now - entry.createdAt > DBLCLICK_CHILD_MAX_AGE_MS * 2) {
      childWindowByTab.delete(tabId);
    }
  }
  // Hard cap: if still over limit after age-based pruning, drop oldest entries.
  if (childWindowByTab.size > DBLCLICK_CHILD_PRUNE_LIMIT) {
    const sorted = [...childWindowByTab.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    const excess = childWindowByTab.size - DBLCLICK_CHILD_PRUNE_LIMIT;
    for (let i = 0; i < excess; i++) {
      childWindowByTab.delete(sorted[i]![0]);
    }
  }
  swState.persistMap(childWindowByTab, "childWindow");
}

// --- Reverse tabnabbing (#1172): warn when a child swapped a hidden opener tab ---
const tabnabPendingByTab = swState.tabnabPendingByTab;

function httpRegistrable(url: string | undefined): string {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "http:" || u.protocol === "https:" ? getRegistrableDomain(u.hostname) : "";
  } catch { return ""; }
}

/** Strangers get pages on other hosts of these: from google.com the way back is not sites.google.com. */
const SHARED_SITE = /^(?:google|canva|substack|tumblr|microsoft|cloud|office|live|sharepoint|yandex|yahoo|adobe|dropbox|zoho|zendesk|atlassian|force|wordpress|weebly|typeform|jotform|itch)\./;
/** The site a tab can go back to: the whole host where strangers have others. */
function trailSite(url: string | undefined): string {
  const site = httpRegistrable(url);
  return SHARED_SITE.test(site) ? new URL(url!).hostname : site;
}

/** Another window can move this tab at any time, so from now on a late way back proves nothing there. */
function distrustWayBack(tabId: number | undefined): void {
  if (tabId === undefined) return;
  trailByTab.set(tabId, [""]);
  swState.persistMap(trailByTab, "trail");
}

// Called when a known child wrote opener.location. Only an opener the user was not looking
// at is recorded: a background tab (returning fires onActivated), or a tab in another window
// than the child, e.g. under a popup window (returning fires windows.onFocusChanged, #1205).
function recordTabnab(openerTabId: number, origReg: string | undefined, writeUrl: unknown, childWindowId?: number): void {
  // A same-site write (e.g. /sso/start that later 302s to an IdP) is not a swap. An empty
  // or unparseable URL stays conservative and records.
  if (!origReg || httpRegistrable(String(writeUrl ?? "")) === origReg) return;
  chrome.tabs.get(openerTabId).then((tab) => {
    if (tab.active !== false && tab.windowId === childWindowId) return;
    addTabnabPending(openerTabId, tab.active ? { origReg, ts: Date.now(), w: 1 } : { origReg, ts: Date.now() });
  }).catch(() => {});
}

function addTabnabPending(tabId: number, entry: TabnabPendingEntry): void {
  for (const [id, e] of tabnabPendingByTab) {
    if (entry.ts - e.ts > TABNAB_MAX_AGE_MS) tabnabPendingByTab.delete(id);
  }
  // Keep the first record: a later child may have been opened after the swap. A tab swap
  // still replaces a device-code entry, which the swap's own commit would clear anyway, and
  // that one replaces "moved again", because it says more.
  const cur = tabnabPendingByTab.get(tabId);
  if (cur && !(cur.k! > (entry.k ?? 0))) return;
  // Entries are only inserted, never re-stamped, so Map order is age order: drop the oldest.
  if (tabnabPendingByTab.size >= TABNAB_PRUNE_LIMIT) {
    tabnabPendingByTab.delete(tabnabPendingByTab.keys().next().value!);
  }
  tabnabPendingByTab.set(tabId, entry);
  swState.persistMap(tabnabPendingByTab, "tabnabPending");
}

// --- Device-code phishing: a website sent the user to an OAuth device sign-in page ---
// Entering a code a lure site displayed signs the attacker in to the account (MFA satisfied).
// Each device page (matched on host+path+query of the committed URL, after server redirects)
// with the only sources that may send users there without a warning: that provider's own
// sign-in, account and docs pages. Its mail, documents, sites and any other provider warn.
const DEVICE_PAGES: ReadonlyArray<readonly [RegExp, RegExp]> = [
  // Gov and China clouds: microsoft.com/deviceloginus and /deviceloginchina redirect to
  // login.microsoftonline.us and login.partner.microsoftonline.cn (curl -IL, 2026-10-30).
  [/^(?:(?:www\.)?microsoft\.com\/devicelogin|login\.(?:microsoft(?:online)?\.(?:com|us)|partner\.microsoftonline\.cn|chinacloudapi\.cn)\/[^/]+\/oauth2\/(?:v2\.0\/)?deviceauth|login\.live\.com\/oauth20_remoteconnect\.srf)(?:[/?#]|$)/i,
    /^(?:(?:www\.)?microsoft\.com|login\.(?:microsoft(?:online)?\.(?:com|us)|partner\.microsoftonline\.cn|chinacloudapi\.cn)|login\.live\.com|account\.live\.com|learn\.microsoft\.com|portal\.azure\.com)\//i],
  // google.com/device server-redirects to accounts.google.com/o/oauth2/device/usercode.
  [/^(?:accounts\.google\.com\/(?:o\/oauth2\/device\/usercode|device)|(?:www\.)?google\.com\/device)(?:[/?#]|$)/i,
    /^(?:accounts|myaccount)\.google\.com\//i],
  // Signed out, github.com/login/device redirects to /login?return_to=...%2Flogin%2Fdevice.
  [/^(?:www\.)?github\.com\/login(?:\/device(?:[/?#]|$)|\?\S*return_to=[^&]*%2Flogin%2Fdevice(?:%2F|%3F|%23|&|$))/i,
    /^(?:www\.)?github\.com\/(?:login|sessions?|settings)(?:[/?#]|$)/i],
];

// "host/path" of an http(s) page; a blob: page counts as the site that made it.
function pageKey(url: string | undefined): string {
  try {
    let u = new URL(url ?? "");
    if (u.protocol === "blob:") u = new URL(u.origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname + u.pathname : "";
  } catch { return ""; }
}

function noteDeviceCode(tabId: number, url: string, prevUrl: string | undefined, skip: boolean): void {
  let target: URL;
  try { target = new URL(url); } catch { return; }
  const page = skip ? undefined : DEVICE_PAGES.find(([re]) => re.test(target.hostname + target.pathname + target.search));
  // Such an entry belongs to the visit that made it: a later navigation must not inherit it,
  // but the provider's own sign-in step back to a device page keeps it.
  // A move on within the site it was sent to is the same visit for a page that moved the tab again.
  const kind = tabnabPendingByTab.get(tabId)?.k;
  if (!page && kind && !(kind > 1 && !skip && httpRegistrable(prevUrl) === httpRegistrable(url))) {
    tabnabPendingByTab.delete(tabId);
    swState.persistMap(tabnabPendingByTab, "tabnabPending");
  }
  if (!page) return;
  // The previous page, else the opener of a new tab; neither means typed, bookmarked or opened by an app.
  const key = pageKey(prevUrl);
  const opener = childWindowByTab.get(tabId)?.openerReg;
  const from = key ? getRegistrableDomain(key.slice(0, key.indexOf("/"))) : opener;
  if (!from || page[1].test(key || `${opener}/`)) return;
  addTabnabPending(tabId, { origReg: from, ts: Date.now(), k: 1 });
}

function clearPendingTabState(
  tabId: number,
  options: { preserveForwardOffer?: boolean } = {}
): void {
  readyTabs.delete(tabId);
  pendingRollbackByTab.delete(tabId);
  if (!options.preserveForwardOffer) {
    pendingForwardByTab.delete(tabId);
  }
  lastCommittedByTab.delete(tabId);
  // Persist is deferred to the caller's batch persist.
}

// Tab+URL keys (`tabId\nurl`) whose rollback/forward message send is currently in
// flight. onUpdated can fire twice (loading->complete, or url+status) before the async
// sendMessage callback resolves; without this guard the second fire re-reads the same
// pending entry and re-sends (double modal). Unlike a pre-delete, the pending entry
// stays in the (persisted) map until the callback resolves it, so a worker death
// mid-send cannot drop it. Cleared in the send callback. Module-level. (#323 / disc#3)
//
// Keyed on tabId+URL rather than the bare tabId (#360). The bare-tabId Set had a
// triple-send bug: when an older entry A was in flight and a newer commit overwrote the
// slot with B that also dispatched, A's callback delete(tabId) cleared the marker while
// B was still in flight, so a later onUpdated re-dispatched B a *third* time. A+B carry
// *different* URLs, so tab+URL keys scope each marker to its own destination — A's
// callback clears only A's key and never frees B. The composite key (vs a per-entry
// object reference) is deliberate so a same-URL replacement stays guarded while a send is in
// flight: an object-identity key would treat any freshly constructed same-URL entry as
// not-in-flight and fire a duplicate forward offer, whereas the tab+URL key still matches it.
// (ns-store-forward now enriches a same-URL offer in place, so that particular rewrite keeps
// its identity — but onCommitted can still install a genuinely new same-URL offer object after
// onBeforeNavigate clears the slot, and the composite key covers that too.)
const rollbackSendInFlight = new Set<string>();
const forwardSendInFlight = new Set<string>();

/** In-flight key for a tab's rollback/forward send. `\n` cannot occur in a URL, so it
 *  unambiguously separates the numeric tabId from the destination URL. (#360) */
function sendInFlightKey(tabId: number, url: string): string {
  return `${tabId}\n${url}`;
}

function trySendRollback(
  tabId: number,
  pending: { url: string; prevUrl?: string; qualifiers: string[] }
): void {
  const inFlightKey = sendInFlightKey(tabId, pending.url);
  rollbackSendInFlight.add(inFlightKey); // callers skip a re-send of this tab+URL while set (#323/disc#3, #360)
  chrome.tabs.sendMessage(
    tabId,
    {
      type: "ns-rollback",
      url: pending.url,
      ...(pending.prevUrl !== undefined ? { prevUrl: pending.prevUrl } : {}),
      qualifiers: pending.qualifiers
    },
    () => {
      rollbackSendInFlight.delete(inFlightKey);
      if (chrome.runtime.lastError) {
        // Send failed (tab busy / port gone). Leave pendingRollbackByTab exactly as it
        // is: every caller stores the entry in the map *before* dispatching (onCommitted
        // stores-then-sends; ns-ready/onUpdated send the map's own entry), so it is
        // already queued for the next onUpdated retry. We must NOT re-insert the captured
        // (stale closure) `pending`: if a newer navigation overwrote the entry, or
        // onBeforeNavigate / onRemoved cleared it during the async gap, that newer state
        // is authoritative — resurrecting our stale value would clobber a fresher rollback
        // or leave a zombie that fires a false rollback on the next page. (#323/disc#5/#7)
        readyTabs.delete(tabId);
      } else if (pendingRollbackByTab.get(tabId) === pending) {
        // Delivered. Remove ONLY the exact entry we sent (reference identity) — a newer
        // entry written during the async send gap must survive. (#323/disc#5)
        pendingRollbackByTab.delete(tabId);
      }
      swState.persistMap(pendingRollbackByTab, "pendingRollback");
      swState.persistReadyTabs();
    }
  );
}

function trySendForwardOffer(
  tabId: number,
  forward: { url: string; ts: number; returnUrl?: string }
): void {
  const inFlightKey = sendInFlightKey(tabId, forward.url);
  forwardSendInFlight.add(inFlightKey); // callers skip a re-send of this tab+URL while set (#323/disc#3, #360)
  // Carry returnUrl when known so the tab can drop offers it has moved on
  // from (staleness guard, #774). Additive and optional: entries created by
  // onCommitted without enrichment omit it, as before.
  chrome.tabs.sendMessage(tabId, {
    type: "ns-forward-offer",
    url: forward.url,
    ...(forward.returnUrl !== undefined ? { returnUrl: forward.returnUrl } : {}),
  }, () => {
    forwardSendInFlight.delete(inFlightKey);
    if (chrome.runtime.lastError) {
      // Same rule as trySendRollback: the entry is already in pendingForwardByTab (its
      // only caller sends the map's own entry), so leave it queued for retry and never
      // re-insert the stale closure value over a newer ns-store-forward write or a slot
      // that onBeforeNavigate / onRemoved cleared during the gap. (#323/disc#6/#7)
      readyTabs.delete(tabId);
    } else if (pendingForwardByTab.get(tabId) === forward) {
      // Delivered. Remove ONLY the exact offer object we sent — any newer offer written
      // during the async gap must survive, whether it is an ns-store-forward write for a
      // DIFFERENT url (#323/disc#6) or a genuinely new SAME-url offer that onCommitted
      // installed after onBeforeNavigate cleared the slot and its suppress window (#382
      // review). Those two cases are indistinguishable by url, and by `ts` too (both stamp
      // a fresh Date.now()), so a url-equality check here would delete the new offer and
      // lose the user's forward destination.
      //
      // Object identity is nevertheless enough to fix #382, because ns-store-forward now
      // ENRICHES a same-url offer in place (see its handler) instead of swapping in a fresh
      // object: the returnUrl enrichment of the offer we just delivered is still *this*
      // object, so it is cleared here and cannot be re-dispatched later as a duplicate
      // ns-forward-offer for a URL the user was already prompted about.
      pendingForwardByTab.delete(tabId);
    }
    swState.persistMap(pendingForwardByTab, "pendingForward");
    swState.persistReadyTabs();
  });
}

function getActiveRollbackReturn(tabId: number): { url: string; expiresAt: number } | null {
  const entry = rollbackReturnByTab.get(tabId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    rollbackReturnByTab.delete(tabId);
    swState.persistMap(rollbackReturnByTab, "rollbackReturn");
    return null;
  }
  return entry;
}

function pruneExpiredGesture(tabId: number, now: number): void {
  const gestureUntil = gestureUntilByTab.get(tabId);
  if (gestureUntil !== undefined && now > gestureUntil) {
    gestureUntilByTab.delete(tabId);
  }
}

/** Between a site's own pages, or (unless `ownOnly`) between the listed main sites of one company. */
function isSameSiteNavigation(prevUrl: string | undefined, nextUrl: string, ownOnly = false): boolean {
  if (!prevUrl) return false;
  try {
    const prevUrlObj = new URL(prevUrl);
    const curUrlObj = new URL(nextUrl);
    const isHttp = (p: string) => p === "http:" || p === "https:";
    if (!isHttp(prevUrlObj.protocol) || !isHttp(curUrlObj.protocol)) return false;
    const prevReg = getRegistrableDomain(prevUrlObj.hostname.toLowerCase());
    const curReg = getRegistrableDomain(curUrlObj.hostname.toLowerCase());
    return (!!prevReg && prevReg === curReg) || (!ownOnly && isSameCompany(prevUrlObj.hostname, curUrlObj.hostname));
  } catch (err) {
    console.warn("[NavSentinel] same-domain check failed", err);
    return false;
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  // cachedDefaultMode is refreshed by the worker-start cachedModeReady above,
  // which also runs on install/update, so no separate read is needed here. (#303)
  // The consent gate owns the global badge and the first-run page (#455).
  void askOnInstall(details.reason).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  // cachedDefaultMode is refreshed by the worker-start cachedModeReady above
  // (which runs on browser start too), so no separate read is needed here. (#303)
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (!changes[SUITE_SETTINGS_KEY]) return;

  // Derive the mode exactly as every settings reader does, so an unknown or
  // non-string stored mode caches the same "smart" that content scripts enforce
  // rather than a raw or stale value. (#866)
  const mode = normalizeStoredSuiteSettings(changes[SUITE_SETTINGS_KEY]!.newValue).nav.defaultMode;
  cachedDefaultMode = mode;
  // This is authoritative and fresher than the startup read; block a late startup
  // read from overwriting it with the value it captured before this change. (#362)
  modeUpdatedByOnChanged = true;
  // While paused the badge says so on every tab; an empty one would hide that (#455).
  if (mode === "off") whenConsented(() => { void setAllTabsGray(); })();
});

// Gate a session-backed message handler on hydration (#228.1). On a cold SW the
// runtime onMessage event can fire before _doHydrate's async storage.session.get
// resolves. A handler that mutates a session-backed map before that would have
// its persist dropped (persistMap is a pre-hydrate no-op) and then be clobbered
// when _restoreMap merges the stale stored value back; read handlers would see
// empty maps. Both cause false rollbacks/blocks on legitimate navigations. Defer
// the body until hydration (hydrateReady is already resolved by the time it runs)
// and return true so the message port stays open for any deferred sendResponse.
function runWhenHydrated(run: () => void, keepPortOpen = true): boolean {
  if (swState.hydrated) {
    run();
  } else {
    void hydrateReady.then(run).catch((err) => {
      // A deferred body that throws loses its (optional) sendResponse. The gated
      // read handlers (Map.get / getChainInfo) cannot throw on restored data, and
      // every content-side caller checks chrome.runtime.lastError and recovers, so
      // error-path response recovery is intentionally delegated to the caller
      // rather than emitting a per-handler neutral default here (R2 NIT).
      console.warn("[NavSentinel] deferred session-backed message handler failed:", err);
    });
  }
  // Returning true holds the message port open for a (possibly deferred)
  // sendResponse. Handlers that never respond pass keepPortOpen=false so they do
  // not leave a dangling port (R1 finding 3).
  return keepPortOpen;
}

/** Sends what a handler came to, or why it failed. */
function replyWith(work: Promise<unknown>, sendResponse?: (response?: unknown) => void): void {
  work.then((response) => sendResponse?.(response)).catch((err) => {
    sendResponse?.({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
}

chrome.runtime.onMessage.addListener(whenConsentedMessage((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return;

  // #1244: is a Picture-in-Picture window open in any frame of the sender's tab?
  // Each frame's loader answers from ground truth (UI_FOCUS_FENCE). A frame that
  // cannot answer (no content script, gone mid-query) counts as closed; one that
  // never answers holds the reply, and the asking gate stays refused. The reply is
  // null, not known, without a frame list or when any answer trails the asking
  // frame's by over 300 ms; a stalled worker or PC delays them all alike. The tab-wide
  // {any:true} broadcast also reaches frames the list omits; only one that sees PiP replies.
  if (message.type === "ns-pip") {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    const ask = (message: { type: string; any?: true }, options: chrome.tabs.MessageSendOptions = {}) =>
      chrome.tabs.sendMessage(tabId, message, options).then((open) => open === true, () => false);
    chrome.webNavigation.getAllFrames({ tabId })
      .then(async (frames) => {
        if (!frames?.length) return null;
        let own = performance.now();
        const answers = await Promise.all([ask({ type: "ns-pip", any: true }), ...[...new Set([...frames.map((frame) => frame.frameId), sender.frameId ?? 0])].map(async (frameId) => {
          const open = await ask({ type: "ns-pip" }, { frameId });
          if (frameId === (sender.frameId ?? 0)) own = performance.now();
          return open;
        })]);
        return answers.includes(true) || (performance.now() - own > 300 ? null : false);
      })
      .then(sendResponse, () => sendResponse(null));
    return true;
  }

  // #1221: a page cannot read a cross-site frame it shows full screen, so every frame of
  // the tab is asked. Only one that covers the screen with a scam answers.
  if (message.type === "ns-fullscreen") {
    chrome.tabs.sendMessage(sender.tab!.id!, message).then(sendResponse, () => sendResponse());
    return true;
  }

  // #601: the prompt in a page asks for Heedline's own window. The window talks to
  // that prompt itself, so nothing here can be lost when the worker stops.
  if (message.type === REVIEW_PORT) {
    chrome.windows.create({ url: `${REVIEW_PAGE}#${sender.tab!.id}/${sender.documentId}/${message.name}`, type: "popup", width: 520, height: 560 })
      .then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }

  if (isPendingDecisionRuntimeMessage(message)) {
    void loadPendingDecisionRuntime()
      .then((runtime) => runtime.handle(message, sender))
      .then((response) => {
        sendResponse?.(
          response ?? {
            ok: false,
            operation:
              message.type === "ns-pending-decision-create"
                ? "create"
                : message.type === "ns-pending-decision-list"
                  ? "list"
                  : "consume",
            status: "unavailable",
          },
        );
      })
      .catch(() => {
        sendResponse?.({
          ok: false,
          operation:
            message.type === "ns-pending-decision-create"
              ? "create"
              : message.type === "ns-pending-decision-list"
                ? "list"
                : "consume",
          status: "unavailable",
        });
      });
    return true;
  }

  if (isPromptOutcomeStorageMessage(message)) {
    replyWith(handlePromptOutcomeStorageMessage(message, sender), sendResponse);
    return true;
  }

  if (isSuiteImportMessage(message)) {
    replyWith(handleSuiteImportMessage(message, sender), sendResponse);
    return true;
  }

  if ((message as { type?: unknown }).type === "ns-smart-default-cooldown") {
    void handleSmartDefaultCooldownMessage(message, sender)
      .then((response) => sendResponse?.(response))
      .catch((error) => sendResponse?.({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }

  if ((message as { type?: unknown }).type === "ns-allowlist-mutate") {
    void handleAllowlistMutationMessage(message, sender)
      .then((response) => sendResponse?.(response))
      .catch((error) => sendResponse?.({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }

  if ((message as { type?: unknown }).type === "ns-suite-settings-update" && "patch" in message) {
    void handleSuiteSettingsUpdateMessage(message as import("../shared/storage").SuiteSettingsUpdateMessage, sender)
      .then(sendResponse)
      .catch((error) => sendResponse?.({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    return true;
  }

  if (isBehaviouralResetMessage(message)) {
    replyWith(handleBehaviouralResetMessage(sender), sendResponse);
    return true;
  }

  if (isEventLogAppendMessage(message)) {
    replyWith(handleEventLogAppendMessage(message, sender), sendResponse);
    return true;
  }

  if (isEventLogControlMessage(message)) {
    replyWith(handleEventLogControlMessage(message, sender), sendResponse);
    return true;
  }

  if (isEventLogMigrationMessage(message)) {
    replyWith(migrateStoredEventLogUrls().then(() => ({ ok: true })), sendResponse);
    return true;
  }

  if (message.type === "ns-reputation-check") {
    const domain = typeof message.domain === "string" ? message.domain : "";
    sendResponse?.(getReputationStatus(domain));
    return;
  }

  if (message.type === "ns-allow-nav") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number" && !isSpentClick(tabId, message.ts)) {
        const ttl = clampTtl(message.ttlMs, NAV_ALLOW_TTL_MS);
        allowUntilByTab.set(tabId, Date.now() + ttl);
        // Heedline held a click: that ends what an earlier one allowed.
        if (message.ttlMs === 0) {
          allowUntilByTab.delete(tabId);
          gestureUntilByTab.delete(tabId);
          swState.persistMap(gestureUntilByTab, "gestureUntil");
        }
        swState.persistMap(allowUntilByTab, "allowUntil");
      }
      sendResponse?.({ ok: true });
    });
  }

  if (message.type === "ns-own-tab") {
    if (sender.tab?.id !== undefined) ownTabAtByTab.set(sender.tab.id, message.ts);
    return;
  }

  if (message.type === "ns-submit") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId !== "number") return;
      const frame = sender.frameId ?? 0;
      const by = message.own ? -frame : frame;
      const last = lastSubmitByTab.get(tabId);
      const ts = Date.now() - (message.own | 0);
      // The page's own submit may still be waiting for its server when a frame submits too.
      // What the person did in one frame speaks for no other frame.
      if (frame && last && (!last.by || (by > 0 && last.by === -by)) &&
        ts - last.ts < TOP_SUBMIT_MS) return;
      lastSubmitByTab.set(tabId, { by, ts });
      swState.persistMap(lastSubmitByTab, "lastSubmit");
    }, false);
  }

  if (message.type === "ns-nav-gesture") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const ttl = clampTtl(message.ttlMs, NAV_GESTURE_TTL_MS, MAX_GESTURE_TTL_MS);
        const now = Date.now();
        if (!isSpentClick(tabId, message.ts)) gestureUntilByTab.set(tabId, now + ttl);
        const topUrl = typeof sender.tab?.url === "string" ? sender.tab.url : "";
        if (topUrl) {
          // A gesture may originate in a child frame. The rollback baseline is
          // always the top tab URL supplied by Chrome, never the frame-local URL
          // supplied in the message.
          lastUrlByTab.set(tabId, topUrl);
        }
        typedOriginByTab.delete(tabId);
        moveStartByTab.delete(tabId);
        swState.persistAll();
      }
      sendResponse?.({ ok: true });
    });
  }

  if (message.type === "ns-nav-context") {
    return runWhenHydrated(async () => {
      const tabId = sender.tab?.id;
      const senderUrl = typeof sender.tab?.url === "string" ? sender.tab.url : "";
      if (typeof tabId === "number" && senderUrl) {
        // This message restores only the source-page baseline when a cold worker
        // missed its initial commit. It deliberately creates no gesture, allow,
        // or target capability. A trusted pointerdown
        // in any frame may precede top navigation, so accept content-script
        // child frames but use only Chrome's top-tab URL, never page-supplied
        // data or a subframe URL. Re-read the live tab before applying a sender
        // snapshot that may have waited for hydration. If the baseline changed
        // while an API read was in flight, read once more: a newer top commit
        // must win, while a stable SPA URL may still refresh an older baseline.
        const existingBaseline = lastUrlByTab.get(tabId);
        if (existingBaseline === undefined) {
          // This is the cold/missed-commit repair. Seed synchronously before a
          // pointerdown page handler can top-navigate; an async tab read here
          // would let the destination replace the source before validation.
          lastUrlByTab.set(tabId, senderUrl);
          swState.persistMap(lastUrlByTab, "lastUrl");
          sendResponse?.({ ok: true });
          return;
        }
        if (swState.isRemembered(existingBaseline, senderUrl)) {
          // Restores what a restart dropped, before the page can move the tab.
          lastUrlByTab.set(tabId, senderUrl);
          sendResponse?.({ ok: true });
          return;
        }
        try {
          let baselineBeforeRead = existingBaseline;
          let liveUrl = (await chrome.tabs.get(tabId)).url ?? "";
          let baselineAfterRead = lastUrlByTab.get(tabId);
          if (baselineAfterRead !== undefined && baselineAfterRead !== senderUrl) {
            baselineBeforeRead = baselineAfterRead;
            liveUrl = (await chrome.tabs.get(tabId)).url ?? "";
            baselineAfterRead = lastUrlByTab.get(tabId);
            if (
              baselineAfterRead !== baselineBeforeRead &&
              baselineAfterRead !== senderUrl
            ) {
              sendResponse?.({ ok: true });
              return;
            }
          }
          if (liveUrl === senderUrl) {
            lastUrlByTab.set(tabId, senderUrl);
            swState.persistMap(lastUrlByTab, "lastUrl");
          }
        } catch {
          // The tab may close or navigate away between the trusted event and
          // this read. In that case do not persist a stale rollback baseline.
        }
      }
      sendResponse?.({ ok: true });
    });
  }

  if (message.type === "ns-allow-target-nav") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number" && typeof message.url === "string" && message.url) {
        const lower = message.url.toLowerCase();
        const isHttp = lower.startsWith("http:") || lower.startsWith("https:");
        const spentAt = message.byPage && clickSpentAtByTab.get(tabId);
        if (isHttp && !(spentAt && (clickAtByTab.get(tabId) ?? 0) <= spentAt)) {
          const ttl = clampTtl(message.ttlMs, NAV_TARGET_ALLOW_TTL_MS);
          allowTargetByTab.set(tabId, {
            url: message.url,
            expiresAt: Date.now() + ttl,
            ...(message.matchQueryPrefix === true ? { matchQueryPrefix: true } : {}),
            ...(isEventLogAppendMessage({ type: "ns-event-log-append", entry: message.silentEvent })
              ? { silentEvent: message.silentEvent }
              : {})
          });
          swState.persistMap(allowTargetByTab, "allowTarget");
        }
      }
      sendResponse?.({ ok: true });
    });
  }

  if (message.type === "ns-ready") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        readyTabs.add(tabId);
        swState.persistReadyTabs();
        // This tab and the one that opened it can move each other. That one may also have sent
        // this tab here, so it has no first page of its own.
        if (message.opener) {
          const child = childWindowByTab.get(tabId);
          distrustWayBack(tabId);
          distrustWayBack(child?.openerTabId ?? sender.tab!.openerTabId);
          if (child && typedOriginByTab.delete(tabId)) swState.persistMap(typedOriginByTab, "typedOrigin");
        }
        const pending = pendingRollbackByTab.get(tabId);
        // Skip if a send for this tab+URL is already in flight (e.g. an onUpdated-
        // triggered send, or a rapid duplicate ns-ready) so we don't double-send the
        // same rollback. A newer entry for a *different* URL is a different key and would
        // not be blocked here. (#323/disc#3, #360)
        if (pending && !rollbackSendInFlight.has(sendInFlightKey(tabId, pending.url))) {
          trySendRollback(tabId, pending);
        }
        // A tabnab or device-code warning whose load-complete send beat the content
        // script's listener: deliver now that it is listening (active tab only).
        if (tabnabPendingByTab.get(tabId) && !tabnabPendingByTab.get(tabId)!.w) {
          chrome.tabs.get(tabId).then((tab) => { if (tab.active) onActivatedHandler(tabId); }).catch(() => {});
        }
      }
    }, false);
  }

  if (message.type === "ns-check-rollback") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const entry = lastCommittedByTab.get(tabId);
        sendResponse?.({
          shouldRollback: !!entry && !entry.allowedAtCommit,
          entry,
          prevUrl: entry?.prevUrl
        });
      } else {
        sendResponse?.({ shouldRollback: false, entry: undefined, prevUrl: undefined });
      }
    });
  }

  if (message.type === "ns-store-forward") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number" && typeof message.url === "string") {
        const returnUrl =
          typeof message.returnUrl === "string" && message.returnUrl ? message.returnUrl : undefined;
        const existing = pendingForwardByTab.get(tabId);
        if (existing && swState.isRemembered(existing.url, message.url)) {
          // Same destination as the offer already in the slot (the normal case: handleRollback
          // sends this to attach a returnUrl to the offer onCommitted just stored). ENRICH THAT
          // ENTRY IN PLACE rather than replacing it with a fresh object.
          //
          // Preserving object identity is what lets trySendForwardOffer's success callback keep
          // an identity check (#382 review): an enrichment of an offer that is already in flight
          // stays the SAME offer and is therefore cleared on delivery (no duplicate prompt),
          // while a genuinely new same-url offer installed by onCommitted after onBeforeNavigate
          // cleared the slot is a DIFFERENT object and survives the stale callback. A url check
          // in that callback cannot separate the two.
          //
          // The resulting field values are exactly what the old replacement object carried — ts
          // is still refreshed, returnUrl still mirrors the message — so ns-check-forward's
          // returnUrl match and its `Date.now() - forward.ts > ROLLBACK_SUPPRESS_MS` expiry are
          // unchanged.
          existing.ts = Date.now();
          if (returnUrl !== undefined) {
            existing.returnUrl = returnUrl;
          } else {
            delete existing.returnUrl;
          }
        } else {
          pendingForwardByTab.set(tabId, {
            url: message.url,
            ts: Date.now(),
            ...(returnUrl !== undefined ? { returnUrl } : {})
          });
        }
        swState.persistMap(pendingForwardByTab, "pendingForward");
      }
    }, false);
  }

  if (message.type === "ns-begin-rollback") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number" && typeof message.returnUrl === "string" && message.returnUrl) {
        rollbackReturnByTab.set(tabId, {
          url: message.returnUrl,
          expiresAt: Date.now() + ROLLBACK_RETURN_TTL_MS
        });
        swState.persistMap(rollbackReturnByTab, "rollbackReturn");
      }
      sendResponse?.({ ok: true });
    });
  }

  if (message.type === "ns-check-forward") {
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const forward = pendingForwardByTab.get(tabId);
        const currentUrl = typeof message.currentUrl === "string" ? message.currentUrl : "";
        if (forward && currentUrl && swState.isRemembered(forward.url, currentUrl)) {
          sendResponse?.({ status: "already_on_forward", url: "" });
          return;
        }
        if (forward && currentUrl && swState.isRemembered(forward.returnUrl, currentUrl)) {
          pendingForwardByTab.delete(tabId);
          swState.persistMap(pendingForwardByTab, "pendingForward");
          sendResponse?.({ status: "offer", url: forward.url });
          return;
        }
        if (forward && !forward.returnUrl) {
          pendingForwardByTab.delete(tabId);
          swState.persistMap(pendingForwardByTab, "pendingForward");
          sendResponse?.({ status: "offer", url: forward.url });
          return;
        }
        if (forward && Date.now() - forward.ts > ROLLBACK_SUPPRESS_MS) {
          pendingForwardByTab.delete(tabId);
          swState.persistMap(pendingForwardByTab, "pendingForward");
        }
        sendResponse?.({ status: "none", url: "" });
      } else {
        sendResponse?.({ status: "none", url: "" });
      }
    });
  }

  if (message.type === "ns-get-chain-info") {
    // Session-backed: redirectChainTracker reads swState.redirectChainData, so on a
    // cold SW it must wait for hydration or it returns the empty depth:0 default
    // and weakens redirect-chain scoring during the post-recycle window (#228.1).
    return runWhenHydrated(() => {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const info = redirectChainTracker.getChainInfo(tabId, Date.now());
        sendResponse?.(info ?? {
          depth: 0,
          viaKnownRedirector: false,
          knownRedirectorHops: 0,
          expiresAt: Date.now() + CHAIN_STALE_MS,
        });
      } else {
        // No tab context (popup, devtools, etc.) -- return default to avoid
        // hanging the caller's message port.
        sendResponse?.({
          depth: 0,
          viaKnownRedirector: false,
          knownRedirectorHops: 0,
          expiresAt: Date.now() + CHAIN_STALE_MS,
        });
      }
    });
  }

  if (message.type === "ns-tab-risk-update") {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    const state = message.state;
    if (state !== "green" && state !== "yellow" && state !== "red" && state !== "gray") return;
    const blockCount = typeof message.blockCount === "number" &&
      Number.isFinite(message.blockCount) && message.blockCount >= 0
        ? Math.floor(message.blockCount)
        : 0;
    void updateTabIcon(tabId, state, blockCount);
  }

  // DoubleClickjacking: forward opener.location write from child to opener tab.
  // Only forward if the sender tab is a known child window to prevent
  // malicious pages from injecting false opener-nav signals.
  if (message.type === "ns-dblclick-opener-nav") {
    return runWhenHydrated(() => {
      const childTabId = sender.tab?.id;
      if (typeof childTabId !== "number") return;
      const childEntry = childWindowByTab.get(childTabId);
      if (!childEntry) return;
      distrustWayBack(childEntry.openerTabId);
      // Mark that this child performed an opener.location write so the
      // child-close signal is only sent for confirmed attack scenarios.
      childEntry.openerNavObserved = true;
      swState.persistMap(childWindowByTab, "childWindow");

      // --- OAuth: detect opener manipulation during an active OAuth flow ---
      // A completed flow is deleted from the map on completion (#366), so a LIVE
      // openerOAuthFlow is never 'complete'. The `!== "complete"` guard only matters for a
      // corrupt/tampered restored 'complete' entry, which OAUTH_PHASES still admits as
      // defence-in-depth (see session_state.ts) — treat that as a finished flow, not an
      // active manipulation target. Do not remove the guard without also tightening OAUTH_PHASES.
      const openerOAuthFlow = oauthFlowByTab.get(childEntry.openerTabId);
      if (openerOAuthFlow && openerOAuthFlow.phase !== "complete") {
        chrome.tabs.sendMessage(
          childEntry.openerTabId,
          { type: "ns-oauth-opener-manipulation", flow: openerOAuthFlow },
          () => { if (chrome.runtime.lastError) { /* ignore */ } },
        );
      }

      recordTabnab(childEntry.openerTabId, childEntry.openerReg, message.url, sender.tab?.windowId);

      chrome.tabs.sendMessage(
        childEntry.openerTabId,
        {
          type: "ns-dblclick-opener-nav-from-child",
          url: typeof message.url === "string" ? message.url : "",
          ts: typeof message.ts === "number" ? message.ts : Date.now(),
        },
        () => {
          if (chrome.runtime.lastError) { /* opener may have navigated away */ }
        }
      );
      sendResponse?.({ ok: true });
    });
  }
}));

chrome.webNavigation.onBeforeNavigate.addListener(whenConsented((details) => {
  if (details.frameId !== 0) return;
  advancePendingDecisionLifecycleGeneration(details.tabId);
  void loadPendingDecisionRuntime()
    .then((runtime) => runtime.removeForTabLifecycle(details.tabId))
    .catch(() => {
      console.warn("[NavSentinel] pending-decision navigation cleanup failed");
    });
  if (!swState.hydrated) { void hydrateReady.then(() => onBeforeNavigateHandler(details)); return; }
  onBeforeNavigateHandler(details);
}));
function onBeforeNavigateHandler(details: chrome.webNavigation.WebNavigationParentedCallbackDetails): void {
  const forward = pendingForwardByTab.get(details.tabId);
  const rollbackReturn = getActiveRollbackReturn(details.tabId);
  const preserveForwardOffer =
    !!forward && !!rollbackReturn && swState.isRemembered(rollbackReturn.url, details.url);
  clearPendingTabState(details.tabId, { preserveForwardOffer });
  // The page's own submit now waits for its server: no frame may take its place (#898).
  const submit = lastSubmitByTab.get(details.tabId);
  // What the person did in a frame is not held open like that: a click there gives 5 s.
  if (submit?.by === 0 && Date.now() - submit.ts < TOP_SUBMIT_MS) submit.ts = 9e15; // later than any clock
  if (!preserveForwardOffer) {
    rollbackReturnByTab.delete(details.tabId);
    // Clear any active rollback-suppress window on a genuine new navigation. The
    // suppress window exists ONLY to stop the rollback-return commit (the
    // preserveForwardOffer case) from re-triggering a rollback; if it survived a
    // forward navigation, a second suspicious URL committed within the 6s window
    // would be silently skipped by onCommittedHandler's suppress check. (disc#1)
    suppressUntilByTab.delete(details.tabId);
  }
  allowStartedByTab.delete(details.tabId);
  moveBeganAtByTab.set(details.tabId, details.timeStamp);
  const now = Date.now();
  const allowUntil = allowUntilByTab.get(details.tabId) ?? 0;
  const gestureUntil = gestureUntilByTab.get(details.tabId) ?? 0;
  if (now > allowUntil && now > gestureUntil) {
    swState.persistAll();
    return;
  }
  allowStartedByTab.set(details.tabId, details.url);
  if (now <= gestureUntil) {
    gestureUntilByTab.delete(details.tabId);
  }
  swState.persistAll();
}

chrome.webNavigation.onCommitted.addListener(whenConsented((details) => {
  if (details.frameId !== 0) return;
  // Gate on swState.hydrated, uniform with every other nav/lifecycle handler
  // (onBeforeNavigate / onErrorOccurred / onCreated / onRemoved / onUpdated). The nav
  // state machine needs only the session-backed maps; the cachedDefaultMode read is a
  // separate concern handled by gating ONLY the icon paint inside onCommittedHandler on
  // cachedModeReady. Gating the whole handler on startupSettled (hydration AND the mode
  // read) made onCommitted defer on a different signal than the hydration-only handlers,
  // so in the startup window the same tab's nav events could process out of order and
  // drop per-tab nav state -> a false rollback. (#327, was #303)
  if (!swState.hydrated) { void hydrateReady.then(() => onCommittedHandler(details)); return; }
  onCommittedHandler(details);
}));
function onCommittedHandler(details: chrome.webNavigation.WebNavigationTransitionCallbackDetails): void {
  const wasUndone = rollbackReturnByTab.delete(details.tabId);
  const now = Date.now();
  const targetAllowance = allowTargetByTab.get(details.tabId);
  const targetAllowed =
    !!targetAllowance &&
    now <= targetAllowance.expiresAt &&
    allowTargetMatchesCommit(targetAllowance, details.url);
  if (targetAllowance) {
    allowTargetByTab.delete(details.tabId);
  }
  if (targetAllowed && targetAllowance?.silentEvent) {
    void appendEvent(targetAllowance.silentEvent);
  }
  // Heedline can take the tab back only to a web page, not to Chrome's new tab page or a file.
  const last = lastUrlByTab.get(details.tabId);
  const prevUrl = /^(?:https?|blob):/i.test(last ?? "") ? last : undefined;
  // Passing through an empty page doesn't make a stranger's page the tab's first.
  if (details.url !== "about:blank" || !prevUrl) lastUrlByTab.set(details.tabId, details.url);

  // Reset tab icon for fresh top-frame navigation; the content script will escalate to
  // yellow/red as threats are detected. The green/gray color needs cachedDefaultMode (the
  // async local-storage read) so it is NOT painted synchronously — that would flash green
  // for an "off"-mode user on a mid-session restart (#303). But the reset must still be
  // ordered BEFORE the page's own escalation, or a slow mode read could land the green/gray
  // paint after a red/yellow threat badge and hide it. updateTabIconWhen reserves this tab's
  // icon-chain slot synchronously (so a later escalation is ordered after it) while
  // deferring only the color until cachedModeReady settles. (#327, was #303)
  void updateTabIconWhen(
    details.tabId,
    cachedModeReady,
    () => (cachedDefaultMode === "off" ? "gray" : "green")
  );

  const qualifiers = details.transitionQualifiers ?? [];
  const isRedirect =
    qualifiers.includes("client_redirect") || qualifiers.includes("server_redirect");
  const isHistoryTraversal = qualifiers.includes("forward_back");
  const isUserTyped =
    details.transitionType === "typed" ||
    details.transitionType === "auto_bookmark" ||
    qualifiers.includes("from_address_bar");
  const submit = lastSubmitByTab.get(details.tabId);
  lastSubmitByTab.delete(details.tabId);
  const isLinkish = details.transitionType === "link" ||
    (details.transitionType === "form_submit" && (isSpentMove(details.tabId) ||
      (submit && submit.by > 0 && now - submit.ts < FRAME_SUBMIT_MS)));
  noteDeviceCode(details.tabId, details.url, prevUrl, isUserTyped || isHistoryTraversal);

  // These are explicit user-navigation boundaries. Clear the previous chain
  // before any processing so a restored or unrelated redirect sequence cannot
  // add stale NRS points to a benign click. Do not clear in onBeforeNavigate:
  // that event also precedes genuine redirect commits, which must remain part
  // of the active chain.
  if (isHistoryTraversal || isUserTyped) {
    redirectChainTracker.deleteTab(details.tabId);
    takenBackAtByTab.delete(details.tabId);
  }

  // --- OAuth flow tracking ---
  // Pass whether this commit was user-initiated address entry (typed / bookmark /
  // address-bar). A real OAuth callback arrives via a redirect, a link click, or a
  // form submit — never a typed URL — so excluding ONLY the user-typed transitions
  // stops a benign typed/bookmarked ?code= page from tripping a false
  // redirect-mismatch, while still accepting link-click and gesture-driven JS
  // callbacks (which carry no redirect qualifier). (#207)
  processOAuthNavigation(details.tabId, details.url, isUserTyped);

  // Record a redirect commit after any explicit-boundary clear and before the
  // history-traversal early return. A forward_back redirect begins a fresh
  // chain; it must not inherit the previous journey or disappear entirely.
  if (isRedirect || redirectChainTracker.hasActiveChain(details.tabId, now)) {
    redirectChainTracker.recordHop(
      details.tabId,
      details.url,
      now
    );
  }

  // Back/Forward is explicit browser UI intent. The transitionType describes how the
  // history entry was originally created (often "link"), so evaluating it as a fresh
  // link can queue a rollback after Chrome has already moved the history index. The
  // resulting location.replace() consumes the entry the user asked for and makes the
  // next Back skip it. A redirect qualifier on this same commit is part of the
  // user-initiated history navigation; a later page-initiated redirect arrives as its
  // own commit and is still evaluated normally. Do not mint navigation allowance here.
  if (isHistoryTraversal) {
    allowStartedByTab.delete(details.tabId);
    typedOriginByTab.delete(details.tabId);
    moveStartByTab.delete(details.tabId);
    lastCommittedByTab.delete(details.tabId);
    swState.persistAll();
    return;
  }

  const { tabId } = details;
  // A bank or sign-in page can send the tab back long after the last click, for example once
  // the person approves on a phone. That is no more than Back, so it is never undone.
  if (isUserTyped) trailByTab.delete(tabId);
  const trail = trailByTab.get(tabId) ?? [];
  const site = trailSite(details.url);
  const goesBack = !!site && trail.includes(site);
  const wentOn = (): void => {
    const left = trailSite(prevUrl);
    // A page can't earn its place by bouncing the tab: going back drops what came after, and
    // a site whose own arrival is about to be undone never counts.
    const arrival = moveStartByTab.get(tabId);
    if (goesBack) trailByTab.set(tabId, trail.slice(0, trail.indexOf(site)));
    if (goesBack || !left || left === site || trail[0] === "" || wasUndone || isUserTyped || (arrival && !arrival.at)) return;
    trailByTab.set(tabId, [...trail.filter((s) => s !== left), left].slice(-5));
  };

  const typedOriginEntry = typedOriginByTab.get(tabId);

  // The first page of a tab is the person's own as much as a typed address is, also when its
  // server answers with a redirect. Company apps then send the tab on to their sign-in page.
  if (isUserTyped || !prevUrl) {
    typedOriginByTab.set(tabId, { ts: now, deadline: now + TYPED_ORIGIN_MAX_MS });
  } else if (!isRedirect) {
    typedOriginByTab.delete(tabId);
  }

  // A page can move the tab several times in a row. Judge each move from the page the
  // person was on before the first, and return them there. A reload stays in the journey.
  const started = moveStartByTab.get(tabId);
  const journey = started && now - started.ts <= MOVE_JOURNEY_MS ? started.url : undefined;
  const reloaded = details.transitionType === "reload" && journey !== undefined;

  if (isUserTyped || (!isRedirect && !isLinkish && !reloaded)) {
    wentOn();
    moveStartByTab.delete(tabId);
    swState.persistAll();
    return;
  }

  const inTypedOriginWindow = typedOriginEntry !== null && typedOriginEntry !== undefined
    && now - typedOriginEntry.ts < TYPED_ORIGIN_TTL_MS
    && now < typedOriginEntry.deadline;
  if (inTypedOriginWindow) {
    wentOn();
    if (isRedirect) {
      typedOriginByTab.set(tabId, { ts: now, deadline: typedOriginEntry.deadline });
    }
    swState.persistAll();
    return;
  }

  const allowUntil = allowUntilByTab.get(tabId) ?? 0;
  const startedUrl = allowStartedByTab.get(tabId);
  // A move that began in time may end elsewhere: a slow server can answer with a redirect.
  const startedAllowed = swState.isRemembered(startedUrl, details.url) ||
    (startedUrl !== undefined && qualifiers.includes("server_redirect"));
  const from = journey ?? prevUrl;
  const allowedAtCommit = now <= allowUntil || startedAllowed || targetAllowed || goesBack ||
    (from !== undefined && isApprovedPair(from, details.url));
  allowStartedByTab.delete(tabId);
  pruneExpiredGesture(tabId, now);

  const entry = {
    url: details.url,
    ...(from !== undefined ? { prevUrl: from } : {}),
    qualifiers,
    ts: now,
    allowedAtCommit
  };

  if (allowedAtCommit) {
    takenBackAtByTab.delete(tabId);
    // The return is over: what let it through must not let the page move again.
    if (wasUndone) {
      allowUntilByTab.delete(tabId);
      takenBackAtByTab.set(tabId, [now, site]);
    }
    wentOn();
    moveStartByTab.delete(tabId);
    lastCommittedByTab.set(tabId, entry);
    swState.persistAll();
    return;
  }

  if (!from) {
    lastCommittedByTab.delete(tabId);
    swState.persistAll();
    return;
  }
  // A site moving between its own pages is never undone, however late it moves after a
  // click: it could show the same content in place. Nor is a move to a listed site of the
  // same company, or on from there within that site. The hop off the site still is.
  const own = isSameSiteNavigation(from, details.url) ||
    (journey !== undefined && isSameSiteNavigation(started?.at, details.url, true));
  // Only a web page can be returned to, so only a web page starts a journey.
  if (/^https?:/i.test(from)) {
    moveStartByTab.set(tabId, { url: from, ts: now, ...(own ? { at: details.url } : {}) });
  }

  if (own) {
    lastCommittedByTab.delete(tabId);
    swState.persistAll();
    return;
  }

  // The page insists: leave the tab where it is, and say so. What counts is when the move began,
  // because the site it goes to may take seconds to answer, every time.
  const [takenBackAt, insists] = takenBackAtByTab.get(tabId) ?? [0, ""];
  if ((moveBeganAtByTab.get(tabId) ?? now) - takenBackAt < MOVES_AGAIN_MS) {
    lastCommittedByTab.delete(tabId);
    // From here the tab is on that page like on any other.
    moveStartByTab.delete(tabId);
    wentOn();
    // Where another window can move the tab, it may be that one.
    addTabnabPending(tabId, { origReg: trail[0] === "" ? "" : insists, ts: now, k: 2 });
    swState.persistAll();
    return;
  }

  lastCommittedByTab.set(tabId, entry);

  const suppressUntil = suppressUntilByTab.get(tabId) ?? 0;
  if (now <= suppressUntil) { swState.persistAll(); return; }

  pendingForwardByTab.set(tabId, { url: details.url, ts: now });
  suppressUntilByTab.set(tabId, now + ROLLBACK_SUPPRESS_MS);

  // Always queue the rollback so the map is the single source of truth: it then survives a
  // worker restart and a failed/raced send, and trySendRollback removes this exact entry
  // only on delivery (identity match) and leaves it for the next onUpdated retry on failure.
  // persistAll() runs BEFORE the dispatch so the queued entry is written ahead of the send
  // that may clear it — the success callback's later persistMap is then unambiguously the
  // last write, with no persist-ordering race. A worker death between here and that callback
  // re-attempts delivery on restart rather than dropping the rollback: a deliberate
  // durability win over the old direct-send, whose only cost is a rare possible redelivery
  // (never a missed rollback). Send now if the tab is already ready. (#323)
  const rollbackEntry = {
    url: details.url,
    prevUrl: from,
    qualifiers
  };
  pendingRollbackByTab.set(tabId, rollbackEntry);
  swState.persistAll();
  // Mirror the ns-ready / onUpdated in-flight guard so this site cannot double-send the
  // same tab+URL. Because the key is tab+URL (not the bare tabId), guarding here never
  // strands a NEW destination while an OLDER one is in flight — the worry that blocked a
  // naive per-tabId guard: a fresh commit to a different URL has a different key. (#360)
  if (
    readyTabs.has(tabId) &&
    !rollbackSendInFlight.has(sendInFlightKey(tabId, rollbackEntry.url))
  ) {
    trySendRollback(tabId, rollbackEntry);
  }
}

function allowTargetMatchesCommit(
  targetAllowance: { url: string; matchQueryPrefix?: boolean },
  committedUrl: string
): boolean {
  if (swState.isRemembered(targetAllowance.url, committedUrl)) return true;
  if (!targetAllowance.matchQueryPrefix) return false;
  try {
    const allowed = new URL(targetAllowance.url);
    const committed = new URL(committedUrl);
    if (allowed.protocol !== committed.protocol || allowed.host !== committed.host) return false;
    if (allowed.pathname !== committed.pathname) return false;
    if (allowed.hash && allowed.hash !== committed.hash) return false;
    if (!allowed.search) return true;
    return committed.search === allowed.search || committed.search.startsWith(`${allowed.search}&`);
  } catch {
    return false;
  }
}

chrome.webNavigation.onErrorOccurred?.addListener(whenConsented((details) => {
  if (details.frameId !== 0) return;
  if (!swState.hydrated) { void hydrateReady.then(() => onErrorOccurredHandler(details)); return; }
  onErrorOccurredHandler(details);
}));
function onErrorOccurredHandler(details: { tabId: number; frameId: number; url?: string }): void {
  const forward = pendingForwardByTab.get(details.tabId);
  const rollbackReturn = getActiveRollbackReturn(details.tabId);
  const preserveForwardOffer =
    !!forward && !!rollbackReturn && !!details.url && swState.isRemembered(forward.url, details.url);
  clearPendingTabState(details.tabId, { preserveForwardOffer });
  if (!preserveForwardOffer) {
    // Mirror onBeforeNavigateHandler: keep the rollback-return + suppress window alive when
    // we are preserving the forward offer. The offer is meaningless without its rollbackReturn
    // companion — preserveForwardOffer on the NEXT navigation/error event requires rollbackReturn
    // to still exist, so an unconditional delete here drops the very offer clearPendingTabState
    // just preserved. The suppress window must likewise survive so the eventual forward-retry
    // commit is not mis-rolled-back. (#339)
    rollbackReturnByTab.delete(details.tabId);
    suppressUntilByTab.delete(details.tabId);
  }
  allowStartedByTab.delete(details.tabId);
  typedOriginByTab.delete(details.tabId);
  lastSubmitByTab.delete(details.tabId);
  swState.persistAll();
}

// --- DoubleClickjacking: track tab creation with opener ---
chrome.tabs.onCreated.addListener(whenConsented((tab) => {
  if (typeof tab.id !== "number") return;
  if (typeof tab.openerTabId !== "number") return;
  const tabId = tab.id;
  const openerTabId = tab.openerTabId;
  // Before hydration, persistMap() early-returns (SessionStateManager skips
  // writes while !hydrated), so a synchronous set here would NOT be persisted —
  // the entry would live only in memory and be lost on the next SW restart,
  // silently dropping the opener relationship for DoubleClickjacking. Defer the
  // real tracking to after restore (matching onRemoved/onBeforeNavigate) so the
  // handler runs once hydrated and its persistMap actually writes.
  if (!swState.hydrated) {
    void hydrateReady.then(() => onCreatedHandler(tabId, openerTabId));
    return;
  }
  onCreatedHandler(tabId, openerTabId);
}));
// #496: sized HTTP popups can omit tabs.openerTabId. This browser event
// supplies creation provenance; the existing opener-write handler still
// requires a report from the registered child before forwarding a signal.
// Creation grants no navigation authority. Never infer a relationship from URL.
chrome.webNavigation.onCreatedNavigationTarget.addListener(whenConsented((details) => {
  const tabId = details.tabId;
  const openerTabId = details.sourceTabId;
  const sourceFrameId = details.sourceFrameId;
  if (typeof tabId !== "number" || !Number.isInteger(tabId) || tabId <= 0) return;
  if (typeof openerTabId !== "number" || !Number.isInteger(openerTabId) || openerTabId <= 0) return;
  if (tabId === openerTabId) return;
  if (typeof sourceFrameId !== "number" || !Number.isInteger(sourceFrameId) || sourceFrameId < 0) return;
  const run = () => {
    onCreatedHandler(tabId, openerTabId);
    // An empty window never reports whether it can move its opener.
    if (!/^http/i.test(details.url)) distrustWayBack(openerTabId);
    spendClick(openerTabId, details.timeStamp);
  };
  // Subscribe at arrival, before a later opener-write queues its continuation.
  // Registration must follow restoration so hydration cannot overwrite it.
  if (!swState.hydrated) {
    void hydrateReady.then(run);
    return;
  }
  run();
}));
function onCreatedHandler(tabId: number, openerTabId: number): void {
  if (!Number.isInteger(tabId) || tabId <= 0) return;
  if (!Number.isInteger(openerTabId) || openerTabId <= 0) return;
  if (tabId === openerTabId) return;
  // Both event sources can report one child. Preserve its first relationship,
  // original age and observed-write flag, including on conflicting duplicates.
  if (childWindowByTab.has(tabId)) return;
  pruneStaleChildWindows();
  // The opener's pre-swap registrable domain (#1172). lastUrlByTab is read synchronously so a
  // write arriving before tabs.get resolves still has it; tabs.get is only the fallback.
  const known = httpRegistrable(lastUrlByTab.get(openerTabId));
  childWindowByTab.set(tabId, {
    openerTabId,
    createdAt: Date.now(),
    openerNavObserved: false,
    ...(known ? { openerReg: known } : {})
  });
  swState.persistMap(childWindowByTab, "childWindow");
  if (known) return;
  chrome.tabs.get(openerTabId).then((tab) => {
    const entry = childWindowByTab.get(tabId);
    const openerReg = httpRegistrable(tab.url);
    if (!entry || !openerReg) return;
    entry.openerReg = openerReg;
    swState.persistMap(childWindowByTab, "childWindow");
  }).catch(() => {});
}

// Returning to an opener's window (closing or leaving a popup) does not fire onActivated.
chrome.windows?.onFocusChanged.addListener(whenConsented((windowId) => {
  if (windowId < 0) return;
  void hydrateReady.then(() => tabnabPendingByTab.size ? chrome.tabs.query({ active: true, windowId }) : [])
    .then(([tab]) => { if (tab?.id !== undefined) onActivatedHandler(tab.id); }).catch(() => {});
}));

chrome.tabs.onActivated.addListener(whenConsented(({ tabId }) => {
  if (!swState.hydrated) { void hydrateReady.then(() => onActivatedHandler(tabId)); return; }
  onActivatedHandler(tabId);
}));
// Warnings now being sent, and whether another trigger asked meanwhile. Activation, load and
// ns-ready can come together; without this the page gets the same warning twice (#1205).
const tabnabSending = new Map<TabnabPendingEntry, boolean>();
function onActivatedHandler(tabId: number): void {
  const pending = tabnabPendingByTab.get(tabId);
  if (!pending) return;
  // Reached by an activation, a window refocus or a non-w load: the user is on the tab now.
  delete pending.w;
  const drop = () => {
    if (tabnabPendingByTab.get(tabId) !== pending) return; // replaced while this one was sent
    tabnabPendingByTab.delete(tabId);
    swState.persistMap(tabnabPendingByTab, "tabnabPending");
  };
  if (Date.now() - pending.ts > TABNAB_MAX_AGE_MS) return drop();
  chrome.tabs.get(tabId).then((tab) => {
    // Keep the entry while loading (onUpdated retries) or until delivery succeeds.
    if (tab.status === "loading" || tabnabPendingByTab.get(tabId) !== pending) return;
    const reg = httpRegistrable(tab.url);
    // A device-code entry's source was already vetted (a provider's own Docs or repo pages warn).
    if (!reg || (reg === pending.origReg && !pending.k)) return drop();
    const sending = tabnabSending.has(pending);
    tabnabSending.set(pending, sending);
    if (sending) return;
    chrome.tabs.sendMessage(tabId, { type: "ns-tabnab-warning", from: pending.origReg, ...(pending.k && { kind: pending.k > 1 ? "again" : "devicecode" }) }, (shown) => {
      // Only the warning listener's own reply means it was shown: an early send can reach a
      // document whose other listeners are up but not this one ("message port closed").
      // Unshown entries are retried on the page's ns-ready and on the next load or return.
      void chrome.runtime.lastError;
      const askedAgain = tabnabSending.get(pending);
      tabnabSending.delete(pending);
      if (shown === true) drop();
      // Ask as that trigger would now: same entry, and the user still on the tab.
      else if (askedAgain) {
        chrome.tabs.get(tabId).then((now) => {
          if (now.active && tabnabPendingByTab.get(tabId) === pending) onActivatedHandler(tabId);
        }).catch(() => {});
      }
    });
  }).catch(() => {});
}

chrome.tabs.onRemoved.addListener(whenConsented((tabId) => {
  advancePendingDecisionLifecycleGeneration(tabId);
  void loadPendingDecisionRuntime()
    .then((runtime) => runtime.removeForTabLifecycle(tabId))
    .catch(() => {
      console.warn("[NavSentinel] pending-decision tab cleanup failed");
    });
  if (!swState.hydrated) { void hydrateReady.then(() => onRemovedHandler(tabId)); return; }
  onRemovedHandler(tabId);
}));
function onRemovedHandler(tabId: number): void {
  // swState.deleteTab (below) deletes this tab's pending rollback/forward entries; an
  // in-flight send's callback then finds the slot gone and (error: leaves it; success:
  // identity-mismatch) never re-inserts a zombie for the dead tab. (#323/disc#7)
  void clearTabIcon(tabId); // fire-and-forget: blank is chain-ordered (#272)
  clickAtByTab.delete(tabId);
  clickSpentAtByTab.delete(tabId);
  ownTabAtByTab.delete(tabId);
  takenBackAtByTab.delete(tabId);
  moveBeganAtByTab.delete(tabId);
  const childEntry = childWindowByTab.get(tabId);
  if (childEntry) {
    // Retire the child before notifying its opener, even if sendMessage throws.
    // The centralized cleanup below may safely repeat this Map.delete. (#803)
    childWindowByTab.delete(tabId);
    const age = Date.now() - childEntry.createdAt;
    // Only notify the opener if the child actually wrote to opener.location.
    // Without this gate, benign popups (OAuth, help windows) that open and
    // self-close quickly would cause false positives.
    if (age <= DBLCLICK_CHILD_MAX_AGE_MS && childEntry.openerNavObserved) {
      // Child window closed quickly after opener.location write -- notify the opener tab.
      chrome.tabs.sendMessage(
        childEntry.openerTabId,
        { type: "ns-dblclick-child-closed", childTabId: tabId, ageMs: age },
        () => {
          // Ignore errors if the opener tab's content script isn't ready.
          if (chrome.runtime.lastError) { /* expected if tab navigated away */ }
        }
      );
    }
  }

  // Centralize the remaining per-tab cleanup and its batch persist. The early
  // child deletion above preserves the original failure-path ordering. (#803)
  swState.deleteTab(tabId);
}

chrome.tabs.onUpdated.addListener(whenConsented((tabId, changeInfo, tab) => {
  // Gate the session-backed reads (pendingRollback/pendingForward/readyTabs) on
  // hydration like the nav/lifecycle handlers (#266). A cold worker can fire
  // onUpdated before _doHydrate resolves; reading the still-empty maps would
  // drop a legitimate pending rollback/forward offer (same FN class as #228.1).
  if (!swState.hydrated) { void hydrateReady.then(() => onUpdatedHandler(tabId, changeInfo, tab)); return; }
  onUpdatedHandler(tabId, changeInfo, tab);
}));
function onUpdatedHandler(
  tabId: number,
  changeInfo: chrome.tabs.TabChangeInfo,
  tab: chrome.tabs.Tab
): void {
  // A popup-window opener (w) loads while the user is still in the popup: wait for its focus.
  const tabnab = tabnabPendingByTab.get(tabId);
  if (changeInfo.status === "complete" && tab.active && tabnab && !tabnab.w) {
    onActivatedHandler(tabId);
  }
  const pendingRollback = pendingRollbackByTab.get(tabId);
  // Skip if a send is already in flight: onUpdated can fire twice (loading->complete,
  // or url+status) before the async callback resolves, and re-sending the same entry
  // double-fires the rollback (double modal). The entry stays in the persisted map
  // until the in-flight send resolves it, so this never drops it. (#323/disc#3)
  if (
    pendingRollback &&
    (changeInfo.status === "complete" || changeInfo.url) &&
    !rollbackSendInFlight.has(sendInFlightKey(tabId, pendingRollback.url))
  ) {
    trySendRollback(tabId, pendingRollback);
  }

  const forward = pendingForwardByTab.get(tabId);
  if (!forward) return;
  if (changeInfo.status !== "complete" && !changeInfo.url) return;
  const currentUrl = tab.url ?? changeInfo.url ?? "";
  if (!currentUrl) return;
  if (swState.isRemembered(forward.url, currentUrl)) return;
  if (!readyTabs.has(tabId)) return;
  // tab+URL key (#360): any same-URL entry written while a send is in flight stays guarded
  // here — the ns-store-forward returnUrl enrichment (now applied in place) and a genuinely
  // new onCommitted offer object alike — so neither can fire a duplicate forward offer.
  if (forwardSendInFlight.has(sendInFlightKey(tabId, forward.url))) return;
  trySendForwardOffer(tabId, forward);
}
