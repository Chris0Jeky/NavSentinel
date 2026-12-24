/**
 * Pure helpers extracted from main_guard.ts so the DoS-hardening logic can be
 * unit-tested directly (main_guard patches MAIN-world prototypes at import time,
 * so it is not unit-importable). The MAIN-world wiring that calls these is
 * covered by the Gym/E2E pushstate fixtures. (#301, #302)
 */
import type { MainWorldNatives } from "./main_world_natives";

/**
 * Create a guard-local blocked-action ID allocator (#933). The returned closure
 * owns an unbounded BigInt sequence, so every ID in one document/guard lifetime
 * is unique without consulting page-overridable clocks or entropy. IDs are
 * intentionally predictable: the authenticated bridge and one-use Map entry are
 * the authority boundary; uniqueness prevents one prompt from naming a closure
 * that a later blocked action silently replaced.
 */
export function createBlockedActionIdAllocator(initialSequence = 0n): () => string {
  let sequence = initialSequence;
  return () => {
    sequence += 1n;
    return `blocked-action-${sequence}`;
  };
}

/**
 * Evict the oldest entries from `map` until its size is at most `maxSize`.
 * Map iteration is insertion-ordered, so the first key is the oldest. Returns
 * the number of entries evicted.
 *
 * Used to bound `blockedActions` (#301): a page can call window.open /
 * form.submit / form.requestSubmit in a tight synchronous loop, and every blocked
 * call inserts a live closure-bearing entry that the TTL-only prune cannot
 * remove within the 5s window — without a cap the Map grows unbounded. Called
 * after every insert, so the Map is at most one over the cap and the loop runs
 * once; an evicted entry's allow-closure is gone, but the ns-allow-action
 * handler degrades gracefully (missing id → no-op).
 */
export function enforceMapSizeCap<K, V>(map: Map<K, V>, maxSize: number, natives?: MainWorldNatives): number {
  if (maxSize < 0) maxSize = 0;
  let evicted = 0;
  while ((natives ? natives.mapSize(map) : map.size) > maxSize) {
    const oldest = natives ? natives.oldest(map) : map.keys().next();
    if (oldest.done) break;
    if (natives) natives.mapDelete(map, oldest.value);
    else map.delete(oldest.value);
    evicted++;
  }
  return evicted;
}

/**
 * Prune a timestamp list to entries within `[now - windowMs, now]` and cap its
 * length to the `cap` most-recent. The cap is the load-bearing part for #302:
 * in a tight SYNCHRONOUS pushState loop every timestamp equals `now`, so the
 * window filter removes nothing and the array would grow unbounded (and re-filter
 * O(n) each call). We only ever need to know whether the count reached the rapid
 * threshold, so a small cap bounds memory and CPU without losing that signal.
 */
export function pruneTimestampWindow(
  timestamps: number[],
  now: number,
  windowMs: number,
  cap: number,
  natives?: MainWorldNatives,
): number[] {
  const cutoff = now - windowMs;
  const pruned: number[] = [];
  for (let index = 0; index < timestamps.length; index++) {
    const ts = timestamps[index]!;
    if (ts >= cutoff) {
      if (natives) natives.push(pruned, ts);
      else pruned.push(ts);
    }
  }
  // A non-positive cap means "keep nothing". Guard it explicitly: slice(-cap) with
  // cap === 0 is slice(-0), and -0 normalizes to +0 under ToIntegerOrInfinity, so
  // slice(0) would return the WHOLE array — the opposite of a zero cap. A negative
  // cap would also mis-slice from the front. Dormant today (the only caller passes
  // PUSHSTATE_RAPID_CAP = 8) but a latent footgun in a DoS-cap helper. (#401)
  if (cap <= 0) return [];
  if (pruned.length > cap) {
    const offset = pruned.length - cap;
    for (let index = 0; index < cap; index++) pruned[index] = pruned[index + offset]!;
    pruned.length = cap;
  }
  return pruned;
}

/** Decision returned by {@link shouldEmitRapidPushState}. */
export interface RapidPushStateDecision {
  /** Whether to emit a `rapid_pushstate` alert now. */
  emit: boolean;
  /** The new value of the caller's "last emitted at" timestamp. */
  lastEmitAt: number;
}

/**
 * Cooldown gate for `rapid_pushstate` alerts (#302). The caller invokes this only
 * once the windowed pushState count has reached the rapid threshold; this then
 * allows at most ONE alert per `cooldownMs`.
 *
 * The old code emitted on EVERY call past the threshold, so a tight pushState loop
 * produced one priority bridge message per call. Before the bridge handshake those
 * buffer into the 32-slot priority OutboundQueue; ~32 duplicates fill it and a later
 * (also-priority) `ns-nav-blocked` is silently dropped — detection lost for a real
 * blocked navigation. A per-window cooldown keeps a sustained flood to a few alerts
 * (re-alerting, unlike a one-shot flag) while leaving the queue room for `ns-nav-blocked`.
 */
export function shouldEmitRapidPushState(
  now: number,
  lastEmitAt: number,
  cooldownMs: number,
): RapidPushStateDecision {
  if (lastEmitAt === 0 || now - lastEmitAt >= cooldownMs) {
    return { emit: true, lastEmitAt: now };
  }
  return { emit: false, lastEmitAt };
}

/**
 * Upper bound on `domain_like_path_after_gesture` (gesture-branch) pushstate alerts that
 * can be emitted within one gesture window (#377/F1). That branch only fires for pushState
 * events BELOW the rapid threshold (at or above it, the rapid branch + its cooldown handle
 * the flood), so it is inherently rate-limited: at most `rapidThreshold - 1` events per
 * `rapidWindowMs`, sustained across `gestureWindowMs`. The result must stay well under the
 * priority OutboundQueue's scarce-signal capacity, or a future constant change could let
 * this scarce signal itself flood the buffer. Enforced by a unit test on the production
 * constants; keep that test in sync with the PUSHSTATE_* constants in main_guard.ts.
 */
export function gestureBranchEmissionBound(
  gestureWindowMs: number,
  rapidWindowMs: number,
  rapidThreshold: number,
): number {
  // Events strictly below the rapid threshold per rapid window (at/above it the rapid
  // branch + cooldown take over). A threshold of 1 leaves zero below-threshold events,
  // so the gesture branch can never fire.
  const belowThresholdPerWindow = Math.max(0, rapidThreshold - 1);
  if (!Number.isFinite(rapidWindowMs) || rapidWindowMs <= 0) return Number.POSITIVE_INFINITY;
  return Math.ceil((gestureWindowMs * belowThresholdPerWindow) / rapidWindowMs);
}

/**
 * Upper bound on how many direct child navigables {@link resolveChildNavigable}
 * compares by identity. Callers read `window.length` through its native getter,
 * but the cap keeps a malformed or hostile value from producing an unbounded
 * scan in the MAIN world.
 */
export const MAX_CHILD_NAVIGABLE_SCAN = 256;

/** What {@link resolveChildNavigable} reads from the current window. */
export interface ChildNavigableView {
  /** This browsing context's own current name. */
  selfName: string;
  /** Lowercase only the reserved-keyword comparison through a captured native. */
  lowercaseTarget(target: string): string;
  /** Browser-owned named-property lookup for `name` on this window. */
  namedObject(name: string): unknown;
  /** Number of direct child navigables. */
  childCount: number;
  /** The WindowProxy of direct child navigable `index`. */
  child(index: number): unknown;
}

/**
 * Return the direct child WindowProxy a target name resolves to, or `null` when
 * that name can navigate this context, a new context, or something other than a
 * direct child. Identity is load-bearing for #865: after the original form's
 * `formdata` handlers run, the runtime re-resolves the target and requires the
 * SAME child before replaying the captured payload.
 */
export function resolveChildNavigable(target: string, view: ChildNavigableView): unknown | null {
  if (!target) return null;
  const keyword = view.lowercaseTarget(target);
  if (keyword === "_self" || keyword === "_top" || keyword === "_parent" || keyword === "_blank") {
    return null;
  }
  if (target === view.selfName) return null;

  const candidate = view.namedObject(target);
  if (candidate === null || candidate === undefined) return null;

  let count = view.childCount;
  if (typeof count !== "number" || count !== count || count <= 0) return null;
  if (count > MAX_CHILD_NAVIGABLE_SCAN) count = MAX_CHILD_NAVIGABLE_SCAN;
  count |= 0;
  for (let index = 0; index < count; index += 1) {
    if (view.child(index) === candidate) return candidate;
  }
  return null;
}

/**
 * Redirect (form-submit) allowance for the MAIN-world guard (#864).
 *
 * The isolated world decides every trusted click and, when it allows one,
 * sends `ns-allow` over the bridge MessagePort. That message is delivered a
 * task later, so a page that submits its own form synchronously or in a
 * microtask from its click handler used to find no allowance, while the same
 * submit deferred by one task passed. The MAIN world therefore arms the SAME
 * allowance for the click's own task from a document-capture listener that runs
 * after the isolated world's window-capture decision. Every trusted click that
 * world allows arms it, as the deferred grant always did; only a click that
 * world stops (its interceptBlank/blockSameTab branches call
 * stopImmediatePropagation) never reaches the listener. The isolated message
 * stays the authority for everything after that task.
 *
 * Invariant: this never grants more than the one-task-deferred submit already
 * got. The same-task arm is armed only in the top frame, where it matches the
 * isolated grant's unrestricted scope (child frames wait for the isolated grant
 * bound to the declared submit action). The helpers still accept a restricted
 * scope because the isolated grant uses it. The arm is cleared by the
 * next timer tick and in any case within the grant TTL (a delayed timer cannot
 * stretch it further), and shares the per-gesture budget: the isolated follow-up for an armed
 * click keeps the redirects already spent instead of resetting them. The
 * follow-up is recognised by the click's `event.timeStamp`, which both worlds
 * read from the same Event (measured identical on Chromium).
 */
export interface RedirectAllowanceState {
  /** End of the window granted by the isolated world's `ns-allow`; 0 = none. */
  until: number;
  restrict: boolean;
  target: string;
  /** Same-task allowance armed by this world's trusted-click listener. */
  sameTaskArmed: boolean;
  sameTaskArmedAt: number;
  sameTaskRestrict: boolean;
  sameTaskTarget: string;
  /** Redirects spent in the current gesture, shared by both allowances. */
  count: number;
  /** `event.timeStamp` of armed clicks whose isolated grant has not arrived. */
  pendingFollowUps: number[];
  /** Event-clock boundary consumed by child replay, including undelivered grants. */
  retiredThrough: number;
}

export interface RedirectAllowanceLimits {
  /** Lifetime of an isolated grant, and the outer bound of a same-task arm. */
  ttlMs: number;
  /** Redirects one gesture may spend across both allowances. */
  maxPerGesture: number;
  /** Bound on remembered same-task arms awaiting their follow-up. */
  maxPendingFollowUps: number;
}

/** Where a redirect allowance may be spent. */
export interface RedirectAllowanceScope {
  /** When true, only `target` (an exact action URL) may be spent. */
  restrict: boolean;
  target: string;
}

export function createRedirectAllowance(): RedirectAllowanceState {
  return {
    until: 0,
    restrict: false,
    target: "",
    sameTaskArmed: false,
    sameTaskArmedAt: 0,
    sameTaskRestrict: false,
    sameTaskTarget: "",
    count: 0,
    pendingFollowUps: [],
    retiredThrough: -1,
  };
}

/**
 * Arm the allowance for the current task after a trusted click that the
 * isolated world did not block. Starts the gesture's budget, as the isolated
 * grant for the same click would one task later.
 */
export function armSameTaskRedirect(
  state: RedirectAllowanceState,
  now: number,
  gestureTs: number,
  scope: RedirectAllowanceScope,
  limits: RedirectAllowanceLimits,
  natives?: MainWorldNatives,
): void {
  if (gestureTs <= state.retiredThrough) return;
  state.count = 0;
  state.sameTaskArmed = true;
  state.sameTaskArmedAt = now;
  state.sameTaskRestrict = scope.restrict;
  state.sameTaskTarget = scope.target;
  if (natives) natives.push(state.pendingFollowUps, gestureTs);
  else state.pendingFollowUps.push(gestureTs);
  if (state.pendingFollowUps.length > limits.maxPendingFollowUps) dropFollowUps(state.pendingFollowUps, 1);
}

function dropFollowUps(pending: number[], count: number): void {
  for (let index = count; index < pending.length; index++) pending[index - count] = pending[index]!;
  pending.length -= count;
}

/** End the same-task arm; called from the next task. */
export function endSameTaskRedirect(state: RedirectAllowanceState): void {
  state.sameTaskArmed = false;
}

/**
 * Apply an isolated-world `ns-allow` grant. When it carries the `gestureTs` of
 * a click this world already armed, it is that click's follow-up and the
 * gesture's spent redirects carry over; any grant without a matching click
 * (a rollback grant, a click this world never saw) restarts the budget exactly
 * as before #864. Grants arrive in click order over one port, so armed clicks
 * older than the matched one never received a grant and are dropped.
 */
export function applyIsolatedRedirectAllowance(
  state: RedirectAllowanceState,
  now: number,
  grant: RedirectAllowanceScope & { allowRedirect: boolean; gestureTs?: number },
  limits: RedirectAllowanceLimits,
): void {
  // A replay may precede both this bridge delivery and the document listener.
  // Ignore its old grant completely: it must not renew or widen newer authority.
  if (grant.gestureTs !== undefined && grant.gestureTs <= state.retiredThrough) return;
  const pending = state.pendingFollowUps;
  let match = -1;
  if (grant.gestureTs !== undefined) {
    for (let index = 0; index < pending.length; index++) {
      if (pending[index] === grant.gestureTs) { match = index; break; }
    }
  }
  if (match >= 0) {
    dropFollowUps(pending, match + 1);
  } else {
    state.count = 0;
  }
  state.until = grant.allowRedirect ? now + limits.ttlMs : 0;
  state.restrict = grant.restrict;
  state.target = grant.target;
}

/**
 * Retire the current gesture before child-only replay invokes page callbacks.
 * This is deliberately independent of the replay's URL: an unrelated scoped
 * grant must not survive just because consumeRedirect would reject that URL.
 * Keep pendingFollowUps so a delayed follow-up to an in-task arm cannot reset
 * the retired budget. The native Event-clock cutoff also retires clicks whose
 * bridge grant or document-capture observer has not arrived yet. Only a newer
 * gesture or an explicit independent grant can renew it; equal-time ties deny.
 */
export function exhaustRedirectAllowance(
  state: RedirectAllowanceState,
  limits: RedirectAllowanceLimits,
  retiredThrough = state.retiredThrough,
): void {
  if (retiredThrough > state.retiredThrough) state.retiredThrough = retiredThrough;
  state.count = limits.maxPerGesture;
  state.sameTaskArmed = false;
}

/**
 * Spend one redirect for a submission to `actionUrl` if either allowance
 * covers it and the gesture budget is not exhausted.
 */
export function consumeRedirect(
  state: RedirectAllowanceState,
  now: number,
  actionUrl: string | undefined,
  limits: RedirectAllowanceLimits,
): boolean {
  if (state.count >= limits.maxPerGesture) return false;
  const inScope = (restrict: boolean, target: string) =>
    !restrict || (actionUrl !== undefined && actionUrl !== "" && actionUrl === target);
  const isolated = state.until > 0 && now <= state.until && inScope(state.restrict, state.target);
  const sameTask =
    state.sameTaskArmed &&
    now - state.sameTaskArmedAt <= limits.ttlMs &&
    inScope(state.sameTaskRestrict, state.sameTaskTarget);
  if (!isolated && !sameTask) return false;
  state.count += 1;
  return true;
}

/**
 * #943: a link whose click the page cancels and replaces with
 * its own `window.open()`. YouTube's embedded player does this for "Watch on
 * YouTube", and so do many share and "open in new tab" widgets. The native
 * click would have gone to the link's own href. A plain link would have gone
 * there in this tab, so the page gains a tab in place of the move, never both
 * (canva.com opens its links this way). So a trusted
 * click on such a link arms a one-shot allowance bound to the link's origin and
 * path, and for a plain link to its whole address (`/go?to=`). A different destination, a target that could navigate an existing
 * browsing context (`_top`, `_self`, `_parent`, or a name), or an open after
 * the short lifetime stays gated.
 */
export interface AnchorOpenIntent {
  origin: string;
  pathname: string;
  /** Set when the whole address must match: a plain link. */
  href?: string | undefined;
  until: number;
}

export function anchorOpenIntentFor(
  href: string, now: number, ttlMs: number, natives?: MainWorldNatives, exact = false
): AnchorOpenIntent | null {
  let parsed: Pick<URL, "protocol" | "origin" | "pathname" | "href">;
  try {
    parsed = natives ? natives.url(href) : new URL(href);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return { origin: parsed.origin, pathname: parsed.pathname, href: exact ? parsed.href : undefined, until: now + ttlMs };
}

export function matchesAnchorOpenIntent(
  intent: AnchorOpenIntent | null,
  now: number,
  url: string | undefined,
  target: string | undefined,
  baseHref: string,
  natives?: MainWorldNatives,
): boolean {
  if (!intent || now > intent.until) return false;
  const normalizedTarget = natives ? natives.lower(natives.trim(target ?? "")) : (target ?? "").trim().toLowerCase();
  if (normalizedTarget !== "" && normalizedTarget !== "_blank") return false;
  if (url === undefined || (natives ? natives.trim(url) : url.trim()) === "") return false;
  let parsed: Pick<URL, "origin" | "pathname" | "href">;
  try {
    parsed = natives?.url(url, baseHref) ?? new URL(url, baseHref);
  } catch {
    return false;
  }
  return parsed.origin === intent.origin && parsed.pathname === intent.pathname &&
    (intent.href === undefined || parsed.href === intent.href);
}

/**
 * Form target for the subframe self-exemption (#1055).
 * The caller supplies the invoker captured at MAIN-world startup. Null means
 * the getter is missing, threw, or returned a non-string, so the exemption
 * must not be granted. An empty string is a real self target and is distinct.
 */
/**
 * Content attribute for a MAIN-world gate decision (#1061).
 * Undefined means the captured reader is missing, threw, or returned a
 * non-string. Null means the attribute is absent. Those are different:
 * an empty action is a real document submit, and a failed read must not
 * become one.
 */
export function readCapturedAttribute(
  element: Element,
  name: string,
  nativeGetAttribute: ((element: Element, qualifiedName: string) => string | null) | undefined,
): string | null | undefined {
  if (!nativeGetAttribute) return undefined;
  try {
    const value = nativeGetAttribute(element, name);
    return value === null || typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Popup-intent ancestry through a document-start bound invoker (#1063).
 * Null is a confirmed miss; undefined means unreadable and cannot arm intent.
 * Calling the invoker directly avoids its page-mutable .call/.apply properties.
 */
export function readCapturedClosest(
  element: Element,
  selector: string,
  nativeClosest: ((element: Element, selector: string) => Element | null) | undefined,
): Element | null | undefined {
  if (!nativeClosest) return undefined;
  try {
    const value = nativeClosest(element, selector);
    // Not `instanceof Element`: a page can replace that global.
    return typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function readCapturedFormTarget(
  form: HTMLFormElement,
  nativeTargetGetter: ((form: HTMLFormElement) => string) | undefined,
): string | null {
  if (!nativeTargetGetter) return null;
  try {
    const value = nativeTargetGetter(form);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

// HTML whitespace only; avoid RegExp @@replace/exec and String prototype hooks.
function trimHtmlWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  const whitespace = (c: string | undefined) => c === "\t" || c === "\n" || c === "\f" || c === "\r" || c === " ";
  while (start < end && whitespace(value[start])) start++;
  while (end > start && whitespace(value[end - 1])) end--;
  let result = "";
  for (let index = start; index < end; index++) result += value[index];
  return result;
}

/**
 * The URL a form submission goes to, as Chromium computes it (#900). An action
 * that is missing, empty or only HTML whitespace means the document's own URL.
 * Any other action resolves against the document's base URL, which
 * `<base href>` can point at another origin. Null when it does not parse.
 *
 * The MAIN-world gate uses this; the isolated world's declared-action binding
 * keeps an identical copy (nav_authority.ts), so a child frame's click grant
 * matches the submit it declared. A null base URL (the loader's early capture
 * is missing) leaves an absolute action usable and a relative one unresolved.
 */
export function resolveFormActionUrl(
  rawAction: string | null | undefined,
  documentUrl: string,
  baseUrl: string | null,
  natives?: MainWorldNatives,
): string | null {
  const action = trimHtmlWhitespace(rawAction ?? "");
  try {
    if (natives) return !action ? natives.url(documentUrl).href : natives.url(action, baseUrl ?? undefined).href;
    if (!action) return new URL(documentUrl).toString();
    if (baseUrl === null) return new URL(action).toString();
    return new URL(action, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Labels of controls that act on the page itself (play, close, skip). A click
 * on one never asks for another site in a new window, so a popup it triggers
 * to a different site is a hijacked click. Whole-label match only: "Play now on
 * Example" or "Get it on Google Play" keep ordinary button authority.
 */
const IN_PAGE_LABEL =
  /^\W*(?:(?:play|pause|resume|replay|stop|(?:un)?mute|close|dismiss|skip|cancel|full ?screen|no,? thanks|not now|got it)(?: (?:the )?(?:videos?|ads?|movie|episode|this))?|[×✕✖▶])\W*$/i;

export function isInPageLabel(label: string, natives: MainWorldNatives): boolean {
  return label.length > 0 && label.length <= 32 && natives.test(IN_PAGE_LABEL, label);
}

/**
 * Whether two hosts look like one site. The MAIN world cannot carry the
 * public-suffix list, so a two-letter TLD after a short label (`co.uk`) counts
 * as one suffix. Both directions of error only decide whether to ask.
 */
export function looksSameSite(a: string, b: string, natives: MainWorldNatives): boolean {
  if (a === b) return true;
  const left = natives.split(a, ".");
  const right = natives.split(b, ".");
  const last = left[left.length - 1]!;
  if (left.length < 2 || natives.test(/^\d*$/, last)) return false;
  const second = left[left.length - 2]!;
  const depth = last.length === 2 && second.length <= 3 ? 3 : 2;
  if (left.length < depth || right.length < depth) return false;
  for (let index = 1; index <= depth; index++) {
    if (left[left.length - index] !== right[right.length - index]) return false;
  }
  return true;
}
