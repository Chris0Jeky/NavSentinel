/**
 * SessionStateManager: write-through cache for ephemeral SW state.
 *
 * MV3 service workers are ephemeral -- Chrome can terminate them at any time.
 * This module backs in-memory Maps with `chrome.storage.session` so state
 * survives SW restarts within a browser session.
 *
 * Design:
 *  - In-memory Maps are the primary read path (synchronous).
 *  - Every write is mirrored to `chrome.storage.session` (fire-and-forget).
 *  - On SW startup, `hydrate()` populates the in-memory Maps from session
 *    storage before the first navigation event is processed.
 *
 * Session storage is cleared when the browser closes, which is the correct
 * lifetime for ephemeral tab state.
 */

import { withoutSecrets } from "./url_secrets";
import type { OAuthFlowState } from "../content/oauth_monitor";
import type { RedirectChain } from "./redirect_chain";
import type { EventLogEntry } from "./storage";

// ---------------------------------------------------------------------------
// Storage key prefix to avoid collisions with other session data.
// ---------------------------------------------------------------------------
const PREFIX = "ns_sw:";

// ---------------------------------------------------------------------------
// Type definitions for the stored state shape.
// Each key maps to a JSON-serialisable record of tab-id entries.
// ---------------------------------------------------------------------------

export interface ChildWindowEntry {
  openerTabId: number;
  createdAt: number;
  openerNavObserved: boolean;
  /** Registrable domain of the opener at child creation, before any swap (#1172). */
  openerReg?: string;
}

/** An opener tab whose location a child wrote while it was in the background (#1172). */
export interface TabnabPendingEntry {
  origReg: string;
  ts: number;
  /** Opener was active under a popup window: deliver only once the user returns to it (#1205). */
  w?: 1;
  /** Device-code phishing: origReg is the site that sent the user to a device sign-in page. */
  k?: 1;
}

export interface AllowTargetEntry {
  url: string;
  expiresAt: number;
  matchQueryPrefix?: boolean;
  silentEvent?: EventLogEntry;
}

export interface TypedOriginEntry {
  ts: number;
  deadline: number;
}

export interface PendingRollbackEntry {
  url: string;
  prevUrl?: string;
  qualifiers: string[];
}

export interface PendingForwardEntry {
  url: string;
  ts: number;
  returnUrl?: string;
}

export interface RollbackReturnEntry {
  url: string;
  expiresAt: number;
}

export interface LastCommittedEntry {
  url: string;
  prevUrl?: string;
  qualifiers: string[];
  ts: number;
  allowedAtCommit: boolean;
}

// ---------------------------------------------------------------------------
// Restore shape validators (#339). chrome.storage.session is the extension's own
// storage, but a corrupt/partial write or a future schema change could leave a malformed
// value. _restoreMap drops any entry that fails its validator on hydrate, so a bad value
// never poisons SW logic: a non-number ts / startedAt / createdAt makes a downstream
// `now - x` comparison NaN, which silently disables a prune, makes a size-cap sort
// non-deterministic, or (for lastCommitted) flips a same-site nav into a FALSE rollback
// after a worker restart; a corrupt oauthFlow.phase can evade redirect-mismatch detection.
// ---------------------------------------------------------------------------
const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const isString = (v: unknown): v is string => typeof v === "string";
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): boolean =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

const isValidAllowTarget = (v: unknown): boolean =>
  isRecord(v) &&
  isString(v.url) &&
  isFiniteNumber(v.expiresAt) &&
  // matchQueryPrefix is optional and the write-site sets it only on strict `=== true`; a
  // corrupt truthy non-boolean would otherwise widen exact-match to prefix-match.
  (v.matchQueryPrefix === undefined || v.matchQueryPrefix === true) &&
  // silentEvent is optional; if present it must at least be an object. The write-site
  // isEventLogAppendMessage guard is the primary defence — this drops only a wholly
  // non-object value that restore-tampering could inject before it reaches appendEvent.
  (v.silentEvent === undefined || isRecord(v.silentEvent));
const isValidPendingRollback = (v: unknown): boolean =>
  isRecord(v) &&
  isString(v.url) &&
  isStringArray(v.qualifiers) &&
  // prevUrl is optional; a corrupt truthy non-string flows into the content-script
  // rollback message and isSameSiteNavigation's URL parse — keep it string-or-absent.
  (v.prevUrl === undefined || isString(v.prevUrl));
const isValidPendingForward = (v: unknown): boolean =>
  isRecord(v) &&
  isString(v.url) &&
  isFiniteNumber(v.ts) &&
  // returnUrl is optional; a corrupt truthy non-string matches neither the `=== currentUrl`
  // offer branch nor the `!returnUrl` branch, silently stranding the forward offer until
  // expiry after a restart — drop it instead of restoring poison.
  (v.returnUrl === undefined || isString(v.returnUrl));
const isValidRollbackReturn = (v: unknown): boolean =>
  isRecord(v) && isString(v.url) && isFiniteNumber(v.expiresAt);
const isValidLastCommitted = (v: unknown): boolean =>
  isRecord(v) &&
  isString(v.url) &&
  isStringArray(v.qualifiers) &&
  isFiniteNumber(v.ts) &&
  typeof v.allowedAtCommit === "boolean" &&
  // prevUrl is optional; same string-or-absent gate as pendingRollback (it reaches the same
  // same-registrable URL-parse path).
  (v.prevUrl === undefined || isString(v.prevUrl));
const isValidChildWindow = (v: unknown): boolean =>
  isRecord(v) &&
  isFiniteNumber(v.openerTabId) &&
  // Chrome tab IDs are always positive (>= 1); the producer writes tab.openerTabId verbatim.
  // A corrupt 0 / -1 (chrome.tabs.TAB_ID_NONE) would pass isFiniteNumber but make the
  // onRemoved `chrome.tabs.sendMessage(openerTabId, ns-dblclick-child-closed)` fail silently,
  // suppressing the DoubleClickjacking child-closed notification. (#339)
  v.openerTabId > 0 &&
  isFiniteNumber(v.createdAt) &&
  typeof v.openerNavObserved === "boolean" &&
  (v.openerReg === undefined || isString(v.openerReg));
const isValidTabnabPending = (v: unknown): boolean =>
  isRecord(v) && isString(v.origReg) && v.origReg !== "" && isFiniteNumber(v.ts);
const isValidTypedOrigin = (v: unknown): boolean =>
  isRecord(v) && isFiniteNumber(v.ts) && isFiniteNumber(v.deadline);
// Restorable phases. A LIVE flow is only ever 'redirect' or 'consent' in storage:
// 'callback' is set transiently and advanced to 'complete' before any persistMap, and since
// #366 the callback branch DELETES the flow before persisting, so 'complete' is never
// written either. 'complete' is nonetheless accepted here as defence-in-depth: paired with
// the dblclick opener guard's `phase !== "complete"` check (sw.ts), it neutralises a
// corrupt/tampered restored 'complete' (treated as a finished flow, not active) instead of
// letting it masquerade. 'callback' is rejected outright — the callback branch only treats
// redirect/consent as active, so a tampered 'callback' would slip past the very
// redirect-mismatch check this validator protects (#339).
const OAUTH_PHASES = new Set(["redirect", "consent", "complete"]);
const isValidOAuthFlow = (v: unknown): boolean =>
  isRecord(v) &&
  isString(v.expectedCallbackDomain) &&
  isFiniteNumber(v.startedAt) &&
  typeof v.phase === "string" &&
  OAUTH_PHASES.has(v.phase);

// ---------------------------------------------------------------------------
// Session storage key constants
// ---------------------------------------------------------------------------

const KEYS = {
  allowUntil: `${PREFIX}allowUntil`,
  gestureUntil: `${PREFIX}gestureUntil`,
  allowStarted: `${PREFIX}allowStarted`,
  allowTarget: `${PREFIX}allowTarget`,
  suppressUntil: `${PREFIX}suppressUntil`,
  typedOrigin: `${PREFIX}typedOrigin`,
  moveStart: `${PREFIX}moveStart`,
  lastSubmit: `${PREFIX}lastSubmit`,
  readyTabs: `${PREFIX}readyTabs`,
  pendingRollback: `${PREFIX}pendingRollback`,
  pendingForward: `${PREFIX}pendingForward`,
  rollbackReturn: `${PREFIX}rollbackReturn`,
  lastUrl: `${PREFIX}lastUrl`,
  lastCommitted: `${PREFIX}lastCommitted`,
  childWindow: `${PREFIX}childWindow`,
  tabnabPending: `${PREFIX}tabnabPending`,
  oauthFlow: `${PREFIX}oauthFlow`,
  redirectChains: `${PREFIX}redirectChains`,
} as const;

// ---------------------------------------------------------------------------
// Helper: convert Map to/from plain objects for JSON serialisation.
// Map keys are tab IDs (numbers), but JSON object keys are always strings.
// ---------------------------------------------------------------------------

function mapToObj<V>(map: Map<number, V>): Record<string, V> {
  const obj: Record<string, V> = {};
  for (const [k, v] of map) {
    obj[String(k)] = v;
  }
  // Sign-in codes and tokens stay in memory and are never written (#455).
  return JSON.parse(JSON.stringify(obj, (_key, value: unknown) =>
    typeof value === "string" ? withoutSecrets(value) : value)) as Record<string, V>;
}

function objToMap<V>(obj: unknown): Map<number, V> {
  const map = new Map<number, V>();
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, V>)) {
      // Tab-ID keys seat integers only: a fractional key ("1.5") would never match a
      // real tabId lookup yet occupies a slot, and a negative key (e.g. "-1",
      // chrome.tabs.TAB_ID_NONE) must not restore as live tab state. The empty-key
      // guard matters because Number("") is 0, which would otherwise seat tab 0.
      if (k.trim() === "") continue;
      const n = Number(k);
      if (Number.isInteger(n) && n >= 0) {
        map.set(n, v);
      }
    }
  }
  return map;
}

function setToArray(set: Set<number>): number[] {
  return [...set];
}

function arrayToSet(arr: unknown): Set<number> {
  const set = new Set<number>();
  if (Array.isArray(arr)) {
    for (const v of arr) {
      // Same int-only gate as objToMap: fractional/negative tab IDs never match a
      // real tab yet would persist as phantom readyTabs entries across restarts.
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
        set.add(v);
      }
    }
  }
  return set;
}

// ---------------------------------------------------------------------------
// SessionStateManager
// ---------------------------------------------------------------------------

export class SessionStateManager {
  // --- In-memory Maps (primary read path) ---
  readonly allowUntilByTab = new Map<number, number>();
  readonly gestureUntilByTab = new Map<number, number>();
  readonly allowStartedByTab = new Map<number, string>();
  readonly allowTargetByTab = new Map<number, AllowTargetEntry>();
  readonly suppressUntilByTab = new Map<number, number>();
  readonly typedOriginByTab = new Map<number, TypedOriginEntry>();
  /**
   * The page the person was on before the page's own scripts started moving the tab.
   * `at` is where the tab is now, while every move so far stayed with that site or company.
   */
  readonly moveStartByTab = new Map<number, { url: string; ts: number; at?: string }>();
  /**
   * Who submitted a form last (#898): 0 for the page itself, a frame's id for that frame's
   * scripts, and minus that id for the person acting in that frame.
   */
  readonly lastSubmitByTab = new Map<number, { by: number; ts: number }>();
  readonly readyTabs = new Set<number>();
  readonly pendingRollbackByTab = new Map<number, PendingRollbackEntry>();
  readonly pendingForwardByTab = new Map<number, PendingForwardEntry>();
  readonly rollbackReturnByTab = new Map<number, RollbackReturnEntry>();
  readonly lastUrlByTab = new Map<number, string>();
  readonly lastCommittedByTab = new Map<number, LastCommittedEntry>();
  readonly childWindowByTab = new Map<number, ChildWindowEntry>();
  readonly tabnabPendingByTab = new Map<number, TabnabPendingEntry>();
  readonly oauthFlowByTab = new Map<number, OAuthFlowState>();

  // Redirect chain data (separate because RedirectChainTracker has its own class)
  readonly redirectChainData = new Map<number, RedirectChain>();

  /** Text read back at start-up: its addresses have lost their sign-in secrets. */
  private readonly restoredText = new Set<string>();

  /**
   * Whether a remembered address is this one. Only an address whose text was read back
   * after a restart may differ, and only in its secrets; any other must match exactly.
   */
  isRemembered(remembered: string | undefined, url: string): boolean {
    return remembered === url || (remembered !== undefined &&
      this.restoredText.has(remembered) && remembered === withoutSecrets(url));
  }

  private _hydrated = false;
  private _canPersist = false;
  private _hydratePromise: Promise<void> | null = null;

  /** Whether hydrate() has completed (success OR degraded read-failure). */
  get hydrated(): boolean {
    return this._hydrated;
  }

  /**
   * Whether persistence is enabled. False before hydration AND after a failed
   * hydrate (degraded mode), so a transient session.get read failure cannot let
   * persistAll()/persistMap() overwrite the still-present session storage we
   * merely failed to read (#228.2). Re-enabled only by a successful hydrate.
   */
  get canPersist(): boolean {
    return this._canPersist;
  }

  // -----------------------------------------------------------------------
  // Hydrate: load from session storage into in-memory Maps.
  // Called once at SW startup before processing events.
  // Cached: subsequent calls return the same promise.
  // -----------------------------------------------------------------------

  hydrate(): Promise<void> {
    if (this._hydratePromise) return this._hydratePromise;
    this._hydratePromise = this._doHydrate();
    return this._hydratePromise;
  }

  private async _doHydrate(): Promise<void> {
    let data: Record<string, unknown> | null = null;
    // One retry: a transient session.get failure should not flip us into the
    // persistence-suppressed degraded mode if an immediate retry succeeds.
    for (let attempt = 0; attempt < 2 && data === null; attempt++) {
      try {
        data = await chrome.storage.session.get(Object.values(KEYS));
      } catch (err) {
        console.warn(`[NavSentinel] session storage hydration failed (attempt ${attempt + 1}):`, err);
      }
    }

    if (data === null) {
      // Read failed after retry: allow in-memory reads (so gated handlers do not
      // block forever) but keep persistence DISABLED so the next persistAll()
      // cannot overwrite the still-present session storage with empty maps
      // (#228.2). Persistence resumes after a successful hydrate on the next SW
      // startup. TRADEOFF (R1 finding 2): for the rest of THIS worker's lifetime
      // the SW-recycle-resistant protections that depend on persistence (such as
      // pending rollback/forward state) are degraded; they recover
      // on the next worker startup's fresh hydrate.
      this._hydrated = true;
      return;
    }

    JSON.stringify(data, (_key, value: unknown) => {
      if (typeof value === "string") this.restoredText.add(value);
      return value;
    });
    this._restoreMap(this.allowUntilByTab, data[KEYS.allowUntil], isFiniteNumber);
    this._restoreMap(this.gestureUntilByTab, data[KEYS.gestureUntil], isFiniteNumber);
    this._restoreMap(this.allowStartedByTab, data[KEYS.allowStarted], isString);
    this._restoreMap(this.allowTargetByTab, data[KEYS.allowTarget], isValidAllowTarget);
    this._restoreMap(this.suppressUntilByTab, data[KEYS.suppressUntil], isFiniteNumber);
    this._restoreMap(this.typedOriginByTab, data[KEYS.typedOrigin], isValidTypedOrigin);
    // Same shape as a forward offer without its optional returnUrl; a bad `at` matches no site.
    this._restoreMap(this.moveStartByTab, data[KEYS.moveStart], isValidPendingForward);
    this._restoreMap(this.lastSubmitByTab, data[KEYS.lastSubmit], (v) => isRecord(v) && isFiniteNumber(v.ts));
    this._restoreSet(this.readyTabs, data[KEYS.readyTabs]);
    this._restoreMap(this.pendingRollbackByTab, data[KEYS.pendingRollback], isValidPendingRollback);
    this._restoreMap(this.pendingForwardByTab, data[KEYS.pendingForward], isValidPendingForward);
    this._restoreMap(this.rollbackReturnByTab, data[KEYS.rollbackReturn], isValidRollbackReturn);
    this._restoreMap(this.lastUrlByTab, data[KEYS.lastUrl], isString);
    this._restoreMap(this.lastCommittedByTab, data[KEYS.lastCommitted], isValidLastCommitted);
    this._restoreMap(this.childWindowByTab, data[KEYS.childWindow], isValidChildWindow);
    this._restoreMap(this.tabnabPendingByTab, data[KEYS.tabnabPending], isValidTabnabPending);
    this._restoreMap(this.oauthFlowByTab, data[KEYS.oauthFlow], isValidOAuthFlow);
    this._restoreRedirectChains(data[KEYS.redirectChains]);
    this._hydrated = true;
    this._canPersist = true;
  }

  // -----------------------------------------------------------------------
  // Persist: mirror in-memory state to session storage (fire-and-forget).
  // -----------------------------------------------------------------------

  /** Persist a single Map to session storage. Suppressed until a successful hydrate (#228.2). */
  persistMap<V>(map: Map<number, V>, key: keyof typeof KEYS): void {
    this.write(() => ({ [KEYS[key]]: mapToObj(map) }));
  }

  /** Persist the readyTabs Set to session storage. Suppressed until a successful hydrate (#228.2). */
  persistReadyTabs(): void {
    this.write(() => ({ [KEYS.readyTabs]: setToArray(this.readyTabs) }));
  }

  private write(data: () => Record<string, unknown>): void {
    if (!this._canPersist || this.silenced) return;
    void chrome.storage.session.set(data()).catch((err) => {
      console.warn("[NavSentinel] session persist failed:", err);
    });
  }

  /** Persist all state in a single batch write. Suppressed until a successful hydrate (#228.2). */
  persistAll(): void {
    this.write(() => ({
      [KEYS.allowUntil]: mapToObj(this.allowUntilByTab),
      [KEYS.gestureUntil]: mapToObj(this.gestureUntilByTab),
      [KEYS.allowStarted]: mapToObj(this.allowStartedByTab),
      [KEYS.allowTarget]: mapToObj(this.allowTargetByTab),
      [KEYS.suppressUntil]: mapToObj(this.suppressUntilByTab),
      [KEYS.typedOrigin]: mapToObj(this.typedOriginByTab),
      [KEYS.moveStart]: mapToObj(this.moveStartByTab),
      [KEYS.lastSubmit]: mapToObj(this.lastSubmitByTab),
      [KEYS.readyTabs]: setToArray(this.readyTabs),
      [KEYS.pendingRollback]: mapToObj(this.pendingRollbackByTab),
      [KEYS.pendingForward]: mapToObj(this.pendingForwardByTab),
      [KEYS.rollbackReturn]: mapToObj(this.rollbackReturnByTab),
      [KEYS.lastUrl]: mapToObj(this.lastUrlByTab),
      [KEYS.lastCommitted]: mapToObj(this.lastCommittedByTab),
      [KEYS.childWindow]: mapToObj(this.childWindowByTab),
      [KEYS.tabnabPending]: mapToObj(this.tabnabPendingByTab),
      [KEYS.oauthFlow]: mapToObj(this.oauthFlowByTab),
      [KEYS.redirectChains]: mapToObj(this.redirectChainData),
    }));
  }

  // -----------------------------------------------------------------------
  // Clean up all state for a removed tab.
  // -----------------------------------------------------------------------

  deleteTab(tabId: number): void {
    for (const store of this.stores()) store.delete(tabId);
    // Batch persist after bulk delete
    this.persistAll();
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private _restoreMap<V>(
    map: Map<number, V>,
    raw: unknown,
    isValidValue?: (value: unknown) => boolean,
  ): void {
    const restored = objToMap<V>(raw);
    let skipped = 0;
    for (const [k, v] of restored) {
      // Optional per-value shape gate for maps whose value type would break callers if
      // corrupt. Mirrors the inline validation _restoreRedirectChains already does. (#339)
      if (isValidValue && !isValidValue(v)) {
        skipped++;
        continue;
      }
      map.set(k, v);
    }
    if (skipped > 0) {
      console.warn(
        `[NavSentinel] session restore: skipped ${skipped} malformed map entr${skipped === 1 ? "y" : "ies"}`,
      );
    }
  }

  private _restoreRedirectChains(raw: unknown): void {
    const restored = objToMap<RedirectChain>(raw);
    let skipped = 0;
    for (const [k, v] of restored) {
      // #339: require a FINITE startedAt and well-formed hops (each { url: string; ts: number }).
      // `typeof === "number"` accepted NaN, which poisons pruneStale (`now - NaN > X` is always
      // false → never time-pruned) and makes enforceMapLimit's startedAt sort non-deterministic
      // — the same corruption class the per-map validators above close. A NaN hop.ts likewise
      // breaks hasActiveChain / the chain-window comparison.
      // #390: require hops.length > 0. A live chain is always created with its first hop
      // (redirect_chain.recordHop), so a 0-hop chain is never legitimate — restoring one
      // would seat a depth-0 entry that occupies a map slot until time-pruned. Rejecting it
      // keeps restore consistent with the live "a chain has >= 1 hop" invariant.
      if (
        isRecord(v) &&
        isFiniteNumber(v.startedAt) &&
        Array.isArray(v.hops) &&
        v.hops.length > 0 &&
        v.hops.every(
          (h: unknown) =>
            isRecord(h) && isString(h.url) && isFiniteNumber(h.ts),
        )
      ) {
        this.redirectChainData.set(k, v as unknown as RedirectChain);
      } else {
        skipped++;
      }
    }
    if (skipped > 0) {
      console.warn(
        `[NavSentinel] session restore: skipped ${skipped} malformed redirect-chain entr${skipped === 1 ? "y" : "ies"}`,
      );
    }
  }

  /**
   * Consent withdrawn (#455): drop every tab's state, and all of session storage,
   * which also holds the pending decisions. Work still in flight writes none of this state back.
   */
  async forgetAll(): Promise<void> {
    this.silenced = true;
    this.clearMaps();
    await chrome.storage.session.clear();
  }

  /** Consent given again: start empty, without what late work left in memory. */
  resume(): void {
    if (this.silenced) this.clearMaps();
    this.silenced = false;
  }

  private silenced = false;

  private clearMaps(): void {
    for (const store of this.stores()) store.clear();
  }

  /** Every store. All are keyed by tab id but restoredText, which no tab id can match. */
  private stores(): (Map<number, unknown> | Set<number>)[] {
    return Object.values(this).filter((value) => value instanceof Map || value instanceof Set);
  }

  private _restoreSet(set: Set<number>, raw: unknown): void {
    const restored = arrayToSet(raw);
    for (const v of restored) {
      set.add(v);
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton instance for the SW module.
// ---------------------------------------------------------------------------

export const swState = new SessionStateManager();
