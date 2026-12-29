import { own } from "./dom_access";
import type * as MutationMonitor from "./mutation_monitor";
import type { MutationAlert } from "./mutation_monitor";

/**
 * The mutation-monitor seams cleanup uses. The caller binds them instead of
 * this module importing them: a static import would make the bundler split the
 * monitor out of the always-on capture chunk into a chunk shared with this
 * opt-in, lazily loaded module.
 */
export type OverlayCleanupMonitor = Pick<
  typeof MutationMonitor,
  | "bypassNextRestoredOverlayAttributeBatch"
  | "classifyOverlayElement"
  | "isOverlayCleanupCandidateEligible"
  | "isHtmlElementLike"
  | "resumeOverlayCleanupForElement"
>;

let monitor: OverlayCleanupMonitor;

export function bindOverlayCleanupMonitor(hooks: OverlayCleanupMonitor): void {
  monitor = hooks;
}

export type OverlaySuppression = () => boolean;

export type OverlayCleanupAction =
  | "suppressed"
  | "reasserted"
  | "already_hidden"
  | "budget_exhausted";

export interface OverlayCleanupResult {
  action: OverlayCleanupAction;
  undo: OverlaySuppression;
  activeCount: number;
}

type ElementSuppression = {
  element: HTMLElement;
  priorDisplay: string;
  priorDisplayPriority: string;
  active: boolean;
  undo: OverlaySuppression;
};

type OverlaySuppressionGroup = {
  active: boolean;
  records: ElementSuppression[];
  undo: OverlaySuppression;
};

/** Hard page-local bound: replacements cannot grow the Undo ledger forever. */
export const MAX_ACTIVE_OVERLAY_SUPPRESSIONS = 128;

let activeSuppressionGroup: OverlaySuppressionGroup | null = null;
let suppressionByElement = new WeakMap<Element, ElementSuppression>();

function isExactSuppressionStamp(element: HTMLElement): boolean {
  const style = own(element, "style");
  return style.getPropertyValue("display") === "none" &&
    style.getPropertyPriority("display") === "important";
}

function createElementSuppression(element: HTMLElement): ElementSuppression {
  const style = own(element, "style");
  const record: ElementSuppression = {
    element,
    priorDisplay: style.getPropertyValue("display"),
    priorDisplayPriority: style.getPropertyPriority("display"),
    active: true,
    undo: () => false,
  };

  record.undo = () => {
    if (!record.active) return false;
    record.active = false;
    if (suppressionByElement.get(element) === record) {
      suppressionByElement.delete(element);
    }

    if (!own(element, "isConnected") || !isExactSuppressionStamp(element)) return false;

    monitor.bypassNextRestoredOverlayAttributeBatch(element);
    if (record.priorDisplay) {
      own(element, "style").setProperty(
        "display",
        record.priorDisplay,
        record.priorDisplayPriority,
      );
    } else {
      own(element, "style").removeProperty("display");
    }
    return true;
  };

  suppressionByElement.set(element, record);
  style.setProperty("display", "none", "important");
  return record;
}

function reconcileElement(element: Element): {
  record: ElementSuppression;
  action: Exclude<OverlayCleanupAction, "budget_exhausted">;
} | null {
  if (!monitor.isHtmlElementLike(element) || !own(element, "isConnected")) return null;
  if (element === document.body || element === document.documentElement) return null;

  const existing = suppressionByElement.get(element);
  if (existing?.active) {
    if (isExactSuppressionStamp(existing.element)) {
      return { record: existing, action: "already_hidden" };
    }
    own(existing.element, "style").setProperty("display", "none", "important");
    return { record: existing, action: "reasserted" };
  }

  return { record: createElementSuppression(element), action: "suppressed" };
}

function createSuppressionGroup(): OverlaySuppressionGroup {
  const group: OverlaySuppressionGroup = {
    active: true,
    records: [],
    undo: () => false,
  };
  group.undo = () => {
    if (!group.active) return false;
    group.active = false;
    if (activeSuppressionGroup === group) activeSuppressionGroup = null;

    let restored = false;
    for (let index = group.records.length - 1; index >= 0; index -= 1) {
      try {
        restored = group.records[index]!.undo() || restored;
      } catch {
        // A hostile element (e.g. `style` turned throwing after suppression)
        // must not abort restoration of the rest of the group. (#748)
      }
    }
    group.records.length = 0;
    return restored;
  };
  activeSuppressionGroup = group;
  return group;
}

/**
 * Hide or re-hide a classified overlay batch under one stable Undo action.
 * Repeated style rewrites reuse the original restoration record; replacement
 * nodes join the same bounded page-local group.
 */
export function reconcileDetectedOverlay(
  alert: Pick<MutationAlert, "type" | "severity" | "element" | "elements">,
  enabled: boolean,
  force = false,
): OverlayCleanupResult | null {
  if (
    !enabled ||
    (alert.type !== "overlay_detected" && alert.type !== "overlay_injected") ||
    alert.severity !== "high"
  ) {
    return null;
  }

  const elements = Array.from(new Set(alert.elements ?? [alert.element]))
    .filter((element) => force || monitor.isOverlayCleanupCandidateEligible(element));
  if (force) elements.forEach(monitor.resumeOverlayCleanupForElement);
  let group = activeSuppressionGroup?.active ? activeSuppressionGroup : null;
  let reasserted = false;
  let suppressed = false;
  let budgetExhausted = false;
  let reconciledAny = false;
  let threw = false;

  for (const element of elements) {
    const existing = suppressionByElement.get(element);
    if ((!existing || !existing.active) &&
        (group?.records.length ?? 0) >= MAX_ACTIVE_OVERLAY_SUPPRESSIONS) {
      budgetExhausted = true;
      continue;
    }

    let result: ReturnType<typeof reconcileElement>;
    try {
      result = reconcileElement(element);
    } catch {
      // A hostile element (e.g. a throwing `style` accessor planted by page
      // script) must not abort suppression of the rest of the batch. (#748)
      threw = true;
      continue;
    }
    if (!result) continue;
    reconciledAny = true;
    group ??= createSuppressionGroup();
    if (!group.records.includes(result.record)) group.records.push(result.record);
    if (result.action === "suppressed") suppressed = true;
    if (result.action === "reasserted") reasserted = true;
  }

  if (!group) return null;
  // Every candidate in this batch threw: nothing was hidden now, so do not
  // borrow an earlier overlay's active group and report "already_hidden".
  // Returning null keeps the caller's high-severity warning visible.
  if (threw && !reconciledAny && !budgetExhausted) return null;
  const action: OverlayCleanupAction = budgetExhausted
    ? "budget_exhausted"
    : suppressed
      ? "suppressed"
      : reasserted
        ? "reasserted"
        : "already_hidden";
  return {
    action,
    undo: group.undo,
    activeCount: group.records.length,
  };
}

/**
 * Temporarily hide one element while preserving its exact pre-cleanup display.
 * Repeated calls reassert the same suppression rather than stacking restore
 * closures that could replay stale page state.
 */
export function suppressOverlayElement(element: Element): OverlaySuppression | null {
  return reconcileElement(element)?.record.undo ?? null;
}

export function suppressDetectedOverlay(
  alert: Pick<MutationAlert, "type" | "severity" | "element" | "elements">,
  enabled: boolean,
): OverlaySuppression | null {
  return reconcileDetectedOverlay(alert, enabled)?.undo ?? null;
}

/**
 * Suppress the first high-risk click candidate. `resolvedTarget` covers the
 * anchor fallback used when an isolated-world composed path stops at a host.
 */
export function suppressHighSeverityOverlayInPath(
  path: EventTarget[],
  enabled: boolean,
  resolvedTarget?: Element | null,
): OverlaySuppression | null {
  if (!enabled) return null;

  for (const target of resolvedTarget ? [resolvedTarget, ...path] : path) {
    if (!monitor.isHtmlElementLike(target)) continue;
    const classification = monitor.classifyOverlayElement(target);
    if (classification?.severity !== "high") continue;
    return reconcileDetectedOverlay({
      type: "overlay_injected",
      severity: "high",
      element: target,
    }, true, true)?.undo ?? null;
  }

  return null;
}

/** Restore the current page-local cleanup group, for Undo or opt-out. */
export function restoreActiveOverlaySuppressions(): boolean {
  return activeSuppressionGroup?.undo() ?? false;
}

/** Test-only: discard module-local ownership without mutating page state. */
export function _resetOverlaySuppressionGroupForTest(): void {
  activeSuppressionGroup = null;
  suppressionByElement = new WeakMap();
}
