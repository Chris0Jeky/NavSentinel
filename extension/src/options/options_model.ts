import type { BehaviouralDataLane, BehaviouralResetResult } from "../shared/behavioural_reset";
import type {
  EventLogEntry,
  ImportAllResult,
  PromptOutcome,
  SuiteSettings,
} from "../shared/storage";

/** Only divergent edits to the same leaf require a user's choice. */
export function findSettingsConflicts(baseline: SuiteSettings, draft: SuiteSettings, incoming: SuiteSettings): string[] {
  const conflicts: string[] = [];
  function visit(base: Record<string, unknown>, local: Record<string, unknown>, remote: Record<string, unknown>, prefix = ""): void {
    for (const key of Object.keys(local)) {
      const value = local[key];
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object") {
        visit(base[key] as Record<string, unknown>, value as Record<string, unknown>, remote[key] as Record<string, unknown>, path);
      } else if (value !== base[key] && remote[key] !== base[key] && remote[key] !== value) {
        conflicts.push(path);
      }
    }
  }
  visit(baseline as unknown as Record<string, unknown>, draft as unknown as Record<string, unknown>, incoming as unknown as Record<string, unknown>);
  return conflicts;
}

/** Path segments that must never be traversed or written (prototype pollution). */
function isUnsafePathSegment(segment: string): boolean {
  return segment === "__proto__" || segment === "constructor" || segment === "prototype";
}

/** Replace only the conflicted leaves; unrelated draft edits survive. */
export function acceptExternalSettings(draft: SuiteSettings, incoming: SuiteSettings, paths: string[]): SuiteSettings {
  const result = structuredClone(draft);
  for (const path of paths) {
    const keys = path.split(".");
    const leaf = keys.pop()!;
    // An empty leaf ("", "a.") would create a junk "" property on the target;
    // skip the path instead of writing target[''].
    if (!leaf || isUnsafePathSegment(leaf)) continue;
    let target: unknown = result;
    let source: unknown = incoming;
    let walkable = true;
    for (const key of keys) {
      // A missing or non-object intermediate on either side (a stale conflict path
      // against a reshaped draft, or an empty segment such as "a..b") means there
      // is no leaf to replace: skip the path instead of throwing on undefined.
      // Unsafe segments are skipped for the same reason: blind traversal would
      // read live prototypes and the leaf write would pollute them.
      if (!key || isUnsafePathSegment(key) || typeof target !== "object" || target === null ||
          typeof source !== "object" || source === null) {
        walkable = false;
        break;
      }
      target = (target as Record<string, unknown>)[key];
      source = (source as Record<string, unknown>)[key];
    }
    if (!walkable) continue;
    if (typeof target !== "object" || target === null ||
        typeof source !== "object" || source === null) continue;
    (target as Record<string, unknown>)[leaf] = (source as Record<string, unknown>)[leaf];
  }
  return result;
}

export function pct(n: number, total: number): string {
  if (total === 0) return "--";
  return `${((n / total) * 100).toFixed(1)}%`;
}

export function avg(scores: number[]): string {
  if (scores.length === 0) return "--";
  const sum = scores.reduce((a, b) => a + b, 0);
  return (sum / scores.length).toFixed(1);
}

export function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}


/** Display strings for the options Recorded choices panel. */
export interface PromptOutcomeStats {
  total: number;
  historySummary: string;
  allowRate: string;
  blockRate: string;
  trustRate: string;
  dismissRate: string;
  avgScoreAllow: string;
  avgScoreBlock: string;
}

/**
 * Aggregate retained choices into display strings. Pure (no DOM).
 *
 * The buckets partition EVERY PromptOutcome variant:
 *   allows  = allow | allow_once | always_allow   blocks = block | cancel
 *   trusts  = trust                               dismisses = dismiss
 * so the four displayed shares sum to 100%. The bare `allow` variant was
 * previously dropped from the allows bucket — it was counted in `total` but in
 * none of the four arrays, understating the allow-rate and excluding those
 * scores from the allow average. (#367)
 */
export function computePromptOutcomeStats(
  outcomes: ReadonlyArray<{ outcome: PromptOutcome; score: number; ts: number }>,
): PromptOutcomeStats {
  // Single pass over the (bounded, ~500-entry) outcome list — one bucket per entry,
  // no intermediate filter/map allocations.
  let allowCount = 0;
  let blockCount = 0;
  let trustCount = 0;
  let dismissCount = 0;
  const allowScores: number[] = [];
  const blockScores: number[] = [];
  let oldest = Infinity;
  let newest = -Infinity;
  for (const { outcome, score, ts } of outcomes) {
    if (Number.isFinite(new Date(ts).getTime())) {
      oldest = Math.min(oldest, ts);
      newest = Math.max(newest, ts);
    }
    if (outcome === "allow" || outcome === "allow_once" || outcome === "always_allow") {
      allowCount++;
      allowScores.push(score);
    } else if (outcome === "block" || outcome === "cancel") {
      blockCount++;
      blockScores.push(score);
    } else if (outcome === "trust") {
      trustCount++;
    } else if (outcome === "dismiss") {
      dismissCount++;
    }
  }
  const total = outcomes.length;
  return {
    total,
    historySummary: `Retained sample: ${total} choice${total === 1 ? "" : "s"} (cap: 500). ` +
      (Number.isFinite(oldest) ? `Retained time span: ${fmtTime(oldest)} to ${fmtTime(newest)}.` : "Retained time span unavailable."),
    allowRate: pct(allowCount, total),
    blockRate: pct(blockCount, total),
    trustRate: pct(trustCount, total),
    dismissRate: pct(dismissCount, total),
    avgScoreAllow: avg(allowScores),
    avgScoreBlock: avg(blockScores),
  };
}

export interface ImportErrorOutcome {
  /** User-facing status message. */
  message: string;
  /** Status tone for flashStatus. */
  tone: "error";
}

/**
 * Thrown by the options import entry point when the file exceeds the parse
 * cap, before any read or write. Classified by `classifyImportError` so the
 * status line names the cause instead of reporting a flat failure.
 */
export class ImportSizeLimitError extends Error {
  constructor() {
    super("Import file exceeds the size limit.");
    this.name = "ImportSizeLimitError";
  }
}

/**
 * Pick the status message for a failed import. `importAll` is non-atomic and
 * writes the prompt-outcome history LAST; a *delivery* failure of that step (the
 * SW was unreachable) means the earlier settings/allowlist/eventLog sections
 * already applied, so word it as a partial result. A SyntaxError is malformed
 * JSON (rejected before any write); an ImportSizeLimitError was refused by the
 * pre-parse size guard. Anything else may be a clean failure OR a mid-import
 * storage failure, so it keeps the flat message. `runImportFlow` always
 * refreshes persisted views afterward, but only a success or known partial
 * delivery replaces an unsaved settings draft (#188 R1/R2).
 */
export function classifyImportError(isDeliveryFailure: boolean, error?: unknown): ImportErrorOutcome {
  if (isDeliveryFailure) {
    return { message: "Imported, but prompt-related data wasn't fully updated — try again.", tone: "error" };
  }
  if (error instanceof SyntaxError) {
    return { message: "Import failed: the file isn't valid JSON.", tone: "error" };
  }
  if (error instanceof ImportSizeLimitError) {
    return { message: "Import failed: the file exceeds the size limit.", tone: "error" };
  }
  return { message: "Import failed.", tone: "error" };
}

export function formatImportSuccess(eventLogDropped = 0): string {
  if (eventLogDropped <= 0) return "Imported.";
  const noun = eventLogDropped === 1 ? "event" : "events";
  const verb = eventLogDropped === 1 ? "was" : "were";
  return `Imported. Event log truncated: ${eventLogDropped} older ${noun} ${verb} not imported.`;
}

/** Shared UI hooks for the stats/import orchestrations (injected for testing). */
export interface StatsUiDeps {
  flash: (message: string, tone?: "error") => void;
  /** `true` makes an imported settings snapshot authoritative over the draft. */
  refresh: (replaceDraft?: boolean) => Promise<void>;
}

/**
 * Re-render after storage has already been mutated. `refresh` is `init()`, a
 * sequence of independent storage reads, so a transient failure must not decide
 * whether the user is told what happened: these handlers run un-awaited off a
 * DOM listener, where a rejection escapes as an unhandled rejection and the
 * status line is simply never written. Always refresh, never let it throw, and
 * report the outcome regardless.
 */
async function safeRefresh(refresh: () => Promise<void>): Promise<void> {
  try {
    await refresh();
  } catch (err) {
    console.warn("[NavSentinel] post-operation refresh failed:", err);
  }
}

/**
 * Orchestrate "Clear stats". Scope a delivery failure to either mutation so the
 * UI refreshes and reports a truthful partial result. `clearAdaptive` still runs
 * only after a successful prompt-outcome clear.
 */
export async function runClearStats(
  deps: StatsUiDeps & {
    clearOutcomes: () => Promise<void>;
    clearAdaptive: () => Promise<void>;
  },
): Promise<void> {
  try {
    await deps.clearOutcomes();
    await deps.clearAdaptive();
  } catch (e) {
    console.warn("[NavSentinel] clear stats failed:", e);
    await safeRefresh(deps.refresh);
    deps.flash("Couldn't clear stats — try again.", "error");
    return;
  }
  await safeRefresh(deps.refresh);
  deps.flash("Stats cleared.");
}

/** User-facing names for the declared behavioural-data lanes (RI-06 / #474). */
export const BEHAVIOURAL_LANE_LABELS: Record<BehaviouralDataLane, string> = {
  promptOutcomes: "prompt outcomes",
  adaptiveScores: "adaptive scores",
  eventLog: "event log",
  domainProfiles: "domain profiles",
  navCategories: "site-category counts",
  suggestionCooldowns: "paused suggestions",
};

/** What the clear-all control keeps. Kept next to the lane labels so the copy
 *  and the declared boundary are edited together. */
export const BEHAVIOURAL_RESET_KEPT_COPY =
  "Settings, allowlist, and trusted domains were kept.";

/**
 * Turn a clear-all result into the status line shown in the options page.
 * Success is reported ONLY when every lane cleared; a partial result names the
 * lanes that did not, so a half-applied reset is never displayed as done.
 */
export function describeBehaviouralReset(result: BehaviouralResetResult): {
  message: string;
  tone?: "error";
} {
  if (result.markerError) {
    // The lanes cleared, but an active marker means the reset can replay and
    // erase what the user records next. Say so instead of claiming success.
    return {
      message: "Cleared, but the reset wasn't finalized — it may run again at the next browser start.",
      tone: "error",
    };
  }
  if (result.ok) {
    return { message: `Behavioural data cleared. ${BEHAVIOURAL_RESET_KEPT_COPY}` };
  }
  const names = result.failed
    .map((failure) => BEHAVIOURAL_LANE_LABELS[failure.lane] ?? failure.lane)
    .join(", ");
  if (result.cleared.length === 0) {
    return { message: `Couldn't clear behavioural data (${names}) — try again.`, tone: "error" };
  }
  return { message: `Partly cleared — still stored: ${names}. Try again.`, tone: "error" };
}

/**
 * Orchestrate the unified clear-all. `reset` is the single service-worker-owned
 * entry point; this never clears individual lanes itself. The UI always
 * refreshes first so the displayed state matches whatever actually persisted,
 * and a thrown error is treated as a total failure.
 */
export async function runClearBehaviouralData(
  deps: StatsUiDeps & {
    confirm: () => boolean;
    reset: () => Promise<BehaviouralResetResult>;
  },
): Promise<void> {
  if (!deps.confirm()) return;
  let result: BehaviouralResetResult;
  try {
    result = await deps.reset();
  } catch (e) {
    console.warn("[NavSentinel] clear behavioural data failed:", e);
    await safeRefresh(deps.refresh);
    deps.flash("Couldn't clear behavioural data — try again.", "error");
    return;
  }
  await safeRefresh(deps.refresh);
  const outcome = describeBehaviouralReset(result);
  deps.flash(outcome.message, outcome.tone);
}

/**
 * Orchestrate a suite import. Always refresh persisted views after failure. A
 * success or known prompt-outcome delivery failure has already applied the core
 * import, so replace the settings draft; an ordinary failure preserves it
 * because invalid input may have failed before any write (#188 R1/R2).
 */
export async function runImportFlow(
  deps: StatsUiDeps & {
    importPayload: () => Promise<ImportAllResult | void>;
    isDeliveryFailure: (error: unknown) => boolean;
  },
): Promise<void> {
  try {
    const result = await deps.importPayload();
    // A transient post-success refresh failure must not flip a completed import
    // into "Import failed." — report the outcome regardless (#828).
    await safeRefresh(async () => {
      try {
        await deps.refresh(true);
      } catch {
        // Retry only the read/render step, never the committed import. Both
        // attempts must replace the stale draft with imported settings.
        await deps.refresh(true);
      }
    });
    deps.flash(formatImportSuccess(result?.eventLogDropped));
  } catch (e) {
    console.warn("[NavSentinel] import failed:", e);
    const partial = deps.isDeliveryFailure(e);
    await safeRefresh(() => deps.refresh(partial));
    const outcome = classifyImportError(partial, e);
    deps.flash(outcome.message, outcome.tone);
  }
}

/**
 * Wrap an async click handler so re-entrant invocations are ignored while one is
 * in flight (prevents a double/triple-click from firing overlapping
 * read-modify-write saves). `isBusy`/`setBusy` are injected so the busy state can
 * live on the DOM element (e.g. `button.disabled`) while the logic stays pure and
 * unit-testable. The busy flag is always cleared in a `finally`, even if `fn`
 * rejects — so the control never gets stuck "busy". A rejection from `fn`
 * propagates (it is not swallowed); callers should handle user-facing errors
 * inside `fn` (the save handler does, in its own try/catch). `isBusy`/`setBusy`
 * are assumed not to throw — the only caller backs them with `button.disabled`,
 * which never throws; a throwing accessor is out of contract.
 */
export function withReentrancyGuard(
  isBusy: () => boolean,
  setBusy: (busy: boolean) => void,
  fn: () => Promise<void>,
): () => Promise<void> {
  return async () => {
    if (isBusy()) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
}

/** Read-only options display for the RI-07 JS-behavior instrumentation capability. */
export interface JsBehaviorCapabilityDisplay {
  state: string;
  detail: string;
}

/** Retained local overlay auto-dismiss history for the options Analytics panel. */
export interface OverlayAutoDismissStats {
  total: number;
  pageSettle: number;
  injectedOverlay: number;
  blockedClick: number;
}

/**
 * Count retained local events with `extra.overlayAutoDismissed === true` into
 * three mutually exclusive paths: page settle (`mutation_alert` with the
 * `overlay_detected` reason), injected overlay (`mutation_alert` with the
 * `overlay_injected` reason), and blocked click (`nav_blank_prompt` or `nav_click_block`). Each
 * non-empty event `id` counts at most once. Malformed records, legacy records
 * without the exact boolean flag, ambiguous records carrying both relevant
 * mutation reasons, mutation alerts with no relevant reason, and unrelated
 * event kinds are skipped. Labels/counts only — no domain, URL, or overlay
 * text is surfaced. (#562)
 */
export function computeOverlayAutoDismissStats(
  entries: ReadonlyArray<EventLogEntry | unknown>,
): OverlayAutoDismissStats {
  const counted = new Set<string>();
  let pageSettle = 0;
  let injectedOverlay = 0;
  let blockedClick = 0;
  for (const candidate of entries) {
    if (!candidate || typeof candidate !== "object") continue;
    const entry = candidate as Partial<EventLogEntry> & { extra?: unknown };
    if (
      typeof entry.id !== "string" || entry.id === "" ||
      typeof entry.ts !== "number" || !Number.isFinite(entry.ts)
    ) continue;
    if (counted.has(entry.id)) continue;
    const extra =
      entry.extra && typeof entry.extra === "object" && !Array.isArray(entry.extra)
        ? (entry.extra as Record<string, unknown>)
        : undefined;
    if (extra?.overlayAutoDismissed !== true) continue;
    if (entry.kind === "nav_blank_prompt" || entry.kind === "nav_click_block") {
      counted.add(entry.id);
      blockedClick++;
    } else if (entry.kind === "mutation_alert") {
      if (!Array.isArray(entry.reasons) || !entry.reasons.every((reason) => typeof reason === "string")) continue;
      const hasDetected = (entry.reasons as unknown[]).includes("overlay_detected");
      const hasInjected = (entry.reasons as unknown[]).includes("overlay_injected");
      if (hasDetected === hasInjected) continue;
      counted.add(entry.id);
      if (hasDetected) pageSettle++;
      else injectedOverlay++;
    }
  }
  return { total: pageSettle + injectedOverlay + blockedClick, pageSettle, injectedOverlay, blockedClick };
}

/**
 * Describe the JS-behavior instrumentation capability for the options page.
 *
 * The capability is a build-time release-profile decision, not a stored setting,
 * so the options page can only report it. Passing the runtime flag in keeps the
 * UI from ever claiming the capability is on while the runtime has it off.
 */
export function describeJsBehaviorCapability(enabled: boolean): JsBehaviorCapabilityDisplay {
  if (!enabled) {
    return {
      state: "Off",
      detail:
        "This build does not install fetch, XHR, sendBeacon or password-field " +
        "instrumentation. Navigation, credential and double-click protection are " +
        "unaffected. Enabling it requires compatibility and performance evidence " +
        "that is not available yet.",
    };
  }
  return {
    state: "On",
    detail:
      "This build installs broad JavaScript behavior instrumentation. It is not " +
      "part of the standard beta build.",
  };
}

/** Same-Options-instance ordering only; the worker remains the authority. */
export class OptionsWriteCoordinator {
  private tail: Promise<void> = Promise.resolve();
  private importing = false;

  get importPending(): boolean { return this.importing; }

  /** Already admitted writes drain before import; later writes are not queued. */
  write(operation: () => Promise<void>): Promise<void> {
    if (this.importing) return Promise.resolve();
    return this.enqueue(operation);
  }

  /** Lock synchronously, including the time spent waiting for earlier writes. */
  async import(operation: () => Promise<void>): Promise<void> {
    if (this.importing) return;
    this.importing = true;
    try { await this.enqueue(operation); }
    finally { this.importing = false; }
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.tail.then(operation);
    // A failed preference/save must not poison the next import or recovery save.
    this.tail = result.catch(() => {});
    return result;
  }
}
