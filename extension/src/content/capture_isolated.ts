import { computeCDS } from "../shared/scoring";
import { consentWithdrawn, appendEvent, appendPromptOutcome, getPromptOutcomes, getNavSettings, onNavSettingsChange, buildNavOutcomeFeatures, type EventLogEntry, type NavSettings, type NavOutcomeFeatures } from "../shared/storage";
import { ADAPTIVE_SCORES_KEY, getEffectiveThresholdAdjustment, resolveThresholdAdjustment } from "../shared/adaptive_scoring";
import {
  analyzeOutcomesForPair,
  isPairOnCooldown,
  setCooldown,
  clearCooldown,
} from "../shared/smart_defaults";
import { makeToken, setActiveToken } from "../shared/stateMachine";
import type { Mode } from "../shared/types";
import {
  addAllowlistEntry,
  getAllowlist,
  isAllowlisted,
  onAllowlistChange,
  type Allowlist
} from "../shared/allowlist";
import { getRegistrableDomain } from "../shared/domain";
import { areSameOrganization } from "../shared/domain_groups";
import { isHonestLinkClick } from "./honest_link";
import { computeNRS, getTierAdjustedBlockThreshold, NRS_BLOCK_THRESHOLD, NRS_STRICT_BLOCK_THRESHOLD } from "../shared/nrs";
import type { NavigationContext } from "../shared/nrs";
import { resolveFrameNavigationTrustTier } from "../shared/top_sites";
import {
  createEmptyState,
  isStateExpired,
  computeJsBehaviorScore,
  type JsBehaviorState,
} from "../shared/js_behavior_state";
import {
  getFreshChainInfo,
  handleChainInfoPageShow,
  primeChainInfoCache,
} from "./chain_info_cache";
import {
  checkReputationViaMessage,
  isKnownBadDestination,
  loadReputationFilter,
  reputationEnabled,
} from "@navsentinel/reputation-runtime";
import { controlToast, showOverlayCleanupToast, showToast } from "./ui_toast";
// Consumed by the generated document-start loader (see
// scripts/build-extension.mjs): the synchronous input fence hands trusted click
// and keyboard activation on the extension-owned toast host to this same
// isolated world, so the user's own controls never depend on the MAIN bridge.
export { activateOwnedToastControl as activateUiControl } from "./ui_toast";
import { explainReasonCode } from "../shared/explanations";
import {
  buildClickContextFromEvents,
  buildKeyboardClickContext,
  captureClick,
  capturePointerDown,
  type DownCapture
} from "./dom_builder";
import { own } from "./dom_access";
import type { DebugInfo } from "./debug_overlay";
import { clickFixToastPrefix, hasRecentCommandClipboardWrite, isPlaceOnScreen, scanForClickFix, scannableText } from "./clickfix_detector";
import { recordClipboardBridgeWrite } from "./clipboard_bridge";
import { installCopyListener } from "./copy_listener";
import { OutboundQueue } from "./bridge_outbound";
import {
  handleDblclickBridgeMessage,
  handleDblclickRuntimeMessage,
  isDoubleClickHijackActive,
  getDblclickOpenerNavUrl,
} from "./dblclick_guard";
import {
  bypassNextRestoredOverlayAttributeBatch,
  classifyOverlayElement,
  clearRestoredOverlayCleanupExclusions,
  isHtmlElementLike,
  isOverlayCleanupCandidateEligible,
  resumeOverlayCleanupForElement,
  startMutationMonitor,
  scanExistingForegroundOverlay,
  stopMutationMonitor,
  getMutationAlertCount,
  type MutationAlert,
} from "./mutation_monitor";
import type { OverlaySuppression } from "./overlay_cleanup";
import {
  handleOAuthRuntimeMessage,
  isOAuthRedirectMismatch,
  isOAuthOpenerManipulation,
} from "./oauth_monitor";
import { shouldSuppressSmartBlankPrompt } from "./smart_prompt_gate";
import {
  handlePushStateBridgeMessage,
  isPushStateAbuseActive,
} from "./pushstate_guard";
import { addPersistentListener } from "./persistent_listener";
import { correlatesShadowGuardPrompt } from "./shadow_guard_correlation";
import type { CSPAnalysis } from "./csp_analyzer";
import { getDomainRisk, recordNavigation } from "../shared/domain_profile";
import { recordNavigationAnomaly, getAnomalyScoreSync, primeAnomalySession } from "../shared/nav_anomaly";
import { isRiskReducingReason } from "../shared/reason_codes";
import {
  isDocumentNavigationHref,
  isSameTabTarget,
  shouldLogImmediateSilentNav,
  shouldQueueSameTabSilentCommit,
  silentNavThrottleAllows,
  type SilentNavThrottleState,
} from "./silent_decision";
import { onApprovedSubmit } from "./approved_submit";
import { formSubmitIntentUrl, grantsTabNavigationAuthority } from "./nav_authority";
import { isStaleDelivery } from "./rollback_staleness";

const CDS_SMART_BLOCK_THRESHOLD = 70;
const NS_SOURCE = "__navsentinel__";
const PROTOCOL_VERSION = 1;
const NAV_ALLOW_TTL_MS = 1500;
const NAV_GESTURE_TTL_MS = 1500;
const NAV_TARGET_ALLOW_TTL_MS = 10000;
const MAX_PENDING_BRIDGE_MESSAGES = 32;
const SHADOW_GUARD_ARRIVAL_MS = 1500;
const RISKY_BLANK_REASONS = new Set([
  "intent_mismatch_under_interactive",
  "invisible_but_clickable",
  "overlay_large_interactive",
  "overlay_medium_interactive",
  "overlay_high_zindex",
  "overlay_elevated_zindex",
  "retargeted_target_mismatch",
  "cursor_pointer_no_affordance",
  "near_invisible_opacity",
  "low_opacity",
  "no_accessible_name",
  "composite_escalation",
  "clipboard_write_with_overlay",
  "clickfix_instruction_pattern"
]);

function buildPlainMessage(prefix: string, reasonCodes: string[]): string {
  const positive = reasonCodes.filter((r) => !isRiskReducingReason(r));
  const topReason = positive[positive.length - 1];
  const explanation = topReason ? explainReasonCode(topReason) : "";
  return (explanation && explanation !== topReason) ? `${prefix} — ${explanation}` : prefix;
}

function makeBridgeSession(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

let lastDown: DownCapture | null = null;
let settings: NavSettings = {
  defaultMode: "smart",
  debug: false,
  autoDismissOverlays: false,
};
type AllowPromptParams = {
  title: string;
  url: string;
  host: string | null;
  target?: string;
  features?: string;
  actionId?: string | null;
  promptScore?: number;
  outcomeFeatures?: NavOutcomeFeatures;
  overlaySuppression?: OverlaySuppression;
};
let recentLocalBlankPrompt: { params: AllowPromptParams; shownAt: number } | null = null;
let allowlist: Allowlist = {};
let adaptiveAdjustment = 0;

// P5-B1 (#236): consecutive-destination throttle for nav_silent_allow events,
// suppressing rapid repeats of the same destination within one document
// lifetime (e.g. _blank re-clicks). It is module state, so a same-tab
// navigation tears down the content script and resets it — bounding volume
// there relies on appendEvent's loud-event-protecting trim, not this throttle.
const silentNavThrottle: SilentNavThrottleState = { key: "", at: 0 };
const SILENT_NAV_THROTTLE_MS = 10000;

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[ADAPTIVE_SCORES_KEY]) {
    const newScores = changes[ADAPTIVE_SCORES_KEY].newValue;
    const domain = siteKeyFromLocation();
    // Finite-guard (#832): a corrupt truthy non-number would NaN-poison the
    // block threshold (fail-open). resolveThresholdAdjustment degrades to 0.
    const entry =
      newScores && typeof newScores === "object"
        ? (newScores as Record<string, { adjustment?: unknown }>)[domain]
        : undefined;
    adaptiveAdjustment = resolveThresholdAdjustment(entry?.adjustment);
  }
});

declare global {
  /** Set by this script's document_start loader, in the extension's own world only. */
  var nsMainPort: MessagePort | undefined;
}

let bridgePort: MessagePort | null = null;
let bridgeReady = false;
const bridgeSession = makeBridgeSession();
// Pre-ready buffer for isolated → main messages. On overflow it keeps control
// relays (mode config + allow decisions) that change guard behavior over routine
// pings — see bridge_outbound.ts.
const pendingBridgeMessages = new OutboundQueue(MAX_PENDING_BRIDGE_MESSAGES);
// Isolated → main control messages that must survive buffer pressure.
const PRIORITY_BRIDGE_TYPES = new Set<string>([
  "ns-config",
  "ns-allow",
  "ns-allow-once",
  "ns-allow-action",
  "ns-allow-target-nav",
]);
let mainGuard: "unknown" | "yes" | "no" = "unknown";
let lastNav: { kind: string; url: string; status: "allowed" | "blocked"; target?: string } | null = null;
let lastDebug: Omit<DebugInfo, "mainGuard" | "lastNav"> | null = null;
let rollbackShownAt = 0;
let undoStarted = false;
let forwardCheckInFlight = false;
let forwardCheckTimer = 0;
let previousMode = "";
let gestureNavAttempts = 0;
let gestureDownId: number | null = null;
const FORWARD_CHECK_INFLIGHT_TIMEOUT_MS = 2_000;
/** Cached CSP analysis for the current page (computed once after DOM ready). */
let cachedCSPAnalysis: CSPAnalysis | null = null;
let cachedDomainRepeatOffender = false;

type TabRiskState = "green" | "yellow" | "red" | "gray";
const SEVERITY: Record<TabRiskState, number> = { gray: 0, green: 1, yellow: 2, red: 3 };
let currentTabRiskState: TabRiskState = "green";
let tabBlockCount = 0;

function sendIconUpdate(state: TabRiskState, blockCount?: number): void {
  if (!isTopFrame()) return;
  if (SEVERITY[state] < SEVERITY[currentTabRiskState]) return;
  const count = blockCount ?? tabBlockCount;
  if (state === currentTabRiskState && count === tabBlockCount) return;
  currentTabRiskState = state;
  tabBlockCount = count;
  chrome.runtime.sendMessage({
    type: "ns-tab-risk-update",
    state,
    blockCount: count,
  }).catch(() => {});
}

function markMainGuardReady(): void {
  bridgeReady = true;
  document.documentElement.setAttribute("data-navsentinel-bridge-ready", "1");
  mainGuard = "yes";
  flushBridgeMessages();
  refreshDebug();
}

// The debug panel is opt-in developer UI, so it loads lazily and stays out of
// the always-on capture chunk (perf budget). Nothing loads until debug is on.
let debugEnabled = false;
let debugOverlay: Promise<typeof import("./debug_overlay")> | null = null;

function setDebugEnabled(value: boolean): void {
  debugEnabled = value;
  if (!value && !debugOverlay) return;
  // Start the import inside a promise callback: Vite's preload helper touches
  // document.head synchronously and would otherwise throw out of initSettings
  // (and skip the protection setup after it) on a page with no <head>.
  debugOverlay ??= Promise.resolve().then(() => import("./debug_overlay"));
  void debugOverlay.then((overlay) => {
    // Apply the latest value, not this call's: toggles may resolve out of order.
    overlay.setDebugEnabled(debugEnabled);
    if (debugEnabled) refreshDebug();
  }).catch((err) => { console.warn("[NavSentinel] debug overlay failed to load:", err); });
}

function refreshDebug(): void {
  if (!lastDebug || !debugEnabled || !debugOverlay) return;
  const info: DebugInfo = {
    ...lastDebug,
    mainGuard,
    mutationAlerts: getMutationAlertCount(),
    ...(lastNav ? { lastNav } : {}),
    ...(cachedCSPAnalysis ? { cspInfo: cachedCSPAnalysis } : {}),
  };
  void debugOverlay.then((overlay) => overlay.updateDebugOverlay(info)).catch(() => {});
}

// "Click Allow to prove you are not a robot" pages hold little else, so larger ones, and those
// that may not ask any more, cost nothing. The second look is for a page that draws its lure late.
function lookForNotificationLure(again = true): void {
  if (again) setTimeout(() => lookForNotificationLure(false), 4000);
  if (settings.defaultMode === "off" || globalThis.Notification?.permission !== "default" ||
    document.getElementsByTagName("*").length > 500) return;
  import("./notification_lure").then((m) => m.checkNotificationLure(scannableText, isPlaceOnScreen), () => {});
}

/** Safe top-frame check that won't throw in sandboxed iframes without allow-same-origin. */
function isTopFrame(): boolean {
  try { return window === window.top; } catch { return false; }
}

async function initSettings() {
  try {
    settings = await getNavSettings();
    allowlist = await getAllowlist();
  } catch (err) {
    console.warn("[NavSentinel] Failed to load settings, using defaults", err);
  }
  // Not before: popups held while this page loaded are judged on arrival.
  ensureBridge();
  try {
    adaptiveAdjustment = await getEffectiveThresholdAdjustment(siteKeyFromLocation());
  } catch (err) {
    console.warn("[NavSentinel] Failed to load adaptive threshold, using default", err);
  }
  document.documentElement.setAttribute("data-navsentinel-capture-ready", "1");
  setDebugEnabled(settings.debug);
  postToMain("ns-config", { mode: settings.defaultMode, debug: settings.debug });
  postToMain("ns-ping");
  // The default interaction-only profile resolves this import to a no-op.
  if (isTopFrame()) {
    void loadReputationFilter({ debug: settings.debug, warnOnFailure: true });
  }
  // Pre-fetch domain risk for the current site (non-blocking)
  void getDomainRisk(siteKeyFromLocation()).then((risk) => {
    cachedDomainRepeatOffender = risk.isRepeatOffender;
  }).catch((err) => { console.warn("[NavSentinel] domain profile pre-fetch failed:", err); });
  // Seed the nav-anomaly session count from the stored profile so the sync
  // anomaly score works for a returning user on this fresh content-script load.
  void primeAnomalySession().catch((err) => {
    console.warn("[NavSentinel] nav anomaly prime failed:", err);
  });
  previousMode = settings.defaultMode;
  loadOverlayCleanupIfEnabled();
  startMutationMonitorIfReady();
  scanExistingOverlayIfEnabled();
  if (isTopFrame()) {
    sendIconUpdate(settings.defaultMode === "off" ? "gray" : "green");
    try {
      chrome.runtime.sendMessage({ type: "ns-ready", opener: !!window.opener });
    } catch {
      // ignore
    }
    setTimeout(lookForNotificationLure, 1500);
  }
}

// Prime the redirect chain-info fetch at module init rather than inside
// initSettings(). initSettings() awaits three storage round-trips (settings,
// allowlist, adaptive threshold) before its body resumes, and every one of
// them widened the window in which a click could compute NRS with no chain
// info cached (#389). Priming here issues the request at document_start, while
// the decision path stays fully synchronous — see chain_info_cache.ts for the
// residual first-eval staleness this does NOT remove, and why gating the first
// decision on the reply was rejected.
if (isTopFrame()) {
  primeChainInfoCache();
}

void initSettings();

onNavSettingsChange((s) => {
  const cleanupWasActive = isOverlayCleanupEnabled();
  settings = s;
  const cleanupIsActive = isOverlayCleanupEnabled();
  if (overlayCleanup && cleanupWasActive && !cleanupIsActive) {
    const restored = overlayCleanup.restoreActiveOverlaySuppressions();
    clearRestoredOverlayCleanupExclusions();
    controlToast();
    if (restored) {
      appendEventSafely({
        kind: "mutation_alert",
        site: siteKeyFromLocation(),
        url: location.href,
        reasons: ["overlay_cleanup_setting_off"],
        extra: { overlayCleanupOutcome: "restored", restored: true },
      });
    }
    lastOverlayCleanupToastUndo = null;
    overlayCleanupBudgetWarned = false;
  } else if (!cleanupWasActive && cleanupIsActive) {
    overlayCleanupBudgetWarned = false;
  }
  stopChildOverlayMonitorIfInactive();
  setDebugEnabled(s.debug);
  postToMain("ns-config", { mode: s.defaultMode, debug: s.debug, stop: consentWithdrawn() });
  if (s.defaultMode !== previousMode) {
    previousMode = s.defaultMode;
    const newState: TabRiskState = s.defaultMode === "off" ? "gray" : "green";
    currentTabRiskState = newState;
    tabBlockCount = 0;
    if (isTopFrame()) {
      chrome.runtime.sendMessage({
        type: "ns-tab-risk-update",
        state: newState,
        blockCount: 0,
      }).catch(() => {});
    }
  }
  startMutationMonitorIfReady();
  if (!cleanupWasActive) scanExistingOverlayIfEnabled();
  loadOverlayCleanupIfEnabled();
  refreshDebug();
});

onAllowlistChange((list) => {
  allowlist = list;
});

function siteKeyFromLocation(): string {
  return location.hostname.toLowerCase();
}

function frameKey(): string {
  return isTopFrame() ? "top" : "frame";
}

function postToMain(type: string, payload?: Record<string, unknown>): void {
  if (mainGuard === "no") return;
  if (!bridgeReady) {
    pendingBridgeMessages.enqueue(
      payload !== undefined ? { type, payload } : { type },
      PRIORITY_BRIDGE_TYPES.has(type)
    );
    return;
  }
  sendBridgeMessageToMain({ source: NS_SOURCE, type, v: PROTOCOL_VERSION, ...(payload ?? {}) });
}

/** An approved sign-in counts as a click for its own address, also when the page sends it by script. */
const pongWaiters: Array<() => void> = [];
onApprovedSubmit((redirectTarget) => new Promise((resolve) => {
  postToMain("ns-allow", {
    allowOpen: false, allowRedirect: true, restrictRedirectTarget: true, redirectTarget, gestureTs: performance.now(),
  });
  // The page guard answers in order, so its answer says that it has read the grant.
  pongWaiters.push(resolve);
  postToMain("ns-ping");
  setTimeout(resolve, 300);
}));

function flushBridgeMessages(): void {
  if (!bridgeReady || !bridgePort) return;
  const { items, dropped } = pendingBridgeMessages.drain();
  for (const next of items) {
    bridgePort.postMessage({
      source: NS_SOURCE,
      type: next.type,
      v: PROTOCOL_VERSION,
      session: bridgeSession,
      ...(next.payload ?? {})
    });
  }
  if (dropped > 0) {
    appendEventSafely({
      kind: "bridge_buffer_overflow",
      site: siteKeyFromLocation(),
      extra: { direction: "isolated_to_main", dropped },
    });
  }
}

function sendBridgeMessageToMain(payload: Record<string, unknown>): void {
  if (!bridgePort) return;
  bridgePort.postMessage({
    ...payload,
    session: bridgeSession
  });
}

function handleBridgeMessage(message: unknown): void {
  const data = message as {
    source?: string;
    type?: string;
    session?: string;
    id?: string;
    kind?: string;
    url?: string;
    target?: string;
    features?: string;
    mode?: "off" | "smart" | "strict";
    debug?: boolean;
    v?: number;
    // Clipboard write metadata (ns-clipboard-write)
    ts?: number;
    contentLength?: number;
    looksLikeCommand?: boolean;
    // PushState abuse metadata (ns-pushstate-suspicious)
    reason?: string;
    method?: string;
    // Allow-target-nav relay (ns-allow-target-nav)
    ttlMs?: number;
    matchQueryPrefix?: boolean;
    // Pre-verification buffer overflow count (ns-bridge-overflow)
    dropped?: number;
  };
  if (!data || data.source !== NS_SOURCE || data.v !== PROTOCOL_VERSION) return;

  if (data.session !== bridgeSession) return;
  const receivedAtMs = Date.now();

  if (data.type === "ns-bridge-ready") {
    markMainGuardReady();
    return;
  }

  if (data.type === "ns-pong" || data.type === "ns-config-ack") {
    markMainGuardReady();
    for (const answered of pongWaiters.splice(0)) answered();
    return;
  }

  if (data.type === "ns-bridge-overflow") {
    // MAIN-world guard dropped buffered messages before the bridge verified;
    // record it in the trusted event log rather than discarding it silently.
    const dropped = typeof data.dropped === "number" ? data.dropped : 0;
    if (dropped > 0) {
      appendEventSafely({
        kind: "bridge_buffer_overflow",
        site: siteKeyFromLocation(),
        extra: { direction: "main_to_isolated", dropped },
      });
    }
    return;
  }

  if (data.type === "ns-nav-blocked") {
    lastNav = {
      kind: data.kind ?? "unknown",
      url: data.url ?? "",
      status: "blocked",
      ...(typeof data.target === "string" ? { target: data.target } : {})
    };
    refreshDebug();

    if (settings.defaultMode === "off") {
      allowActionOnce(data.id, data.url, data.target, data.features);
      return;
    }

    const parsed = parseDestination(data.url);
    const url = parsed.href ?? data.url ?? "";
    if (!url) return;

    if (parsed.host && isAllowlisted(allowlist, siteKeyFromLocation(), parsed.host)) {
      allowActionOnce(data.id, url, data.target || "_blank", data.features, { automatic: true });
      return;
    }

    const localPrompt = recentLocalBlankPrompt;
    if (
      localPrompt &&
      correlatesShadowGuardPrompt({
        kind: data.kind,
        receivedAtMs,
        promptShownAtMs: localPrompt.shownAt,
        maxArrivalMs: SHADOW_GUARD_ARRIVAL_MS,
        messageUrl: url,
        promptUrl: localPrompt.params.url,
        messageTarget: data.target,
        promptTarget: localPrompt.params.target,
      })
    ) {
      if (data.id !== undefined) localPrompt.params.actionId = data.id;
      recentLocalBlankPrompt = null;
      return;
    }

    const title =
      data.kind === "location_assign" || data.kind === "location_replace"
        ? "Blocked redirect"
        : data.kind === "form_submit" || data.kind === "form_request_submit"
          ? "Blocked form submit"
          : data.kind === "shadow_anchor"
            ? "Blocked new tab"
            : "Blocked popup";

    showAllowPrompt({
      title,
      url,
      host: parsed.host,
      target: data.target || "_blank",
      ...(data.features ? { features: data.features } : {}),
      ...(data.id !== undefined ? { actionId: data.id } : {})
    });
    return;
  }

  if (data.type === "ns-nav-allowed") {
    lastNav = {
      kind: data.kind ?? "unknown",
      url: data.url ?? "",
      status: "allowed",
      ...(typeof data.target === "string" ? { target: data.target } : {})
    };
    refreshDebug();
    // form.submit() fires no submit event, and one in a shadow tree stays inside it.
    if (data.kind === "form_submit" || data.kind === "form_request_submit") notifySubmit();
    if (data.kind === "window_open" && isImmediateWindowOpenTarget(data.target) && lastDebug?.decision === "allow") {
      const parsed = parseDestination(data.url);
      appendImmediateSilentNav(buildSilentNavEvent({
        destHref: parsed.href,
        destHost: parsed.host,
        nrs: lastDebug.nrs ?? 0,
        reasonCodes: lastDebug.reasonCodes,
        nrsFactors: lastDebug.nrsFactors ?? [],
        blockThreshold: lastDebug.blockThreshold ?? getNrsBlockThreshold(settings.defaultMode),
      }));
    }
    return;
  }

  // Forwarded from MAIN world — not gated on mode because allowed navigations
  // must be pre-approved in the SW even when the guard is "off".
  if (data.type === "ns-allow-target-nav") {
    const url = typeof data.url === "string" ? data.url : "";
    const ttlMs = typeof data.ttlMs === "number" ? data.ttlMs : NAV_TARGET_ALLOW_TTL_MS;
      if (url) {
        const parsed = parseDestination(url);
        const shouldAttachSilentEvent = !(
          lastNav?.kind === "window_open" && isImmediateWindowOpenTarget(lastNav.target)
        );
      const silentEvent = shouldAttachSilentEvent && lastDebug?.decision === "allow"
        ? buildSilentNavEvent({
          destHref: parsed.href,
          destHost: parsed.host,
          nrs: lastDebug.nrs ?? 0,
          reasonCodes: lastDebug.reasonCodes,
          nrsFactors: lastDebug.nrsFactors ?? [],
          blockThreshold: lastDebug.blockThreshold ?? getNrsBlockThreshold(settings.defaultMode),
          })
        : null;
      notifyAllowedTarget(
        url,
        ttlMs,
        silentEvent ?? undefined,
        { matchQueryPrefix: data.matchQueryPrefix === true, byPage: true }
      );
    }
    return;
  }

  if (data.type === "ns-clipboard-write") {
    clipboardGeneration++;
    recordClipboardBridgeWrite({
      ts: data.ts,
      contentLength: data.contentLength,
      looksLikeCommand: data.looksLikeCommand,
    }, receivedAtMs);
    if (settings.defaultMode !== "off") {
      handleClickFixScan(data.looksLikeCommand === true);
      if (!data.looksLikeCommand) checkDeviceCodeLure(data.contentLength ?? 0);
    }
    return;
  }

  // --- DoubleClickjacking bridge messages from main_guard ---
  {
    const dblResult = handleDblclickBridgeMessage(data.type ?? "", data, receivedAtMs);
    if (dblResult.handled) {
      // Forward to the SW so it can notify the opener tab.
      // This capture_isolated is running in the CHILD window; the opener tab
      // needs this signal to correlate with its click timing.
      if (dblResult.forwardToSW) {
        try {
          chrome.runtime.sendMessage(dblResult.forwardToSW);
        } catch {
          // ignore -- SW may not be reachable
        }
      }
      return;
    }
  }

  // --- PushState abuse bridge messages from main_guard ---
  if (handlePushStateBridgeMessage(data.type ?? "", data, receivedAtMs)) {
    if (settings.defaultMode !== "off") {
      appendEventSafely({
        kind: "pushstate_abuse",
        site: siteKeyFromLocation(),
        url: typeof data.url === "string" ? data.url : location.href,
        reasons: [typeof data.reason === "string" ? data.reason : "unknown"],
      });
    }
    return;
  }

  // --- JS Behavior Analysis signals from main_guard ---
  if (
    data.type === "ns-js-form-submit-suspicious" ||
    data.type === "ns-js-exfil-network" ||
    data.type === "ns-js-exfil-beacon" ||
    data.type === "ns-js-credential-read"
  ) {
    if (settings.defaultMode !== "off") {
        handleJsBehaviorSignal(data.type, data as Record<string, unknown>);
    }
    return;
  }
}

/**
 * Open the private channel the MAIN guard handed to the loader before any page
 * script ran (#186). No port means the guard never ran in this document.
 */
function ensureBridge(): void {
  if (bridgePort || mainGuard === "no") return;
  const port = globalThis.nsMainPort;
  if (!port) {
    console.warn("[NavSentinel] MAIN world guard is missing in this document");
    mainGuard = "no";
    pendingBridgeMessages.drain();
    refreshDebug();
    return;
  }
  bridgePort = port;
  port.onmessage = (event) => handleBridgeMessage(event.data);
  port.start?.();
  port.postMessage({ source: NS_SOURCE, type: "ns-bridge-open", v: PROTOCOL_VERSION, session: bridgeSession });
}

function appendEventSafely(
  partial: Parameters<typeof appendEvent>[0]
): void {
  void appendEvent(partial).catch(() => {
    // ignore
  });
}

function appendOutcomeSafely(
  partial: Parameters<typeof appendPromptOutcome>[0]
): void {
  void appendPromptOutcome(partial).catch(() => {
    // ignore
  });
}

function notifyNavAllow(ttlMs = NAV_ALLOW_TTL_MS, ts = Date.now()): void {
  try {
    chrome.runtime.sendMessage({ type: "ns-allow-nav", ttlMs, ts });
  } catch {
    // ignore
  }
}

function notifyNavGesture(ts: number, ttlMs = NAV_GESTURE_TTL_MS): void {
  try {
    chrome.runtime.sendMessage({ type: "ns-nav-gesture", ttlMs, ts, url: location.href });
  } catch {
    // ignore
  }
}

function notifyNavContext(): void {
  try {
    chrome.runtime.sendMessage({ type: "ns-nav-context" });
  } catch {
    // ignore
  }
}

let submitNotifiedAt = -Infinity;
// Slow sites and embedded payment forms act a few seconds after the click (owner decision
// 2026-12-23). Strict keeps the short window. The same time is in main_guard.ts.
const CLICK_MS = 5000;
const clickMs = () => settings.defaultMode === "strict" ? NAV_ALLOW_TTL_MS : CLICK_MS;
let frameClickAt = -Infinity;

/** Tell the worker which frame submits, so a form that then takes the tab can be undone (#898). */
function notifySubmit(own = false): void {
  const now = performance.now();
  const byPerson = own || (now - frameClickAt < clickMs() && CLICK_MS);
  // One submit can arrive twice. The worker itself drops the echo of a person's submit.
  if (!byPerson) {
    if (now - submitNotifiedAt < 250) return;
    submitNotifiedAt = now;
  }
  try {
    chrome.runtime.sendMessage({ type: "ns-submit", own: byPerson });
  } catch {
    // ignore
  }
}

function notifyAllowedTarget(
  url: string,
  ttlMs = NAV_TARGET_ALLOW_TTL_MS,
  silentEvent?: EventLogEntry,
  options?: { matchQueryPrefix?: boolean; byPage?: boolean }
): void {
  if (!url) return;
  try {
    chrome.runtime.sendMessage({
      type: "ns-allow-target-nav",
      url,
      ttlMs,
      ...(options?.matchQueryPrefix ? { matchQueryPrefix: true } : {}),
      ...(options?.byPage ? { byPage: true } : {}),
      ...(silentEvent ? { silentEvent } : {})
    });
  } catch {
    // ignore
  }
}

let eventIdCounter = 0;

/**
 * Twin of makeId in shared/storage_impl.ts: persist dedups events by id, so a
 * collision silently drops the older event. The timestamp plus a per-context
 * monotonic counter separates ids minted in the same millisecond; 96 bits of
 * cryptographic randomness separate ids minted in different contexts.
 * Deliberately duplicated, not shared, following the nav_authority.ts
 * precedent: a helper module imported across worlds makes the bundler split it
 * into a chunk shared with the MAIN-world guard, which then loads one module
 * later at document start.
 */
function makeSilentNavEventId(): string {
  eventIdCounter = (eventIdCounter + 1) % 0xffffffff;
  const unique = `${Date.now().toString(36)}_${eventIdCounter.toString(36)}`;
  try {
    const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(12));
    if (bytes) {
      return `${unique}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  } catch {
    // Fall through to the Math.random fallback below.
  }
  return `${unique}_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
}

function buildSilentNavEvent(params: {
  destHref: string | null | undefined;
  destHost: string | null | undefined;
  nrs: number;
  reasonCodes: string[];
  nrsFactors: string[];
  blockThreshold: number;
}): EventLogEntry | null {
  if (settings.defaultMode === "off") return null;
  if (!isTopFrame()) return null;
  if (!isDocumentNavigationHref(params.destHref, params.destHost, location.href)) return null;
  return {
    id: makeSilentNavEventId(),
    ts: Date.now(),
    kind: "nav_silent_allow",
    site: siteKeyFromLocation(),
    ...(params.destHost ? { destHost: params.destHost } : {}),
    score: params.nrs,
    reasons: params.reasonCodes,
    extra: {
      nrsFactors: params.nrsFactors,
      adaptiveAdj: adaptiveAdjustment,
      threshold: params.blockThreshold
    }
  };
}

function isImmediateWindowOpenTarget(target: unknown): boolean {
  if (typeof target !== "string" || target === "") return true;
  const normalized = target.toLowerCase();
  if (normalized === "_blank") return true;
  if (normalized === "_self" || normalized === "_top" || normalized === "_parent") return false;
  try {
    return target !== window.name;
  } catch {
    return true;
  }
}

function appendImmediateSilentNav(event: EventLogEntry | null): void {
  if (!event) return;
  // Every caller passes buildSilentNavEvent output, which is non-null only
  // when destHost is truthy (#975), so no hostless fallback is needed. The
  // || destHost covers getRegistrableDomain returning "" for odd-but-nonempty
  // hosts, keying them by the raw host instead of the shared "" bucket.
  const destHost = event.destHost ?? "";
  const throttleKey = getRegistrableDomain(destHost) || destHost;
  if (!silentNavThrottleAllows(silentNavThrottle, throttleKey, performance.now(), SILENT_NAV_THROTTLE_MS)) {
    return;
  }
  appendEventSafely(event);
}

let clickFixAlertedAt = 0;

/** Tracked ClickFix state for NRS integration. Expires after 30 s. */
const CLICKFIX_STATE_TTL_MS = 30_000;
let clickfixState: { score: number; lastScanTs: number } = {
  score: 0,
  lastScanTs: 0,
};

/** Return current ClickFix score if it has not expired, otherwise 0. */
function getClickfixScoreForNRS(): number {
  if (clickfixState.score <= 0) return 0;
  if (Date.now() - clickfixState.lastScanTs > CLICKFIX_STATE_TTL_MS) {
    clickfixState = { score: 0, lastScanTs: 0 };
    return 0;
  }
  return clickfixState.score;
}

// --- JS Behavior state (accumulated from main-world signals) ---
let _jsBehaviorState: JsBehaviorState = createEmptyState();

function getJsBehaviorScoreForNRS(): number {
  if (isStateExpired(_jsBehaviorState)) {
    _jsBehaviorState = createEmptyState();
    return 0;
  }
  return computeJsBehaviorScore(_jsBehaviorState);
}

function handleJsBehaviorSignal(type: string, payload: Record<string, unknown>): void {
  const now = Date.now();
  if (isStateExpired(_jsBehaviorState)) {
    _jsBehaviorState = createEmptyState();
  }
  _jsBehaviorState.lastSignalTs = now;

  const recordSignal = (key: keyof JsBehaviorState["signalCounts"]) => {
    _jsBehaviorState.signalCounts[key]++;
    _jsBehaviorState.signalLastTs[key] = now;
  };

  switch (type) {
    case "ns-js-form-submit-suspicious": {
      const hasCredentialFields = payload.hasCredentialFields === true;
      const isCrossOrigin = payload.isCrossOrigin === true;
      const actionDynamicallyChanged = payload.actionDynamicallyChanged === true;
      if (hasCredentialFields && isCrossOrigin) {
        recordSignal("formSubmitSuspicious");
      }
      if (actionDynamicallyChanged) {
        recordSignal("dynamicFormAction");
      }
      if (!hasCredentialFields && !isCrossOrigin && !actionDynamicallyChanged) {
        recordSignal("formSubmitSuspicious");
      }
      break;
    }
    case "ns-js-exfil-network":
      recordSignal("exfilNetwork");
      break;
    case "ns-js-exfil-beacon":
      recordSignal("exfilBeacon");
      break;
    case "ns-js-credential-read":
      recordSignal("credentialRead");
      break;
  }

  _jsBehaviorState.score = computeJsBehaviorScore(_jsBehaviorState);
}

// Pastejacking: read the page-rewritten copy payload in this world (#1168).
// The copy path passes no receipt, so `command` stays false and it never overwrites (#1169).
installCopyListener(() => settings.defaultMode !== "off", (length) => {
  handleClickFixScan();
  checkDeviceCodeLure(length);
});

// A short non-command copy may be a device code a lure hands out (#1223); the
// window absorbs a little padding around 8-11 character codes.
function checkDeviceCodeLure(length: number): void {
  if (length >= 8 && length <= 16) import("./devicecode_lure").then((m) => m.checkDeviceCodeLure(scannableText), () => {});
}

// Instructions shown after the copy (#1218): an undetected command write is
// rescanned at 1.5, 3, 4.5 and 15 s (inside the 30 s write window), one chain at a time.
// The first three fall inside the 5 s after a click in which Chrome allows the overwrite.
// A late detection may also neutralize the clipboard (#1234), but only in a chain
// started by the command write itself, and only while no copy, cut or page write
// has happened since and the page never lost focus (the user may have copied in
// another tab or app), so a newer copy of the user's is never overwritten.
let clickFixRescanPending = false;
let clipboardGeneration = 0;
// A right-click too: "Copy link address" and similar menu items fire no copy event.
for (const type of ["copy", "cut", "contextmenu"]) {
  window.addEventListener(type, (e) => { if (e.isTrusted) clipboardGeneration++; }, true);
}
// The window's own blur (element blurs do not bubble to a non-capture listener) and hiding.
window.addEventListener("blur", () => { clipboardGeneration++; });
document.addEventListener("visibilitychange", () => { clipboardGeneration++; });
// A newer command write restarts the chain with its own generation; the older
// chain's timers then do nothing (a second write must not make it stale for good).
let clickFixRescanChain = 0;
function rescanClickFix(step: number, generation: number, chain = ++clickFixRescanChain): void {
  clickFixRescanPending = true;
  setTimeout(() => {
    if (chain !== clickFixRescanChain) return;
    clickFixRescanPending = false;
    // The 15 s look only warns: it is the one most likely to follow an away-and-back.
    const sameCopy = step < 3 && generation === clipboardGeneration && document.hasFocus();
    if (!handleClickFixScan(sameCopy, true) && step < 3) rescanClickFix(step + 1, generation, chain);
  }, [1500, 1500, 1500, 10500][step]);
}

function handleClickFixScan(command = false, rescan = false): boolean {
  if (settings.defaultMode === "off") return false;
  const now = Date.now();

  const result = scanForClickFix();

  // Update tracked ClickFix state for NRS integration.
  // Only overwrite a positive state with another positive detection;
  // a negative scan must not wipe a prior positive — let TTL handle expiry.
  // This prevents an adversarial second clipboard write (innocuous value after
  // removing the overlay) from clearing the positive state prematurely.
  const newScore = result.detected ? result.score : 0;
  if (newScore > 0 || clickfixState.score <= 0) {
    clickfixState = {
      score: newScore,
      lastScanTs: now,
    };
  }

  // #1169: a command-like receipt may get its clipboard overwritten by the lazy
  // neutralizer; the warning below stays synchronous whatever it does.
  if (command) {
    void Promise.resolve()
      .then(() => import("./clipboard_neutralizer"))
      .then((m) => m.onClickFixReceipt({ ...result, command, mode: settings.defaultMode }))
      .catch(() => {});
  }

  if (!result.detected) {
    // -1: a chain started by a benign write may warn but never overwrite.
    if (!rescan && (command || !clickFixRescanPending) && hasRecentCommandClipboardWrite()) {
      rescanClickFix(0, command ? clipboardGeneration : -1);
    }
    return false;
  }

  // Rate-limit standalone toast: at most one alert per 10 seconds
  if (now - clickFixAlertedAt < 10_000) return true;

  clickFixAlertedAt = now;
  sendIconUpdate("red");
  appendEventSafely({
    kind: "clickfix_detected",
    site: siteKeyFromLocation(),
    url: location.href,
    score: result.score,
    reasons: result.reasons,
  });

  // The card's built-in Dismiss is the only dismiss control (#869); onDismiss
  // fires for that explicit click only, never when a later notice replaces it.
  showToast({
    message: buildPlainMessage(clickFixToastPrefix(result.reasons), result.reasons),
    onDismiss: () => {
      appendOutcomeSafely({
        domain: siteKeyFromLocation(),
        type: "nav",
        score: result.score,
        outcome: "dismiss",
        ...(result.reasons?.length ? { reasons: result.reasons } : {}),
      });
    },
    timeoutMs: 0,
  });
  return true;
}

// --- Tech-support-scam fullscreen locker (#1171) ---
// The guard, its toast and its event load on the first fullscreenchange: almost
// every page never needs them, and the capture chunk has little perf headroom.
// The module system caches the chunk after the first load, so no promise is kept here.
document.addEventListener("fullscreenchange", () => {
  if (settings.defaultMode !== "off" && document.fullscreenElement) {
    import("./fullscreen_guard").then((guard) => guard.onFullscreenChange(() => sendIconUpdate("red")), () => {});
  }
}, true);
// A frame shown full screen by a page that cannot read it judges its own text (#1221).
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (
    message?.type !== "ns-fullscreen" || settings.defaultMode === "off" || document.fullscreenElement ||
    innerWidth < message.w * 0.9 || innerHeight < message.h * 0.9
  ) return;
  import("./fullscreen_guard").then((guard) => {
    const { scare, reasons } = guard.isScarewareFullscreen(document.body);
    if (scare) reply(reasons);
  }).catch(() => {});
  return true;
});

// --- Mutation monitor ---

const MUTATION_START_DELAY_MS = 2000;
// -1 = early opt-in timer, 0 = normal settle, 1 = armed, 2 = observing.
let mutationMonitorState = 0;
let lastOverlayCleanupToastUndo: OverlaySuppression | null = null;
let overlayCleanupBudgetWarned = false;

function overlayToastControls(suppression: OverlaySuppression | null, coalesce = false) {
  return {
    actions: suppression ? [{ label: "Undo", onClick: suppression }] : undefined,
    coalesce: coalesce && !suppression,
  };
}

// Automatic overlay cleanup is opt-in (default off), so its suppression code
// loads lazily and stays out of the always-on capture chunk (perf budget).
// The cleanup lane counts as enabled only once that code is loaded: the
// monitor's cleanup hooks, the child-frame monitor and the existing-overlay
// scan all start from the load callback, so nothing scans before it is ready.
let overlayCleanup: typeof import("./overlay_cleanup") | null = null;
let overlayCleanupLoad: Promise<void> | null = null;

function loadOverlayCleanupIfEnabled(): void {
  if (overlayCleanupLoad || settings.defaultMode === "off" || !settings.autoDismissOverlays) return;
  // Import inside a promise callback, as for the debug panel: the preload
  // helper must not throw synchronously into settings handling.
  overlayCleanupLoad = Promise.resolve().then(() => import("./overlay_cleanup")).then((module) => {
    module.bindOverlayCleanupMonitor({
      bypassNextRestoredOverlayAttributeBatch,
      classifyOverlayElement,
      isOverlayCleanupCandidateEligible,
      isHtmlElementLike,
      resumeOverlayCleanupForElement,
    });
    overlayCleanup = module;
    startMutationMonitorIfReady();
    scanExistingOverlayIfEnabled();
  }, (err) => {
    overlayCleanupLoad = null;
    console.warn("[NavSentinel] overlay cleanup failed to load:", err);
  });
}

function isOverlayCleanupEnabled(): boolean {
  return !!overlayCleanup && settings.defaultMode !== "off" && settings.autoDismissOverlays;
}

function handleOverlayCleanupCandidate(alert: MutationAlert): boolean {
  const cleanup = overlayCleanup?.reconcileDetectedOverlay(alert, isOverlayCleanupEnabled());
  if (!cleanup) return false;

  if (cleanup.action === "already_hidden") return true;

  appendEventSafely({
    kind: "mutation_alert",
    site: siteKeyFromLocation(),
    url: location.href,
    reasons: [alert.type],
    extra: {
      details: alert.details,
      severity: alert.severity,
      overlayCleanupOutcome: cleanup.action,
      overlayCleanupActive: cleanup.activeCount,
      overlayAutoDismissed: cleanup.action !== "budget_exhausted",
    },
  });

  if (cleanup.action === "budget_exhausted") {
    if (!overlayCleanupBudgetWarned) {
      overlayCleanupBudgetWarned = true;
      lastOverlayCleanupToastUndo = cleanup.undo;
      sendIconUpdate("yellow");
      showToast({
        message: "Overlay cleanup reached its safety limit.",
        // The budget result carries the same group undo that restores the
        // hidden subset; without it up to 128 overlays stay unrestorable
        // except via the settings toggle. (#748)
        actions: [{ label: "Undo", onClick: () => runOverlayCleanupUndo(cleanup.undo) }],
        // Persistent like the regular cleanup card: it replaces that card,
        // survives unrelated warnings, and is torn down with the setting.
        persistent: true,
        timeoutMs: 0,
      });
    }
    return true;
  }

  if (cleanup.undo !== lastOverlayCleanupToastUndo) {
    lastOverlayCleanupToastUndo = cleanup.undo;
    sendIconUpdate("yellow");
    showOverlayCleanupToast(() => runOverlayCleanupUndo(cleanup.undo));
  }
  return true;
}

function runOverlayCleanupUndo(undo: OverlaySuppression): boolean {
  const restored = undo();
  if (lastOverlayCleanupToastUndo === undo) {
    lastOverlayCleanupToastUndo = null;
  }
  appendEventSafely({
    kind: "mutation_alert",
    site: siteKeyFromLocation(),
    url: location.href,
    reasons: ["overlay_cleanup_undo"],
    extra: { overlayCleanupOutcome: "restored", restored },
  });
  return restored;
}

function handleMutationAlert(alert: MutationAlert): void {
  if (settings.defaultMode === "off") return;

  const isOverlayAlert = alert.type.startsWith("overlay_");
  if (
    isOverlayAlert &&
    isOverlayCleanupEnabled() &&
    handleOverlayCleanupCandidate(alert)
  ) {
    refreshDebug();
    return;
  }

  appendEventSafely({
    kind: "mutation_alert",
    site: siteKeyFromLocation(),
    url: location.href,
    reasons: [alert.type],
    extra: {
      details: alert.details,
      severity: alert.severity,
    },
  });

  // Only show a warning toast for high-severity foreground overlays.
  // Low-severity alerts (cookie banners, chat widgets, ARIA dialogs) are
  // still logged locally but do not disturb the user.
  if (isOverlayAlert && alert.severity === "high") {
    sendIconUpdate("yellow");
    showToast({
      message: "Heedline detected a suspicious overlay.",
      timeoutMs: 0,
    });
  }

  refreshDebug();
}

function startMutationMonitorIfReady(): void {
  if (
    mutationMonitorState !== 1 ||
    settings.defaultMode === "off" ||
    (!isTopFrame() && !isOverlayCleanupEnabled())
  ) {
    return;
  }
  startMutationMonitor(document, handleMutationAlert, {
    onOverlayCandidate: handleOverlayCleanupCandidate,
    isOverlayCleanupActive: isOverlayCleanupEnabled,
    onAutoDisconnect: () => {
      mutationMonitorState = 0;
    },
  });
  mutationMonitorState = 2;
}

/**
 * The top frame keeps the normal security monitor active. Child frames add
 * layout-bound observation only for the explicit overlay-cleanup opt-in, and
 * release it again when either control becomes inactive.
 */
function stopChildOverlayMonitorIfInactive(): void {
  if (
    isTopFrame() ||
    mutationMonitorState !== 2 ||
    isOverlayCleanupEnabled()
  ) {
    return;
  }
  stopMutationMonitor();
  mutationMonitorState = 0;
}

function scanExistingOverlayIfEnabled(): void {
  if (isOverlayCleanupEnabled()) {
    if (mutationMonitorState <= 0) {
      scheduleEarlyAutoDismissStart();
      return;
    }
    scanExistingForegroundOverlay(document);
  }
}

function armMutationMonitor(): void {
  if (mutationMonitorState > 0) return;
  mutationMonitorState = 1;
  startMutationMonitorIfReady();
  scanExistingOverlayIfEnabled();
}

function scheduleEarlyAutoDismissStart(): void {
  if (mutationMonitorState !== 0) return;

  mutationMonitorState = -1;
  const schedule = () => setTimeout(armMutationMonitor, 500);

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", schedule, { once: true });
  } else {
    schedule();
  }
}

function scheduleMutationMonitor(): void {
  if (!isTopFrame()) return;

  // Use the `load` event (readyState "complete") as the baseline instead of
  // `DOMContentLoaded`. This avoids false positives from SPA hydration that
  // often continues 3-5 seconds after DCL. If `load` already fired, delay
  // from the current time with a longer window (3 s) since we cannot know
  // how long ago the page finished loading.
  if (document.readyState === "complete") {
    setTimeout(armMutationMonitor, 3000);
  } else {
    window.addEventListener("load", () => {
      setTimeout(armMutationMonitor, MUTATION_START_DELAY_MS);
    }, { once: true });
  }
}

scheduleMutationMonitor();

// --- CSP analysis (run once after DOM is ready) ---

// Lazy (#1218): scoring reads it only after DOMContentLoaded, as before, and the
// capture chunk has no headroom for it.
function runCSPAnalysis(): void {
  if (cachedCSPAnalysis) return;
  import("./csp_analyzer").then((m) => {
    cachedCSPAnalysis ??= m.analyzeCSP(document);
    if (settings.debug) console.debug("[NavSentinel] CSP analysis:", cachedCSPAnalysis);
  }, () => {});
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", runCSPAnalysis, { once: true });
} else {
  runCSPAnalysis();
}

// --- Rollback prompts ---

function showRollbackPrompt(url: string): void {
  const now = Date.now();
  if (now - rollbackShownAt < 750) return;
  rollbackShownAt = now;
  lastNav = { kind: "rollback", url, status: "blocked" };
  refreshDebug();
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return url || "destination";
    }
  })();
  // Without a page to go back to, this shows on the destination: there is no pair to remember.
  const here = siteKeyFromLocation();
  const pair = !!here && here !== host;
  sendIconUpdate("yellow");
  appendEventSafely({ kind: "nav_rollback", site: siteKeyFromLocation(), url, destHost: host });
  showToast({
    message: `Heedline rolled back a suspicious redirect to ${host}` +
      (pair ? `. If you proceed, moves between ${here} and ${host} will be allowed from now on.` : ""),
    actions: [
      {
        label: "Proceed",
        onClick: () => {
          try {
            if (/^https?:\/\//i.test(url)) {
              notifyNavAllow();
              if (pair) {
                // Both go to the worker before this page goes away; waiting for the save would lose the log entry.
                addAllowlistEntry(here, host).catch(() => {});
                appendEventSafely({ kind: "nav_allowlist_add", site: here, destHost: host });
              }
              location.assign(url);
            }
          } catch {
            // ignore
          }
        }
      }
      // No caller Dismiss: the card always renders its own (#869).
    ],
    timeoutMs: 0
  });
}

/**
 * Commit-time URL of the current document from NavigationTiming. Same-document
 * `pushState` rewrites `location.href` without touching this entry, so it is
 * the correct staleness basis where the live href can be quietly rewritten
 * out from under a delivery (#855). Empty when unavailable (caller falls back
 * to the live href).
 */
function currentCommittedHref(): string {
  try {
    const entries = performance.getEntriesByType("navigation");
    const name = entries.length > 0 ? (entries[0] as PerformanceNavigationTiming).name : "";
    return typeof name === "string" ? name : "";
  } catch {
    return "";
  }
}

function handleRollback(url: string, prevUrl?: string): void {
  if (settings.defaultMode === "off") return;
  if (!isTopFrame()) return;
  // The push and the poll both ask for the same undo. Leaving twice aborts the first return
  // when it has just committed, and the worker then drops the offer to continue.
  if (!url || undoStarted) return;
  // Staleness guard (#774): a rollback queued for a previous page must not
  // execute after the tab moved on (stale in-flight delivery double-navigates
  // and strands the tab with its forward offer lost). Fragment-stripped, so a
  // same-document anchor jump cannot invalidate a legitimate rollback. Placed
  // here so both the push and the ns-check-rollback poll paths are covered.
  // Compared against the commit-time URL (#855): a quiet same-document query
  // push must not void a legitimate rollback the way a real navigation does.
  if (isStaleDelivery(url, location.href, currentCommittedHref() || undefined)) return;
  const referrerTarget = (() => {
    if (!document.referrer || document.referrer === location.href) return "";
    try {
      return new URL(document.referrer).toString();
    } catch {
      return "";
    }
  })();
  const target = prevUrl && prevUrl !== url ? prevUrl : referrerTarget;
  if (target && /^https?:\/\//i.test(target)) {
    try {
      undoStarted = true;
      chrome.runtime.sendMessage({ type: "ns-begin-rollback", returnUrl: target });
      chrome.runtime.sendMessage({ type: "ns-store-forward", url, returnUrl: target });
      notifyNavAllow();
      notifyAllowedTarget(target);
      window.setTimeout(() => {
        try {
          postToMain("ns-allow", { allowOpen: false, allowRedirect: true });
          location.replace(target);
        } catch {
          // ignore
        }
      }, 0);
      return;
    } catch {
      // ignore
    }
  }
  showRollbackPrompt(url);
}

function parseDestination(rawUrl: string | null | undefined): { href: string | null; host: string | null } {
  if (!rawUrl) return { href: null, host: null };
  try {
    // The browser resolves a relative URL against the base URL, which
    // `<base href>` can point at another origin (#900).
    const u = new URL(rawUrl, document.baseURI || location.href);
    return { href: u.toString(), host: u.hostname.toLowerCase() };
  } catch {
    return { href: null, host: null };
  }
}

function isInteractive(h: { tag: string; role?: string; hasOnClick?: boolean }): boolean {
  if (h.tag === "A" || h.tag === "BUTTON") return true;
  const role = (h.role ?? "").toLowerCase();
  if (role === "link" || role === "button") return true;
  return !!h.hasOnClick;
}

function isInteractiveElement(el: Element): boolean {
  const tag = el.tagName;
  if (tag === "A" || tag === "BUTTON") return true;
  const role = (el.getAttribute("role") ?? "").toLowerCase();
  if (role === "link" || role === "button") return true;
  return !!el.getAttribute("onclick");
}

function elementNameLength(el: Element): number {
  const text = (el.textContent ?? "").replace(/\s+/g, "");
  const aria = (el.getAttribute("aria-label") ?? "").trim();
  const title = (el.getAttribute("title") ?? "").trim();
  return Math.min(120, text.length + aria.length + title.length);
}

function isVisibleElement(el: Element): boolean {
  const rect = (el as HTMLElement).getBoundingClientRect?.();
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  const cs = window.getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
    return false;
  }
  const opacity = Number.parseFloat(cs.opacity);
  if (Number.isFinite(opacity) && opacity < 0.08) return false;
  return true;
}

function isLegitBlankAnchor(
  anchor: HTMLAnchorElement,
  ctx: { top: { tag: string; role?: string; hasOnClick?: boolean }; retargeted?: boolean },
  cds: number,
  reasonCodes: string[]
): boolean {
  if (cds >= CDS_SMART_BLOCK_THRESHOLD) return false;
  if (ctx.retargeted) return false;
  if (!isVisibleElement(anchor)) return false;
  if (elementNameLength(anchor) === 0) return false;
  if (!isInteractive(ctx.top) && !isInteractiveElement(anchor)) return false;
  for (const reason of reasonCodes) {
    if (RISKY_BLANK_REASONS.has(reason)) return false;
  }
  return true;
}

function getNrsBlockThreshold(mode: Mode): number {
  const base = mode === "strict" ? NRS_STRICT_BLOCK_THRESHOLD : NRS_BLOCK_THRESHOLD;
  return Math.max(30, Math.min(100, base + adaptiveAdjustment));
}

function tryOpenShadowRoot(el: Element): ShadowRoot | null {
  const open = own(el, "shadowRoot");
  if (open) return open;
  try {
    // chrome.dom API is available to MV3 content scripts without permissions
    // and reliably accesses shadow roots from the isolated world.
    return (globalThis as Record<string, unknown> as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } })
      .chrome?.dom?.openOrClosedShadowRoot?.(el) ?? null;
  } catch { return null; }
}

function findAnchorInShadowRoots(x: number, y: number): HTMLAnchorElement | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const sr = tryOpenShadowRoot(el);
    if (!sr) continue;
    const inner = sr.elementFromPoint(x, y);
    if (inner?.tagName === "A") return inner as HTMLAnchorElement;
    const anc = inner && own(inner, "closest")?.call(inner, "a");
    if (anc) return anc as HTMLAnchorElement;
    const first = sr.querySelector("a");
    if (first) return first as HTMLAnchorElement;
  }
  return null;
}

function findAnchorFromEvent(e: MouseEvent): HTMLAnchorElement | null {
  const path = e.composedPath?.() ?? [];
  for (const el of path) {
    if (el instanceof HTMLAnchorElement) return el;
    if (el instanceof Element && el.tagName === "A") return el as HTMLAnchorElement;
    // Cross-world fallback: shadow-internal elements in composedPath may not
    // pass instanceof checks from the extension's isolated world.
    if ((el as { nodeType?: number; tagName?: string })?.nodeType === 1 &&
        (el as { tagName?: string })?.tagName === "A")
      return el as unknown as HTMLAnchorElement;
  }
  const target = e.target as Element | null;
  const fromClosest = target && own(target, "closest").call(target, "a") as HTMLAnchorElement | null;
  if (fromClosest) return fromClosest;
  // Shadow DOM fallback: composedPath() may not pierce shadow roots in all
  // Chromium builds when called from the extension's isolated world.
  // Scan all elements at click coordinates for shadow roots containing anchors.
  return findAnchorInShadowRoots(e.clientX, e.clientY);
}

function allowOnce(url: string, target?: string, features?: string): void {
  notifyNavAllow();
  postToMain("ns-allow-once", { url });
  window.setTimeout(() => {
    try {
      window.open(url, target ?? "_blank", features);
    } catch {
      showToast({ message: "Heedline could not open the allowed navigation." });
    }
  }, 0);
}

function allowActionOnce(
  actionId?: string | null,
  url?: string,
  target?: string,
  features?: string,
  options?: { automatic?: boolean }
): void {
  if (actionId) {
    // An allowlisted action needs authority for its approved URL, not a tab-wide
    // rollback window. The MAIN-world release sends its own target grant too.
    if (options?.automatic && url) notifyAllowedTarget(url);
    else notifyNavAllow();
    postToMain("ns-allow-action", { id: actionId });
    return;
  }
  if (url) {
    allowOnce(url, target, features);
  }
}

async function allowAlways(
  siteKey: string,
  host: string,
  params: { actionId?: string | null; url?: string; target?: string; features?: string }
): Promise<void> {
  allowlist = await addAllowlistEntry(siteKey, host);
  appendEventSafely({ kind: "nav_allowlist_add", site: siteKey, destHost: host, url: location.href });
  allowActionOnce(params.actionId ?? null, params.url, params.target, params.features);
}

/**
 * After an "Allow once" click, check whether the user has now hit the smart
 * default threshold for this domain pair. If so, show a suggestion toast.
 */
function checkSmartDefaultSuggestion(sourceDomain: string, destDomain: string): void {
  void (async () => {
    try {
      const onCooldown = await isPairOnCooldown(sourceDomain, destDomain);
      if (onCooldown) return;

      // Don't suggest adding a pair already on the allowlist. After #307 a historical
      // always_allow outcome keeps counting toward the streak, so a pair the user
      // already made permanent (or re-allowed in options) could otherwise re-surface
      // the toast. Read the live allowlist (not the cached module copy) so an
      // options-page removal correctly re-enables the suggestion. (#315)
      const currentAllowlist = await getAllowlist();
      if (isAllowlisted(currentAllowlist, sourceDomain, destDomain)) return;

      const outcomes = await getPromptOutcomes();
      const suggestion = analyzeOutcomesForPair(outcomes, sourceDomain, destDomain);
      if (!suggestion) return;

      const displayDomain = getRegistrableDomain(destDomain) || destDomain;
      showToast({
        message: `You’ve allowed navigations to ${displayDomain} ${suggestion.allowCount} times. Always allow?`,
        actions: [
          {
            label: "Always Allow",
            onClick: () => {
              void (async () => {
                try {
                  await clearCooldown(sourceDomain, destDomain);
                  allowlist = await addAllowlistEntry(sourceDomain, destDomain);
                  appendEventSafely({
                    kind: "nav_allowlist_add",
                    site: sourceDomain,
                    destHost: destDomain,
                    url: location.href,
                  });
                } catch {
                  // ignore
                }
              })();
            },
          },
        ],
        onDismiss: () => {
          void setCooldown(sourceDomain, destDomain).catch(() => {});
        },
        timeoutMs: 0,
      });
    } catch {
      // Graceful degradation: don't break the main flow
    }
  })();
}

function showAllowPrompt(params: AllowPromptParams): void {
  if (params.outcomeFeatures && (params.target ?? "_blank") === "_blank") {
    recentLocalBlankPrompt = { params, shownAt: Date.now() };
  }
  const promptScore = params.promptScore ?? lastDebug?.cds ?? 0;
  const sourceDomain = siteKeyFromLocation();
  const destDomain = params.host ?? undefined;
  const outcomeFeatures = params.outcomeFeatures ?? {};
  const actions = [
    {
      label: "Allow once",
      onClick: () => {
        allowActionOnce(params.actionId, params.url, params.target, params.features);
        void appendPromptOutcome({
          domain: sourceDomain,
          ...(destDomain !== undefined ? { destDomain } : {}),
          type: "nav",
          score: promptScore,
          outcome: "allow_once",
          ...outcomeFeatures
        }).then(() => {
          if (destDomain) {
            checkSmartDefaultSuggestion(sourceDomain, destDomain);
          }
        }).catch(() => {});
      }
    }
  ];

  if (params.host) {
    actions.push({
      label: "Always allow",
      onClick: () => {
        appendOutcomeSafely({
          domain: sourceDomain,
          ...(destDomain !== undefined ? { destDomain } : {}),
          type: "nav",
          score: promptScore,
          outcome: "always_allow",
          ...outcomeFeatures
        });
        void allowAlways(sourceDomain, params.host as string, {
          ...(params.actionId !== undefined ? { actionId: params.actionId } : {}),
          ...(params.url !== undefined ? { url: params.url } : {}),
          ...(params.target !== undefined ? { target: params.target } : {}),
          ...(params.features !== undefined ? { features: params.features } : {})
        });
      }
    });
  }

  if (params.overlaySuppression) {
    actions.push({
      label: "Undo",
      onClick: params.overlaySuppression,
    });
  }

  appendEventSafely({
    kind: "nav_blank_prompt",
    site: sourceDomain,
    url: params.url,
    ...(params.host ? { destHost: params.host } : {}),
    // Local decisions carry their CDS/NRS codes (#867); MAIN-world interceptions
    // have no scorer decision behind them and stay reasonless.
    ...(outcomeFeatures.reasons ? { reasons: outcomeFeatures.reasons } : {}),
    ...(params.overlaySuppression ? { extra: { overlayAutoDismissed: true } } : {}),
  });

  showToast({
    message: `${params.title}${params.overlaySuppression ? " (overlay hidden)" : ""}: ${params.host ?? params.url}`,
    actions,
    // Coalesce a burst of blocked-nav prompts (ad-heavy / malicious-popup pages)
    // into the count pill so the user is not forced to act on each. The blocked
    // navigation stays blocked; the pill expands to the latest prompt's actions
    // if a popup was actually wanted.
    coalesce: !params.overlaySuppression,
    onDismiss: () => {
      appendOutcomeSafely({
        domain: sourceDomain,
        ...(destDomain !== undefined ? { destDomain } : {}),
        type: "nav",
        score: promptScore,
        outcome: "dismiss",
        ...outcomeFeatures
      });
    }
  });
}

if (chrome?.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "ns-rollback") return;
    if (!isTopFrame()) return;
    if (settings.defaultMode === "off") return;
    const url = typeof message.url === "string" ? message.url : "";
    const prevUrl = typeof message.prevUrl === "string" ? message.prevUrl : "";
    handleRollback(url, prevUrl);
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "ns-forward-offer") return;
    if (!isTopFrame()) return;
    if (settings.defaultMode === "off") return;
    const url = typeof message.url === "string" ? message.url : "";
    if (!url || !/^https?:\/\//i.test(url)) return;
    // Staleness guards (#774). Unlike ns-rollback, the tab is legitimately
    // NEVER at message.url when an offer arrives (it is at returnUrl, the page
    // we rolled back to), so a location==url check would kill every real
    // offer. Instead: ignore when already at the offered URL (fragment race
    // the SW's exact check missed), and when returnUrl is known but the tab
    // has moved on from it.
    if (!isStaleDelivery(url, location.href)) return;
    const returnUrl = typeof message.returnUrl === "string" ? message.returnUrl : "";
    if (returnUrl && isStaleDelivery(returnUrl, location.href)) return;
    showRollbackPrompt(url);
  });

  // DoubleClickjacking: delegate to dblclick_guard module for
  // ns-dblclick-child-closed and ns-dblclick-opener-nav-from-child.
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (!isTopFrame()) return;
    handleDblclickRuntimeMessage(message);
    // Reverse tabnabbing (#1172): lazy warn-only toast, kept out of the always-on chunk.
    // Direct import(): the research profile sits ~20 B under the cap, so no Promise.resolve
    // wrapper; a head-less document just fails this listener and shows no toast.
    if (message?.type === "ns-tabnab-warning" && settings.defaultMode !== "off") {
      reply(true);
      void import("./tabnab_warning").then(m => m.warn(message));
    }
  });

  // OAuth monitoring: delegate to oauth_monitor module for
  // ns-oauth-flow-update, ns-oauth-redirect-mismatch, ns-oauth-opener-manipulation.
  chrome.runtime.onMessage.addListener((message) => {
    if (!isTopFrame()) return;
    handleOAuthRuntimeMessage(message);
  });
}

if (chrome?.runtime?.sendMessage && isTopFrame()) {
  // -- Rollback polling --
  const run = (polls = 4, errorBudget = 3) => {
    chrome.runtime.sendMessage({ type: "ns-check-rollback" }, (resp) => {
      if (chrome.runtime.lastError) {
        if (errorBudget > 0) window.setTimeout(() => run(polls, errorBudget - 1), 200);
        return;
      }
      if (resp?.shouldRollback) {
        if (settings.defaultMode === "off") return;
        const url = typeof resp.entry?.url === "string" ? resp.entry.url : "";
        const prevUrl = typeof resp.prevUrl === "string" ? resp.prevUrl : "";
        handleRollback(url, prevUrl);
        return;
      }
      if (polls > 0) {
        window.setTimeout(() => run(polls - 1, errorBudget), 200);
      }
    });
  };

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", () => run(), { once: true });
  } else {
    run();
  }

  // -- Forward polling --
  const runForward = (retries = 1, errorBudget = 3) => {
    if (forwardCheckInFlight) return;
    if (forwardCheckTimer) {
      window.clearTimeout(forwardCheckTimer);
      forwardCheckTimer = 0;
    }
    forwardCheckInFlight = true;
    const inflightGuard = window.setTimeout(() => { forwardCheckInFlight = false; }, FORWARD_CHECK_INFLIGHT_TIMEOUT_MS);
    chrome.runtime.sendMessage({ type: "ns-check-forward", currentUrl: location.href }, (resp) => {
      window.clearTimeout(inflightGuard);
      forwardCheckInFlight = false;
      if (chrome.runtime.lastError) {
        if (errorBudget > 0) forwardCheckTimer = window.setTimeout(() => runForward(retries, errorBudget - 1), 200);
        return;
      }
      const status = typeof resp?.status === "string" ? resp.status : "";
      const url = typeof resp?.url === "string" ? resp.url : "";
      if (status === "offer" && url) {
        if (settings.defaultMode === "off") return;
        if (!/^https?:\/\//i.test(url)) return;
        showRollbackPrompt(url);
        return;
      }
      if (!resp && retries > 0) {
        forwardCheckTimer = window.setTimeout(() => runForward(retries - 1, errorBudget), 200);
      }
    });
  };

  window.addEventListener("pageshow", (event) => {
    handleChainInfoPageShow(event);
    runForward();
  });
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      runForward();
    }
  });

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", () => runForward(), { once: true });
  } else {
    runForward();
  }
}

// Enter in a form without a submit button makes no click, but is as much the person's own act.
let enterForm: { form: unknown; ts: number } | null = null;
addPersistentListener(window, "keydown", (e) => {
  if (!e.isTrusted || (e as KeyboardEvent).key !== "Enter") return;
  enterForm = { form: (e.composedPath()[0] as HTMLInputElement).form, ts: performance.now() };
});
addPersistentListener(window, "submit", (e) => {
  if (!e.isTrusted) return;
  const byEnter = enterForm?.form === e.target && performance.now() - enterForm.ts < 1000;
  enterForm = null;
  notifySubmit(byEnter);
});

// A middle click opens a tab for the person: that spends no earlier click (see sw.ts).
addPersistentListener(window, "auxclick", (e) => {
  if (!e.isTrusted || (e as MouseEvent).button !== 1) return;
  try {
    chrome.runtime.sendMessage({ type: "ns-own-tab", ts: Date.now() });
  } catch {
    // ignore
  }
});

addPersistentListener(
  window,
  "pointerdown",
  (e) => {
    if (!(e instanceof PointerEvent)) return;
    // Pointerdown is risk-correlation evidence only. Even a trusted down can be
    // cancelled or followed by page-script navigation, so it must not mint the
    // tab-wide SW rollback allowance before a trusted click is approved.
    if (!e.isTrusted) return;
    // A cold worker can miss the page's initial onCommitted event. Seed only
    // the top-tab rollback baseline here, including when a trusted down occurs
    // inside a child frame that can navigate the top context. ns-nav-context
    // grants no navigation authority and the worker ignores page-supplied URLs.
    notifyNavContext();
    lastDown = capturePointerDown(e);
    const token = makeToken({
      siteKey: siteKeyFromLocation(),
      frameKey: frameKey(),
      mode: settings.defaultMode,
      pointer: {
        x: e.clientX,
        y: e.clientY,
        button: e.button,
        ctrl: e.ctrlKey,
        shift: e.shiftKey,
        alt: e.altKey,
        meta: e.metaKey
      },
      cds: 0,
      reasonCodes: []
    });
    setActiveToken(token);
  }
);

addPersistentListener(
  window,
  "click",
  (e) => {
    if (!(e instanceof MouseEvent)) return;

    const isKeyboardActivation = e.isTrusted && e.detail === 0;
    // A recent trusted down remains risk-correlation evidence even when page
    // code synchronously dispatches the click: target/timing mismatches should
    // raise suspicion. It never grants authority; the current click's
    // `e.isTrusted` separately gates prompt suppression and every allowance.
    const downForClick =
      !isKeyboardActivation && lastDown && performance.now() - lastDown.ts < 1500
        ? lastDown
        : null;
    // The press, not the click: the page's clock may run a little ahead of the browser's (see sw.ts).
    const pressedAt = Date.now() - (downForClick ? performance.now() - downForClick.ts : 0);

    const ctx = (() => {
      if (isKeyboardActivation) {
        const path = e.composedPath?.() ?? [];
        const firstEl = path.find((p) => p instanceof Element) as Element | undefined;
        return buildKeyboardClickContext(firstEl ?? (e.target instanceof Element ? e.target : null));
      }
      const click = captureClick(e);
      return buildClickContextFromEvents({ down: downForClick, click });
    })();

    const cdsResult = computeCDS(ctx);
    const { cds, reasonCodes: cdsReasons } = cdsResult;
    const mode: Mode = settings.defaultMode;
    const pointer = isKeyboardActivation
      ? undefined
      : downForClick
        ? {
            x: downForClick.x,
            y: downForClick.y,
            button: downForClick.button,
            ctrl: downForClick.ctrl,
            shift: downForClick.shift,
            alt: downForClick.alt,
            meta: downForClick.meta
          }
        : {
            x: e.clientX,
            y: e.clientY,
            button: 0,
            ctrl: e.ctrlKey,
            shift: e.shiftKey,
            alt: e.altKey,
            meta: e.metaKey
          };

    const explicitNewTab = e.isTrusted && !!ctx.explicitNewTabIntent;
    const anchor = findAnchorFromEvent(e);
    const anchorTarget = (anchor?.target ?? "").toLowerCase();
    const isBlankAnchor = !!(anchor && anchorTarget === "_blank");
    // _top/_parent count as same-tab in the top frame so those navigations
    // join the silent-nav journal; child-frame semantics unchanged (#782).
    const isSameTabAnchor = !!(anchor && isSameTabTarget(anchorTarget, isTopFrame()));
    const parsed = anchor ? parseDestination(anchor.getAttribute("href") ?? anchor.href) : null;
    const isAllowed = parsed?.host
      ? isAllowlisted(allowlist, siteKeyFromLocation(), parsed.host)
      : false;

    const currentDownId = downForClick ? downForClick.ts : performance.now();
    if (currentDownId !== gestureDownId) {
      gestureDownId = currentDownId;
      gestureNavAttempts = 0;
    }
    gestureNavAttempts++;

    const siteRegDomain = getRegistrableDomain(siteKeyFromLocation());
    const destRegDomain = parsed?.host ? getRegistrableDomain(parsed.host) : null;
    const isCrossSite = !!(
      siteRegDomain &&
      destRegDomain &&
      siteRegDomain !== destRegDomain &&
      !areSameOrganization(siteRegDomain, destRegDomain)
    );

    const timeSincePointerdownMs = downForClick
      ? performance.now() - downForClick.ts
      : undefined;

    const userActivationActive = !!navigator.userActivation?.isActive;

    const dblClickHijack = isDoubleClickHijackActive();

    // Check both the registrable domain and the full hostname against the
    // bloom filter. Feeds may contain either form, and attackers may use
    // deep subdomains to evade registrable-domain-only checks.
    // In the top frame the filter is loaded locally for synchronous lookups.
    // Child frames skip loading and delegate to the SW asynchronously below.
    //
    // NOTE: In child frames, isKnownBadDomain() always returns false because
    // the bloom filter is not loaded locally. The +50 knownBadDomain NRS
    // factor is therefore absent. The async SW check below provides a
    // best-effort late warning but cannot retroactively block.
    const destHost = parsed?.host ?? null;
    const destDomainBad = isKnownBadDestination(destRegDomain, destHost);
    const topFrame = isTopFrame();
    const trustTier = resolveFrameNavigationTrustTier({
      isTopFrame: topFrame,
      destHost,
      destinationAllowlisted: isAllowed,
      knownBadDomain: destDomainBad,
    });

    const oauthRedirectMismatch = isOAuthRedirectMismatch();
    const oauthOpenerManip = isOAuthOpenerManipulation();
    const cfScore = getClickfixScoreForNRS();
    const jsBehaviorScore = getJsBehaviorScoreForNRS();
    const pushStateAbuse = isPushStateAbuseActive();

    // Sync best-effort anomaly score (uses in-memory sliding window only).
    // The authoritative async path runs after the decision is made.
    const navAnomalyScore = destHost ? getAnomalyScoreSync(destHost) : 0;

    const navCtx: NavigationContext = {
      isNewTabOrWindow: isBlankAnchor,
      isCrossSite,
      timeSincePointerdownMs,
      userActivationActive,
      multipleAttemptsInGesture: gestureNavAttempts > 1,
      destinationAllowlisted: isAllowed,
      explicitNewTabIntent: explicitNewTab,
      doubleClickHijackActive: dblClickHijack,
      knownBadDomain: destDomainBad,
      ...(() => {
        // Synchronous read only — never awaits the ns-get-chain-info reply.
        // Null here means the reply has not landed yet, so this evaluation
        // scores without the chain factors (accepted staleness, #389).
        const chain = getFreshChainInfo();
        if (chain && chain.depth >= 2) {
          return {
            redirectChainDepth: chain.depth,
            redirectViaKnownRedirector: chain.viaKnownRedirector,
            knownRedirectorHops: chain.knownRedirectorHops,
          };
        }
        return {};
      })(),
      oauthRedirectMismatch,
      oauthOpenerManipulation: oauthOpenerManip,
      clickfixScore: cfScore > 0 ? cfScore : undefined,
      pushStateAbuse,
      cspWeaknessScore: cachedCSPAnalysis?.score,
      domainRepeatOffender: cachedDomainRepeatOffender,
      navAnomalyScore: navAnomalyScore > 0 ? navAnomalyScore : undefined,
      jsBehaviorScore: jsBehaviorScore > 0 ? jsBehaviorScore : undefined,
      trustTier,
    };

    if (dblClickHijack) {
      const openerNavUrl = getDblclickOpenerNavUrl();
      appendEventSafely({
        kind: "dblclickjack_detected",
        site: siteKeyFromLocation(),
        url: openerNavUrl || location.href,
        destHost: (() => { try { return new URL(openerNavUrl || location.href, location.href).hostname; } catch { return location.hostname; } })(),
        // The same signal computeNRS scores as doubleClickHijackActive (#867).
        reasons: ["nrs_double_click_hijack"],
      });
    }

    const nrsResult = computeNRS(cdsResult, navCtx);
    const { nrs, reasonCodes, nrsFactors } = nrsResult;

    const token = makeToken({
      siteKey: siteKeyFromLocation(),
      frameKey: frameKey(),
      mode,
      pointer,
      cds,
      reasonCodes
    });
    setActiveToken(token);

    let decision: "allow" | "prompt" | "block" = "allow";
    const blockThreshold = getTierAdjustedBlockThreshold(getNrsBlockThreshold(mode), trustTier, nrsFactors);
    // Replay-grade feature snapshot (P5-C1 / #238). Built from LOCAL decision
    // scope here — `lastDebug` is only assigned below (after the branches), so
    // it would carry the previous click's data at the outcome call sites.
    const navFeatures: NavOutcomeFeatures = buildNavOutcomeFeatures({
      reasonCodes,
      nrsFactors,
      cds,
      navAnomalyScore,
      adaptiveAdj: adaptiveAdjustment,
      thresholdUsed: blockThreshold,
      ...(ctx ? { ctx } : {})
    });
    const smartAllowsBlank =
      mode === "smart" && e.isTrusted && !!anchor && isLegitBlankAnchor(anchor, ctx, cds, cdsReasons);
    const smartSuppressesBlankPrompt = shouldSuppressSmartBlankPrompt({
      mode,
      isBlankAnchor,
      isAllowed,
      explicitNewTab,
      cds,
      cdsReasons,
      nrs,
      nrsFactors,
      blockThreshold,
      pointerDownTrusted: downForClick?.trusted === true,
      clickTrusted: e.isTrusted,
      keyboardActivation: isKeyboardActivation,
      timeSincePointerdownMs,
      destHost,
      destHref: parsed?.href ?? null,
      sameOrganization: destHost === location.hostname ||
        !!(siteRegDomain && destRegDomain && areSameOrganization(siteRegDomain, destRegDomain)),
      oauthRedirectMismatch,
      oauthOpenerManipulation: oauthOpenerManip,
      trustTier,
    });

    const honestLink = nrs >= blockThreshold && isHonestLinkClick({
      mode,
      isTopFrame: topFrame,
      isTrusted: e.isTrusted,
      isSameTabAnchor,
      anchor,
      target: e.target,
      at: isKeyboardActivation ? null : { x: e.clientX, y: e.clientY },
      cdsReasons,
      nrsFactors,
    });

    if (mode !== "off") {
      const hasClickfix = cfScore > 0;
      const interceptBlank = isBlankAnchor && !isAllowed && !explicitNewTab &&
        !smartAllowsBlank && !smartSuppressesBlankPrompt;
      const blockSameTab = !isBlankAnchor && nrs >= blockThreshold && !honestLink;
      if (interceptBlank || blockSameTab) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const overlaySuppression = overlayCleanup?.suppressHighSeverityOverlayInPath(
          e.composedPath?.() ?? [],
          settings.autoDismissOverlays,
          anchor,
        ) ?? null;
        if (interceptBlank) {
          if (nrs >= blockThreshold) {
            decision = "block";
          } else {
            decision = "prompt";
          }
          // This branch has already prevented the navigation. Cleanup follows the
          // overlay classification, not whether NRS labelled the interception a
          // prompt or a block; real browser context can legitimately move the same
          // deceptive click across that decision threshold.
          if (parsed?.href) {
            const title = hasClickfix
              ? (decision === "block"
                ? "Blocked: navigation + fake dialog"
                : "Suspicious navigation + fake dialog detected")
              : decision === "block" ? "Blocked new tab" : "Suspicious new tab";
            const prompt = {
              title,
              url: parsed.href,
              host: parsed.host,
              target: "_blank",
              promptScore: nrs,
              outcomeFeatures: navFeatures,
              ...(overlaySuppression ? { overlaySuppression } : {}),
            } satisfies AllowPromptParams;
            if (/^https?:\/\//i.test(parsed.href) && parsed.host && !overlaySuppression) {
              // Reuse the exact-URL bridge correlation already used by the
              // injected prompt path. It suppresses a duplicate MAIN shadow
              // action without adding a second always-on correlation model.
              // Overlay-cleanup recovery remains on the legacy prompt until
              // its security-relevant Undo action moves extension-side too.
              recentLocalBlankPrompt = { params: prompt, shownAt: Date.now() };
              void import("./pending_navigation_decision")
                .then(({ default: showPendingBlankNavigationPrompt }) =>
                  showPendingBlankNavigationPrompt(prompt),
                )
                .catch(() => {
                  showToast({ message: "Heedline blocked a suspicious new tab." });
                });
            } else {
              showAllowPrompt(prompt);
            }
            // Suppress standalone ClickFix toast — unified prompt covers it
            if (hasClickfix) clickFixAlertedAt = Date.now();
          } else {
            const prefix = hasClickfix
              ? "Heedline blocked a new tab with fake dialog detected"
              : "Heedline blocked a suspicious new tab";
            showToast({
              message: buildPlainMessage(
                overlaySuppression ? `${prefix} and hid its overlay` : prefix,
                reasonCodes,
              ),
              ...overlayToastControls(overlaySuppression, !hasClickfix),
            });
            if (hasClickfix) clickFixAlertedAt = Date.now();
          }
        } else {
          decision = "block";
          appendEventSafely({
            kind: "nav_click_block",
            site: siteKeyFromLocation(),
            url: location.href,
            score: nrs,
            reasons: reasonCodes,
            ...(overlaySuppression ? { extra: { overlayAutoDismissed: true } } : {}),
          });
          appendOutcomeSafely({
            domain: siteKeyFromLocation(),
            ...(destHost ? { destDomain: destHost } : {}),
            type: "nav",
            score: nrs,
            outcome: "block",
            ...navFeatures
          });
          const blockPrefix = hasClickfix
            ? "Heedline blocked a deceptive click with fake dialog"
            : "Heedline blocked a deceptive click";
          showToast({
            message: buildPlainMessage(
              overlaySuppression ? `${blockPrefix} and hid the overlay` : blockPrefix,
              reasonCodes,
            ),
            ...overlayToastControls(overlaySuppression, !hasClickfix),
          });
          if (hasClickfix) clickFixAlertedAt = Date.now();
        }
      }
    }

    if (decision === "block") {
      sendIconUpdate("red", tabBlockCount + 1);
    } else if (decision === "prompt") {
      sendIconUpdate("yellow");
    }

    // A click on Heedline's own sign-in prompt, Cancel included, gives a frame nothing
    // and the page no longer time.
    const ownPrompt = (e.target as Element).id === "__sentinelsuite_cred_modal_host__";
    if (e.isTrusted && !topFrame) {
      frameClickAt = decision === "allow" && !ownPrompt
        ? performance.now()
        : -Infinity;
    }
    // A held click ends what an earlier click allowed: five seconds is long enough to click
    // twice. So does answering our own prompt: Cancel is a no, and an approval grants its own.
    if (e.isTrusted && (ownPrompt || decision !== "allow")) {
      notifyNavAllow(0, pressedAt);
      postToMain("ns-allow", {});
    }
    if (decision === "allow") {
      const silentNavEvent = e.isTrusted
        ? buildSilentNavEvent({
            destHref: parsed?.href,
            destHost,
            nrs,
            reasonCodes,
            nrsFactors,
            blockThreshold,
          })
        : null;
      if (e.isTrusted && parsed?.href && shouldQueueSameTabSilentCommit({
        isTopFrame: topFrame,
        isDocumentNavigation: silentNavEvent !== null,
        isSameTabAnchor,
        explicitNewTab
      })) {
        notifyAllowedTarget(parsed.href, NAV_TARGET_ALLOW_TTL_MS, silentNavEvent ?? undefined);
      }
      // A synthetic click may still be scored, but in an enforcing mode it
      // cannot create the broad tab/main-world windows that suppress rollback.
      // Otherwise a hostile page can dispatch pointerdown/click and self-
      // authorize its own navigation. Off is the explicit user-selected bypass,
      // so preserve its no-intervention contract for programmatic links too.
      // The tab-wide gesture/allow windows suppress the delayed page-initiated
      // redirect rollback for the whole tab. A trusted click in a hidden child
      // frame used to mint them and then drive `top.location.assign(...)`
      // through unchallenged (#593), so a child frame now needs an in-frame
      // navigation intent — an anchor href or a form submit — to inherit that
      // authority. The MAIN-world form allowance below is separately bound to
      // the declared action so it cannot authorize an unrelated form target;
      // main_guard.ts arms a same-task allowance only in the top frame (#864).
      const declaredFormAction = formSubmitIntentUrl(e.target, location.href, document.baseURI || location.href);
      if (grantsTabNavigationAuthority({
        isTopFrame: topFrame,
        isTrustedInput: e.isTrusted,
        mode,
        // A bare href is not enough: `href="#"` or `javascript:` resolves fine
        // and would let the deceptive layer declare an intent it never uses.
        // Only a real cross-document http(s) destination counts.
        hasInFrameNavigationIntent:
          isDocumentNavigationHref(parsed?.href, destHost, location.href) ||
          declaredFormAction !== null
      })) {
        notifyNavGesture(pressedAt);
        notifyNavAllow(ownPrompt ? NAV_ALLOW_TTL_MS : clickMs(), pressedAt);
      }
      if (e.isTrusted || mode === "off") {
        postToMain("ns-allow", {
          allowOpen: mode === "off" || explicitNewTab,
          allowRedirect: true,
          // A child frame's intercepted form submission may spend this
          // allowance only on the action declared by the clicked submit
          // control. Top-frame and Off-mode behavior remain unrestricted.
          restrictRedirectTarget: !topFrame && mode !== "off",
          ...(declaredFormAction ? { redirectTarget: declaredFormAction } : {}),
          // Lets the MAIN world recognise this as the follow-up for the click it
          // armed in the click's own task, so the gesture keeps one budget (#864).
          ...(ownPrompt ? {} : { gestureTs: e.timeStamp })
        });
      }

      // Same-tab candidates are persisted from the SW after the navigation
      // actually commits. A _blank anchor needs immediate logging because the
      // commit belongs to the newly opened child tab, not this opener tab.
      if (
        shouldLogImmediateSilentNav({
          mode,
          isTopFrame: topFrame,
          hasAnchor: !!anchor,
          isDocumentNavigation: silentNavEvent !== null,
          isBlankAnchor,
          isSameTabAnchor,
          explicitNewTab
        })
      ) {
        // Privacy: record the destination HOST only — never the full URL
        // (path/query can carry tokens/PII) — so the local log does not become a
        // browsing history. All of it stays local (D16); none is ever transmitted.
        appendImmediateSilentNav(silentNavEvent);
      }
    }

    lastDebug = {
      mode,
      decision,
      cds,
      nrs,
      blockThreshold,
      reasonCodes,
      nrsFactors,
      ctx,
      adaptiveAdj: adaptiveAdjustment,
      navAnomalyScore
    };
    refreshDebug();

    if (settings.debug) {
      console.debug("[NavSentinel] click", { decision, nrs, cds, reasonCodes, nrsFactors, ctx });
    }

    // --- Record domain profile (async, non-blocking) ---
    // Filter out the repeat-offender factor to prevent feedback loop:
    // recording it would bake +10 into totalNRS, inflating avgNRS and
    // making the domain a permanent repeat offender.
    // A link let through for its honest look is left out: its score would make the site a
    // repeat offender, and the same link would be blocked after a few visits.
    if (mode !== "off" && !honestLink) {
      const site = siteKeyFromLocation();
      const baseReasons = reasonCodes.filter(r => r !== "nrs_domain_repeat_offender");
      const baseNrs = Math.max(0, cachedDomainRepeatOffender ? nrs - 10 : nrs);
      void recordNavigation(site, baseNrs, baseReasons, blockThreshold)
        .then((risk) => { cachedDomainRepeatOffender = risk.isRepeatOffender; })
        .catch((err) => { console.warn("[NavSentinel] domain profile write failed:", err); });
    }

    // --- Record navigation anomaly profile (async, non-blocking) ---
    // Records the destination in the nav pattern profile and updates
    // the in-memory sliding window for burst detection.
    if (mode !== "off" && destHost) {
      void recordNavigationAnomaly(destHost)
        .catch((err) => { console.warn("[NavSentinel] nav anomaly write failed:", err); });
    }

    // --- Child-frame async reputation check ---
    // Child frames don't load the bloom filter locally to save memory.
    // If the synchronous path allowed the navigation and we have a
    // cross-site destination, ask the SW for a deferred reputation check.
    if (reputationEnabled && !isTopFrame() && decision === "allow" && destRegDomain && isCrossSite && mode !== "off") {
      void (async () => {
        try {
          const checks = [checkReputationViaMessage(destRegDomain)];
          if (destHost !== null && destHost !== destRegDomain) {
            checks.push(checkReputationViaMessage(destHost));
          }
          const results = await Promise.all(checks);
          const anyBad = results.some((r) => r.knownBad);
          const anyReady = results.some((r) => r.filterReady);
          if (!anyBad) {
            if (!anyReady && settings.debug) {
              console.debug("[NavSentinel] Child-frame reputation check: filter not ready in SW");
            }
            return;
          }
          // Destination is known-bad -- late async check from child frame.
          // The synchronous NRS path could not include the +50 knownBadDomain
          // factor because the bloom filter is not loaded in child frames.
          const host = destHost ?? destRegDomain;
          appendEventSafely({
            kind: "nav_reputation_late_warn",
            site: siteKeyFromLocation(),
            url: parsed?.href ?? location.href,
            destHost: host,
            reasons: ["late_async_child_frame"],
          });
          showToast({
            message: `Heedline warning: ${host} is a known malicious domain`,
            timeoutMs: 8000,
          });
        } catch {
          // Graceful degradation: SW unreachable
        }
      })();
    }
  }
);
