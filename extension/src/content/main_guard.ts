// RI-07: resolved by the bundler to `js_behavior_monitor.disabled.ts` (a no-op)
// unless the active release profile declares `capabilities.jsBehaviorInstrumentation`.
// Every committed profile leaves it false, so no release build links the fetch /
// XHR / sendBeacon / password-value prototype wrapping at all.
import {
  initJsBehaviorMonitor,
  jsBehaviorInstrumentationEnabled,
} from "@navsentinel/js-behavior-monitor";
import { OutboundQueue } from "./bridge_outbound";
import {
  coalesceKeyForMainGuardMessage,
  isMainGuardAlertType,
  isFloodableAlertType,
} from "./main_guard_alerts";
import { looksLikeCommand } from "./command_keywords";
import {
  anchorOpenIntentFor,
  applyIsolatedRedirectAllowance,
  armSameTaskRedirect,
  consumeRedirect,
  createRedirectAllowance,
  createBlockedActionIdAllocator,
  endSameTaskRedirect,
  enforceMapSizeCap,
  exhaustRedirectAllowance,
  isInPageLabel,
  looksSameSite,
  matchesAnchorOpenIntent,
  pruneTimestampWindow,
  resolveChildNavigable,
  resolveFormActionUrl,
  readCapturedAttribute,
  readCapturedClosest,
  readCapturedFormTarget,
  shouldEmitRapidPushState,
  type ChildNavigableView,
  type AnchorOpenIntent,
  type RedirectAllowanceLimits,
} from "./main_guard_helpers";
import {
  PUSHSTATE_GESTURE_WINDOW_MS,
  PUSHSTATE_RAPID_THRESHOLD,
  PUSHSTATE_RAPID_WINDOW_MS,
  MAX_PENDING_OUTBOUND,
  RESERVED_SCARCE_OUTBOUND_SLOTS,
} from "./main_guard_constants";
import { mainWorldNowMs as nowMs } from "./main_world_clock";
import type {} from "./main_world_natives";

const natives = globalThis.__navsentinelMainNatives!;
// No async/module-time fallback: page code may already have replaced the APIs.
if (!natives) throw new Error("Missing MAIN document-start natives");

const NS_SOURCE = "__navsentinel__";
// The same name is in uiGuardLoaderTemplate (scripts/content-loader-contract.mjs).
const BRIDGE_EVENT = "ns-main-port";
const OPEN_TTL_MS = 800;
const REDIRECT_TTL_MS = 1500;
const TARGET_NAV_TTL_MS = 10000;
const MAX_OPENS_PER_GESTURE = 1;
// #943: how long a trusted click on a link lets the page open
// that link's own destination with window.open().
const ANCHOR_OPEN_INTENT_TTL_MS = 1000;
const MAX_REDIRECTS_PER_GESTURE = 2;
const REDIRECT_LIMITS: RedirectAllowanceLimits = {
  ttlMs: REDIRECT_TTL_MS,
  maxPerGesture: MAX_REDIRECTS_PER_GESTURE,
  maxPendingFollowUps: 8,
};
// What a click allows lasts longer, for slow sites; Strict keeps the short time.
const CLICK_REDIRECT_LIMITS: RedirectAllowanceLimits = { ...REDIRECT_LIMITS, ttlMs: 5000 };
const ALLOW_ONCE_TTL_MS = 1200;
const BLOCKED_ACTION_TTL_MS = 5000;
// Hard cap on live blockedActions entries. The TTL-only prune evicts nothing within a 5s
// burst, so a tight loop of blocked window.open/location/form.submit calls would otherwise
// grow the Map unbounded (one closure per call). 256 is far above any legitimate count of
// pending blocked actions awaiting a user decision; over it, the oldest entry is evicted. (#301)
const MAX_BLOCKED_ACTIONS = 256;
const MAX_POPUP_INTENT_VIEWPORT_SHARE = 0.35;
const PROTOCOL_VERSION = 1;
// 800ms covers accessibility settings with wider double-click windows (up to 900ms+).
// Combined with window.open + opener.location correlation, FP risk from the wider
// window is minimal.
const DBLCLICK_WINDOW_MS = 800;
const OPENER_NAV_STALE_MS = 3000;

// PushState gating + pre-bridge buffer constants live in main_guard_constants.ts (a
// side-effect-free module) so the #377/F1 invariant test asserts against the SAME values
// the runtime uses. The gesture-branch emission bound derived from the three PUSHSTATE_*
// constants must stay within the priority OutboundQueue's scarce-signal reservation — that
// invariant is enforced in tests/main-guard-helpers.test.ts.
// Hard cap on the pushState timestamp buffer. In a synchronous flood every timestamp equals
// `now` so the window filter prunes nothing; we only need to know the count reached the rapid
// threshold, so cap the buffer just above it to bound memory + the per-call O(n) filter. (#302)
const PUSHSTATE_RAPID_CAP = PUSHSTATE_RAPID_THRESHOLD * 2;

let bridgePort: MessagePort | null = null;
/** The isolated loader listens on this same object, so an event here reaches it at once. */
let loaderPort: MessagePort;
let bridgeSession: string | null = null;
let bridgeOpen = false;
// Buffers messages produced before the isolated world opens the bridge. On overflow it keeps
// security-relevant alerts (never evicted by routine traffic) and the earliest
// of equal-priority messages — see bridge_outbound.ts for the rationale.
const pendingOutbound = new OutboundQueue(MAX_PENDING_OUTBOUND, RESERVED_SCARCE_OUTBOUND_SLOTS, natives.define);

function postToIsolated(type: string, payload?: Record<string, unknown>): void {
  if (!bridgePort || !bridgeSession || !bridgeOpen) {
    const message = { type, ...(payload !== undefined ? { payload } : {}) };
    pendingOutbound.enqueue(
      message,
      isMainGuardAlertType(type, natives),
      isFloodableAlertType(type, natives),
      coalesceKeyForMainGuardMessage(message),
    );
    return;
  }
  natives.post(bridgePort, {
    source: NS_SOURCE,
    type,
    v: PROTOCOL_VERSION,
    session: bridgeSession,
    ...(payload ?? {})
  });
}

function flushPendingOutbound(): void {
  const { items, dropped } = pendingOutbound.drain();
  for (let index = 0; index < items.length; index++) {
    const msg = items[index]!;
    postToIsolated(msg.type, msg.payload);
  }
  // Surface any drop through the (now-open) bridge so the isolated side can
  // record it in the trusted event log — not silently discarded in production.
  if (dropped > 0) {
    postToIsolated("ns-bridge-overflow", { dropped });
  }
}

let mode: "off" | "smart" | "strict" = "off";
// The mode arrives from the isolated world, which loads asynchronously and took
// more than ten seconds on a busy PC. Until then popups are held as in Smart
// mode, with no time limit: a page used to open its ad in that gap. If the mode
// turns out to be Off, the isolated world approves the held popups. Same-tab
// form posts are not held here, because sign-in pages submit one while loading,
// unless a frame is used to send the form of the page above (#1134). A frame's own
// form is reported to the worker instead, which can undo it (reportEarlySubmit).
let modeKnown = false;
let debug = false;

function syncJsBehaviorMonitor(): void {
  // Second, explicit gate on the same declared capability. The aliased module is
  // already a no-op when the capability is off; this keeps the "off" decision
  // readable at the call site and lets dead-code elimination drop the call.
  if (!jsBehaviorInstrumentationEnabled) return;
  initJsBehaviorMonitor({
    mode,
    debug,
    postSignal: postToIsolated,
  });
}

let openCount = 0;
let allowOnceRemaining = 0;
let allowOnceUntil = 0;
// URL the one-shot allowance is bound to. Without the binding, the first
// window.open inside the TTL window consumes the allowance regardless of
// destination, so a racing open can ride a user's Allow-once click (#851).
let allowOnceUrl = "";
let allowOpenUntil = 0;
// Form-submit allowance: the isolated world's grant plus the same-task arm (#864).
const redirectAllowance = createRedirectAllowance();
let sameTaskRedirectTimer = 0;
let popupIntentArmed = false;
let popupIntentClearTimer = 0;
// What the latest trusted click landed on, for new-window authority: nothing
// that asks for one (page background, text), an in-page control such as Play
// or Close, or another visible, named control.
let clickedControl: "none" | "in-page" | "control" = "none";
let anchorOpenIntent: AnchorOpenIntent | null = null;
let anchorOpenIntentEvent: MouseEvent | null = null;
let anchorOpenIntentPlain = false;

// --- DoubleClickjacking detection state ---
// Tracks the timestamp of the last window.open call from this page.
let lastWindowOpenTs = 0;
// Tracks opener.location writes observed from child windows.
let lastOpenerNavTs = 0;
let lastOpenerNavUrl = "";

// --- PushState gating state ---
/** Timestamp of the most recent trusted user gesture (pointerdown/click). */
let lastGestureTs = 0;
/** Timestamps of recent pushState/replaceState calls for rapid-fire detection. */
let pushStateTimestamps: number[] = [];
// Cooldown anchor so a sustained rapid-pushState burst emits at most one alert per window,
// not one per call (which would flood the priority bridge queue and drop ns-nav-blocked) (#302).
let lastRapidPushStateEmitAt = 0;

const allocateBlockedActionId = createBlockedActionIdAllocator();

const blockedActions = natives.map<
  string,
  {
    action: () => void;
    expiresAt: number;
    kind: string;
    url?: string;
    target?: string;
    features?: string;
  }
>();

type NavStatus = "allowed" | "blocked";

function recordNav(status: NavStatus, params: { kind: string; url?: string }): void {
  if (!debug) return;
  postToIsolated("ns-debug-nav-record", {
    status,
    kind: params.kind,
    url: params.url ?? "",
    ts: nowMs(),
  });
}

function markAllowance(params: {
  allowOpen: boolean;
  allowRedirect: boolean;
  restrictRedirectTarget?: boolean;
  redirectTarget?: string;
  gestureTs?: number;
}): void {
  const now = nowMs();
  openCount = 0;
  allowOpenUntil = params.allowOpen ? now + OPEN_TTL_MS : 0;
  applyIsolatedRedirectAllowance(
    redirectAllowance,
    now,
    {
      allowRedirect: params.allowRedirect,
      restrict: params.restrictRedirectTarget === true,
      target: typeof params.redirectTarget === "string" ? params.redirectTarget : "",
      ...(params.gestureTs !== undefined ? { gestureTs: params.gestureTs } : {}),
    },
    params.gestureTs !== undefined && isSmart() ? CLICK_REDIRECT_LIMITS : REDIRECT_LIMITS,
  );
}

function isOff(): boolean {
  return mode === "off";
}

function popupGuardOff(): boolean {
  return modeKnown && mode === "off";
}

function isSmart(): boolean {
  return mode === "smart" || (mode === "off" && !popupGuardOff());
}

function setAllowOnce(url?: string): void {
  allowOnceRemaining = 1;
  allowOnceUntil = nowMs() + ALLOW_ONCE_TTL_MS;
  allowOnceUrl = typeof url === "string" ? url : "";
}

function textLength(el: Element): number {
  // Include empty elements in the budget so text-free subtrees cannot hide unbounded work.
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ALL);
  let length = 0;
  let charsLeft = 65536;
  for (let nodesLeft = 4096; nodesLeft > 0 && charsLeft > 0; nodesLeft--) {
    const node = walker.nextNode();
    if (!node) break;
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = (node as Text).substringData(0, charsLeft); // never materialize an attacker-sized node
    for (let i = 0; i < text.length && charsLeft > 0; i++, charsLeft--) {
      if (!natives.test(/\s/, text[i]!) && ++length === 80) return length;
    }
  }
  // shortcut: names beyond the scan budgets may be missed; use explicit metadata for such controls.
  return length;
}

function attrLength(el: Element, name: string): number {
  const value = readCapturedAttribute(el, name, nativeGetAttribute);
  if (!value) return 0;
  return natives.min(value.length, 80);
}

function hasVisibleBox(el: Element): boolean {
  const rect = (el as HTMLElement).getBoundingClientRect?.();
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  const cs = window.getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
    return false;
  }
  const opacity = natives.parseFloat(cs.opacity);
  if (natives.finite(opacity) && opacity < 0.2) return false;
  return true;
}

/** Only for an element that hasVisibleBox. */
function looksLikeLargeOverlay(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width * rect.height >= innerWidth * innerHeight * MAX_POPUP_INTENT_VIEWPORT_SHARE;
}

function findPopupIntentSource(target: EventTarget | null): Element | null {
  if (!target || typeof (target as Node).nodeType !== "number") return null;
  if ((target as Node).nodeType !== Node.ELEMENT_NODE) return null;
  const el = target as Element;
  // Only a confirmed miss may arm: an unreadable ancestor is not "no anchor".
  if (readCapturedClosest(el, "a", nativeClosest) !== null) return null;
  // Walk outward like the original value-selector did (skipping non-matching
  // inputs), but compare `type` ASCII case-insensitively: the keyword is
  // enumerated, so `type="SUBMIT"` submits while `[type='submit']` misses it.
  // Programmatic on purpose — see findSubmitControl in nav_authority.ts. (#820)
  let current: Element | null = el;
  while (current) {
    const candidate = readCapturedClosest(current, "button, input", nativeClosest);
    if (!candidate) return null;
    if (natives.lower(candidate.tagName) === "button") return candidate;
    const typeAttr = readCapturedAttribute(candidate, "type", nativeGetAttribute);
    if (typeAttr === undefined) return null;
    const type = natives.lower(typeAttr ?? "");
    if (type === "button" || type === "submit") return candidate;
    current = candidate.parentElement;
  }
  return null;
}

function hasMeaningfulName(el: Element): boolean {
  return (
    attrLength(el, "aria-label") +
      attrLength(el, "title") +
      attrLength(el, "value") +
      attrLength(el, "alt") >
    0 || textLength(el) > 0
  );
}

/** Classify the control under a trusted click; see clickedControl. */
function classifyClickedControl(target: EventTarget | null): typeof clickedControl {
  try {
    const el = findPopupIntentSource(target) ??
      readCapturedClosest(target as Element, "a, [role='button']", nativeClosest);
    if (!el || !isSafePopupIntentSource(el)) return "none";
    const labels = [
      readCapturedAttribute(el, "aria-label", nativeGetAttribute),
      readCapturedAttribute(el, "title", nativeGetAttribute),
      readCapturedAttribute(el, "value", nativeGetAttribute),
      textLength(el) <= 32 ? nativeApply(nativeTextContent, el, []) : "",
    ];
    for (let index = 0; index < labels.length; index++) {
      if (isInPageLabel(natives.trim(labels[index] ?? ""), natives)) return "in-page";
    }
    return "control";
  } catch {
    return "none";
  }
}

/**
 * Whether the clicked control may open a window on this URL. Play and Close act
 * on the page, so they earn only their own site: ad scripts ride exactly those
 * clicks, because a visible button used to allow any one popup.
 */
function controlMayOpen(url: string | undefined): boolean {
  if (clickedControl !== "in-page") return clickedControl === "control";
  const resolved = url ? resolveAgainstBase(url) : null;
  if (resolved === null) return false;
  const host = natives.split(natives.split(natives.url(resolved).origin, "//")[1] ?? "", ":")[0]!;
  return looksSameSite(host, location.hostname, natives);
}

function looksLikePopupOpen(target?: string, features?: string): boolean {
  const normalizedTarget = natives.lower(natives.trim(target ?? ""));
  const normalizedFeatures = natives.lower(features ?? "");
  if (
    normalizedTarget !== "_self" &&
    normalizedTarget !== "_top" &&
    normalizedTarget !== "_parent"
  ) {
    return true;
  }
  return (
    natives.includes(normalizedFeatures, "popup") ||
    natives.includes(normalizedFeatures, "width=") ||
    natives.includes(normalizedFeatures, "height=")
  );
}

function isSafePopupIntentSource(el: Element): boolean {
  if (!hasVisibleBox(el) || !hasMeaningfulName(el)) return false;
  if (looksLikeLargeOverlay(el)) return false;
  return true;
}

function consumeOpenAllowance(url?: string | URL): "allow_once" | "allowed" | "none" {
  const now = nowMs();
  if (allowOnceRemaining > 0 && now <= allowOnceUntil) {
    // Strict match on the authorized URL (same fail-closed shape as the
    // redirect-target binding). A mismatch neither consumes nor burns the
    // allowance, so a racing open can't steal or void the user's grant (#851).
    if (allowOnceUrl !== "" && url !== undefined && `${url}` === allowOnceUrl) {
      allowOnceRemaining -= 1;
      return "allow_once";
    }
  }
  if (allowOpenUntil > 0 && now <= allowOpenUntil && openCount < MAX_OPENS_PER_GESTURE) {
    openCount += 1;
    return "allowed";
  }
  return "none";
}

function consumePopupIntentAllowance(url?: string, target?: string, features?: string): boolean {
  if (!isSmart()) return false;
  if (!popupIntentArmed || !controlMayOpen(url)) return false;
  if (!looksLikePopupOpen(target, features)) return false;
  if (openCount >= MAX_OPENS_PER_GESTURE) return false;

  popupIntentArmed = false;
  if (popupIntentClearTimer) {
    window.clearTimeout(popupIntentClearTimer);
    popupIntentClearTimer = 0;
  }
  openCount += 1;
  return true;
}

// #943: one-shot, bound to the clicked link's origin and path, new-window
// targets only. See AnchorOpenIntent in main_guard_helpers.ts.
//
// One tab per click, except that a _blank link cancelled only after the click
// still opens its own as well: the page's open REPLACES the link's own navigation, never
// adds to it. While the arming click is still dispatching, NavSentinel cancels
// that navigation itself; either way the open is allowed only if the click is
// still the trusted original and its navigation is verifiably cancelled.
// Without this, a page could keep the native navigation AND open a second tab (a
// popunder riding an ordinary link click). eventPhase, defaultPrevented and
// preventDefault are read through getters captured at startup, so an
// own-property spoof on the event cannot fake them; other MAIN-world reads
// (composedPath, instanceof) remain page-overridable (#896), but none of them
// can buy a second tab.
function consumeAnchorOpenIntent(url: string | undefined, target: string | undefined): boolean {
  if (!isSmart()) return false;
  if (openCount >= MAX_OPENS_PER_GESTURE) return false;
  const event = anchorOpenIntentEvent;
  // Resolve first: the match then compares absolute URLs, and an unresolvable
  // URL never matches.
  // An empty URL (about:blank) never matched a link's destination; keep it so.
  const resolved = url === undefined || natives.trim(url) === "" ? null : resolveAgainstBase(url);
  if (!event || resolved === null) return false;
  if (!matchesAnchorOpenIntent(anchorOpenIntent, nowMs(), resolved, target, resolved, natives)) return false;
  try {
    // isTrusted is an unforgeable own property, and re-dispatching the saved
    // event with dispatchEvent() makes it false: a later replay cannot pose as
    // the original click.
    if (!event.isTrusted) return false;
    if (nativeApply(nativeEventPhase, event, []) !== 0) nativeApply(nativePreventDefault, event, []);
    // After the click a page can still mark it cancelled, with the link's own move under way.
    else if (anchorOpenIntentPlain) return false;
    // Whatever the phase, allow the open only once the link's own navigation is
    // really cancelled. A passive listener silently ignores preventDefault().
    if (!nativeApply(nativeDefaultPrevented, event, [])) return false;
  } catch {
    return false;
  }
  anchorOpenIntent = null;
  anchorOpenIntentEvent = null;
  openCount += 1;
  return true;
}

function armPopupIntent(): void {
  popupIntentArmed = true;
  if (popupIntentClearTimer) {
    window.clearTimeout(popupIntentClearTimer);
  }
  popupIntentClearTimer = window.setTimeout(() => {
    popupIntentArmed = false;
    popupIntentClearTimer = 0;
  }, 0);
}

function maybeArmPopupIntent(
  event: MouseEvent | PointerEvent,
  options?: { keyboardOnly?: boolean }
): void {
  if (!isSmart() || !event.isTrusted) return;
  if (options?.keyboardOnly) {
    if (!(event instanceof MouseEvent) || event.detail !== 0) return;
  } else {
    if (event.button !== 0) return;
  }
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

  const source = findPopupIntentSource(event.target);
  if (!source) return;
  if (!isSafePopupIntentSource(source)) return;

  armPopupIntent();
}

function consumeRedirectAllowance(actionUrl: string | undefined): "allowed" | "none" {
  return consumeRedirect(redirectAllowance, nowMs(), actionUrl, REDIRECT_LIMITS) ? "allowed" : "none";
}

function pruneBlockedActions(): void {
  const now = nowMs();
  natives.mapEach(blockedActions, (entry, id) => {
    if (entry.expiresAt <= now) {
      natives.mapDelete(blockedActions, id);
    }
  });
}

function postBlocked(params: {
  id: string;
  kind: string;
  url?: string;
  target?: string;
  features?: string;
}): void {
  recordNav("blocked", params);
  if (debug) {
    console.debug("[NavSentinel] blocked", { ...params, mode, ts: nowMs() });
  }
  postToIsolated("ns-nav-blocked", { ...params, ts: nowMs() });
}

function postAllowed(kind: string, url?: string, target?: string): void {
  // Both records have always normalized an absent URL to the empty string.
  recordNav("allowed", { kind, url: url ?? "" });
  postToIsolated("ns-nav-allowed", {
    kind,
    url: url ?? "",
    ...(target !== undefined ? { target } : {}),
    ts: nowMs()
  });
}

function notifyAllowedTarget(url: string | URL | undefined, options?: { matchQueryPrefix?: boolean }): void {
  if (url === undefined || `${url}` === "") return;
  try {
    // An unresolvable URL grants nothing.
    const href = resolveAgainstBase(`${url}`);
    if (href === null || (!natives.starts(href, "http:") && !natives.starts(href, "https:"))) return;
    postToIsolated("ns-allow-target-nav", {
      url: href,
      ttlMs: TARGET_NAV_TTL_MS,
      ...(options?.matchQueryPrefix ? { matchQueryPrefix: true } : {})
    });
  } catch {
    // ignore
  }
}

/** The submitter's own `form*` attribute when present, else the form's. Undefined is unreadable. */
function submitAttribute(form: HTMLFormElement, submitter: HTMLElement | null | undefined, name: string): string | null | undefined {
  const own = submitter ? readCapturedAttribute(submitter, `form${name}`, nativeGetAttribute) : null;
  return own === null ? readCapturedAttribute(form, name, nativeGetAttribute) : own;
}

/** A missing, empty or invalid method means GET, on the submitter too (#688). */
function isGetForm(form: HTMLFormElement, submitter?: HTMLElement | null): boolean {
  const method = submitAttribute(form, submitter, "method");
  if (method === undefined) return false;
  const name = natives.lower(method ?? "");
  return name !== "post" && name !== "dialog";
}

function registerBlockedAction(params: {
  kind: string;
  url?: string;
  target?: string;
  features?: string;
  action: () => void;
}): void {
  pruneBlockedActions();
  const id = allocateBlockedActionId();
  // Every caller constructs this record locally. Keep the executable closure
  // private and forward only the same already-minimized description.
  const { action, ...description } = params;
  natives.mapSet(blockedActions, id, { action, expiresAt: modeKnown ? nowMs() + BLOCKED_ACTION_TTL_MS : Infinity, ...description });
  // Bound the Map against a synchronous flood the TTL prune can't catch (#301).
  enforceMapSizeCap(blockedActions, MAX_BLOCKED_ACTIONS, natives);
  postBlocked({ id, ...description });
}

const windowPrototype = Window.prototype;
const nativeOpen = window.open;
// Reuse the same captured prototypes throughout native-reader installation.
const formPrototype = HTMLFormElement.prototype;
const nodePrototype = Node.prototype;
const eventPrototype = Event.prototype;
const nativeFormSubmit = formPrototype.submit;
// #943: read link and click state through the platform getters, not through
// properties a page can shadow on the element or event.
function capturedGetter<T>(proto: object, prop: string, fallback: (self: never) => T): (this: unknown) => T;
function capturedGetter<T>(proto: object, prop: string): ((this: unknown) => T) | undefined;
function capturedGetter<T>(proto: object, prop: string, fallback?: (self: never) => T): ((this: unknown) => T) | undefined {
  const getter = nativeGetOwnPropertyDescriptor(proto, prop)?.get;
  return (getter ?? fallback) as ((this: unknown) => T) | undefined;
}
const anchorPrototype = HTMLAnchorElement.prototype;
const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeAnchorHref = capturedGetter<string>(anchorPrototype, "href", () => "");
const nativeEventPhase = capturedGetter<number>(eventPrototype, "eventPhase", () => 0);
const NativeEvent = Event;
const nativeEventTimestamp = capturedGetter<number>(eventPrototype, "timeStamp", () => Number.NaN);
const nativeDefaultPrevented = capturedGetter<boolean>(eventPrototype, "defaultPrevented", () => false);
const nativePreventDefault = eventPrototype.preventDefault;
const nativeEventType = capturedGetter<string>(eventPrototype, "type", () => "");
const nativeComposedPath = eventPrototype.composedPath;
const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
const mousePrototype = MouseEvent.prototype;
// Anything here but 0 or false makes a click on a link open a new window.
const nativeClickModifiers = [
  capturedGetter<unknown>(mousePrototype, "ctrlKey", () => false),
  capturedGetter<unknown>(mousePrototype, "metaKey", () => false),
  capturedGetter<unknown>(mousePrototype, "shiftKey", () => false),
  capturedGetter<unknown>(mousePrototype, "button", () => 0),
];
const nativeEventTarget = capturedGetter<EventTarget | null>(eventPrototype, "target", () => null);
const nativeStopImmediate = eventPrototype.stopImmediatePropagation;
const nativeSubmitter = capturedGetter<HTMLElement | null>(SubmitEvent.prototype, "submitter", () => null);
const nativeGetRootNode = nodePrototype.getRootNode;
const nativeClick = HTMLElement.prototype.click;
const nativeNodeType = capturedGetter<number>(nodePrototype, "nodeType", () => 0);
const nativeParentNode = capturedGetter<Node | null>(nodePrototype, "parentNode", () => null);
const nativeLocalName = capturedGetter<string>(Element.prototype, "localName", () => "");
const nativeAssignedSlot = capturedGetter<Node | null>(Element.prototype, "assignedSlot", () => null);
const nativeShadowHost = capturedGetter<Node | null>(ShadowRoot.prototype, "host", () => null);
const nativeTextContent = capturedGetter<string | null>(nodePrototype, "textContent", () => "");
const nativeFormRequestSubmit = formPrototype.requestSubmit as typeof formPrototype.requestSubmit | undefined;
const NativeFormData = FormData;
const formDataPrototype = FormData.prototype;
const nativeFormDataForEach = formDataPrototype.forEach;
const nativeFormDataDelete = formDataPrototype.delete;
const nativeFormDataAppend = formDataPrototype.append as unknown as (
  this: FormData,
  name: string,
  value: string | Blob,
  filename?: string,
) => void;
const nativeGetPrototypeOf = Object.getPrototypeOf;
const nativeApply = natives.apply;
const elementPrototype = Element.prototype;
const nativeElementGetAttribute = elementPrototype.getAttribute;
// #1061: the loader captures a tamper-safe getAttribute invoker before the async
// import. Without it, action and method reads fail closed as unknown attributes.
const earlyGetAttribute = (globalThis as typeof globalThis & {
  __navsentinelMainGetAttribute?: (element: Element, qualifiedName: string) => string | null;
}).__navsentinelMainGetAttribute;
const nativeGetAttribute =
  typeof earlyGetAttribute === "function" ? earlyGetAttribute : undefined;
// #1063: use the same document-start bound invoker as the form readers. A
// module-time fallback could already be replaced and cannot grant popup intent.
const earlyClosest = (globalThis as typeof globalThis & {
  __navsentinelMainClosest?: (element: Element, selector: string) => Element | null;
}).__navsentinelMainClosest;
const nativeClosest = typeof earlyClosest === "function" ? earlyClosest : undefined;
const documentPrototype = Document.prototype;
// Page script cannot get here first: the guard is one classic document_start script (#1219).
const nativeDocumentQuerySelectorAll = documentPrototype.querySelectorAll;
const nativeNodeListItem = NodeList.prototype.item;
const nativeBaseTarget = capturedGetter<string>(HTMLBaseElement.prototype, "target", () => "");
const nativeCreateElement = documentPrototype.createElement;
const nativeAttachShadow = elementPrototype.attachShadow;
const nativeAppendChild = nodePrototype.appendChild;
const nativeRemoveChild = nodePrototype.removeChild;
const nativeSetAttribute = elementPrototype.setAttribute;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
const nativeFormDataEventDataGetter =
  typeof FormDataEvent === "undefined"
    ? undefined
    : capturedGetter<FormData>(FormDataEvent.prototype, "formData");

type NativeStringGetter<T> = (this: T) => string;
type NativeBooleanGetter<T> = (this: T) => boolean;
type NativeOwnerDocumentGetter = (this: Node) => Document | null;
const nativeFormActionGetter = capturedGetter<string>(
  formPrototype,
  "action",
) as NativeStringGetter<HTMLFormElement> | undefined;
const nativeFormMethodGetter = capturedGetter<string>(
  formPrototype,
  "method",
) as NativeStringGetter<HTMLFormElement> | undefined;
const nativeFormEnctypeGetter = capturedGetter<string>(
  formPrototype,
  "enctype",
) as NativeStringGetter<HTMLFormElement> | undefined;
const nativeFormAcceptCharsetGetter = capturedGetter<string>(
  formPrototype,
  "acceptCharset",
) as NativeStringGetter<HTMLFormElement> | undefined;
// #1055: the loader captures HTMLFormElement.prototype.target before the async
// import. This module can run after an early page script, so the self-exemption
// requires that document-start bound invoker.
const earlyFormTarget = (globalThis as typeof globalThis & {
  __navsentinelMainFormTarget?: (form: HTMLFormElement) => string;
}).__navsentinelMainFormTarget;
// Without the document-start capture there is no trustworthy getter: fail closed
// (no self-exemption) like documentBaseUrl, rather than trust a module-load read.
const nativeFormTargetGetter = typeof earlyFormTarget === "function" ? earlyFormTarget : undefined;
const nativeNodeIsConnectedGetter = capturedGetter<boolean>(
  nodePrototype,
  "isConnected",
) as NativeBooleanGetter<Node> | undefined;
const nativeNodeOwnerDocumentGetter = capturedGetter<Document | null>(
  nodePrototype,
  "ownerDocument",
) as NativeOwnerDocumentGetter | undefined;
const nativeWindowNameGetter = capturedGetter<string>(window, "name");
const nativeWindowLengthGetter = capturedGetter<number>(window, "length");
const windowNamedProperties: object | null = (() => {
  try {
    return nativeGetPrototypeOf(windowPrototype) as object | null;
  } catch {
    return null;
  }
})();

// #900: the browser resolves a relative form action, window.open URL or link
// against the document's base URL, and `<base href>` can move that to another
// origin. The loader captures the platform `baseURI` getter before its async
// import (scripts/content-loader-contract.mjs), because an early inline page
// script could replace `Node.prototype.baseURI` before this module runs.
// Without that capture, relative URLs get no base at all: they lose authority
// rather than trust a getter the page may control.
const earlyBaseURI = (globalThis as typeof globalThis & {
  __navsentinelMainBaseURI?: (node: Node) => string;
}).__navsentinelMainBaseURI;

function documentBaseUrl(): string | null {
  if (typeof earlyBaseURI !== "function") return null;
  try {
    const base = earlyBaseURI(document);
    return typeof base === "string" && base !== "" ? base : null;
  } catch {
    return null;
  }
}

/** The absolute URL the browser would use now, or null when it cannot be resolved. */
function resolveAgainstBase(url: string): string | null {
  try {
    return natives.url(url).href;
  } catch {
    // Relative: needs the captured base URL.
  }
  const base = documentBaseUrl();
  if (base === null) return null;
  try {
    return natives.url(url, base).href;
  } catch {
    return null;
  }
}

type AnyFunction = (...args: never[]) => unknown;

/**
 * Wrap the native in a Proxy that calls our handler. Pages test a function's
 * text for "[native code]" and turn on evasions, or lock the visitor out, when
 * a blocker replaced it; the proxy keeps that text, the name and the length.
 * The trap object has no prototype, so a page that defines Object.prototype.get
 * cannot add traps of its own.
 */
function nativeLooking(owner: object, prop: string, handler: AnyFunction): AnyFunction {
  const native = (owner as Record<string, unknown>)[prop];
  if (typeof native !== "function") return handler;
  return new Proxy(native as AnyFunction, {
    __proto__: null,
    apply: (_native: unknown, self: unknown, args: never[]) => nativeApply(handler, self, args),
  } as ProxyHandler<AnyFunction>);
}

/**
 * Install a patched method on an object/prototype as a WRITABLE + CONFIGURABLE
 * data property, preserving an existing own property's enumerability. Chromium
 * exposes several Web IDL methods as enumerable; changing that is observable to
 * page feature-detection. A newly-created compatibility slot defaults to false.
 *
 * NavSentinel used to FREEZE these slots (non-writable/non-configurable), but a
 * frozen inherited data property throws "Cannot assign to read only property"
 * when a page reassigns it in strict mode — aborting legitimate code: SPA routers
 * doing `history.pushState = wrapper` (grey screen on claude.ai / TanStack, #347),
 * and form/analytics libraries doing `HTMLFormElement.prototype.submit = wrapper`
 * or `window.open = wrapper` (#349). Freezing also bought no real defense: a
 * MAIN-world adversary shares this realm and bypasses the hook regardless
 * (cross-realm native, wholesale overwrite, or simply not calling the API).
 *
 * History, form, and open wrappers keep working when a page wraps them because
 * each wrapper delegates to the module-captured native (not to `proto[prop]`),
 * so a capture-then-wrap chains safely without re-entrancy. The real gate for
 * supported enforcement hooks is the click/gesture allowance inside each
 * wrapper, not the descriptor.
 *
 * Only prototypes that actually own the slot are patched here. See
 * LOCATION_INTERCEPTION_BOUNDARY below for why `Location` is not one of them.
 */
function softPatchProto(
  proto: object,
  prop: string,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  value: Function
): void {
  try {
    const existing = nativeGetOwnPropertyDescriptor(proto, prop);
    Object.defineProperty(proto, prop, {
      value: nativeLooking(proto, prop, value as AnyFunction),
      writable: true,
      configurable: true,
      enumerable: existing?.enumerable ?? false,
    });
  } catch {
    try {
      (proto as Record<string, unknown>)[prop] = value;
    } catch {
      // Not configurable here; the page keeps the native.
    }
  }
}

// Clipboard API natives (may not exist in all contexts). Unbound: the
// prototype wrappers forward the caller's receiver, as the native would (#1166).
const nativeClipboardWriteText =
  typeof navigator !== "undefined" && navigator.clipboard
    ? navigator.clipboard.writeText
    : undefined;
const nativeClipboardWrite =
  typeof navigator !== "undefined" && navigator.clipboard
    ? navigator.clipboard.write
    : undefined;

function callNativeOpen(
  thisArg: Window,
  url?: string | URL,
  target?: string,
  features?: string
): Window | null {
  return nativeApply(nativeOpen, thisArg, [url, target, features]);
}


// Subframes skip guards only for self-navigations; top-level nav is caught by the SW's onCommitted.
function isSubframe(): boolean {
  return top !== window; // Readable in every frame, whatever site the tab shows.
}

function isSubframeSelfTarget(target: string | undefined): boolean {
  // Unlike form targets, an absent/empty window.open target means a new tab.
  return !!target && isFormSelfTarget(target);
}

function isFormSelfTarget(formTarget: string): boolean {
  if (!formTarget) return true; // empty/missing form target = submit to self
  const t = natives.lower(formTarget);
  if (t === "_self") return true;
  if (t === "_top" || t === "_parent" || t === "_blank") return false;
  // Through the getter: a page can put its own `name` on the window.
  return formTarget === (nativeWindowNameGetter ? nativeApply(nativeWindowNameGetter, window, []) : window.name);
}

interface DirectChildFormTarget {
  name: string;
  child: unknown;
}

interface ReplayableFormState {
  actionUrl: string;
  method: "get" | "post";
  enctype: string;
  acceptCharset: string;
}

function isSameDirectChildTarget(
  expected: DirectChildFormTarget,
  actual: DirectChildFormTarget | null,
): boolean {
  return actual !== null && actual.name === expected.name && actual.child === expected.child;
}

function isSameReplayableFormState(
  expected: ReplayableFormState,
  actual: ReplayableFormState | null,
): boolean {
  return (
    actual !== null &&
    actual.actionUrl === expected.actionUrl &&
    actual.method === expected.method &&
    actual.enctype === expected.enctype &&
    actual.acceptCharset === expected.acceptCharset
  );
}

type LegacyChildReplayResult =
  | { status: "not-child" }
  | { status: "blocked"; actionUrl: string | undefined }
  | { status: "replayed"; actionUrl: string };

const childReplayInProgress = natives.weak<HTMLFormElement>();

function childNavigableView(): ChildNavigableView | null {
  try {
    const named = windowNamedProperties;
    if (!named || !nativeWindowNameGetter || !nativeWindowLengthGetter) return null;
    return {
      selfName: nativeApply(nativeWindowNameGetter, window, []) as string,
      lowercaseTarget: natives.lower,
      namedObject: (name) => nativeGetOwnPropertyDescriptor(named, name)?.value,
      childCount: nativeApply(nativeWindowLengthGetter, window, []) as number,
      child: (index) => (window as unknown as Record<number, unknown>)[index],
    };
  } catch {
    return null;
  }
}

/** The document's `<base target>`, or "". */
function baseTarget(): string {
  const bases = nativeApply(nativeDocumentQuerySelectorAll, document, ["base[target]"]) as NodeListOf<Element>;
  // Not `bases[index]`: past the end that reads the prototype, where a page getter could retarget the form.
  for (let index = 0, base: Element | null; (base = nativeApply(nativeNodeListItem, bases, [index]) as Element | null); index++) {
    try {
      return nativeApply(nativeBaseTarget, base, []);
    } catch {
      // The selector also matches an SVG `base`, which the browser ignores.
    }
  }
  return "";
}

/**
 * Read the legacy form target with document-start-captured DOM methods. Chrome
 * falls back to `<base target>` for an empty target as well as a missing one. This
 * closes the #896 prototype-tampering route for this new exemption without
 * claiming to solve that issue's other existing MAIN-world reads.
 */
function readLegacyFormTarget(form: Element): string {
  const fromForm = nativeApply(nativeElementGetAttribute, form, ["target"]) as string | null;
  return fromForm || baseTarget();
}

/** Resolve the effective target to the exact direct-child WindowProxy, if any. */
function resolveDirectChildFormTarget(form: HTMLFormElement, name = readLegacyFormTarget(form)): DirectChildFormTarget | null {
  try {
    const view = childNavigableView();
    if (!view) return null;
    const child = resolveChildNavigable(name, view);
    return child === null ? null : { name, child };
  } catch {
    return null;
  }
}

function readReplayableFormState(form: HTMLFormElement): ReplayableFormState | null {
  try {
    if (!nativeFormActionGetter || !nativeFormMethodGetter || !nativeFormEnctypeGetter) return null;
    const actionUrl = nativeApply(nativeFormActionGetter, form, []) as string;
    const protocol = natives.url(actionUrl).protocol;
    // Keep the exemption to ordinary network form submissions. External-handler
    // and script/data schemes do not have the same "stays in this child" safety
    // property and retain the existing prompt.
    if (protocol !== "http:" && protocol !== "https:") return null;

    // HTMLFormElement.method already returns the normalized lowercase keyword.
    const method = nativeApply(nativeFormMethodGetter, form, []) as string;
    if (method !== "get" && method !== "post") return null;
    return {
      actionUrl,
      method,
      enctype: nativeApply(nativeFormEnctypeGetter, form, []) as string,
      acceptCharset: nativeFormAcceptCharsetGetter
        ? nativeApply(nativeFormAcceptCharsetGetter, form, []) as string
        : "",
    };
  } catch {
    return null;
  }
}

function snapshotFormData(form: HTMLFormElement): Array<readonly [string, FormDataEntryValue]> {
  const data = new NativeFormData(form);
  const entries: Array<readonly [string, FormDataEntryValue]> = [];
  nativeApply(nativeFormDataForEach, data, [
    (value: FormDataEntryValue, name: string) => {
      natives.push(entries, [name, value]);
    },
  ]);
  return entries;
}

function replaceFormData(
  data: FormData,
  entries: ReadonlyArray<readonly [string, FormDataEntryValue]>,
): void {
  const names: string[] = [];
  nativeApply(nativeFormDataForEach, data, [
    (_value: FormDataEntryValue, name: string) => {
      natives.push(names, name);
    },
  ]);
  for (let index = 0; index < names.length; index += 1) {
    nativeApply(nativeFormDataDelete, data, [names[index]]);
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    nativeApply(nativeFormDataAppend, data, [entry[0], entry[1]]);
  }
}

/**
 * Submit finalized entries through a form hidden inside a CLOSED shadow root.
 * `formdata` is non-composed in Chromium, so page listeners see the original
 * form's phase exactly once and cannot retarget the extension-owned replay.
 */
function replayFormDataToChild(
  sourceForm: HTMLFormElement,
  target: DirectChildFormTarget,
  state: ReplayableFormState,
  entries: ReadonlyArray<readonly [string, FormDataEntryValue]>,
): boolean {
  const parent = document.documentElement;
  if (!parent) return false;

  let host: HTMLElement | null = null;
  let replayFormDataSeen = false;
  try {
    // Validate the captured append/delete path before a navigation can begin.
    // The actual replay listener then performs the same deterministic writes.
    replaceFormData(new NativeFormData(), entries);

    if (!nativeFormDataEventDataGetter) return false;
    host = nativeApply(nativeCreateElement, document, ["div"]) as HTMLDivElement;
    nativeApply(nativeSetAttribute, host, ["hidden", ""]);
    const shadow = nativeApply(nativeAttachShadow, host, [{ mode: "closed" }]) as ShadowRoot;
    const replayForm = nativeApply(nativeCreateElement, document, ["form"]) as HTMLFormElement;
    nativeApply(nativeSetAttribute, replayForm, ["action", state.actionUrl]);
    nativeApply(nativeSetAttribute, replayForm, ["target", target.name]);
    nativeApply(nativeSetAttribute, replayForm, ["method", state.method]);
    nativeApply(nativeSetAttribute, replayForm, ["enctype", state.enctype]);
    if (state.acceptCharset) {
      nativeApply(nativeSetAttribute, replayForm, ["accept-charset", state.acceptCharset]);
    }
    nativeApply(nativeAddEventListener, replayForm, [
      "formdata",
      (event: Event) => {
        const replayData = nativeApply(nativeFormDataEventDataGetter, event, []) as FormData;
        replaceFormData(replayData, entries);
        replayFormDataSeen = true;
      },
      { once: true },
    ]);
    nativeApply(nativeAppendChild, shadow, [replayForm]);
    nativeApply(nativeAppendChild, parent, [host]);

    // Captured DOM construction keeps the replay form itself outside page
    // callbacks. Target re-resolution still shares the broader MAIN-world DOM
    // mutability boundary tracked in #896, so keep this exact identity/name
    // check adjacent to native submit: same-name child replacement and
    // top-window name theft both fail closed.
    const confirmedTarget = resolveDirectChildFormTarget(sourceForm);
    const confirmedState = readReplayableFormState(sourceForm);
    if (
      !isSameDirectChildTarget(target, confirmedTarget) ||
      !isSameReplayableFormState(state, confirmedState)
    ) {
      return false;
    }

    nativeApply(nativeFormSubmit, replayForm, []);
    return replayFormDataSeen;
  } catch {
    return false;
  } finally {
    if (host) {
      try {
        nativeApply(nativeRemoveChild, parent, [host]);
      } catch {
        // The host may already have been detached after the navigation started.
      }
    }
  }
}

/**
 * Narrow #865 exemption for legacy `form.submit()` only.
 *
 * A call-time target check is unsafe because the page's `formdata` listener runs
 * before Chromium resolves the browsing context. Construct FormData without
 * navigating, require the target to resolve to the same direct child afterwards,
 * then submit only the finalized entries through an extension-owned closed-shadow
 * form. requestSubmit() remains on the existing gate because preserving its
 * trusted submit-event/default-cancellation semantics needs a separate design.
 */
function tryReplayLegacySubmitToChild(form: HTMLFormElement): LegacyChildReplayResult {
  try {
    if (
      !nativeNodeIsConnectedGetter ||
      !nativeNodeOwnerDocumentGetter ||
      !(nativeApply(nativeNodeIsConnectedGetter, form, []) as boolean) ||
      nativeApply(nativeNodeOwnerDocumentGetter, form, []) !== document
    ) {
      return { status: "not-child" };
    }
  } catch {
    return { status: "not-child" };
  }

  const initialTarget = resolveDirectChildFormTarget(form);
  if (!initialTarget) return { status: "not-child" };

  const initialState = readReplayableFormState(form);
  if (!initialState || natives.weakHas(childReplayInProgress, form)) {
    return { status: "blocked", actionUrl: initialState?.actionUrl ?? resolveFormAction(form) };
  }

  const blocked: LegacyChildReplayResult = { status: "blocked", actionUrl: initialState.actionUrl };

  // Retire any current redirect authority before constructing FormData, which
  // dispatches page-controlled callbacks synchronously. Otherwise a callback
  // can spend the click's still-live URL-only allowance on `_top`, `_blank`, or
  // a second same-action form while this replay is still being validated.
  // Sample the same browser clock as the click and its isolated bridge grant.
  // This event is never dispatched. Sampling, rather than remembering observed
  // clicks, also covers a window-capture replay before our document listener.
  let retiredThrough: number;
  try {
    retiredThrough = nativeApply(nativeEventTimestamp, new NativeEvent(""), []) as number;
    if (!natives.finite(retiredThrough)) return blocked;
  } catch {
    return blocked;
  }
  exhaustRedirectAllowance(redirectAllowance, REDIRECT_LIMITS, retiredThrough);

  natives.weakAdd(childReplayInProgress, form);
  try {
    const entries = snapshotFormData(form); // dispatches the page's one original formdata event
    const finalTarget = resolveDirectChildFormTarget(form);
    const finalState = readReplayableFormState(form);
    if (
      !isSameDirectChildTarget(initialTarget, finalTarget) ||
      !isSameReplayableFormState(initialState, finalState)
    ) {
      return blocked;
    }

    if (!replayFormDataToChild(form, initialTarget, initialState, entries)) {
      return blocked;
    }
    return { status: "replayed", actionUrl: initialState.actionUrl };
  } catch {
    return blocked;
  } finally {
    natives.weakDelete(childReplayInProgress, form);
  }
}

function recordWindowOpen(): void {
  lastWindowOpenTs = nowMs();
  postToIsolated("ns-dblclick-window-open", { ts: lastWindowOpenTs });
}

function patchedOpen(
  this: Window | null | undefined,
  rawUrl?: string | URL,
  rawTarget?: string,
  rawFeatures?: string
): Window | null {
  // Pages commonly capture `window.open` and call the saved function from an
  // arrow/strict wrapper, which supplies no receiver. Default only that nullish
  // case to this page's window. Preserve same-origin cross-realm Window receivers
  // (which fail this realm's instanceof Window), and let the native throw its
  // normal Illegal invocation TypeError for genuinely invalid receivers.
  const receiver = this === null || this === undefined ? window : this;
  // Coerce every argument exactly once. A page-supplied object could otherwise
  // stringify to the authorized URL (or read as "_self") for the checks and to
  // another destination (or "_blank") for the native call. A template literal
  // performs the same ToString as the native binding, including throwing on a
  // Symbol, and undefined keeps the native defaults.
  const url = rawUrl === undefined ? undefined : `${rawUrl}`;
  const target = rawTarget === undefined ? undefined : `${rawTarget}`;
  const features = rawFeatures === undefined ? undefined : `${rawFeatures}`;

  // Short-circuit in the original policy order. Only the successful path
  // records and invokes the native, while the anchor exception stays separate.
  const childSelf = isSubframe() && receiver === window && isSubframeSelfTarget(target);
  if (popupGuardOff() || childSelf ||
      consumeOpenAllowance(url) !== "none" || consumePopupIntentAllowance(url, target, features)) {
    postAllowed("window_open", url, target);
    // Like a form (#1155): a frame that moves itself authorizes nothing for the tab.
    if (!childSelf) notifyAllowedTarget(url);
    recordWindowOpen();
    return callNativeOpen(receiver, url, target, features);
  }

  // #943: no notifyAllowedTarget here. That entry exempts a later navigation of
  // THIS (opener) tab from rollback, which a replaced link click never needs.
  if (consumeAnchorOpenIntent(url, target)) {
    postAllowed("window_open", url, target);
    recordWindowOpen();
    // Open the address that was checked: the native could resolve it against a frame's base.
    return callNativeOpen(receiver, resolveAgainstBase(url!)!, target, features);
  }

  // #900: resolve once, against the base URL in force now, so the prompt shows
  // and an approval opens the same absolute URL even if the page moves
  // `<base href>` while the prompt waits. An empty URL keeps meaning about:blank.
  const blockedUrl = url === undefined || url === "" ? url : resolveAgainstBase(url);
  // An unresolvable URL (a non-hierarchical base such as `mailto:`, or no
  // captured base) stays blocked with nothing to approve: the raw relative
  // string must never reach a later native open, where it would resolve
  // against whatever base exists then.
  if (blockedUrl === null) return null;
  registerBlockedAction({
    kind: "window_open",
    ...(blockedUrl !== undefined ? { url: blockedUrl } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(features !== undefined ? { features } : {}),
    action: () => {
      recordWindowOpen();
      callNativeOpen(receiver, blockedUrl, target, features);
    }
  });

  return null;
}

function resolveFormAction(form: HTMLFormElement, submitter?: HTMLElement | null): string | undefined {
  const raw = submitAttribute(form, submitter, "action");
  if (raw === undefined) return undefined;
  return resolveFormActionUrl(raw, location.href, documentBaseUrl(), natives) ?? undefined;
}

/**
 * LOCATION_INTERCEPTION_BOUNDARY (#458)
 *
 * NavSentinel does NOT intercept `location.assign()` / `location.replace()` on
 * this window, and cannot. Chromium implements them as `[LegacyUnforgeable]`
 * Web IDL members, which means each `Location` instance carries them as OWN
 * properties with `writable: false, configurable: false`, and the matching
 * `Location.prototype` slots do not exist at all. Consequences, all measured in
 * this repo's Playwright Chromium lane (see the #458 @regression test in
 * `tests/e2e/spa-router-pushstate.spec.ts`):
 *
 *   - The own methods cannot be replaced or redefined from the MAIN world.
 *   - An ordinary `location.assign(url)` resolves the own method by ordinary
 *     property lookup and never consults `Location.prototype`, so a prototype
 *     wrapper is unreachable no matter how it is installed.
 *
 * Until #458, this module installed wrappers on `Location.prototype` anyway.
 * They caught nothing a real page can produce — an explicit
 * `Location.prototype.assign.call(...)` throws `TypeError` in stock Chromium,
 * so no shipping page writes it — while ADDING two prototype properties the
 * browser does not have, a deterministic way for a hostile page to detect
 * NavSentinel. They also made such an explicit call *succeed* under a redirect
 * allowance where the browser would have thrown. Removing them removes a
 * fingerprint and an attacker-reachable path; it removes no working defense.
 *
 * What PARTLY covers script-driven location navigation instead: the service
 * worker's `chrome.webNavigation.onCommitted` handler (`extension/src/sw/sw.ts`)
 * observes the commit and may roll the tab back to the previous URL, handing
 * the recovery prompt to the isolated world. That is POST-COMMIT recovery, not
 * pre-navigation interception, and it is conditional — top frame only, only for
 * `client_redirect`/`server_redirect`/`link` commits, not for user-typed ones,
 * only when no allowance covers the commit, only when a previous URL is known,
 * not inside the 6s rollback-suppress window, and NOT for a same-registrable-
 * domain hop (a deliberate
 * false-positive trade — see the "Exactly when the rollback layer fires"
 * section of `docs/Architecture_and_Data_Flow.md` for the full list). The
 * @rollback lane exercises this via gym fixtures that navigate with a plain
 * `location.assign(...)`.
 *
 * `window.open`, `HTMLFormElement.prototype.submit`/`requestSubmit` and
 * `History.prototype.pushState`/`replaceState` DO live on real prototypes and
 * are genuinely patched above/below. The opener's `Location` is a different
 * object reached through our own `window.opener` accessor, so
 * `patchOpenerLocation()` can and does proxy it (observationally — it records
 * the write for DoubleClickjacking correlation, it does not block).
 *
 * Do not reintroduce a `Location.prototype` patch without a measurement showing
 * Chromium moved these members off the instance.
 */

function opensWindow(target: string): boolean {
  const name = natives.lower(target);
  return !isFormSelfTarget(target) && name !== "_top" && name !== "_parent";
}

/** The target the browser will use for this submission (#688). Null is unreadable. */
function effectiveFormTarget(form: HTMLFormElement, submitter?: HTMLElement | null): string | null {
  try {
    const own = submitter ? readCapturedAttribute(submitter, "formtarget", nativeGetAttribute) : null;
    if (own === undefined) return null;
    const target = own ?? readCapturedFormTarget(form, nativeFormTargetGetter);
    return target === "" ? baseTarget() : target;
  } catch {
    return null;
  }
}

function formOpensWindow(form: HTMLFormElement, target: string | null): boolean {
  return target === null || (opensWindow(target) && resolveDirectChildFormTarget(form, target) === null);
}

/**
 * The page above can borrow this frame's wrapper for its own form, whose "self" is the
 * tab, also before this frame knows its mode (#1134). `top` and `location` cannot be
 * patched and are readable across sites. A removed frame has no top, and its functions
 * still work on the page's form.
 */
function isFormOfTab(form: HTMLFormElement): boolean {
  const tab = top;
  return tab !== window && (!tab || nativeApply(nativeNodeOwnerDocumentGetter!, form, [])!.location === tab.location);
}

/** Whether a frame sends its own form to itself. */
function staysInFrame(form: HTMLFormElement, target: string | null): boolean {
  return isSubframe() && !isFormOfTab(form) && target !== null && isFormSelfTarget(target);
}

/**
 * Tell the worker at once, through the isolated loader, that a frame submits before it
 * knows its mode, unless the form stays in the frame, as a bank's hidden device check does.
 * The loader passes that on for a frame of the page's own, and says so by cancelling the
 * event. Such a form is sent, but it authorizes nothing for the tab, and a move of the tab to
 * another site is undone as for a loaded frame (#898, #1134). The site's answer, or the page
 * removing the frame, would beat the queued report. The page above reports its own form the
 * same way, so that a frame submitting meanwhile does not count as the last. A click leaves
 * all as it was.
 * True when the form may authorize nothing for the tab.
 */
function reportEarlySubmit(): boolean {
  return !modeKnown && !lastGestureTs &&
    !nativeApply(nativeDispatchEvent, loaderPort, [new NativeEvent("submit", { cancelable: true })]);
}

/** Shared dispatch; only legacy submit has the closed-shadow child exception. */
function dispatchFormSubmit(
  form: HTMLFormElement,
  request: boolean,
  submitter?: HTMLElement | null,
  proceed?: () => void,
): void {
  const kind = request ? "form_request_submit" : "form_submit";
  const actionUrl = resolveFormAction(form, submitter);
  const target = effectiveFormTarget(form, submitter);
  const method = submitAttribute(form, submitter, "method");
  const enctype = submitAttribute(form, submitter, "enctype");
  const invokeNative = (): void => {
    // This submit is judged already, even inside a scripted click.
    const outer = inScriptedClick;
    inScriptedClick = false;
    try {
      // Preserve native receiver, argument count and exception behavior.
      if (request) nativeApply(nativeFormRequestSubmit!, form, [submitter]);
      else nativeApply(nativeFormSubmit, form, []);
    } finally {
      inScriptedClick = outer;
    }
  };
  const allow = (notifyTab = true): void => {
    postAllowed(kind, actionUrl);
    if (notifyTab && !reportEarlySubmit()) notifyAllowedTarget(actionUrl, { matchQueryPrefix: isGetForm(form, submitter) });
    (proceed ?? invokeNative)();
  };
  const opensPopup = !popupGuardOff() && formOpensWindow(form, target);
  const ofTab = isFormOfTab(form);
  const childSelf = staysInFrame(form, target);
  if (isOff() && !opensPopup && (modeKnown || !ofTab)) {
    allow(!childSelf);
    return;
  }

  // Resolve and finalize legacy child replay before spending generic redirect
  // authority. requestSubmit must retain its native submit-event semantics.
  const childReplay: LegacyChildReplayResult = request
    ? { status: "not-child" }
    : tryReplayLegacySubmitToChild(form);
  if (childReplay.status === "replayed") {
    // Never notifyAllowedTarget here: this authority belongs to the child only.
    postAllowed(kind, childReplay.actionUrl);
    return;
  }
  // A click anywhere may resubmit a page's own form, but a form that opens a
  // window is a popup: it needs a click on a control, like window.open().
  if (childReplay.status === "not-child" &&
      (!opensPopup || controlMayOpen(actionUrl)) &&
      (childSelf || consumeRedirectAllowance(actionUrl) !== "none")) {
    // A child self-submit authorizes only that child, never a later top-tab navigation.
    allow(!childSelf);
    return;
  }

  const blockedActionUrl = childReplay.status === "blocked" ? childReplay.actionUrl : actionUrl;
  registerBlockedAction({
    kind,
    ...(blockedActionUrl !== undefined ? { url: blockedActionUrl } : {}),
    action: () => {
      // The form and optional submitter remain live while approval waits (#890, #688).
      if (resolveFormAction(form, submitter) !== blockedActionUrl ||
          effectiveFormTarget(form, submitter) !== target ||
          submitAttribute(form, submitter, "method") !== method ||
          submitAttribute(form, submitter, "enctype") !== enctype) return;
      invokeNative();
    },
  });
}

function patchForms(): void {
  const patchedFormSubmit = function (this: HTMLFormElement): void {
    dispatchFormSubmit(this, false);
  };
  // Keep the writable/configurable wrapper and native argument signatures (#349).
  softPatchProto(formPrototype, "submit", patchedFormSubmit);
  if (nativeFormRequestSubmit) {
    const patchedFormRequestSubmit = function (this: HTMLFormElement, submitter?: HTMLElement | null): void {
      dispatchFormSubmit(this, true, submitter);
    };
    softPatchProto(formPrototype, "requestSubmit", patchedFormRequestSubmit);
  }
}

function patchOpen(): void {
  // Writable+configurable (#349): a frozen window.open threw when a page wrapped it
  // (analytics commonly do `window.open = wrapper`). The popup gate is the
  // gesture/allowance check inside patchedOpen, not the descriptor.
  softPatchProto(window, "open", patchedOpen);

  // Only the window itself has `open` in Chrome. A prototype copy would add
  // nothing but a way for pages to recognise the extension.
}

/** The link a click on this node follows, also through slots and open shadow roots. */
function linkAround(node: unknown): Element | null {
  for (let at = node; at;) {
    const type = nativeApply(nativeNodeType, at, []);
    if (type === 1) {
      const name = nativeApply(nativeLocalName, at, []);
      if (name === "a" || name === "area") return at as Element;
    }
    at = (type === 1 && nativeApply(nativeAssignedSlot, at, [])) || nativeApply(nativeParentNode, at, []) ||
      (type === 11 && nativeApply(nativeShadowHost, at, []));
  }
  return null;
}

/**
 * Hold a scripted click on a link that would open a window to the window.open()
 * policy. The isolated world judges only plain clicks on `_blank` links in the
 * document, and only once it has loaded. Outside the document no listener sees
 * the click at all. Same-tab links and real downloads keep working untouched.
 */
function holdScriptedLink(node: EventTarget, event?: Event): boolean {
  if (popupGuardOff()) return false;
  try {
    const link = linkAround(node);
    if (!link) return false;
    const read = (name: string) => readCapturedAttribute(link, name, nativeGetAttribute);
    const url = resolveAgainstBase(read("href") ?? read("xlink:href") ?? "");
    if (url === null || !natives.test(/^(?:https?|blob):/, url)) return false;
    // `download` is honoured only for blob: and same-origin links.
    if (read("download") !== null && natives.url(url).origin === location.origin) return false;
    let modified = false;
    if (event) {
      for (let index = 0; index < nativeClickModifiers.length; index++) {
        // A plain Event has none of these: the getter throws.
        try { modified ||= !!nativeApply(nativeClickModifiers[index]!, event, []); } catch { /* not a MouseEvent */ }
      }
    }
    const target = readLegacyFormTarget(link);
    if (!modified && !opensWindow(target)) return false;
    if (!modified && modeKnown && natives.lower(target) === "_blank" && nativeNodeIsConnectedGetter &&
        nativeApply(nativeNodeIsConnectedGetter, node as Node, [])) return false;

    const allowed = consumeOpenAllowance(url) !== "none" || consumePopupIntentAllowance(url, "_blank");
    if (allowed) {
      postAllowed("window_open", url, "_blank");
      notifyAllowedTarget(url);
      recordWindowOpen();
      return false;
    }
    registerBlockedAction({
      kind: "window_open",
      url,
      target: "_blank",
      action: () => {
        recordWindowOpen();
        callNativeOpen(window, url, "_blank");
      },
    });
    return true;
  } catch {
    // Not a node, or not an element: the native call handles it.
    return false;
  }
}

let inScriptedClick = false;

/** Judge a form that a scripted click submits into a new window like requestSubmit(). */
function judgeScriptedSubmit(event: Event): void {
  if (!inScriptedClick || !event.isTrusted || popupGuardOff() || nativeApply(nativeDefaultPrevented, event, [])) return;
  const form = nativeApply(nativeEventTarget, event, []) as HTMLFormElement;
  const submitter = nativeApply(nativeSubmitter, event, []);
  const target = effectiveFormTarget(form, submitter);
  if (!formOpensWindow(form, target)) {
    if (!staysInFrame(form, target)) reportEarlySubmit();
    return;
  }
  // Such a form only closes its dialog, whatever its target.
  if (natives.lower(submitAttribute(form, submitter, "method") ?? "") === "dialog") return;
  let allowed = false;
  dispatchFormSubmit(form, true, submitter, () => { allowed = true; });
  if (allowed) return;
  nativeApply(nativePreventDefault, event, []);
  nativeApply(nativeStopImmediate, event, []);
}

/** The browser fires the submit event before the click returns, so this flag covers it. */
function runScriptedClick<T>(node: EventTarget, run: () => T): T {
  const outer = inScriptedClick;
  inScriptedClick = true;
  try {
    try {
      // A submit event stays inside its shadow root; the window never sees it.
      const root = nativeApply(nativeGetRootNode, node as Node, []);
      if (nativeApply(nativeNodeType, root, []) === 11) natives.on(root as Document, "submit", judgeScriptedSubmit, true);
    } catch { /* The window, not a node. */ }
    return run();
  } finally {
    inScriptedClick = outer;
  }
}

function patchScriptedClicks(): void {
  onPage(window, "submit", judgeScriptedSubmit);
  softPatchProto(HTMLElement.prototype, "click", function (this: HTMLElement): void {
    if (!holdScriptedLink(this)) runScriptedClick(this, () => nativeApply(nativeClick, this, []));
  });
  softPatchProto(EventTarget.prototype, "dispatchEvent", function (this: EventTarget, event: Event): boolean {
    let isClick = false;
    try {
      const type = nativeApply(nativeEventType, event, []);
      isClick = type === "click" || type === "auxclick";
    } catch {
      // Not an Event: the native call throws its own TypeError.
    }
    if (isClick && holdScriptedLink(this, event)) return true;
    // eslint-disable-next-line prefer-rest-params -- Forward the supplied argument count untouched.
    const args = arguments as unknown as [Event];
    const run = () => nativeApply(nativeDispatchEvent, this, args);
    return isClick ? runScriptedClick(this, run) : run();
  });
}

function handleBridgeMessage(message: unknown): void {
  const data = message as {
    source?: string;
    type?: string;
    v?: number;
    session?: string;
    id?: string;
    mode?: "off" | "smart" | "strict";
    debug?: boolean; stop?: boolean;
    allowOpen?: boolean;
    allowRedirect?: boolean;
    restrictRedirectTarget?: boolean;
    redirectTarget?: string;
    url?: string;
    gestureTs?: number;
  };
  if (!data || data.source !== NS_SOURCE || data.v !== PROTOCOL_VERSION) return;
  if (!bridgeSession || data.session !== bridgeSession) return;

  if (data.type === "ns-gesture-allow") {
    markAllowance({ allowOpen: true, allowRedirect: true });
    return;
  }

  if (data.type === "ns-config") {
    if (data.mode) {
      mode = data.mode;
      if (!modeKnown) {
        modeKnown = true;
        // Nobody could answer these before now, so their time starts here.
        natives.mapEach(blockedActions, (entry) => { entry.expiresAt = nowMs() + BLOCKED_ACTION_TTL_MS; });
      }
    }
    if (typeof data.debug === "boolean") debug = data.debug;
    stopped ||= data.stop === true;
    syncJsBehaviorMonitor();
    postToIsolated("ns-config-ack", { mode, debug });
    return;
  }

  if (data.type === "ns-ping") {
    postToIsolated("ns-pong", { mode, debug });
    return;
  }

  if (data.type === "ns-allow-once") {
    setAllowOnce(typeof data.url === "string" ? data.url : undefined);
    return;
  }

  if (data.type === "ns-allow") {
    const allowOpen = data.allowOpen === true;
    const allowRedirect = data.allowRedirect === true;
    markAllowance({
      allowOpen,
      allowRedirect,
      restrictRedirectTarget: data.restrictRedirectTarget === true,
      ...(typeof data.redirectTarget === "string" ? { redirectTarget: data.redirectTarget } : {}),
      // Identifies the click this grant follows up (#864); anything else is ignored.
      ...(typeof data.gestureTs === "number" && natives.finite(data.gestureTs)
        ? { gestureTs: data.gestureTs }
        : {})
    });
    return;
  }

  if (data.type === "ns-allow-action" && data.id) {
    const entry = natives.mapGet(blockedActions, data.id);
    if (!entry) return;
    if (entry.expiresAt <= nowMs()) {
      natives.mapDelete(blockedActions, data.id);
      return;
    }
    natives.mapDelete(blockedActions, data.id);
    entry.action();
  }
}

// document.open() erases every listener in the window, in every world, but not a
// MutationObserver (see persistent_listener.ts). Re-adding a present listener
// is a no-op that keeps its place.
const pageListeners: Array<() => void> = [];
function onPage<K extends keyof WindowEventMap>(target: Window | Document, type: K, listener: (event: WindowEventMap[K]) => void): void {
  const add = () => natives.on(target, type, listener, true);
  natives.push(pageListeners, add);
  add();
}
new MutationObserver(() => {
  for (let index = 0; index < pageListeners.length; index++) pageListeners[index]!();
}).observe(document, { childList: true });

onPage(
  window,
  "pointerdown",
  (event) => {
    if (event.isTrusted) lastGestureTs = nowMs();
  }
);

function findSuspiciousShadowAnchor(e: MouseEvent): HTMLAnchorElement | null {
  const path = e.composedPath();
  for (const node of path) {
    if (!(node instanceof HTMLAnchorElement)) continue;
    if (natives.lower(node.target) !== "_blank") continue;
    if (!(node.getRootNode() instanceof ShadowRoot)) continue;
    const named = attrLength(node, "aria-label") + attrLength(node, "title") > 0 || textLength(node) > 0;
    if (named && hasVisibleBox(node)) continue;
    return node;
  }
  return null;
}

onPage(
  window,
  "click",
  (event) => {
    // Before the class check: a page can replace window.MouseEvent.
    if (event.isTrusted) {
      lastGestureTs = nowMs();
      // Later the isolated world's grant starts each click's count.
      if (!modeKnown) openCount = 0;
      // Inside a web component event.target is the component, not its button.
      clickedControl = classifyClickedControl(nativeApply(nativeComposedPath, event, [])[0] ?? null);
    }
    if (!(event instanceof MouseEvent)) return;
    maybeArmPopupIntent(event);
    maybeArmPopupIntent(event, { keyboardOnly: true });

    if (!popupGuardOff() && event.isTrusted) {
      const shadowAnchor = findSuspiciousShadowAnchor(event);
      if (shadowAnchor) {
        event.preventDefault();
        const href = shadowAnchor.href;
        registerBlockedAction({
          kind: "shadow_anchor",
          url: href,
          target: "_blank",
          action: () => callNativeOpen(window, href, "_blank")
        });
      }
    }
  }
);

// #864: arm the form-submit allowance for the trusted click's OWN task. The
// isolated world's grant arrives over the MessagePort a task later, so a page
// handler that submits synchronously or in a microtask (jQuery
// `.trigger("submit")`, validation libraries, `<a onclick=form.submit()>`) was
// blocked while the same submit one task later passed. This listener is on
// `document` in the capture phase, so it runs AFTER every window-capture
// listener, including the isolated world's click decision. Every trusted click
// that world allows arms it, as the deferred grant always did; a click it stops
// (interceptBlank/blockSameTab: stopImmediatePropagation) never reaches it. Only
// trusted clicks arm: `click` cannot be produced trusted by page script, while
// `change` and `submit` can (`checkbox.click()`, `requestSubmit()`), so they
// arm nothing. See RedirectAllowanceState for the scope and budget invariant.
//
// Top frame only. A child frame's allowance is bound to the action its clicked
// submit control declares (#593/#637), and only the isolated world's window-
// capture read of that action is trustworthy: a page window-capture handler
// runs between it and this document-capture listener and can rewrite `action`
// or `formaction`, so an in-task arm would bind to an action the isolated world
// never declared. Child frames therefore keep waiting for the isolated grant,
// and a same-task child-frame submit stays gated as before #864.
const nativeSetTimeout = window.setTimeout.bind(window);
onPage(
  document,
  "click",
  (event) => {
    if (!(event instanceof MouseEvent) || !event.isTrusted || popupGuardOff() || isSubframe()) return;
    armSameTaskRedirect(redirectAllowance, nowMs(), nativeApply(nativeEventTimestamp, event, []), { restrict: false, target: "" }, REDIRECT_LIMITS, natives);
    if (!sameTaskRedirectTimer) {
      sameTaskRedirectTimer = nativeSetTimeout(() => {
        sameTaskRedirectTimer = 0;
        endSameTaskRedirect(redirectAllowance);
      }, 0);
    }
  }
);

// #943: a trusted click on a visible, named link arms a
// one-shot window.open() allowance for that link's own destination, so a page
// that cancels the click and opens the link itself (YouTube's embedded "Watch
// on YouTube", or Canva's plain links) is not blocked. A link need not declare
// a new tab: its own click would load the same page here. Like the #864 listener this is on `document` in
// the capture phase, after every window-capture listener: a click the isolated
// world stops (its new-tab prompt calls stopImmediatePropagation) never arms
// it. It covers child frames too, because the allowance is bound to the
// destination the link declares, which the native click would have opened.
onPage(
  document,
  "click",
  (event) => {
    if (!(event instanceof MouseEvent) || !event.isTrusted) return;
    anchorOpenIntent = null;
    anchorOpenIntentEvent = null;
    if (!isSmart() || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    // The nearest link owns the click.
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
    if (!anchor || !isSafePopupIntentSource(anchor)) return;
    try {
      const target = natives.lower(natives.trim(readLegacyFormTarget(anchor)));
      anchorOpenIntentPlain = target !== "_blank";
      // A plain link into a named frame, or to a file, is not asking for a tab.
      if (anchorOpenIntentPlain && ((target !== "" && target !== "_self") ||
          readCapturedAttribute(anchor, "download", nativeGetAttribute) !== null)) return;
      anchorOpenIntent = anchorOpenIntentFor(nativeApply(nativeAnchorHref, anchor, []), nowMs(), ANCHOR_OPEN_INTENT_TTL_MS, natives, anchorOpenIntentPlain);
    } catch {
      return;
    }
    anchorOpenIntentEvent = anchorOpenIntent ? event : null;
  }
);

/**
 * Hand the isolated world its end of a private channel (#186). Both worlds run
 * at document_start, the isolated loader first, so this event is delivered
 * before any page script exists: the page can neither see the port nor offer
 * its own. The guard accepts no bridge from the page, then or later.
 * One exception: Chrome keeps the window of a same-origin frame created with a
 * `src`, so the embedding page can listen on it, or replace its natives, before
 * this runs. Nothing inside that frame can be trusted to prevent it.
 */
function openBridge(): void {
  const channel = new MessageChannel();
  bridgePort = channel.port1;
  loaderPort = channel.port2;
  natives.listen(bridgePort, (event) => {
    const message = natives.data(event) as { source?: string; type?: string; session?: string } | null;
    if (bridgeOpen) {
      handleBridgeMessage(message);
    } else if (message?.source === NS_SOURCE && message.type === "ns-bridge-open" && message.session) {
      bridgeSession = message.session;
      bridgeOpen = true;
      postToIsolated("ns-bridge-ready");
      flushPendingOutbound();
    }
  });
  natives.start(bridgePort);
  window.dispatchEvent(new MessageEvent(BRIDGE_EVENT, { ports: [channel.port2] }));
}
openBridge();

// --- Clipboard API patching ---
// (Command keyword matching lives in ./command_keywords, shared with the
// isolated-world detector and tests so the three copies cannot drift. #810)

/** Consent was withdrawn while this page was open (#455): look at no more clipboard text. */
let stopped = false;

function patchClipboard(): void {
  if (typeof navigator === "undefined" || !navigator.clipboard) return;
  // #1166: wrap the prototype, not the instance. An own-property wrapper is
  // skipped by `delete navigator.clipboard.writeText` or a direct
  // Clipboard.prototype call, which leaves ClickFix without its write receipt.
  const clip = Clipboard.prototype;

  // Share the unchanged successful-write receipt across text, item and
  // non-text fallback paths without retaining the clipboard contents.
  function recordClipboardWrite(contentLength: number, cmdLike: boolean): void {
    if (stopped) return;
    postToIsolated("ns-clipboard-write", {
      ts: nowMs(), contentLength, looksLikeCommand: cmdLike,
    });
  }

  if (nativeClipboardWriteText) {
    {
      softPatchProto(clip, "writeText", async function (this: Clipboard, data: string): Promise<void> {
        // WebIDL string conversion is observable and may throw. An async
        // wrapper preserves native Promise rejection, including missing args.
        const text = `${data}`;
        const cmdLike = !stopped && looksLikeCommand(text);
        const len = text.length;
        // eslint-disable-next-line prefer-rest-params -- Keep native arity and distinguish omitted data from explicit undefined.
        if (arguments.length) arguments[0] = text;
        // eslint-disable-next-line prefer-rest-params -- Forward the original supplied count and untouched extra arguments.
        const result = await nativeApply(nativeClipboardWriteText!, this, arguments);
        // Failed native writes must not produce a successful-write receipt.
        recordClipboardWrite(len, cmdLike);
        return result;
      });
    }
  }

  if (nativeClipboardWrite) {
    {
      softPatchProto(clip, "write", function (this: Clipboard, data: ClipboardItem[]): Promise<void> {
        // Snapshot the items the browser is about to write: reading the page's
        // array after the write lets it swap in a benign item first (#1166).
        let items: ClipboardItem[] = [];
        try {
          if (!stopped) items = [...data];
        } catch {
          // Non-iterable input: the native write rejects it below.
        }
        // Only send the bridge message after the native write succeeds.
        return nativeApply(nativeClipboardWrite!, this, [data]).then((result) => {
          // Try to read text/plain content from ClipboardItems for command detection.
          // Non-text MIME types are skipped (blobs may be expensive to read).
          let inspected = false;
          try {
            for (const item of items) {
              if (item.types.includes("text/plain")) {
                item.getType("text/plain").then((blob) => {
                  blob.text().then((text) => {
                    recordClipboardWrite(text.length, looksLikeCommand(text));
                  }).catch(() => {});
                }).catch(() => {});
                inspected = true;
                break;
              }
            }
          } catch {
            // ClipboardItem API may not be fully available
          }
          if (!inspected) {
            recordClipboardWrite(-1, false);
          }
          return result;
        });
      });
    }
  }
}

// --- PushState detection helpers ---

/**
 * Heuristic: does the new path look like a cross-origin navigation attempt?
 *
 * Attackers use pushState to set the URL path to something like
 * `/accounts.google.com/signin` or `/www.chase.com/secure/login` to
 * make the address bar appear as if the user navigated to a trusted site.
 *
 * We check for domain-like segments (containing dots) in the new path
 * that do not match the current hostname.
 *
 * Legitimate SPAs typically push paths like `/dashboard`, `/user/123`,
 * `/products/widget` -- none of which contain dots that look like domains.
 */
function pathLooksCrossOrigin(newUrl: string): boolean {
  try {
    const parsed = natives.url(newUrl, location.href);
    // Only inspect same-origin pushState (cross-origin would throw)
    if (parsed.origin !== location.origin) return false;

    const segments = natives.split(parsed.pathname, "/");
    const currentHost = natives.lower(location.hostname);
    for (let index = 0; index < segments.length; index++) {
      const rawSeg = segments[index]!;
      let seg: string;
      try { seg = natives.decode(rawSeg); } catch { seg = rawSeg; }
      const dots = natives.split(seg, ".").length - 1;
      // Require 2+ dots to distinguish real domains (accounts.google.com)
      // from file names (style.css), version strings (v1.2.3), etc.
      if (dots >= 2 && natives.test(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i, seg)) {
        if (natives.lower(seg) !== currentHost) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Check if a pushState/replaceState call is suspicious.
 *
 * Returns a reason string if suspicious, or null if benign.
 */
function checkPushStateSuspicious(url: string | null | undefined, _method: string): string | null {
  if (isOff()) return null;

  const now = nowMs();
  // The caller coerces exactly once up front (#891). This must stay a plain
  // read and never stringify the argument again: a stateful toString must not
  // show the detector a different path than the one the native call committed.
  const urlStr = url ?? "";

  // --- Rapid-fire detection ---
  // Track timestamps and prune old entries
  natives.push(pushStateTimestamps, now);
  // Prune to the window AND cap the buffer so a synchronous flood (all timestamps === now,
  // nothing pruned) can't grow it unbounded. (#302)
  pushStateTimestamps = pruneTimestampWindow(
    pushStateTimestamps,
    now,
    PUSHSTATE_RAPID_WINDOW_MS,
    PUSHSTATE_RAPID_CAP,
    natives,
  );

  if (pushStateTimestamps.length >= PUSHSTATE_RAPID_THRESHOLD) {
    // In a rapid burst, emit at most one rapid_pushstate per window (cooldown) AND suppress
    // every other alert (including the gesture-correlated one below) for the rest of the burst.
    // Emitting per-call — via EITHER alert type — would saturate the priority bridge queue
    // before the handshake and drop a later ns-nav-blocked, losing that detection. (#302)
    const rapid = shouldEmitRapidPushState(now, lastRapidPushStateEmitAt, PUSHSTATE_RAPID_WINDOW_MS);
    lastRapidPushStateEmitAt = rapid.lastEmitAt;
    return rapid.emit ? "rapid_pushstate" : null;
  }

  // --- Gesture-correlated domain-like path (only below the rapid threshold, so it is
  // inherently rate-limited and cannot flood) ---
  if (lastGestureTs > 0 && (now - lastGestureTs) <= PUSHSTATE_GESTURE_WINDOW_MS) {
    if (urlStr && pathLooksCrossOrigin(urlStr)) {
      return "domain_like_path_after_gesture";
    }
  }

  return null;
}

const historyPrototype = History.prototype;
const nativePushState = historyPrototype.pushState;
const nativeReplaceState = historyPrototype.replaceState;

function patchHistory(): void {
  for (const [method, native] of [["pushState", nativePushState], ["replaceState", nativeReplaceState]] as const) {
    const patchedHistory = function (this: History, _data: unknown, _unused: string): void {
      const args = arguments; // eslint-disable-line prefer-rest-params -- Preserve supplied arity and native function.length.
      // Forward actual arity so the native still rejects missing required arguments.
      if (args.length < 2) return nativeApply(native, this, args);
      // WebIDL converts the required DOMString `unused` before the optional URL.
      args[1] = `${args[1]}`;
      const rawUrl = args[2] as string | URL | null | undefined;
      // Native and observer share one ToString; Symbol still throws (#891).
      const url = rawUrl === undefined || rawUrl === null ? rawUrl : `${rawUrl}`;
      if (args.length > 2) args[2] = url;
      const result = nativeApply(native, this, args);
      const reason = checkPushStateSuspicious(url, method);
      if (reason) {
        postToIsolated("ns-pushstate-suspicious", { ts: nowMs(), url: url ?? "", method, reason });
        if (debug) console.debug(`[NavSentinel] suspicious ${method}`, { url, reason });
      }
      return result;
    };
    // Observational hooks stay wrappable by strict-mode SPA routers.
    softPatchProto(History.prototype, method, patchedHistory);
  }
}

/**
 * Intercept opener.location writes from child windows.
 *
 * In a DoubleClickjacking attack the child window navigates the opener
 * to a sensitive page (OAuth consent, MFA confirm) so the user's second
 * click lands on that page. We detect this by defining a setter on
 * window.opener that records the navigation attempt and forwards it to
 * the isolated world.
 *
 * This only has an effect in the *child* window, where `window.opener`
 * is non-null.  The parent's isolated-world script correlates the
 * opener-nav event with click timing to flag the attack.
 */
function patchOpenerLocation(): void {
  // Only relevant when this page was opened by another page.
  if (!window.opener) return;

  // Capture the real opener reference before anyone can tamper with it.
  const realOpener = window.opener;

  function recordOpenerNav(url: string): string {
    lastOpenerNavTs = nowMs();
    lastOpenerNavUrl = url;
    postToIsolated("ns-dblclick-opener-nav", { url, ts: lastOpenerNavTs });
    return url;
  }

  // Proxy the Location object to intercept .href setter, .assign(), and .replace().
  // Without this, an attacker can bypass the opener Proxy by calling methods
  // directly on the real Location object returned by the get trap.
  function createLocationProxy(): typeof realOpener.location {
    const realLocation = realOpener.location;
    // Native Location methods are immutable own properties: replacing them
    // on a Proxy(realLocation) violates get invariants (#1016). Reflect lazily
    // onto an extensible facade, preserving the native receiver and href path.
    const facade = Object.create(null);
    const methodCache = new Map<
      PropertyKey,
      [native: (...args: unknown[]) => unknown, wrapper: (...args: unknown[]) => unknown]
    >();

    function readNative(_target: unknown, prop: PropertyKey): unknown {
      const nativeMethod = Reflect.get(realLocation, prop) as unknown;
      if (typeof nativeMethod !== "function") return nativeMethod;
      const cached = methodCache.get(prop);
      if (cached?.[0] === nativeMethod) return cached[1];
      let wrapper: (...args: unknown[]) => unknown;
      if (prop === "assign" || prop === "replace") {
        wrapper = (...args: unknown[]): unknown => {
          // Preserve missing arguments; convert URL objects once, like native.
          if (args.length) args[0] = recordOpenerNav(`${args[0]}`);
          return Reflect.apply(nativeMethod, realLocation, args);
        };
      } else {
        wrapper = nativeMethod.bind(realLocation);
      }
      methodCache.set(prop, [nativeMethod as (...args: unknown[]) => unknown, wrapper]);
      return wrapper;
    }

    function writeNative(_target: unknown, prop: PropertyKey, value: unknown): boolean {
      if (prop === "href") {
        value = recordOpenerNav(`${value}`);
      }
      return Reflect.set(realLocation, prop, value);
    }

    return new Proxy(facade, {
      get: readNative,
      set: writeNative,
      has: (_target, prop) => Reflect.has(realLocation, prop),
      ownKeys: () => Reflect.ownKeys(realLocation),
      getPrototypeOf: () => Reflect.getPrototypeOf(realLocation),
      // Configurable descriptor copies satisfy facade invariants; this is not
      // exact native branding or unforgeable descriptor equivalence.
      getOwnPropertyDescriptor(_target, prop) {
        const current = Reflect.getOwnPropertyDescriptor(realLocation, prop);
        if (!current) return undefined;
        current.configurable = true;
        if ("value" in current) {
          current.value = readNative(null, prop);
        } else {
          if (current.get) current.get = current.get.bind(realLocation);
          if (current.set) current.set = (value: unknown): void => { writeNative(null, prop, value); };
        }
        return current;
      },
      // Never lock the empty facade and recreate native Proxy invariants.
      defineProperty: (_target, prop, desc) => desc.configurable === true && Reflect.defineProperty(realLocation, prop, desc),
      deleteProperty: (_target, prop) => Reflect.deleteProperty(realLocation, prop),
      preventExtensions: () => false,
      setPrototypeOf: () => false,
    });
  }

  try {
    const locationProxy = createLocationProxy();

    // Watch for direct property assignment: window.opener.location = url
    // We proxy the opener object so we can intercept .location sets.
    const openerProxy = new Proxy(realOpener, {
      set(_target, prop, value) {
        if (prop === "location") {
          // Forward exactly the observed string; reject Symbol like native.
          // Allow the navigation to proceed so the attack surface
          // remains observable (the isolated-world will flag the click).
          return Reflect.set(realOpener, prop, recordOpenerNav(`${value}`));
        }
        try {
          Reflect.set(realOpener, prop, value);
        } catch {
          // ignore cross-origin errors
        }
        return true;
      },
      get(_target, prop) {
        if (prop === "location") {
          // Return the proxied Location to intercept .href, .assign(), .replace()
          return locationProxy;
        }
        try {
          const val = Reflect.get(realOpener, prop);
          if (val === realOpener) return openerProxy; // opener.window, opener.self
          // Not bind(): that would hide what a function carries, such as opener.$.ajax.
          return typeof val !== "function" ? val : new Proxy(val, {
            apply: (fn, self, args) => Reflect.apply(fn, self === openerProxy || !self ? realOpener : self, args),
          });
        } catch {
          return undefined;
        }
      }
    });

    // Use configurable: false to prevent attacker code from redefining
    // window.opener after the proxy is installed.
    // Preserve setter so pages that intentionally do `window.opener = null`
    // (a common security hardening pattern) still work correctly.
    let current: typeof realOpener | null = openerProxy;
    Object.defineProperty(window, "opener", {
      get() { return current; },
      set(value) {
        // Allow disowning the opener (security best practice) but do not
        // allow replacing it with an arbitrary object.
        if (value === null || value === undefined) {
          current = null;
        }
        // Silently ignore other assignments; the proxy stays in place.
      },
      configurable: false
    });

    // A sign-in or payment pop-up checks that a message comes from its opener, by
    // comparing the two: `event.source === window.opener`. In a frame that its own page
    // opened by name, the opener is the parent, and there the parent must stay equal.
    if (realOpener !== window.parent && realOpener !== window.top) {
      const source = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "source")!;
      const readSource = source.get!;
      source.get = nativeLooking(source, "get", function (this: MessageEvent) {
        const from = Reflect.apply(readSource, this, []);
        return from === realOpener ? openerProxy : from;
      });
      Object.defineProperty(MessageEvent.prototype, "source", source);
    }
  } catch {
    // Some environments (cross-origin) may prevent redefining window.opener.
    // Fall back gracefully -- the SW child-close correlation still works.
  }
}

// Also intercept document.execCommand("copy") as an evasion vector. Wrapped on
// Document.prototype for the same reason as the clipboard methods (#1166).
const nativeExecCommand = document.execCommand;
softPatchProto(documentPrototype, "execCommand", function (this: Document, command: string): boolean {
    // Convert once, as the native would, so a stateful command object cannot
    // say "copy" to the browser and something else to this check; and cover
    // "cut". The selection is read first because a cut deletes it (#1166).
    const name = `${command}`;
    const clipLike = !stopped && natives.test(/^c(opy|ut)$/i, name);
    let selText = "";
    if (clipLike) {
      try {
        // The receiving document's selection, matching the forwarded receiver.
        selText = this.getSelection()?.toString() ?? "";
      } catch {
        // getSelection may throw in some contexts
      }
    }
    // eslint-disable-next-line prefer-rest-params -- Keep native arity and distinguish omitted args.
    if (arguments.length) arguments[0] = name;
    // eslint-disable-next-line prefer-rest-params -- Forward the original supplied count and untouched extra arguments.
    const result = nativeApply(nativeExecCommand, this, arguments);
    // Only emit clipboard event when the copy or cut actually succeeded
    if (clipLike && result && !popupGuardOff()) {
      const cmdLike = looksLikeCommand(selText);
      postToIsolated("ns-clipboard-write", {
        ts: nowMs(),
        contentLength: selText.length || -1,
        looksLikeCommand: cmdLike,
      });
    }
    return result;
  });

/**
 * Track double-click timing for DoubleClickjacking correlation.
 * When two clicks land within DBLCLICK_WINDOW_MS and a window.open
 * fired between them, notify the isolated world.
 */
let lastClickTs = 0;
onPage(
  window,
  "click",
  () => {
    const now = nowMs();
    const gap = now - lastClickTs;
    if (gap > 0 && gap <= DBLCLICK_WINDOW_MS) {
      // This is the second click of a double-click.
      const openBetween = lastWindowOpenTs > lastClickTs && lastWindowOpenTs <= now;
      const openerNavRecent = lastOpenerNavTs > 0 && (now - lastOpenerNavTs) <= OPENER_NAV_STALE_MS;
      if (openBetween || openerNavRecent) {
        postToIsolated("ns-dblclick-second-click", {
          ts: now,
          firstClickTs: lastClickTs,
          windowOpenTs: lastWindowOpenTs,
          openerNavTs: lastOpenerNavTs,
          openerNavUrl: lastOpenerNavUrl
        });
      }
    }
    lastClickTs = now;
  }
);

// patchOpenerLocation must run first to capture window.opener before any
// other script can save a reference to the real opener object.
patchOpenerLocation();
patchOpen();
// No patchLocation(): see LOCATION_INTERCEPTION_BOUNDARY (#458).
patchForms();
patchScriptedClicks();
patchClipboard();
patchHistory();
postToIsolated("ns-main-guard-ready");
