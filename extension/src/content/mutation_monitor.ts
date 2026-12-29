/**
 * DOM Mutation Monitoring module.
 *
 * Detects suspicious foreground overlays and post-load DOM manipulations:
 *   1. Opt-in bounded scan of foreground overlays present after DOM readiness
 *   2. Delayed overlay injection (position: fixed/absolute/sticky, large coverage, high z-index)
 *   3. Form action attribute changes, including submitter
 *      formaction/formmethod overrides (especially cross-domain)
 *   4. Password field injection into existing forms
 *   5. Suspicious iframe injection (hidden, tiny, or cross-domain)
 *
 * Design:
 * - Starts observation >2 seconds after load by default; opt-in automatic
 *   cleanup starts after 500ms so obstructing overlays are removed promptly
 * - Batches mutations with a 100ms debounce window
 * - Caps at 50 alerts per page to prevent memory bloat, of which the last 5 are
 *   RESERVED for scarce security-relevant signals so a flood of cheap alerts
 *   cannot be used to switch detection off (#413)
 * - Auto-disconnects after 5 minutes to save resources
 * - Recursively observes open shadow DOM roots as they appear (#97)
 *
 * Runs in the ISOLATED content script world.
 */

import { matchProviderHostSrc, type ProviderHostEntry } from "../shared/iframe_provider";
import type { findClickFixOverlay } from "./clickfix_detector";
import { queryPasswordInputs } from "./password_field";
import { isExtensionOwnedOverlayElement } from "./extension_owned_overlay";
import { composedParentElement, domAttribute, own } from "./dom_access";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MutationAlertType =
  | "overlay_detected"
  | "overlay_injected"
  | "form_action_changed"
  | "password_injected"
  | "suspicious_iframe";

export type MutationAlertSeverity = "low" | "medium" | "high";

export interface MutationAlert {
  type: MutationAlertType;
  severity: MutationAlertSeverity;
  element: Element;
  /** Bounded initial-scan batch; absent for ordinary mutation alerts. */
  elements?: Element[];
  details: string;
  timestamp: number;
}

export interface OverlayClassification {
  severity: MutationAlertSeverity;
  details: string;
}

export interface MutationMonitorOptions {
  /** Passed in, not imported: capture_isolated loads this module late and holds that code already. */
  findOverlay?: typeof findClickFixOverlay | undefined;
  /** Immediate, opt-in action lane. It is bounded independently of alert storage. */
  onOverlayCandidate?: ((alert: MutationAlert) => void) | undefined;
  /** Read lazily because settings can change while the monitor remains alive. */
  isOverlayCleanupActive?: (() => boolean) | undefined;
  /** Lets the owner repair its lifecycle state after the normal five-minute stop. */
  onAutoDisconnect?: (() => void) | undefined;
}

/** Chromium may expose shadow-path elements through a different JS realm. */
export function isHtmlElementLike(value: unknown): value is HTMLElement {
  if (value instanceof HTMLElement) return true;
  const candidate = value as {
    nodeType?: unknown;
    tagName?: unknown;
    style?: unknown;
    getBoundingClientRect?: unknown;
  } | null;
  return candidate?.nodeType === 1 &&
    typeof candidate.tagName === "string" &&
    candidate.style !== null &&
    typeof candidate.style === "object" &&
    typeof candidate.getBoundingClientRect === "function";
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_ALERTS = 50;

/**
 * Slots inside MAX_ALERTS that floodable alerts may never occupy, mirroring
 * `OutboundQueue`'s `reservedForScarce` (bridge_outbound.ts, #377/F2).
 *
 * Without a reservation the alert cap doubles as a SUPPRESSION ORACLE: a page
 * emits 50 cheap, benign-looking alerts (same-origin form-action churn, SPA
 * overlays), `alerts.length` sticks at MAX_ALERTS for the rest of the monitor's
 * lifetime — `alerts` only ever grows, and is reset solely by
 * `_resetMutationState` / `startMutationMonitor` — and every later detection is
 * skipped. The attacker then injects a credential form or a hostile iframe with
 * no signal at all. Registering post-cap shadow roots (#413) does not help on
 * its own, because the records those observers deliver hit the same gate.
 *
 * Reserving the tail means the FLOODABLE lane stops at
 * `FLOODABLE_ALERT_CAP` while the scarce lane keeps `RESERVED_SCARCE_ALERT_SLOTS`
 * of capacity for the signals an attacker actually wants hidden. (#413)
 */
const RESERVED_SCARCE_ALERT_SLOTS = 5;

/** Alert count past which only scarce (security-relevant) alerts are admitted. */
const FLOODABLE_ALERT_CAP = MAX_ALERTS - RESERVED_SCARCE_ALERT_SLOTS;

const DEBOUNCE_MS = 100;
const AUTO_DISCONNECT_MS = 5 * 60 * 1000; // 5 minutes
const MIN_OVERLAY_COVERAGE = 0.25;
const MIN_OVERLAY_ZINDEX = 100;
const TINY_IFRAME_PX = 10;
/** Maximum layout classifications performed by cleanup in one observer delivery. */
const OVERLAY_CLEANUP_CANDIDATES_PER_BATCH = 64;
/** Maximum prominent existing layers considered by one settle/scroll rescan. */
const OVERLAY_CLEANUP_RESCAN_LIMIT = 8;
const OVERLAY_CLEANUP_RESCAN_DELAY_MS = 150;
/**
 * Elements one existing-overlay scan may visit beyond the shallow ClickFix walk
 * (deep descendants and open shadow trees, newest-first). Each visit is one
 * computed-style read; only positioned high-z layers reach layout. (#564)
 */
const OVERLAY_DEEP_SCAN_NODE_LIMIT = 2000;

/**
 * Legitimate iframe providers to ignore (reCAPTCHA, analytics, ad frames, embeds).
 * Matched by the iframe src's parsed HOSTNAME at a registrable-suffix boundary
 * (host === entry.host or endsWith "." + entry.host), with an optional path prefix
 * for providers that share a host with non-embed content. This replaces the prior
 * unanchored substring regexes, which a spoofed src could satisfy by merely
 * embedding a provider name anywhere in the URL — e.g. evil.example/?u=hcaptcha.com
 * or attacker-cdn/recaptcha-badge.png (the same hostname-spoof class as #206). (#211)
 */
// Broader legit-iframe set (captcha providers + analytics/ads/social/embed hosts) — wider
// than clickfix's CAPTCHA_PROVIDERS by purpose. The two tables stay separate but share the
// matcher (matchProviderHostSrc), so the host/path validation logic cannot drift. Note the
// recaptcha.net/gstatic.com path-gating intentionally stays per-consumer; reconciling it is
// FP-sensitive (tightening here could flag a legit gstatic iframe) and out of scope. (#226)
const LEGIT_IFRAME_HOSTS: ProviderHostEntry[] = [
  { host: "google.com", pathPrefix: "/recaptcha" },
  { host: "recaptcha.net" },
  { host: "gstatic.com" },
  { host: "hcaptcha.com" },
  { host: "challenges.cloudflare.com" },
  { host: "funcaptcha.com" },
  { host: "arkoselabs.com" },
  { host: "googletagmanager.com" },
  { host: "google-analytics.com" },
  { host: "googlesyndication.com" },
  { host: "doubleclick.net" },
  { host: "youtube.com", pathPrefix: "/embed" },
  { host: "youtube-nocookie.com", pathPrefix: "/embed" },
  { host: "facebook.com", pathPrefix: "/plugins" },
  { host: "connect.facebook.net" },
  { host: "twitter.com", pathPrefix: "/widgets" },
  { host: "platform.twitter.com" },
  { host: "apis.google.com" },
  { host: "accounts.google.com" },
];

/**
 * Cookie consent banner patterns matched against element id + className.
 */
const COOKIE_CONSENT_PATTERNS: RegExp[] = [
  /cookie[-_]?consent/i,
  /cookie[-_]?banner/i,
  /cookie[-_]?notice/i,
  /onetrust/i,
  /cookiebot/i,
  /osano/i,
  /gdpr/i,
  /cc[-_]?banner/i,
  /consent[-_]?banner/i,
  /consent[-_]?modal/i,
];

/**
 * Chat widget patterns matched against element id + className.
 */
const CHAT_WIDGET_PATTERNS: RegExp[] = [
  /intercom/i,
  /drift/i,
  /crisp/i,
  /tawk/i,
  /zendesk/i,
  /tidio/i,
  /hubspot[-_]?chat/i,
  /livechat/i,
];

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let observer: MutationObserver | null = null;
let alertCallback: ((alert: MutationAlert) => void) | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMutations: MutationRecord[] = [];
const alerts: MutationAlert[] = [];
let pageHost: string = "";
let restoredOverlayAttributeBypass = new WeakSet<Element>();
let restoredOverlayCleanupExclusions = new WeakSet<Element>();
let initialOverlayAlerted = false;
let findOverlay: typeof findClickFixOverlay | null = null;
let overlayCleanupCallback: ((alert: MutationAlert) => void) | null = null;
let overlayCleanupActive: (() => boolean) | null = null;
let autoDisconnectCallback: (() => void) | null = null;
let observedDocument: Document | null = null;
let overlayRescanTimer: ReturnType<typeof setTimeout> | null = null;
let overlaySettleRescansRemaining = 0;

const observedShadowRoots = new WeakSet<ShadowRoot>();
const shadowObserversByHost = new Map<Element, MutationObserver>();

/**
 * Elements that have already emitted a scarce alert during this monitor lifetime.
 *
 * Below FLOODABLE_ALERT_CAP alerts are still emitted exactly as before, including
 * repeats. Remembering those elements nevertheless matters once the reserved tail
 * begins: a page must not be able to alert on the same five password inputs before
 * the boundary, flood to it, then remove/re-add those inputs to spend every reserved
 * slot and hide a genuinely new credential field. Reassigned — not cleared — on
 * reset, because a WeakSet has no clear(). (#413)
 */
let scarceAlertedElements = new WeakSet<Element>();

/**
 * Tracks original `action` attribute values for forms observed at startup.
 * Key: the form Element, Value: the original action string (or "" if absent).
 */
const originalFormActions = new WeakMap<Element, string>();

/**
 * Tracks original submitter-override values for buttons/inputs observed at
 * startup. A submitter `formaction` OVERRIDES the form action at submit time
 * with no `action`-attribute mutation, and `formmethod` can downgrade a POST
 * submission to GET (leaking credentials into the URL/query, history, and
 * server logs) — so both need the same baseline-and-alert treatment as the
 * form action itself. (#812)
 *
 * Key: the submitter Element, Value: the original attribute string (or "" if absent).
 */
const originalSubmitterFormactions = new WeakMap<Element, string>();
const originalSubmitterFormmethods = new WeakMap<Element, string>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Maximum characters of one page-derived URL interpolated into an alert
 * `details` string. Attribute values are unbounded — a multi-MB `action`
 * would otherwise flow verbatim into the event `extra`, and the single
 * `storage.local.set` write of the whole log array would fail quota, burn
 * all retries, and lose the entry, letting a page suppress its own
 * form-tampering telemetry. (#857)
 */
const MAX_DETAILS_URL_CHARS = 200;

/** Marker appended when `truncateUrlForAlertDetails` cuts a URL short. */
const TRUNCATED_URL_SUFFIX = "...(truncated)";

/**
 * Bound a page-derived URL for interpolation into an alert `details` string.
 * Realistic URLs pass through byte-identical; pathological ones are cut to
 * MAX_DETAILS_URL_CHARS plus an explicit truncation marker. (#857)
 */
export function truncateUrlForAlertDetails(url: string): string {
  if (url.length <= MAX_DETAILS_URL_CHARS) return url;
  return url.slice(0, MAX_DETAILS_URL_CHARS) + TRUNCATED_URL_SUFFIX;
}

function hostFromUrl(url: string): string | null {
  try {
    // Resolve against document.baseURI, not location.href: on pages with a
    // <base> element the browser resolves submission targets against the base
    // URL, and telemetry must classify the same target the browser navigates
    // to. Same-class fix as #650/#776/#778/#785/#791. (#843)
    return new URL(url, document.baseURI).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isCrossDomain(href: string): boolean {
  const h = hostFromUrl(href);
  if (!h) return false;
  return h !== pageHost;
}

function isLegitIframeSrc(src: string): boolean {
  // Host + segment-anchored path validation is shared with clickfix_detector via
  // matchProviderHostSrc so the two cannot drift; opaque/script schemes are rejected by it
  // (and handled separately by suspiciousIframeScheme). (#226, #211 R1)
  return matchProviderHostSrc(src, LEGIT_IFRAME_HOSTS);
}

// Opaque / script-bearing iframe URL schemes. An iframe injected after load with
// one of these runs attacker-controlled content (data:/blob: are their own
// opaque origin; javascript: executes in-page) but carries no hostname, so the
// cross-domain check (which keys off the URL host) never flags them.
const SUSPICIOUS_IFRAME_SCHEME_RE = /^(data|blob|javascript):/i;

function suspiciousIframeScheme(src: string): string | null {
  // Mirror how browsers sanitize a URL before parsing: strip ASCII tab/newline/CR
  // from ANYWHERE (so "da\tta:..." still resolves to data:), and trim LEADING
  // control/space chars (so "data:" or " data:" resolve to data:). Interior
  // spaces are NOT stripped — a space inside a would-be scheme makes it invalid,
  // so the browser treats e.g. "da ta:" as a relative URL and we must not flag it.
  let normalized = "";
  let trimmingLeading = true;
  for (const ch of src) {
    const code = ch.charCodeAt(0);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue; // tab / LF / CR, anywhere
    if (trimmingLeading && code <= 0x20) continue; // leading control / space
    trimmingLeading = false;
    normalized += ch;
  }
  const m = SUSPICIOUS_IFRAME_SCHEME_RE.exec(normalized);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Whether an alert may occupy one of the RESERVED_SCARCE_ALERT_SLOTS.
 *
 * Scarce = the once-per-attack signals a flood-then-inject page wants hidden,
 * AND cheap enough to detect without forcing layout (so the reserved lane costs
 * no `getComputedStyle` / `getBoundingClientRect`):
 *  - `password_injected`  credential capture appearing after load.
 *  - `suspicious_iframe`  hostile frame injected after load.
 *  - `form_action_changed` at HIGH severity only — a cross-domain action rewrite
 *    is the credential-redirect signal; same-origin rewrites are ordinary SPA
 *    churn and stay floodable. Submitter `formaction` rewrites share this
 *    type, so a cross-domain submitter rewrite is scarce by the same rule. (#812)
 *
 * Dynamic overlay alerts are deliberately NOT scarce: they require layout-bound
 * checks (`getComputedStyle` per element) the cap exists to bound, and they
 * cannot be classified without paying that cost. `overlay_detected` is the one
 * exception: it comes from an explicit, bounded page-settle/settings scan, so
 * admitting one result to the reserved tail cannot turn mutation churn into an
 * unbounded layout workload.
 *
 * Classification never changes WHAT counts as suspicious — no threshold moves,
 * every predicate is the pre-existing one — only WHEN an alert may still fire.
 */
function isScarceAlert(alert: MutationAlert): boolean {
  if (
    alert.type === "password_injected" ||
    alert.type === "suspicious_iframe" ||
    alert.type === "overlay_detected"
  ) {
    return true;
  }
  return alert.type === "form_action_changed" && alert.severity === "high";
}

function pushAlert(alert: MutationAlert): boolean {
  if (alerts.length >= MAX_ALERTS) return false;
  const scarce = isScarceAlert(alert);
  const alertElements = alert.elements ?? [alert.element];
  if (alerts.length >= FLOODABLE_ALERT_CAP) {
    // Reserved tail: scarce types only. An element that was already scarce-alerted
    // before the boundary has already supplied its security signal, so it cannot
    // later consume a tail slot by being re-added or re-mutated.
    if (!scarce) return false;
    if (alertElements.some((element) => scarceAlertedElements.has(element))) return false;
  }
  // Track scarce elements even before the boundary. This does not suppress any
  // pre-boundary alert; it only protects future reserved capacity from reuse.
  if (scarce) alertElements.forEach((element) => scarceAlertedElements.add(element));
  alerts.push(alert);
  try {
    alertCallback?.(alert);
  } catch {
    // A throwing alert handler must not abort the rest of the batch. (#770)
  }
  return true;
}

// ---------------------------------------------------------------------------
// Shadow DOM observation
// ---------------------------------------------------------------------------

const OBSERVE_CONFIG: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["action", "formaction", "formmethod", "type", "src", "srcdoc", "style", "class"],
};

function tryGetShadowRoot(el: Element): ShadowRoot | null {
  const open = own(el, "shadowRoot");
  if (open) return open;
  try {
    return (globalThis as Record<string, unknown> as {
      chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } }
    }).chrome?.dom?.openOrClosedShadowRoot?.(el) ?? null;
  } catch { return null; }
}

const SELF_HOST_PATTERN = /^__(?:navsentinel|sentinelsuite)_/;

function isNavSentinelHost(el: Element): boolean {
  const id = own(el, "id") ?? "";
  return SELF_HOST_PATTERN.test(id);
}

/**
 * Roots queued for observation by `observeShadowRoot`.
 *
 * Registration used to recurse (`observeShadowRoot` → `scanForShadowRoots` →
 * `observeShadowRoot`), so a page with a deeply nested `attachShadow` chain
 * threw `RangeError` inside `processBatch` and killed the rest of the batch
 * (#813). The drain below is an explicit worklist, so nesting depth can never
 * exhaust the call stack. A call that lands while a drain is already in
 * progress only enqueues; the running loop picks the root up.
 */
const pendingShadowRoots: ShadowRoot[] = [];
let drainingShadowRoots = false;

function observeShadowRoot(sr: ShadowRoot): void {
  pendingShadowRoots.push(sr);
  if (drainingShadowRoots) return;
  drainingShadowRoots = true;
  try {
    let current: ShadowRoot | undefined;
    while ((current = pendingShadowRoots.pop()) !== undefined) {
      if (observedShadowRoots.has(current)) continue;

      const host = current.host;
      if (isNavSentinelHost(host)) continue;

      observedShadowRoots.add(current);

      const shadowObs = new MutationObserver(onMutations);
      shadowObs.observe(current, OBSERVE_CONFIG);
      shadowObserversByHost.set(host, shadowObs);

      snapshotFormActions(current);
      snapshotSubmitterOverrides(current);

      const nested = current.querySelectorAll("*");
      for (let i = 0; i < nested.length; i++) {
        const child = tryGetShadowRoot(nested[i]!);
        if (child) pendingShadowRoots.push(child);
      }
    }
  } finally {
    drainingShadowRoots = false;
  }
}

function scanForShadowRoots(root: Element | ShadowRoot | Document): void {
  const elements = root.querySelectorAll("*");
  for (let i = 0; i < elements.length; i++) {
    const sr = tryGetShadowRoot(elements[i]!);
    if (sr) observeShadowRoot(sr);
  }
}

function checkAndObserveShadowRoot(el: Element): void {
  const sr = tryGetShadowRoot(el);
  if (sr) observeShadowRoot(sr);
}

// ---------------------------------------------------------------------------
// Detection: overlays
// ---------------------------------------------------------------------------

/**
 * Check if an element or its ancestors match any patterns in a list.
 * Tests against the concatenation of `id` and `className`.
 */
function matchesPatterns(el: Element, patterns: RegExp[], levels = 5): boolean {
  let current: Element | null = el;
  // Walk up to 5 ancestors to check for wrapper elements
  for (let depth = 0; current && depth < levels; depth++) {
    const id = own(current, "id") ?? "";
    const names = own(current, "className");
    const cls = typeof names === "string" ? names : "";
    const haystack = id + " " + cls;
    for (const pat of patterns) {
      if (pat.test(haystack)) return true;
    }
    current = own(current, "parentElement");
  }
  return false;
}

/**
 * Check if an element or its ancestors have dialog/modal ARIA roles.
 * Mirrors the logic in `dom_builder.ts:detectLegitModalBackdrop`.
 */
const DIALOG_SELECTOR =
  'dialog[open],[role="dialog" i],[role="alertdialog" i],[aria-modal="true" i]';

function hasDialogRole(el: Element): boolean {
  let current: Element | null = el;
  for (let depth = 0; current && depth < 5; depth++) {
    if (own(current, "matches").call(current, DIALOG_SELECTOR)) return true;
    current = own(current, "parentElement");
  }
  return own(el, "querySelector").call(el, DIALOG_SELECTOR) !== null;
}

/**
 * Determine if an overlay-like element is likely benign (cookie banner,
 * chat widget, SPA modal with proper ARIA roles). Returns null if not
 * benign, or a reason string if the element should be downgraded to 'low'.
 */
function getBenignOverlayReason(el: Element): string | null {
  if (hasDialogRole(el)) return "dialog_role";
  if (matchesPatterns(el, COOKIE_CONSENT_PATTERNS)) return "cookie_consent";
  if (matchesPatterns(el, CHAT_WIDGET_PATTERNS)) return "chat_widget";
  return null;
}

/**
 * Classify one overlay-shaped element using the same policy for mutation alerts
 * and interaction-correlated cleanup. Returning metadata rather than mutating
 * the page keeps detection and the optional cleanup action separate.
 */
export function classifyOverlayElement(el: Element): OverlayClassification | null {
  // Only check elements that could plausibly be overlays
  if (!isHtmlElementLike(el) || isExtensionOwnedOverlayElement(el)) return null;

  const cs = getComputedStyle(el);
  const pos = cs.position;
  if (pos !== "fixed" && pos !== "absolute" && pos !== "sticky") return null;
  if (cs.display === "none" || cs.visibility === "hidden") return null;

  const z = cs.zIndex === "auto" ? 0 : Number.parseInt(cs.zIndex, 10);
  if (!Number.isFinite(z) || z < MIN_OVERLAY_ZINDEX) return null;

  const rect = own(el, "getBoundingClientRect").call(el);
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  const vw = Math.max(window.innerWidth, 1);
  const vh = Math.max(window.innerHeight, 1);
  const coverage = (rect.width * rect.height) / (vw * vh);
  if (coverage < MIN_OVERLAY_COVERAGE) return null;

  // Check for benign overlays (cookie banners, chat widgets, ARIA dialogs).
  // These are downgraded to 'low' severity instead of suppressed entirely,
  // so we can still learn from them in telemetry.
  const benignReason = getBenignOverlayReason(el);
  const severity: MutationAlertSeverity = benignReason ? "low" : "high";
  const suffix = benignReason ? ` (downgraded: ${benignReason})` : "";

  return {
    severity,
    details: `Overlay detected: position=${pos}, z-index=${z}, coverage=${(coverage * 100).toFixed(1)}%${suffix}`,
  };
}

function isCleanupLaneActive(): boolean {
  if (!overlayCleanupCallback) return false;
  try {
    return overlayCleanupActive?.() ?? true;
  } catch {
    return false;
  }
}

function emitOverlayCleanupCandidate(
  element: Element,
  classification: OverlayClassification,
  type: "overlay_detected" | "overlay_injected",
  elements?: Element[],
): void {
  if (!isCleanupLaneActive() || classification.severity !== "high") return;
  const eligible = (elements ?? [element])
    .filter((candidate) => !restoredOverlayCleanupExclusions.has(candidate));
  if (eligible.length === 0) return;
  try {
    overlayCleanupCallback?.({
      type,
      severity: "high",
      element: eligible[0]!,
      ...(elements ? { elements: eligible } : {}),
      details: classification.details,
      timestamp: Date.now(),
    });
  } catch {
    // A throwing cleanup handler must not abort detection or rescan scheduling. (#770)
  }
}

function collectForegroundOverlays(
  doc: Document,
  limit: number,
): { elements: Element[]; details: string } {
  const elements: Element[] = [];
  let details = "";
  while (elements.length < limit) {
    const element = findOverlay?.(doc, (candidate) => {
      if (elements.includes(candidate)) return false;
      if (restoredOverlayCleanupExclusions.has(candidate)) return false;
      try {
        const classification = classifyOverlayElement(candidate);
        if (classification?.severity !== "high") return false;
        if (!details) details = classification.details;
        return true;
      } catch {
        return false;
      }
    });
    if (!element) break;
    elements.push(element);
  }
  if (elements.length < limit) {
    const deepDetails = collectDeepForegroundOverlays(doc, elements, limit);
    if (!details) details = deepDetails;
  }
  return { elements, details };
}

/**
 * Deep candidates sit below wrappers the 5-level benign check may not reach,
 * and shadow content has no parentElement path to a cookie/chat/dialog host.
 * Walk the composed ancestor chain (assigned slot first, so slotted light DOM
 * inherits the shadow dialog around its slot; only for high-severity
 * candidates) so a layer inside a preserved container, an already-claimed
 * overlay, or an overlay the user restored with Undo is skipped.
 */
function isInsideBenignOrClaimedLayer(el: Element, claimed: readonly Element[]): boolean {
  for (let node = composedParentElement(el); node; node = composedParentElement(node)) {
    if (
      claimed.includes(node) ||
      restoredOverlayCleanupExclusions.has(node) ||
      own(node, "matches").call(node, DIALOG_SELECTOR) ||
      matchesPatterns(node, [...COOKIE_CONSENT_PATTERNS, ...CHAT_WIDGET_PATTERNS], 1)
    ) return true;
  }
  return false;
}

/**
 * Bounded worklist over deep static descendants and pre-existing shadow trees
 * that the shallow ClickFix walk skips, in reverse document order (newest /
 * frontmost-looking first). A shadow tree is walked as soon as its host is
 * reached so the node budget covers it in composed order.
 */
function collectDeepForegroundOverlays(
  doc: Document,
  elements: Element[],
  limit: number,
): string {
  let details = "";
  let visits = OVERLAY_DEEP_SCAN_NODE_LIMIT;
  const walks: TreeWalker[] = [];
  const walk = (root: Node): void => {
    const walker = doc.createTreeWalker(root, 1); // NodeFilter.SHOW_ELEMENT
    while (walker.lastChild()) { /* start at the last descendant */ }
    walks.push(walker);
  };
  walk(doc.body ?? doc.documentElement ?? doc);
  while (walks.length > 0 && visits-- > 0 && elements.length < limit) {
    const walker = walks[walks.length - 1]!;
    const el = walker.currentNode as Element;
    if (!walker.previousNode()) walks.pop();
    if (el.nodeType !== 1) continue;
    try {
      const shadow = tryGetShadowRoot(el);
      if (shadow && !isNavSentinelHost(el) && !isExtensionOwnedOverlayElement(el)) walk(shadow);
      if (elements.includes(el) || restoredOverlayCleanupExclusions.has(el)) continue;
      const classification = classifyOverlayElement(el);
      if (classification?.severity !== "high" || isInsideBenignOrClaimedLayer(el, elements)) continue;
      elements.push(el);
      details ||= classification.details;
    } catch {
      // A hostile/custom element must not abort the rest of the bounded walk.
    }
  }
  return details;
}

/**
 * Classify one prominent foreground overlay that already exists when the
 * opt-in baseline arms. The candidate walk starts with ClickFix's (open
 * dialogs, direct body children, one framework-wrapper level), then fills any
 * remaining slots from a bounded deep/shadow walk (#564). Both are capped, so
 * the opt-in scan never forces layout across an arbitrarily large DOM.
 */
export function scanExistingForegroundOverlay(doc: Document): boolean {
  if (!observer) return false;

  const { elements, details } = collectForegroundOverlays(
    doc,
    RESERVED_SCARCE_ALERT_SLOTS,
  );
  if (!elements.length) return false;

  const alert: MutationAlert = {
    type: "overlay_detected",
    severity: "high",
    element: elements[0]!,
    elements,
    details,
    timestamp: Date.now(),
  };
  emitOverlayCleanupCandidate(
    alert.element,
    { severity: alert.severity, details: alert.details },
    "overlay_detected",
    elements,
  );
  // Alert storage remains one-shot, while the independently bounded cleanup
  // lane may be requested again after an opt-out/opt-in cycle.
  if (initialOverlayAlerted) return false;
  const emitted = pushAlert(alert);
  if (emitted) initialOverlayAlerted = true;
  return emitted;
}

/**
 * Skip the next processed style/class batch for an overlay that the user has
 * explicitly restored. The cleanup's own inline-style restoration would
 * otherwise look like a fresh hostile reveal and immediately undo Undo. The
 * attribute exemption is consumed by one observer batch; automatic cleanup
 * continues to honor the user's exact-node Undo until a later intercepted click
 * or setting cycle makes that node eligible again.
 */
export function bypassNextRestoredOverlayAttributeBatch(el: Element): void {
  restoredOverlayAttributeBypass.add(el);
  restoredOverlayCleanupExclusions.add(el);
}

/** A later intercepted click makes an explicitly restored node eligible again. */
export function resumeOverlayCleanupForElement(el: Element): void {
  restoredOverlayCleanupExclusions.delete(el);
}

export function isOverlayCleanupCandidateEligible(el: Element): boolean {
  return !restoredOverlayCleanupExclusions.has(el);
}

/** A setting cycle starts a fresh cleanup session for the document. */
export function clearRestoredOverlayCleanupExclusions(): void {
  restoredOverlayCleanupExclusions = new WeakSet();
}

function checkOverlay(el: Element): void {
  const classification = classifyOverlayElement(el);
  if (!classification) return;

  pushAlert({
    type: "overlay_injected",
    severity: classification.severity,
    element: el,
    details: classification.details,
    timestamp: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Detection: form action changes
// ---------------------------------------------------------------------------

function snapshotFormActions(doc: Document | ShadowRoot): void {
  const forms = doc.querySelectorAll("form");
  for (let i = 0; i < forms.length; i++) {
    const form = forms[i]!;
    if (!originalFormActions.has(form)) {
      originalFormActions.set(form, domAttribute(form, "action") ?? "");
    }
  }
}

function checkFormActionChange(form: Element): void {
  if (own(form, "tagName") !== "FORM") return;

  const original = originalFormActions.get(form);
  if (original === undefined) {
    // First time seeing this form -- record its action, don't alert
    originalFormActions.set(form, domAttribute(form, "action") ?? "");
    return;
  }

  const current = domAttribute(form, "action") ?? "";
  if (current === original) return;

  const crossDomain = current ? isCrossDomain(current) : false;
  // Truncate AFTER the equality comparison above: two URLs differing only
  // past the cap are still a genuine change and must alert. (#857)
  const detail = crossDomain
    ? `Form action changed to cross-domain URL: "${truncateUrlForAlertDetails(current)}" (was "${truncateUrlForAlertDetails(original)}")`
    : `Form action changed: "${truncateUrlForAlertDetails(current)}" (was "${truncateUrlForAlertDetails(original)}")`;

  pushAlert({
    type: "form_action_changed",
    severity: crossDomain ? "high" : "medium",
    element: form,
    details: detail,
    timestamp: Date.now(),
  });
}

/**
 * Snapshot baseline submitter overrides alongside `snapshotFormActions`.
 * Every button/input is recorded — not just ones already carrying the
 * attributes — so a plain submitter gaining a hostile override post-load
 * alerts instead of silently becoming its own baseline. (#812)
 */
function snapshotSubmitterOverrides(doc: Document | ShadowRoot): void {
  const submitters = doc.querySelectorAll("button, input");
  for (let i = 0; i < submitters.length; i++) {
    const submitter = submitters[i]!;
    if (!originalSubmitterFormactions.has(submitter)) {
      originalSubmitterFormactions.set(submitter, submitter.getAttribute("formaction") ?? "");
    }
    if (!originalSubmitterFormmethods.has(submitter)) {
      originalSubmitterFormmethods.set(submitter, submitter.getAttribute("formmethod") ?? "");
    }
  }
}

function checkSubmitterFormactionChange(submitter: Element): void {
  if (submitter.tagName !== "BUTTON" && submitter.tagName !== "INPUT") return;

  const original = originalSubmitterFormactions.get(submitter);
  const current = submitter.getAttribute("formaction") ?? "";
  if (original === undefined) {
    // First time seeing this submitter -- record its override, don't alert
    originalSubmitterFormactions.set(submitter, current);
    return;
  }
  if (current === original) return;

  const crossDomain = current ? isCrossDomain(current) : false;
  // Truncate AFTER the equality comparison above: two URLs differing only
  // past the cap are still a genuine change and must alert. (#857)
  // The "Submitter formaction changed" prefix is load-bearing: the event-log
  // sanitizer redacts exactly this shape before persisting. (#902)
  const detail = crossDomain
    ? `Submitter formaction changed to cross-domain URL: "${truncateUrlForAlertDetails(current)}" (was "${truncateUrlForAlertDetails(original)}")`
    : `Submitter formaction changed: "${truncateUrlForAlertDetails(current)}" (was "${truncateUrlForAlertDetails(original)}")`;

  pushAlert({
    type: "form_action_changed",
    severity: crossDomain ? "high" : "medium",
    element: submitter,
    details: detail,
    timestamp: Date.now(),
  });
}

/**
 * Effective submission method for a submitter override, mirroring the
 * `isGetForm` fallback chain in main_guard.ts at the attribute level: a
 * present submitter formmethod wins, otherwise the owning form's method,
 * otherwise GET. (#812)
 */
function effectiveSubmitMethod(submitterMethod: string, form: Element | null): string {
  const raw = submitterMethod || (form && domAttribute(form, "method")) || "get";
  return raw.toLowerCase();
}

function checkSubmitterFormmethodChange(submitter: Element): void {
  if (submitter.tagName !== "BUTTON" && submitter.tagName !== "INPUT") return;

  const original = originalSubmitterFormmethods.get(submitter);
  const current = submitter.getAttribute("formmethod") ?? "";
  if (original === undefined) {
    // First time seeing this submitter -- record its override, don't alert
    originalSubmitterFormmethods.set(submitter, current);
    return;
  }
  if (current === original) return;

  // Only a POST-to-GET downgrade alerts: GET submissions leak credentials
  // into the URL/query, history, and server logs. Upgrades, lateral changes,
  // and case-only rewrites are not exfil signals. The comparison is over the
  // EFFECTIVE method, so a formmethod added to (or removed from) a submitter
  // on a POST form is still judged against the POST it overrides. (#812)
  const owner = submitter as HTMLButtonElement | HTMLInputElement;
  const form = owner.form ?? submitter.closest("form");
  const wasPost = effectiveSubmitMethod(original, form) === "post";
  const nowGet = effectiveSubmitMethod(current, form) === "get";
  if (!wasPost || !nowGet) return;

  // Both sides are pinned to 3-4 chars by the post/get comparisons above (or
  // empty, deferring to the form), so no #857-style truncation is needed.
  pushAlert({
    type: "form_action_changed",
    severity: "medium",
    element: submitter,
    details: `Submitter formmethod downgraded from POST to GET (was "${original}", now "${current}")`,
    timestamp: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Detection: password field injection
// ---------------------------------------------------------------------------

function checkPasswordInjection(el: Element): void {
  if (el.tagName !== "INPUT") return;
  const input = el as HTMLInputElement;
  if (input.type !== "password") return;

  // Check if this password field was added inside an existing form
  const parentForm = input.closest("form");
  const detail = parentForm
    ? "Password field injected into existing form after page load"
    : "Password field injected into page after page load";

  pushAlert({
    type: "password_injected",
    severity: "high",
    element: el,
    details: detail,
    timestamp: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Detection: suspicious iframes
// ---------------------------------------------------------------------------

/**
 * @param includeLayoutChecks  When false, the two layout-forcing reason checks
 *   (`getComputedStyle` for display/visibility and `getBoundingClientRect` for
 *   the tiny-iframe test) are skipped, leaving only the attribute-derived
 *   reasons (opaque/script scheme, cross-domain src, srcdoc). Used by the
 *   reserved scarce lane, which must stay free of layout work. The resulting
 *   reasons are a strict SUBSET of the full check's — no threshold is lowered
 *   and no new alert class is introduced. (#413)
 */
function checkSuspiciousIframe(el: Element, includeLayoutChecks = true): void {
  if (el.tagName !== "IFRAME") return;
  const iframe = el as HTMLIFrameElement;
  const src = iframe.getAttribute("src") ?? "";
  const hasSrcdoc = iframe.hasAttribute("srcdoc");

  // Resolve the opaque/script scheme (data:/blob:/javascript:) FIRST. Its payload
  // is fully attacker-controlled, so it must NEVER be whitelisted by the legit-src
  // allowlist; isLegitIframeSrc now only accepts http(s) provider hostnames, but
  // checking the scheme first keeps that guarantee explicit and defensive.
  const scheme = src ? suspiciousIframeScheme(src) : null;
  const srcIsLegit = src !== "" && !scheme && isLegitIframeSrc(src);

  // A legitimate src with NO srcdoc is safe. But per the HTML spec srcdoc renders
  // OVER src (src is only a fallback), so a legit src paired with a malicious
  // srcdoc must still be inspected — don't short-circuit when srcdoc is present.
  if (srcIsLegit && !hasSrcdoc) return;

  const reasons: string[] = [];

  // Rendering checks apply regardless of src legitimacy.
  if (includeLayoutChecks) {
    const cs = getComputedStyle(iframe);
    if (cs.display === "none") reasons.push("display:none");
    if (cs.visibility === "hidden") reasons.push("visibility:hidden");

    const rect = iframe.getBoundingClientRect();
    if (rect && rect.width < TINY_IFRAME_PX && rect.height < TINY_IFRAME_PX && rect.width >= 0 && rect.height >= 0) {
      reasons.push(`tiny (${Math.round(rect.width)}x${Math.round(rect.height)})`);
    }
  }

  // Opaque/script-scheme src (data:/blob:/javascript:) has no hostname so
  // isCrossDomain can't flag it, but an injected one runs attacker-controlled
  // content. Flagged unconditionally (never exempted by the legit-src allowlist).
  // (Trade-off: a legitimate post-load data:/blob: preview iframe is also
  // flagged; acceptable for a medium informational alert since injecting such an
  // iframe after load is uncommon.)
  if (scheme) {
    reasons.push(`${scheme}-scheme src`);
  } else if (!srcIsLegit && src && isCrossDomain(src)) {
    // Cross-domain src (only meaningful for host-bearing, non-legit URLs).
    reasons.push(`cross-domain src: ${src}`);
  }

  // srcdoc runs attacker-provided inline HTML in an opaque origin with no src to
  // scheme-check — the same content-injection vector as a data: iframe. Checked
  // independently of the legit-src short-circuit above. (Trade-off: legitimate
  // post-load srcdoc usage exists — sandboxed previews, rich-text/email
  // renderers, code playgrounds — so this is a medium informational alert, not a
  // block; tracked for a possible benign-srcdoc allowlist if it proves noisy.)
  if (hasSrcdoc) {
    reasons.push("srcdoc (inline HTML)");
  }

  if (reasons.length === 0) return;

  pushAlert({
    type: "suspicious_iframe",
    severity: "medium",
    element: el,
    details: `Suspicious iframe injected: ${reasons.join(", ")}`,
    timestamp: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Mutation processing
// ---------------------------------------------------------------------------

/**
 * Register (and recursively observe) any shadow roots on a newly added node or
 * its descendants.
 *
 * Split out of `processAddedNode` and run UNCONDITIONALLY — outside the alert
 * cap — because this is the only path that attaches an observer to a shadow root
 * that appears after start. While it sat behind the cap, a page could flood
 * MAX_ALERTS cheap benign alerts and then inject a credential form into a
 * freshly attached shadow root, which mutation_monitor would never see again for
 * the rest of its lifetime (until AUTO_DISCONNECT_MS / stopMutationMonitor).
 * Mirrors what #412 did for removed-node cleanup.
 *
 * Registration is only HALF the fix: records delivered by an observer registered
 * here still have to pass the alert-cap gate in `processBatch`. The other half is
 * RESERVED_SCARCE_ALERT_SLOTS — see `pushAlert` — which keeps detection capacity
 * available for the injected credential form itself. Neither half closes the
 * flood-then-inject bypass alone. (#413)
 *
 * Cost profile: registration itself is cheap WeakSet/Map work, and this walk is
 * the same `querySelectorAll("*")` over the added subtree that already ran for
 * every added node below the cap — no layout-forcing `getComputedStyle` /
 * `getBoundingClientRect` calls happen here. Those stay in `processAddedNode`,
 * which remains cap-gated. Traversal breadth is unchanged (the existing walk had
 * no depth/breadth cap of its own); the only recursion is via
 * `observeShadowRoot` → `scanForShadowRoots`, which is bounded by the
 * `observedShadowRoots` WeakSet guard.
 */
function discoverShadowRootsInAddedNode(node: Node): void {
  if (!(node instanceof Element)) return;

  checkAndObserveShadowRoot(node);

  const descendants = own(node, "querySelectorAll").call(node, "*");
  for (let i = 0; i < descendants.length; i++) {
    checkAndObserveShadowRoot(descendants[i]!);
  }
}

/**
 * Scan a newly added node (and its descendants) for alert-worthy content.
 *
 * @param scarceOnly  Run the RESERVED scarce lane instead of the full pass. The
 *   scarce lane makes ZERO layout-forcing calls: `checkOverlay` (a
 *   `getComputedStyle` on every added element, plus `getBoundingClientRect`) is
 *   skipped entirely, and `checkSuspiciousIframe` drops to its attribute-only
 *   reasons. What remains — `checkPasswordInjection` (tagName + `type` +
 *   `closest("form")`) and two selector walks — is the same traversal class as
 *   the unconditional `discoverShadowRootsInAddedNode` walk this node already
 *   pays, and strictly cheaper than it. So the reserve cannot be used to drive
 *   expensive scans: past FLOODABLE_ALERT_CAP the per-node cost DROPS, and past
 *   MAX_ALERTS all scanning stops as before.
 *
 *   Cost of the reserve, stated plainly: reaching MAX_ALERTS now requires
 *   RESERVED_SCARCE_ALERT_SLOTS genuine security-relevant alerts on distinct
 *   elements, which is itself the signal. A page that stops at
 *   FLOODABLE_ALERT_CAP keeps paying only the cheap lane.
 *
 *   Residual gap: `overlay_injected` is unavailable in the scarce lane, so a
 *   page that floods FLOODABLE_ALERT_CAP alerts and then injects a full-screen
 *   phishing overlay is still unseen by THIS module. Classifying that overlay
 *   requires exactly the layout work the cap exists to bound, so it is an
 *   accepted trade, not an oversight. (#413)
 */
function processAddedNode(node: Node, scarceOnly = false): void {
  if (!(node instanceof Element)) return;

  // Check the node itself
  if (!scarceOnly) checkOverlay(node);
  checkPasswordInjection(node);
  checkSuspiciousIframe(node, !scarceOnly);

  // Check descendants (e.g., a wrapper div containing a password field)
  const passwords = queryPasswordInputs(node);
  for (let i = 0; i < passwords.length; i++) {
    checkPasswordInjection(passwords[i]!);
  }

  const iframes = own(node, "querySelectorAll").call(node, "iframe");
  for (let i = 0; i < iframes.length; i++) {
    checkSuspiciousIframe(iframes[i]!, !scarceOnly);
  }
}

function disconnectShadowObserver(host: Element): void {
  // A host appearing in a removedNodes record has NOT necessarily left the DOM:
  // replacing a node with itself — replaceChild(host, host) / host.replaceWith(host)
  // — emits a single MutationRecord with the host in BOTH addedNodes and removedNodes
  // (WHATWG DOM "replace" algorithm), yet the host stays connected. The add-path runs
  // first and no-ops (root already observed), then the remove-path would tear the
  // observer down while the content is still live and visible. processBatch runs on the
  // debounce timer AFTER the whole synchronous mutation sequence, so isConnected here is
  // authoritative — only tear down observers for hosts that genuinely left the document.
  // Without this guard the recursion below would let one page JS call blind the monitor
  // for an entire nested shadow subtree (and even pre-recursion it silently killed the
  // host's own observer). Also covers a nested host re-parented into live DOM within the
  // debounce window. (#401 R1)
  // Iterative worklist instead of recursion: a hostile deeply-nested shadow
  // tree used to blow the call stack here, throwing RangeError out of
  // processBatch and dropping every later record in the batch (#813). Each
  // iteration preserves the original early-outs (a connected host, a host
  // without a registered observer, or a host without a live root contributes
  // no further work, exactly as the early returns did).
  const stack: Element[] = [host];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.isConnected) continue;
    const obs = shadowObserversByHost.get(current);
    if (!obs) continue;
    obs.disconnect();
    shadowObserversByHost.delete(current);
    const sr = tryGetShadowRoot(current);
    if (!sr) continue;
    observedShadowRoots.delete(sr);
    // Nested shadow hosts live inside this root, which the light-DOM
    // querySelectorAll walk in processRemovedNode cannot pierce — without this
    // descent their observers (and the strong Map references keeping the
    // detached elements alive) leak until the AUTO_DISCONNECT_MS timer (#401).
    // Cost is bounded: only hosts that actually had a registered observer pay
    // the shadow-root walk, and every observed nested host is in the Map, so
    // the worklist reaches arbitrarily deep observed nesting.
    const nested = sr.querySelectorAll("*");
    for (let i = 0; i < nested.length; i++) {
      stack.push(nested[i]!);
    }
  }
}

function processRemovedNode(node: Node): void {
  if (!(node instanceof Element)) return;

  // Fast path: this function only disconnects shadow observers, so with none
  // registered there is nothing to do — skip the O(subtree) querySelectorAll walk
  // entirely. This keeps the now-unconditional cleanup (#409) essentially free on
  // the common page that uses no shadow DOM. (#412 R2)
  if (shadowObserversByHost.size === 0) return;

  disconnectShadowObserver(node);

  const descendants = own(node, "querySelectorAll").call(node, "*");
  for (let i = 0; i < descendants.length; i++) {
    disconnectShadowObserver(descendants[i]!);
  }
}

/**
 * @param scarceOnly  Run the RESERVED scarce lane (see `processAddedNode`). The
 *   `style`/`class` → `checkOverlay` branch — the only layout-forcing one here —
 *   is skipped, and the iframe re-check drops to its attribute-only reasons.
 *   `checkFormActionChange` still runs: it is layout-free, it keeps the
 *   `originalFormActions` baselines accurate (dropping it would corrupt later
 *   comparisons), and `pushAlert` admits only its HIGH/cross-domain result into
 *   the reserve. (#413) `checkSubmitterFormactionChange` /
 *   `checkSubmitterFormmethodChange` likewise still run: both are layout-free
 *   attribute reads, and `pushAlert` admits only the HIGH/cross-domain
 *   submitter result into the reserve. (#812)
 */
function processAttributeChange(record: MutationRecord, scarceOnly = false): void {
  const target = record.target;
  if (!(target instanceof Element)) return;

  if (record.attributeName === "action") {
    checkFormActionChange(target);
  }

  if (record.attributeName === "formaction") {
    checkSubmitterFormactionChange(target);
  }

  if (record.attributeName === "formmethod") {
    checkSubmitterFormmethodChange(target);
  }

  if (record.attributeName === "type" && target.tagName === "INPUT") {
    const input = target as HTMLInputElement;
    if (input.type === "password") {
      pushAlert({
        type: "password_injected",
        severity: "high",
        element: target,
        details: "Input type changed to password after page load",
        timestamp: Date.now(),
      });
    }
  }

  if (
    (record.attributeName === "src" || record.attributeName === "srcdoc") &&
    target.tagName === "IFRAME"
  ) {
    // Re-check on srcdoc too, so a two-step inject-then-set-srcdoc can't evade.
    checkSuspiciousIframe(target, !scarceOnly);
  }

  // Style or class attribute changes on existing elements could create overlays.
  // An attacker can inject a benign element then toggle a class to reveal it
  // as a phishing overlay (e.g., el.classList.add("active")).
  if (!scarceOnly && (record.attributeName === "style" || record.attributeName === "class")) {
    checkOverlay(target);
  }
}

function processBatch(): void {
  debounceTimer = null;

  // Always drain the queue, even once the alert cap is reached: the old early
  // `return` here left pendingMutations growing unbounded (onMutations keeps
  // pushing) and, worse, skipped removed-node CLEANUP so shadow-observer
  // disconnects stopped until AUTO_DISCONNECT_MS. Removed-node cleanup
  // (#409/#412) and shadow-root discovery/registration for added nodes (#413)
  // run unconditionally, so a capped page cannot be blinded to shadow roots
  // attached after a flood. (#409)
  //
  // Detection runs in two lanes so the cap bounds cost without becoming a
  // suppression oracle (#413):
  //   alerts.length <  FLOODABLE_ALERT_CAP  full pass (incl. layout-forcing overlay scans)
  //   ... < MAX_ALERTS                      scarce lane: layout-free, reserved-slot alerts only
  //   >= MAX_ALERTS                         no detection, as before
  // pushAlert enforces the same boundary on admission, so a lane can never
  // emit an alert the reservation does not allow.
  // Each record is additionally guarded, so a throw on one hostile record
  // (poisoned DOM API, unexpected layout-read failure) cannot skip the rest
  // of the batch (#813).
  const batch = pendingMutations;
  pendingMutations = [];
  const bypassedOverlayTargets = new Set<Element>();

  for (const record of batch) {
    try {
      if (record.type === "childList") {
        for (let i = 0; i < record.addedNodes.length; i++) {
          const node = record.addedNodes[i]!;
          // Re-read alerts.length per node (not once per record): scanning one
          // node can itself reach a lane boundary, and the pre-#413 code broke out
          // of this loop at that point. Discovery must not break — it runs for
          // every added node regardless.
          if (alerts.length < MAX_ALERTS) {
            processAddedNode(node, alerts.length >= FLOODABLE_ALERT_CAP);
          }
          discoverShadowRootsInAddedNode(node);
        }
        for (let i = 0; i < record.removedNodes.length; i++) {
          processRemovedNode(record.removedNodes[i]!);
        }
      } else if (
        record.type === "attributes" &&
        (record.attributeName === "style" || record.attributeName === "class") &&
        record.target instanceof Element &&
        restoredOverlayAttributeBypass.has(record.target)
      ) {
        // Consume after the batch so suppression and restoration records that
        // coalesce into the same batch are both ignored for this exact element.
        bypassedOverlayTargets.add(record.target);
      } else if (record.type === "attributes" && alerts.length < MAX_ALERTS) {
        processAttributeChange(record, alerts.length >= FLOODABLE_ALERT_CAP);
      }
    } catch {
      // One hostile record must not skip the rest of the batch: a poisoned DOM
      // API on a custom element (or any unexpected layout-read throw) aborts
      // only this record, and detection continues with the next one. (#813)
    }
  }

  for (const target of bypassedOverlayTargets) {
    restoredOverlayAttributeBypass.delete(target);
  }
}

function inspectCleanupCandidate(
  element: Element,
  budget: { remaining: number },
): void {
  if (budget.remaining <= 0 || !isCleanupLaneActive()) return;
  if (restoredOverlayCleanupExclusions.has(element)) return;
  budget.remaining -= 1;
  try {
    const classification = classifyOverlayElement(element);
    if (classification) {
      emitOverlayCleanupCandidate(element, classification, "overlay_injected");
    }
  } catch {
    // A hostile/custom element must not abort the rest of the bounded batch.
  }
}

function inspectCleanupSubtree(
  node: Node,
  budget: { remaining: number },
): void {
  if (!isHtmlElementLike(node) || budget.remaining <= 0) return;
  inspectCleanupCandidate(node, budget);
  if (budget.remaining <= 0) return;

  // TreeWalker is lazy: unlike querySelectorAll it does not materialize an
  // arbitrarily large hostile subtree before the candidate cap can stop work.
  const walker = document.createTreeWalker(node, 1); // NodeFilter.SHOW_ELEMENT
  let descendant: Node | null;
  while (budget.remaining > 0 && (descendant = walker.nextNode())) {
    inspectCleanupCandidate(descendant as Element, budget);
  }
}

/**
 * Cleanup runs synchronously in the observer microtask, before the security
 * alert debounce and normally before paint. Its independent budget prevents an
 * alert flood from disabling cleanup without making mutation churn unbounded.
 */
function processOverlayCleanupRecords(records: MutationRecord[]): void {
  if (!isCleanupLaneActive()) return;
  const budget = { remaining: OVERLAY_CLEANUP_CANDIDATES_PER_BATCH };

  for (const record of records) {
    if (budget.remaining <= 0) break;
    if (record.type === "childList") {
      for (let index = 0; index < record.addedNodes.length && budget.remaining > 0; index += 1) {
        inspectCleanupSubtree(record.addedNodes[index]!, budget);
      }
    } else if (
      record.type === "attributes" &&
      (record.attributeName === "style" || record.attributeName === "class") &&
      isHtmlElementLike(record.target) &&
      !restoredOverlayAttributeBypass.has(record.target)
    ) {
      // Include descendants: toggling an ancestor class can reveal a child
      // without mutating the child itself.
      inspectCleanupSubtree(record.target, budget);
    }
  }
}

function runOverlayCleanupRescan(): void {
  overlayRescanTimer = null;
  const doc = observedDocument;
  if (!doc || !isCleanupLaneActive()) return;

  const { elements, details } = collectForegroundOverlays(
    doc,
    OVERLAY_CLEANUP_RESCAN_LIMIT,
  );
  if (elements.length > 0) {
    emitOverlayCleanupCandidate(
      elements[0]!,
      { severity: "high", details },
      "overlay_detected",
      elements,
    );
  }

  if (overlaySettleRescansRemaining > 0) {
    overlaySettleRescansRemaining -= 1;
    scheduleOverlayCleanupRescan(2000);
  }
}

function scheduleOverlayCleanupRescan(
  delayMs = OVERLAY_CLEANUP_RESCAN_DELAY_MS,
): void {
  if (!isCleanupLaneActive() || overlayRescanTimer !== null) return;
  overlayRescanTimer = setTimeout(runOverlayCleanupRescan, delayMs);
}

function onOverlayViewportSignal(): void {
  scheduleOverlayCleanupRescan();
}

function bindOverlayCleanupSignals(doc: Document): void {
  window.addEventListener("scroll", onOverlayViewportSignal, true);
  window.addEventListener("resize", onOverlayViewportSignal, true);
  doc.addEventListener("visibilitychange", onOverlayViewportSignal, true);
}

function unbindOverlayCleanupSignals(): void {
  window.removeEventListener("scroll", onOverlayViewportSignal, true);
  window.removeEventListener("resize", onOverlayViewportSignal, true);
  observedDocument?.removeEventListener("visibilitychange", onOverlayViewportSignal, true);
}

function onMutations(records: MutationRecord[]): void {
  processOverlayCleanupRecords(records);
  scheduleOverlayCleanupRescan();
  for (const r of records) {
    pendingMutations.push(r);
  }
  if (debounceTimer === null) {
    debounceTimer = setTimeout(processBatch, DEBOUNCE_MS);
  }
}

function scheduleAutoDisconnect(): void {
  disconnectTimer = setTimeout(() => {
    disconnectTimer = null;
    if (isCleanupLaneActive()) {
      // The ordinary security monitor remains time-bounded, but an explicit
      // cleanup opt-in must survive long-lived media pages and lazy scrolling.
      scheduleAutoDisconnect();
      return;
    }
    const onAutoDisconnect = autoDisconnectCallback;
    stopMutationMonitor();
    onAutoDisconnect?.();
  }, AUTO_DISCONNECT_MS);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Start monitoring the document for suspicious DOM mutations.
 *
 * @param doc   The Document to observe (usually `document`)
 * @param onAlert  Callback invoked for each new MutationAlert
 */
export function startMutationMonitor(
  doc: Document,
  onAlert: (alert: MutationAlert) => void,
  options: MutationMonitorOptions = {},
): void {
  // Prevent double-start
  if (observer || observedDocument) {
    stopMutationMonitor();
  }

  pageHost = location.hostname.toLowerCase();
  alertCallback = onAlert;
  findOverlay = options.findOverlay ?? null;
  overlayCleanupCallback = options.onOverlayCandidate ?? null;
  overlayCleanupActive = options.isOverlayCleanupActive ?? null;
  autoDisconnectCallback = options.onAutoDisconnect ?? null;
  observedDocument = doc;
  alerts.length = 0;
  scarceAlertedElements = new WeakSet();
  restoredOverlayAttributeBypass = new WeakSet();
  restoredOverlayCleanupExclusions = new WeakSet();
  initialOverlayAlerted = false;

  // Snapshot current form actions and submitter overrides so we can detect changes later
  snapshotFormActions(doc);
  snapshotSubmitterOverrides(doc);

  observer = new MutationObserver(onMutations);
  observer.observe(doc.documentElement, OBSERVE_CONFIG);

  // Scan existing DOM for shadow roots to observe
  scanForShadowRoots(doc);

  if (overlayCleanupCallback) {
    bindOverlayCleanupSignals(doc);
    overlaySettleRescansRemaining = 2;
    scheduleOverlayCleanupRescan(250);
  }

  // Auto-disconnect after 5 minutes
  scheduleAutoDisconnect();
}

/**
 * Stop the mutation monitor and clean up.
 */
export function stopMutationMonitor(): void {
  unbindOverlayCleanupSignals();
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  for (const [, obs] of shadowObserversByHost) {
    obs.disconnect();
  }
  shadowObserversByHost.clear();
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (disconnectTimer !== null) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }
  if (overlayRescanTimer !== null) {
    clearTimeout(overlayRescanTimer);
    overlayRescanTimer = null;
  }
  overlaySettleRescansRemaining = 0;
  pendingMutations = [];
  alertCallback = null;
  overlayCleanupCallback = null;
  overlayCleanupActive = null;
  autoDisconnectCallback = null;
  observedDocument = null;
}

/**
 * Return all alerts collected so far. The returned array is a snapshot copy.
 */
export function getMutationAlerts(): MutationAlert[] {
  return alerts.slice();
}

/**
 * Return the number of alerts collected so far (cheap for debug overlay).
 */
export function getMutationAlertCount(): number {
  return alerts.length;
}

/** Exposed for testing only. */
export function _resetMutationState(): void {
  stopMutationMonitor();
  alerts.length = 0;
  scarceAlertedElements = new WeakSet();
  restoredOverlayAttributeBypass = new WeakSet();
  restoredOverlayCleanupExclusions = new WeakSet();
  initialOverlayAlerted = false;
}

/** Exposed for testing only: number of live per-shadow-root observers. */
export function _getShadowObserverCountForTesting(): number {
  return shadowObserversByHost.size;
}

/** Exposed for testing only: number of records still queued for the next batch. */
export function _getPendingMutationCountForTesting(): number {
  return pendingMutations.length;
}

/**
 * Exposed for testing only: synchronously deliver records queued by the primary
 * observer through the same callback used in production. This avoids relying
 * on a DOM emulator's MutationObserver scheduling when tests use fake timers.
 */
export function _flushMutationObserverRecordsForTesting(): void {
  const records = observer?.takeRecords() ?? [];
  if (records.length > 0) {
    onMutations(records);
  }
}

/**
 * Exposed for testing only: feed synthetic MutationRecords through the same
 * batching path the real observer uses. Needed because happy-dom cannot emit the
 * spec-accurate single-record self-replace shape (host in BOTH addedNodes and
 * removedNodes while still connected) that the real-browser evasion relies on.
 */
export function _feedMutationRecordsForTesting(records: MutationRecord[]): void {
  onMutations(records);
}
