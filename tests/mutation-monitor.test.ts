// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

// The mutation monitor relies on DOM APIs (MutationObserver, getComputedStyle,
// getBoundingClientRect). We test the pure-logic paths directly and use
// lightweight stubs for the DOM-dependent parts.
// Environment: happy-dom provides the required DOM APIs (MutationObserver, document, etc.)

// We import the module functions. Because the module manages internal state
// we reset between tests.
import {
  startMutationMonitor as start,
  scanExistingForegroundOverlay,
  stopMutationMonitor,
  getMutationAlerts,
  getMutationAlertCount,
  _resetMutationState,
  _getShadowObserverCountForTesting,
  _getPendingMutationCountForTesting,
  _flushMutationObserverRecordsForTesting,
  _feedMutationRecordsForTesting,
  truncateUrlForAlertDetails,
  bypassNextRestoredOverlayAttributeBatch,
  type MutationAlert,
} from "../extension/src/content/mutation_monitor";
import { findClickFixOverlay } from "../extension/src/content/clickfix_detector";
import { registerExtensionOwnedOverlayElement } from "../extension/src/content/extension_owned_overlay";
import { flushMutationObserverDelivery } from "./helpers/mutation-observer-delivery";

/** As capture_isolated starts it. */
const startMutationMonitor: typeof start = (doc, onAlert, options) =>
  start(doc, onAlert, { findOverlay: findClickFixOverlay, ...options });

// ---------------------------------------------------------------------------
// Unit tests that work WITHOUT a full DOM
// ---------------------------------------------------------------------------

describe("mutation_monitor module API", () => {
  beforeEach(() => {
    _resetMutationState();
  });

  afterEach(() => {
    _resetMutationState();
  });

  it("exports the expected public API", () => {
    expect(typeof startMutationMonitor).toBe("function");
    expect(typeof scanExistingForegroundOverlay).toBe("function");
    expect(typeof stopMutationMonitor).toBe("function");
    expect(typeof getMutationAlerts).toBe("function");
    expect(typeof getMutationAlertCount).toBe("function");
  });

  it("getMutationAlerts returns empty array before start", () => {
    expect(getMutationAlerts()).toEqual([]);
    expect(getMutationAlertCount()).toBe(0);
  });

  it("getMutationAlerts returns a copy, not a reference", () => {
    const a = getMutationAlerts();
    const b = getMutationAlerts();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe("truncateUrlForAlertDetails (#857)", () => {
  it("passes realistic URLs through byte-identical", () => {
    const url = "https://evil.example.com/steal?x=1";
    expect(truncateUrlForAlertDetails(url)).toBe(url);
    expect(truncateUrlForAlertDetails("")).toBe("");
    expect(truncateUrlForAlertDetails("x".repeat(200))).toBe("x".repeat(200));
  });

  it("caps pathological URLs at 200 chars plus an explicit marker", () => {
    const truncated = truncateUrlForAlertDetails("x".repeat(201));
    expect(truncated).toBe("x".repeat(200) + "...(truncated)");
    expect(truncateUrlForAlertDetails("y".repeat(5 * 1024))).toHaveLength(
      200 + "...(truncated)".length,
    );
  });
});

// ---------------------------------------------------------------------------
// DOM-dependent tests (happy-dom provides MutationObserver and DOM APIs)
// ---------------------------------------------------------------------------

describe("mutation_monitor DOM integration", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  it("starts and stops without error", () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    expect(getMutationAlertCount()).toBe(0);
    stopMutationMonitor();
  });

  it("reports one high-severity foreground overlay already present at the baseline", () => {
    const alerts: MutationAlert[] = [];
    const overlay = document.createElement("a");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "10000";
    overlay.style.display = "block";
    const rectSpy = vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(overlay);

    startMutationMonitor(document, (alert) => alerts.push(alert));

    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(scanExistingForegroundOverlay(document)).toBe(false);
    expect(alerts.filter((alert) => alert.type === "overlay_detected")).toHaveLength(1);

    rectSpy.mockRestore();
    overlay.remove();
    stopMutationMonitor();
  });

  it("reports a bounded batch of distinct foreground overlays already present", () => {
    const alerts: MutationAlert[] = [];
    const overlays = Array.from({ length: 6 }, () => {
      const overlay = document.createElement("a");
      overlay.style.position = "fixed";
      overlay.style.zIndex = "10000";
      overlay.style.display = "block";
      vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      document.body.appendChild(overlay);
      return overlay;
    });

    startMutationMonitor(document, (alert) => alerts.push(alert));

    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(scanExistingForegroundOverlay(document)).toBe(false);
    const detected = alerts.filter((alert) => alert.type === "overlay_detected");
    expect(detected).toHaveLength(1);
    expect(detected[0]?.elements).toHaveLength(5);
    expect(new Set(detected[0]?.elements).size).toBe(5);

    overlays.forEach((overlay) => overlay.remove());
    stopMutationMonitor();
  });

  it("finds a qualifying iframe attached directly beneath documentElement", () => {
    const alerts: MutationAlert[] = [];
    const overlayFrame = document.createElement("iframe");
    overlayFrame.style.position = "fixed";
    overlayFrame.style.zIndex = "2147483647";
    overlayFrame.style.display = "block";
    vi.spyOn(overlayFrame, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1024, 768),
    );
    document.documentElement.appendChild(overlayFrame);

    startMutationMonitor(document, (alert) => alerts.push(alert));

    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(alerts).toEqual([
      expect.objectContaining({
        type: "overlay_detected",
        severity: "high",
        element: overlayFrame,
        elements: [overlayFrame],
      }),
    ]);

    overlayFrame.remove();
    stopMutationMonitor();
  });

  it("prefers later foreground candidates", () => {
    const alerts: MutationAlert[] = [];
    const overlays = Array.from({ length: 160 }, (_, index) => {
      const overlay = document.createElement("div");
      overlay.id = `candidate-${index}`;
      overlay.style.position = "fixed";
      overlay.style.zIndex = "10000";
      overlay.style.display = "block";
      vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      document.body.appendChild(overlay);
      return overlay;
    });

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(true);

    const detected = alerts.find((alert) => alert.type === "overlay_detected");
    expect(detected?.elements?.map((element) => element.id)).toEqual([
      "candidate-159",
      "candidate-158",
      "candidate-157",
      "candidate-156",
      "candidate-155",
    ]);

    overlays.forEach((overlay) => overlay.remove());
    stopMutationMonitor();
  });

  it("caps a pathological initial candidate walk", () => {
    const candidates = Array.from({ length: 3000 }, (_, index) => {
      const candidate = document.createElement("div");
      candidate.id = `static-candidate-${index}`;
      document.body.appendChild(candidate);
      return candidate;
    });
    const styleSpy = vi.spyOn(window, "getComputedStyle");

    startMutationMonitor(document, () => {});
    expect(scanExistingForegroundOverlay(document)).toBe(false);
    // 128 shallow ClickFix candidates plus the 2000-visit deep budget (#564).
    expect(styleSpy).toHaveBeenCalledTimes(128 + 2000);

    candidates.forEach((candidate) => candidate.remove());
    stopMutationMonitor();
  });

  function makeForegroundLayer(tag = "div"): HTMLElement {
    const layer = document.createElement(tag);
    layer.style.position = "fixed";
    layer.style.zIndex = "2147483647";
    layer.style.display = "block";
    vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    return layer;
  }

  function nestInStaticWrappers(child: Element, depth: number): HTMLElement {
    const outer = document.createElement("div");
    let current = outer;
    for (let level = 1; level < depth; level += 1) {
      const next = document.createElement("div");
      current.appendChild(next);
      current = next;
    }
    current.appendChild(child);
    return outer;
  }

  it("reports a deeply nested static foreground overlay beyond the wrapper level (#564)", () => {
    const alerts: MutationAlert[] = [];
    const overlay = makeForegroundLayer("a");
    const tree = nestInStaticWrappers(overlay, 8);
    document.body.appendChild(tree);

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(alerts.find((alert) => alert.type === "overlay_detected")?.elements).toEqual([overlay]);

    tree.remove();
    stopMutationMonitor();
  });

  it("reports a foreground overlay inside a pre-existing open shadow root (#564)", () => {
    const cleanupCandidates: MutationAlert[] = [];
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const overlay = makeForegroundLayer();
    shadow.appendChild(nestInStaticWrappers(overlay, 3));
    document.body.appendChild(host);

    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
      isOverlayCleanupActive: () => true,
    });
    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(cleanupCandidates).toEqual([
      expect.objectContaining({ type: "overlay_detected", element: overlay, elements: [overlay] }),
    ]);

    host.remove();
    stopMutationMonitor();
  });

  it("keeps deep and shadow overlays inert while cleanup is opted out (#564)", () => {
    const cleanupCandidates: MutationAlert[] = [];
    const host = document.createElement("div");
    host.attachShadow({ mode: "open" }).appendChild(makeForegroundLayer());
    const tree = nestInStaticWrappers(makeForegroundLayer(), 8);
    document.body.append(host, tree);

    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
      isOverlayCleanupActive: () => false,
    });
    scanExistingForegroundOverlay(document);
    expect(cleanupCandidates).toEqual([]);

    host.remove();
    tree.remove();
    stopMutationMonitor();
  });

  it("preserves deep layers inside dialog, cookie, and shadow-hosted chat containers (#564)", () => {
    const alerts: MutationAlert[] = [];
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.appendChild(nestInStaticWrappers(makeForegroundLayer(), 7));
    const cookie = document.createElement("div");
    cookie.id = "cookie-consent-root";
    cookie.appendChild(nestInStaticWrappers(makeForegroundLayer(), 7));
    const chatHost = document.createElement("div");
    chatHost.id = "intercom-container";
    chatHost.attachShadow({ mode: "open" }).appendChild(makeForegroundLayer());
    const wrappers = [dialog, cookie, chatHost].map((layer) => nestInStaticWrappers(layer, 3));
    document.body.append(...wrappers);

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(false);
    expect(alerts.some((alert) => alert.type === "overlay_detected")).toBe(false);

    wrappers.forEach((wrapper) => wrapper.remove());
    stopMutationMonitor();
  });

  it("does not re-report descendants of an overlay the shallow walk already claimed (#564)", () => {
    const alerts: MutationAlert[] = [];
    const outer = makeForegroundLayer();
    const inner = makeForegroundLayer();
    outer.appendChild(nestInStaticWrappers(inner, 4));
    document.body.appendChild(outer);

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(alerts.find((alert) => alert.type === "overlay_detected")?.elements).toEqual([outer]);

    outer.remove();
    stopMutationMonitor();
  });

  it("preserves slotted light DOM inside a shadow ARIA dialog (#564)", () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("custom-modal");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const slot = dialog.appendChild(document.createElement("slot"));
    host.attachShadow({ mode: "open" }).appendChild(dialog);
    const panel = makeForegroundLayer();
    // happy-dom does not compute slot assignment; Chromium reports this slot.
    Object.defineProperty(panel, "assignedSlot", { value: slot });
    host.appendChild(panel);
    const tree = nestInStaticWrappers(host, 4);
    document.body.appendChild(tree);

    try {
      startMutationMonitor(document, (alert) => alerts.push(alert));
      expect(scanExistingForegroundOverlay(document)).toBe(false);
      expect(alerts.some((alert) => alert.type === "overlay_detected")).toBe(false);
    } finally {
      tree.remove();
      stopMutationMonitor();
    }
  });

  it("keeps a restored overlay's deep descendants restored on rescan (#564)", () => {
    const cleanupCandidates: MutationAlert[] = [];
    const outer = makeForegroundLayer();
    const inner = makeForegroundLayer();
    outer.appendChild(nestInStaticWrappers(inner, 4));
    document.body.appendChild(outer);

    try {
      startMutationMonitor(document, () => {}, {
        onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
        isOverlayCleanupActive: () => true,
      });
      scanExistingForegroundOverlay(document);
      expect(cleanupCandidates.map((alert) => alert.elements)).toEqual([[outer]]);

      bypassNextRestoredOverlayAttributeBatch(outer);
      scanExistingForegroundOverlay(document);
      expect(cleanupCandidates).toHaveLength(1);
    } finally {
      outer.remove();
      stopMutationMonitor();
    }
  });

  it("does not report a pre-existing native dialog as a risky foreground overlay", () => {
    const alerts: MutationAlert[] = [];
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    dialog.style.position = "fixed";
    dialog.style.zIndex = "10000";
    dialog.style.display = "block";
    const rectSpy = vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(dialog);

    startMutationMonitor(document, (alert) => alerts.push(alert));

    expect(scanExistingForegroundOverlay(document)).toBe(false);
    expect(alerts.some((alert) => alert.type === "overlay_detected")).toBe(false);

    rectSpy.mockRestore();
    dialog.remove();
    stopMutationMonitor();
  });

  it("does not report a pre-existing wrapper around an open native dialog", () => {
    const alerts: MutationAlert[] = [];
    const wrapper = document.createElement("div");
    wrapper.style.position = "fixed";
    wrapper.style.zIndex = "10000";
    wrapper.style.display = "block";
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    wrapper.appendChild(dialog);
    const rectSpy = vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(wrapper);

    startMutationMonitor(document, (alert) => alerts.push(alert));

    expect(scanExistingForegroundOverlay(document)).toBe(false);
    expect(alerts.some((alert) => alert.type === "overlay_detected")).toBe(false);

    rectSpy.mockRestore();
    wrapper.remove();
    stopMutationMonitor();
  });

  it("ignores only registered extension-owned overlays, not spoofed IDs", () => {
    const alerts: MutationAlert[] = [];
    const registered = document.createElement("div");
    const impostor = document.createElement("div");
    for (const element of [registered, impostor]) {
      element.style.position = "fixed";
      element.style.zIndex = "2147483647";
      element.style.display = "block";
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      document.body.appendChild(element);
    }
    registered.id = "__navsentinel_real_host";
    impostor.id = "__navsentinel_page_impostor";
    registerExtensionOwnedOverlayElement(registered);

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(true);

    const detected = alerts.find((alert) => alert.type === "overlay_detected");
    expect(detected?.elements).toEqual([impostor]);

    registered.remove();
    impostor.remove();
    stopMutationMonitor();
  });

  it("detects password field injection into existing form", async () => {
    const alerts: MutationAlert[] = [];
    const form = document.createElement("form");
    document.body.appendChild(form);

    startMutationMonitor(document, (a) => alerts.push(a));

    // Inject a password field after monitor starts
    const input = document.createElement("input");
    input.type = "password";
    form.appendChild(input);

    // Flush debounce
    vi.advanceTimersByTime(150);

    // MutationObserver callbacks are microtasks; allow them to resolve
    await vi.advanceTimersByTimeAsync(150);

    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(alerts[0]!.type).toBe("password_injected");

    // Clean up
    form.remove();
    stopMutationMonitor();
  });

  it("detects a case-variant password input injected inside a wrapper (#820)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // The wrapper itself is not an input, so detection runs through the
    // descendant scan — the path that used an exact `type="password"` selector.
    const wrapper = document.createElement("div");
    const input = document.createElement("input");
    input.setAttribute("type", "PASSWORD");
    wrapper.appendChild(input);
    document.body.appendChild(wrapper);

    await vi.advanceTimersByTimeAsync(150);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    wrapper.remove();
    stopMutationMonitor();
  });

  it("detects input type changed to password", async () => {
    const alerts: MutationAlert[] = [];
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);

    startMutationMonitor(document, (a) => alerts.push(a));

    input.setAttribute("type", "password");

    await vi.advanceTimersByTimeAsync(150);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    input.remove();
    stopMutationMonitor();
  });

  it("detects form action attribute change", async () => {
    const alerts: MutationAlert[] = [];

    // Start monitoring BEFORE adding the form. In happy-dom, querySelectorAll
    // returns different object refs than MutationRecord.target, so the form
    // must first be observed via an attribute mutation to register its baseline.
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    document.body.appendChild(form);

    // First attribute mutation on "action" registers the form (baseline = "/login")
    form.setAttribute("action", "/login");

    // Flush so the observer processes and records the initial action
    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    // Second mutation: change to cross-domain URL — this should trigger the alert
    form.setAttribute("action", "https://evil.example.com/steal");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts.length).toBeGreaterThanOrEqual(1);
    expect(actionAlerts[0]!.details).toContain("evil.example.com");

    form.remove();
    stopMutationMonitor();
  });

  it("bounds alert details when an action is rewritten to a ~5KB URL (#857)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    document.body.appendChild(form);
    form.setAttribute("action", "/login");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    // Unbounded interpolation would carry the whole 5KB string into
    // `details`/`extra` and risk the storage-quota write for the log entry.
    const longUrl = "https://evil.example.com/steal?" + "x".repeat(5 * 1024);
    form.setAttribute("action", longUrl);

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts.length).toBeGreaterThanOrEqual(1);
    const details = actionAlerts[0]!.details;
    expect(actionAlerts[0]!.severity).toBe("high");
    expect(details).toContain("evil.example.com");
    expect(details).toContain("...(truncated)");
    expect(details).not.toContain("x".repeat(1000));
    expect(details.length).toBeLessThan(longUrl.length);
    expect(details.length).toBeLessThanOrEqual(600);

    form.remove();
    stopMutationMonitor();
  });

  it("detects cross-domain action change on a pre-existing snapshotted form", async () => {
    const alerts: MutationAlert[] = [];
    const form = document.createElement("form");
    form.setAttribute("action", "/login");
    document.body.appendChild(form);
    const nativeMutationObserver = globalThis.MutationObserver;
    let mutationCallback: MutationCallback = () => {
      throw new Error("MutationObserver callback was not initialized");
    };

    class TestMutationObserver {
      constructor(callback: MutationCallback) {
        mutationCallback = callback;
      }

      observe(): void {}

      disconnect(): void {}
    }

    vi.stubGlobal("MutationObserver", TestMutationObserver);

    const querySelectorAll = document.querySelectorAll.bind(document);
    const querySpy = vi
      .spyOn(document, "querySelectorAll")
      .mockImplementation((selector: string) => {
        if (selector === "form") {
          return [form] as unknown as NodeListOf<Element>;
        }
        return querySelectorAll(selector);
      });

    try {
      startMutationMonitor(document, (a) => alerts.push(a));
      querySpy.mockRestore();

      form.setAttribute("action", "https://evil.example.com/steal");
      mutationCallback?.(
        [
          {
            type: "attributes",
            target: form,
            attributeName: "action",
          } as unknown as MutationRecord,
        ],
        {} as MutationObserver
      );

      vi.advanceTimersByTime(150);
      await vi.advanceTimersByTimeAsync(150);

      const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
      expect(actionAlerts.length).toBeGreaterThanOrEqual(1);
      expect(actionAlerts[0]!.details).toContain('was "/login"');
    } finally {
      querySpy.mockRestore();
      form.remove();
      stopMutationMonitor();
      vi.stubGlobal("MutationObserver", nativeMutationObserver);
    }
  });

  it("does not alert for form action unchanged", async () => {
    const alerts: MutationAlert[] = [];
    const form = document.createElement("form");
    form.setAttribute("action", "/login");
    document.body.appendChild(form);

    startMutationMonitor(document, (a) => alerts.push(a));

    // Set it to the same value
    form.setAttribute("action", "/login");

    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts.length).toBe(0);

    form.remove();
    stopMutationMonitor();
  });

  it("classifies a base-redirected relative rewrite as HIGH (#843)", async () => {
    const alerts: MutationAlert[] = [];
    const base = document.createElement("base");
    base.setAttribute("href", "https://cdn.evil.example/app/");
    document.head.appendChild(base);

    const form = document.createElement("form");
    form.setAttribute("action", "/login");
    document.body.appendChild(form);

    startMutationMonitor(document, (a) => alerts.push(a));

    // Baseline, then rewrite to a relative URL. The browser resolves it
    // against document.baseURI (cdn.evil.example), not location.href.
    form.setAttribute("action", "/login");
    await vi.advanceTimersByTimeAsync(150);

    form.setAttribute("action", "collect");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts.length).toBeGreaterThanOrEqual(1);
    expect(actionAlerts[0]!.severity).toBe("high");

    form.remove();
    base.remove();
    stopMutationMonitor();
  });

  it("keeps a same-origin-base relative rewrite at MEDIUM (#843)", async () => {
    const alerts: MutationAlert[] = [];
    const base = document.createElement("base");
    base.setAttribute("href", "http://localhost:3000/app/");
    document.head.appendChild(base);

    const form = document.createElement("form");
    form.setAttribute("action", "/login");
    document.body.appendChild(form);

    startMutationMonitor(document, (a) => alerts.push(a));

    form.setAttribute("action", "/login");
    await vi.advanceTimersByTimeAsync(150);

    form.setAttribute("action", "collect");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    // Inverted-condition guard: baseURI resolution must stay selective.
    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts.length).toBeGreaterThanOrEqual(1);
    expect(actionAlerts[0]!.severity).toBe("medium");

    form.remove();
    base.remove();
    stopMutationMonitor();
  });

  it("detects suspicious hidden iframe injection", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "https://evil.example.com/exfil";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBeGreaterThanOrEqual(1);

    iframe.remove();
    stopMutationMonitor();
  });

  it("ignores legitimate reCAPTCHA iframes", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = "https://www.google.com/recaptcha/api2/anchor";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBe(0);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a hidden iframe that merely embeds a provider name in its query (hostname-spoof) (#211)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // The provider name is in the query, not the host — the old unanchored substring
    // allowlist exempted this; the parsed-hostname check must not.
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "https://evil.example/x?ref=hcaptcha.com";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBeGreaterThanOrEqual(1);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a hidden iframe whose path embeds a provider name (#211)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "https://attacker-cdn.example/recaptcha-badge.png";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBeGreaterThanOrEqual(1);

    iframe.remove();
    stopMutationMonitor();
  });

  it("still ignores a legitimate provider on a subdomain (suffix-boundary) (#211)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = "https://newassets.hcaptcha.com/captcha/v1/anchor";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBe(0);

    iframe.remove();
    stopMutationMonitor();
  });

  it("still ignores a legitimate analytics iframe (#211)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = "https://www.googletagmanager.com/ns.html?id=GTM-XX";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBe(0);

    iframe.remove();
    stopMutationMonitor();
  });

  // #211 R1: host-confusion spoofs that the old substring allowlist exempted but the
  // parsed-hostname + suffix-boundary check must flag.
  it.each([
    ["userinfo authority spoof", "https://hcaptcha.com@evil.example/login"],
    ["left-label suffix spoof", "https://hcaptcha.com.evil.example/anchor"],
    ["sibling-domain spoof", "https://evil-hcaptcha.com/x"],
    ["non-widget path on a path-gated host", "https://www.google.com/recaptcha-evil/x"],
    ["youtube non-embed path", "https://www.youtube.com/watch?v=evil"],
    ["youtube /embed prefix-but-not-segment", "https://www.youtube.com/embedxyz"],
    ["provider host with a non-http(s) scheme", "ftp://hcaptcha.com/widget"],
  ])("flags a hidden %s (#211)", async (_label, src) => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = src;
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBeGreaterThanOrEqual(1);

    iframe.remove();
    stopMutationMonitor();
  });

  it("still exempts a legit provider listed AFTER a path-gated entry it shares a suffix with (continue-fallthrough) (#211 R1)", async () => {
    // apis.google.com matches the "google.com" + /recaptcha entry on host but not
    // path; the loop must `continue` to its own entry, not reject early.
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = "https://apis.google.com/js/api.js";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBe(0);

    iframe.remove();
    stopMutationMonitor();
  });

  it.each([
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  ])("still ignores a legitimate YouTube embed (%s) (#211 R2)", async (src) => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = src;
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBe(0);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags an injected data: iframe by its opaque scheme (D-IFRAME)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // A data: iframe is its own opaque origin with no hostname, so the
    // cross-domain check can't catch it; the scheme check must.
    const iframe = document.createElement("iframe");
    iframe.src = "data:text/html,<form><input type=password></form>";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("data-scheme src"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags an injected blob: iframe by its opaque scheme (D-IFRAME)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.src = "blob:https://evil.example/0e8c2b1a-uuid";
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("blob-scheme src"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a data: iframe whose scheme is obfuscated with an interior tab (D-IFRAME R2)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // "da<TAB>ta:" — a browser strips the tab and resolves it as data:, so the
    // scheme check must normalize the same way rather than be evaded.
    const iframe = document.createElement("iframe");
    iframe.setAttribute("src", "da\tta:text/html,<form><input type=password></form>");
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("data-scheme src"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags an injected srcdoc iframe (inline HTML, no src) (D-IFRAME R2)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.setAttribute("srcdoc", "<form action='https://evil.example/steal'><input type=password></form>");
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("srcdoc (inline HTML)"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a malicious srcdoc paired with a legit src (srcdoc renders over src) (D-IFRAME R2)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // A legit recaptcha src must not let the malicious inline srcdoc slip past
    // the isLegitIframeSrc early-return.
    const iframe = document.createElement("iframe");
    iframe.setAttribute("src", "https://www.google.com/recaptcha/api2/anchor");
    iframe.setAttribute("srcdoc", "<form action='https://evil.example/steal'><input type=password></form>");
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("srcdoc (inline HTML)"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags srcdoc set via a later attribute mutation, not just at insertion (D-IFRAME R2)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe"); // bare iframe, no src/srcdoc yet
    document.body.appendChild(iframe);
    await vi.advanceTimersByTimeAsync(150);

    // Two-step: set srcdoc after insertion. 'srcdoc' must be observed.
    iframe.setAttribute("srcdoc", "<form><input type=password></form>");
    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("srcdoc (inline HTML)"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("does not raise a data-scheme reason for an interior-space pseudo-scheme (D-IFRAME R2)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // "da ta:" has an interior space → an invalid scheme the browser treats as a
    // relative URL, so it must NOT be normalized into a data: match (no FP).
    const iframe = document.createElement("iframe");
    iframe.setAttribute("src", "da ta:text/html,x");
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("data-scheme src"))).toBe(false);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a data: src even when its payload contains a legit-pattern substring (D-IFRAME R3)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // "recaptcha" embedded in the data: payload must NOT exempt it via the
    // unanchored isLegitIframeSrc substring match — the scheme is resolved first.
    const iframe = document.createElement("iframe");
    iframe.setAttribute(
      "src",
      "data:text/html,<!--recaptcha--><form action='https://evil.example/steal'><input type=password></form>",
    );
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("data-scheme src"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("flags a blob: src whose host contains a legit-pattern substring (D-IFRAME R3)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.setAttribute("src", "blob:https://recaptcha.evil.example/0e8c2b1a-uuid");
    document.body.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(150);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.some((a) => a.details.includes("blob-scheme src"))).toBe(true);

    iframe.remove();
    stopMutationMonitor();
  });

  it("caps alerts at 50", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // Inject 60 password fields rapidly
    const inputs: HTMLInputElement[] = [];
    for (let i = 0; i < 60; i++) {
      const input = document.createElement("input");
      input.type = "password";
      document.body.appendChild(input);
      inputs.push(input);
    }

    await vi.advanceTimersByTimeAsync(150);

    expect(getMutationAlertCount()).toBeLessThanOrEqual(50);

    for (const input of inputs) input.remove();
    stopMutationMonitor();
  });

  it("auto-disconnects after 5 minutes", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // Advance past the 5-minute auto-disconnect
    vi.advanceTimersByTime(5 * 60 * 1000 + 100);

    // Inject something after disconnect -- should NOT produce alert
    const input = document.createElement("input");
    input.type = "password";
    document.body.appendChild(input);

    await vi.advanceTimersByTimeAsync(150);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBe(0);

    input.remove();
  });

  it("stopMutationMonitor prevents further alerts", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    stopMutationMonitor();

    const input = document.createElement("input");
    input.type = "password";
    document.body.appendChild(input);

    await vi.advanceTimersByTimeAsync(150);

    expect(alerts.length).toBe(0);

    input.remove();
  });
});

// ---------------------------------------------------------------------------
// Shadow DOM observation tests
// ---------------------------------------------------------------------------

describe("mutation_monitor shadow DOM observation", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  it("detects password field injected into an open shadow root", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    host.remove();
    stopMutationMonitor();
  });

  it("detects suspicious iframe injected into shadow root", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "https://evil.example.com/exfil";
    sr.appendChild(iframe);

    await vi.advanceTimersByTimeAsync(200);

    const iframeAlerts = alerts.filter((a) => a.type === "suspicious_iframe");
    expect(iframeAlerts.length).toBeGreaterThanOrEqual(1);

    host.remove();
    stopMutationMonitor();
  });

  it("observes shadow root on element added after monitor starts", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const host = document.createElement("div");
    const sr = host.attachShadow({ mode: "open" });
    document.body.appendChild(host);

    // Wait for the observer to process the host addition
    await vi.advanceTimersByTimeAsync(200);

    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    host.remove();
    stopMutationMonitor();
  });

  it("observes pre-existing shadow root at monitor start", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    host.remove();
    stopMutationMonitor();
  });

  it("does not observe the same shadow root twice", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    // Force a re-check of the host — should not create duplicate observers
    const wrapper = document.createElement("div");
    wrapper.appendChild(host);
    document.body.appendChild(wrapper);

    await vi.advanceTimersByTimeAsync(200);

    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    // Should still only get one alert, not duplicates from multiple observers
    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBe(1);

    wrapper.remove();
    stopMutationMonitor();
  });

  it("cleans up shadow observers on stop", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.attachShadow({ mode: "open" });

    startMutationMonitor(document, () => {});
    stopMutationMonitor();

    // Verify no errors when stopping (observers cleaned up properly)
    expect(getMutationAlertCount()).toBe(0);

    host.remove();
  });

  it("detects injection in nested shadow roots", async () => {
    const alerts: MutationAlert[] = [];
    const outerHost = document.createElement("div");
    document.body.appendChild(outerHost);
    const outerSr = outerHost.attachShadow({ mode: "open" });

    const innerHost = document.createElement("div");
    outerSr.appendChild(innerHost);
    const innerSr = innerHost.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    const input = document.createElement("input");
    input.type = "password";
    innerSr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBeGreaterThanOrEqual(1);

    outerHost.remove();
    stopMutationMonitor();
  });

  it("skips NavSentinel's own shadow hosts", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    host.id = "__navsentinel_toast_host";
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    // NavSentinel's own shadow root should NOT be observed
    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBe(0);

    host.remove();
    stopMutationMonitor();
  });

  it("disconnects shadow observer when host is removed from DOM", async () => {
    const alerts: MutationAlert[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });

    startMutationMonitor(document, (a) => alerts.push(a));

    // Wait for initial observation
    await vi.advanceTimersByTimeAsync(200);

    // Remove the host from DOM
    host.remove();
    await vi.advanceTimersByTimeAsync(200);

    // Inject into the now-detached shadow root — should NOT produce alert
    const input = document.createElement("input");
    input.type = "password";
    sr.appendChild(input);

    await vi.advanceTimersByTimeAsync(200);

    const passwordAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(passwordAlerts.length).toBe(0);

    stopMutationMonitor();
  });

  it("disconnects NESTED shadow observers when a light-DOM ancestor is removed (#401)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // wrapper (light DOM) → outer host (shadow root) → inner host (nested shadow root).
    // Removing `wrapper` reaches the outer host via querySelectorAll, but the inner
    // host lives INSIDE the outer shadow root, which that light-DOM walk can't pierce.
    const wrapper = document.createElement("div");
    const outerHost = document.createElement("div");
    const outerSr = outerHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    const innerSr = innerHost.attachShadow({ mode: "open" });
    outerSr.appendChild(innerHost);
    wrapper.appendChild(outerHost);
    document.body.appendChild(wrapper);

    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(2);

    wrapper.remove();
    await vi.advanceTimersByTimeAsync(200);

    // Pre-fix the inner host's observer leaked here (count stayed 1) until the
    // 5-minute AUTO_DISCONNECT_MS timer.
    expect(_getShadowObserverCountForTesting()).toBe(0);

    // And the detached nested root must not fire ghost alerts.
    const input = document.createElement("input");
    input.type = "password";
    innerSr.appendChild(input);
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(0);

    stopMutationMonitor();
  });

  it("disconnects deeply nested shadow observers when the outer HOST itself is removed (#401)", async () => {
    startMutationMonitor(document, () => {});

    // Three levels of nesting, outer host directly in the light DOM.
    const outerHost = document.createElement("div");
    const outerSr = outerHost.attachShadow({ mode: "open" });
    const midHost = document.createElement("div");
    const midSr = midHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    innerHost.attachShadow({ mode: "open" });
    midSr.appendChild(innerHost);
    outerSr.appendChild(midHost);
    document.body.appendChild(outerHost);

    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(3);

    outerHost.remove();
    await vi.advanceTimersByTimeAsync(200);

    expect(_getShadowObserverCountForTesting()).toBe(0);

    stopMutationMonitor();
  });

  it("re-observes nested shadow roots when the removed subtree is re-added (#401)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const wrapper = document.createElement("div");
    const outerHost = document.createElement("div");
    const outerSr = outerHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    const innerSr = innerHost.attachShadow({ mode: "open" });
    outerSr.appendChild(innerHost);
    wrapper.appendChild(outerHost);
    document.body.appendChild(wrapper);

    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(2);

    wrapper.remove();
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(0);

    // Re-adding the same subtree must re-register both observers (the WeakSet
    // dedup entry is cleared on disconnect) and detection must work again.
    document.body.appendChild(wrapper);
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(2);

    const input = document.createElement("input");
    input.type = "password";
    innerSr.appendChild(input);
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(1);

    wrapper.remove();
    stopMutationMonitor();
  });

  it("does not tear down a still-CONNECTED host that appears in a removedNodes record (self-replace evasion, #401 R1)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // outer host (shadow) → inner host (nested shadow), both observed.
    const outerHost = document.createElement("div");
    const outerSr = outerHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    const innerSr = innerHost.attachShadow({ mode: "open" });
    outerSr.appendChild(innerHost);
    document.body.appendChild(outerHost);

    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(2);
    expect(outerHost.isConnected).toBe(true);

    // Real browsers emit a SINGLE MutationRecord with the host in BOTH addedNodes
    // and removedNodes for a self-replace (replaceChild(host, host) /
    // host.replaceWith(host)) per the WHATWG DOM "replace" algorithm — the host
    // never leaves the document. The add-path is processed first (no-op: root
    // already observed), then the remove-path would tear the observer down.
    // happy-dom instead treats self-replace as a plain disconnect, so we feed the
    // spec-accurate record directly. Pre-fix this tore down outerHost's observer AND
    // recursed into innerHost, permanently blinding the whole subtree (count → 0)
    // while the content stayed live. The isConnected guard defeats it.
    const selfReplace = {
      type: "childList",
      target: document.body,
      addedNodes: [outerHost] as unknown as NodeList,
      removedNodes: [outerHost] as unknown as NodeList,
    } as unknown as MutationRecord;
    _feedMutationRecordsForTesting([selfReplace]);
    await vi.advanceTimersByTimeAsync(200);

    expect(_getShadowObserverCountForTesting()).toBe(2);

    // And detection into the still-live nested shadow root must keep working.
    const input = document.createElement("input");
    input.type = "password";
    innerSr.appendChild(input);
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(1);

    outerHost.remove();
    stopMutationMonitor();
  });
});

describe("mutation_monitor throwing callbacks (#770)", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  function stubForegroundOverlay(): HTMLElement {
    const overlay = document.createElement("a");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "10000";
    overlay.style.display = "block";
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(overlay);
    return overlay;
  }

  it("records the alert when onAlert throws on the scan path", () => {
    const overlay = stubForegroundOverlay();
    startMutationMonitor(document, () => {
      throw new Error("alert boom");
    });

    expect(() => scanExistingForegroundOverlay(document)).not.toThrow();
    expect(getMutationAlertCount()).toBe(1);
    expect(scanExistingForegroundOverlay(document)).toBe(false);

    overlay.remove();
    stopMutationMonitor();
  });

  it("delivers the rest of the batch when one alert delivery throws", async () => {
    const delivered: MutationAlert[] = [];
    let calls = 0;
    startMutationMonitor(document, (alert) => {
      calls += 1;
      if (calls === 1) throw new Error("first delivery boom");
      delivered.push(alert);
    });

    const first = document.createElement("input");
    first.type = "password";
    const second = document.createElement("input");
    second.type = "password";
    document.body.append(first, second);
    await vi.advanceTimersByTimeAsync(200);

    expect(getMutationAlertCount()).toBe(2);
    expect(delivered).toHaveLength(1);

    first.remove();
    second.remove();
    stopMutationMonitor();
  });

  it("still records the alert when the overlay-cleanup callback throws", () => {
    const overlay = stubForegroundOverlay();
    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: () => {
        throw new Error("cleanup boom");
      },
    });

    expect(() => scanExistingForegroundOverlay(document)).not.toThrow();
    expect(getMutationAlertCount()).toBe(1);

    overlay.remove();
    stopMutationMonitor();
  });
});

describe("mutation_monitor alert-cap cleanup (#409)", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  it("still disconnects shadow observers + drains the queue after the alert cap is reached (#409)", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.attachShadow({ mode: "open" });

    startMutationMonitor(document, () => {});
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(1);

    // Drive past MAX_ALERTS (50) with injected password fields.
    for (let i = 0; i < 60; i++) {
      const input = document.createElement("input");
      input.type = "password";
      document.body.appendChild(input);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(50); // capped

    // Remove the shadow host. Pre-fix, processBatch early-returned on the cap, so
    // removed-node cleanup was skipped (observer leaked, count stayed 1) and the
    // queue was never drained. Post-fix, cleanup + drain run unconditionally.
    host.remove();
    await vi.advanceTimersByTimeAsync(200);

    expect(_getShadowObserverCountForTesting()).toBe(0);
    expect(_getPendingMutationCountForTesting()).toBe(0);

    stopMutationMonitor();
  });
});

describe("mutation_monitor flood-then-inject reserve past the alert cap (#413)", () => {
  beforeEach(() => {
    _resetMutationState();
    // This suite advances every timer explicitly. Real-time auto-advancement can
    // drain an observer batch before the pending-delivery assertion observes it.
    vi.useFakeTimers({ shouldAdvanceTime: false });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  /**
   * The attacker's opening move: flood cheap, benign-looking FLOODABLE alerts
   * (same-origin form-action rewrites, severity "medium") until the floodable
   * lane is full. Flooding with a scarce type instead would not be a bypass --
   * that flood IS the security signal -- so the suppression scenario has to be
   * driven with alerts the defender learns nothing from.
   *
   * Returns with at least FLOODABLE_ALERT_CAP (MAX_ALERTS 50 -
   * RESERVED_SCARCE_ALERT_SLOTS 5 = 45) alerts recorded. The helper deliberately
   * asserts only the weak lower bound that holds BOTH pre- and post-fix, so each
   * test fails on its own security-relevant assertion rather than being masked
   * here; the exact 45 is pinned by the reserve-bound test below.
   */
  async function floodWithBenignAlerts(): Promise<HTMLFormElement[]> {
    const alertCountBeforeFlood = getMutationAlertCount();
    const forms: HTMLFormElement[] = [];
    for (let i = 0; i < 60; i++) {
      const form = document.createElement("form");
      document.body.appendChild(form);
      // The first "action" mutation only registers the form's baseline (no
      // alert), matching how the other form-action tests in this file prime
      // happy-dom.
      form.setAttribute("action", "/benign-" + i + "-a");
      forms.push(form);
    }
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);
    // The helper can also run after a deliberately seeded scarce alert; baseline
    // registration itself must never add an alert in either case.
    expect(getMutationAlertCount()).toBe(alertCountBeforeFlood);

    for (let i = 0; i < forms.length; i++) {
      forms[i]!.setAttribute("action", "/benign-" + i + "-b");
    }
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);

    // 60 floodable alerts offered; the flood is now the only alert source.
    expect(getMutationAlertCount()).toBeGreaterThanOrEqual(45);
    expect(getMutationAlerts().slice(alertCountBeforeFlood).every((a) => a.type === "form_action_changed")).toBe(true);
    return forms;
  }

  /** Spend ALL alert capacity, reserve included, with password injections. */
  async function exhaustAllAlertCapacity(): Promise<HTMLInputElement[]> {
    const filler: HTMLInputElement[] = [];
    for (let i = 0; i < 60; i++) {
      const input = document.createElement("input");
      input.type = "password";
      document.body.appendChild(input);
      filler.push(input);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(50);
    return filler;
  }

  it("keeps opt-in overlay cleanup reachable after the floodable alert lane is full", async () => {
    const cleanupCandidates: MutationAlert[] = [];
    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
      isOverlayCleanupActive: () => true,
    });
    const forms = await floodWithBenignAlerts();
    expect(getMutationAlertCount()).toBe(45);

    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "10000";
    overlay.style.display = "block";
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(overlay);
    await vi.advanceTimersByTimeAsync(200);

    expect(cleanupCandidates).toEqual([
      expect.objectContaining({
        type: "overlay_injected",
        severity: "high",
        element: overlay,
      }),
    ]);
    expect(getMutationAlertCount()).toBe(45);

    overlay.remove();
    forms.forEach((form) => form.remove());
    stopMutationMonitor();
  });

  it("caps immediate cleanup classification at 64 candidates per observer delivery", async () => {
    const cleanupCandidates: MutationAlert[] = [];
    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
      isOverlayCleanupActive: () => true,
    });

    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 100; index += 1) {
      const overlay = document.createElement("div");
      overlay.style.position = "fixed";
      overlay.style.zIndex = String(10_000 + index);
      vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      fragment.appendChild(overlay);
    }
    document.body.appendChild(fragment);
    await vi.advanceTimersByTimeAsync(1);

    expect(cleanupCandidates).toHaveLength(64);
    document.body.replaceChildren();
    stopMutationMonitor();
  });

  it("keeps the observer alive past five minutes only while cleanup stays opted in", async () => {
    const cleanupCandidates: MutationAlert[] = [];
    startMutationMonitor(document, () => {}, {
      onOverlayCandidate: (alert) => cleanupCandidates.push(alert),
      isOverlayCleanupActive: () => true,
    });
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);

    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "10000";
    overlay.style.display = "block";
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(overlay);
    await vi.advanceTimersByTimeAsync(1);

    expect(cleanupCandidates).toEqual([
      expect.objectContaining({ element: overlay, type: "overlay_injected" }),
    ]);
    overlay.remove();
    stopMutationMonitor();
  });

  it("keeps a bounded page-settle overlay signal reachable after a benign flood", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (alert) => alerts.push(alert));
    await vi.advanceTimersByTimeAsync(200);

    const forms = await floodWithBenignAlerts();
    expect(getMutationAlertCount()).toBe(45);

    const overlay = document.createElement("a");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "10000";
    overlay.style.display = "block";
    const rectSpy = vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    document.body.appendChild(overlay);

    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(alerts.filter((alert) => alert.type === "overlay_detected")).toHaveLength(1);
    expect(getMutationAlertCount()).toBe(46);

    rectSpy.mockRestore();
    overlay.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("does not let secondary elements in an initial batch burn the scarce reserve", async () => {
    const alerts: MutationAlert[] = [];
    const overlays = Array.from({ length: 5 }, (_, index) => {
      const iframe = document.createElement("iframe");
      iframe.src = `data:text/html,overlay-${index}`;
      iframe.style.position = "fixed";
      iframe.style.zIndex = "10000";
      vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      document.body.appendChild(iframe);
      return iframe;
    });

    startMutationMonitor(document, (alert) => alerts.push(alert));
    expect(scanExistingForegroundOverlay(document)).toBe(true);
    expect(getMutationAlertCount()).toBe(1);

    const forms = await floodWithBenignAlerts();
    expect(getMutationAlertCount()).toBe(45);

    // Re-adding the four non-primary layers offers four scarce iframe alerts.
    // The initial batch already represented them, so none may consume reserve.
    for (const overlay of overlays.slice(1)) {
      overlay.remove();
      document.body.appendChild(overlay);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(45);

    for (let i = 0; i < 2; i++) {
      const input = document.createElement("input");
      input.type = "password";
      document.body.appendChild(input);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((alert) => alert.type === "password_injected")).toHaveLength(2);
    expect(getMutationAlertCount()).toBe(47);

    overlays.forEach((overlay) => overlay.remove());
    forms.forEach((form) => form.remove());
    stopMutationMonitor();
  });

  it("emits the credential signal for a shadow root registered after a benign flood (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);
    // happy-dom's document is shared across the file, so measure a baseline
    // rather than assuming no pre-existing shadow hosts survived earlier tests.
    const baseline = _getShadowObserverCountForTesting();

    const forms = await floodWithBenignAlerts();

    // The attacker attaches a shadow root on a node added AFTER the flood.
    const wrapper = document.createElement("div");
    const host = document.createElement("div");
    const sr = host.attachShadow({ mode: "open" });
    wrapper.appendChild(host);
    document.body.appendChild(wrapper);
    await vi.advanceTimersByTimeAsync(200);

    // Half one: the root is discovered even though the flood already ran, and
    // found through the light-DOM descendant walk (wrapper is the added node, so
    // the node itself is not the shadow host).
    expect(_getShadowObserverCountForTesting()).toBe(baseline + 1);

    // Half two, and the point of this test: the credential form injected into
    // that freshly registered root produces a REAL alert. Registration alone left
    // this silent, because the record it delivers hit the same permanent
    // `alerts.length < MAX_ALERTS` gate -- the reserved slots are what make the
    // signal reachable.
    const password = document.createElement("input");
    password.type = "password";
    sr.appendChild(password);
    await vi.advanceTimersByTimeAsync(200);

    const credentialAlerts = alerts.filter((a) => a.type === "password_injected");
    expect(credentialAlerts.length).toBe(1);
    expect(credentialAlerts[0]!.severity).toBe("high");
    expect(credentialAlerts[0]!.details).toContain("Password field injected");
    expect(getMutationAlertCount()).toBe(46);

    // Cleanup still tears the newly registered observer down.
    wrapper.remove();
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(baseline);

    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("keeps the reserve bounded and never hands a slot to a floodable alert (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);

    const forms = await floodWithBenignAlerts();

    // 60 floodable alerts were offered and exactly FLOODABLE_ALERT_CAP admitted:
    // the reservation stops the flood short of MAX_ALERTS instead of letting it
    // switch detection off for the rest of the monitor's lifetime.
    expect(getMutationAlertCount()).toBe(45);

    // More benign churn cannot reach into the reserved tail, however long it runs.
    for (let i = 0; i < forms.length; i++) {
      forms[i]!.setAttribute("action", "/benign-" + i + "-c");
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(45);

    // Scarce signals get exactly RESERVED_SCARCE_ALERT_SLOTS and no more, so the
    // reserve is a bounded allowance rather than an unbounded scan budget: 12
    // post-flood credential injections yield 5 alerts, then MAX_ALERTS holds and
    // all detection stops as before.
    const inputs: HTMLInputElement[] = [];
    for (let i = 0; i < 12; i++) {
      const input = document.createElement("input");
      input.type = "password";
      document.body.appendChild(input);
      inputs.push(input);
    }
    await vi.advanceTimersByTimeAsync(200);

    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(5);
    expect(getMutationAlertCount()).toBe(50);

    for (const input of inputs) input.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("stops one added subtree at MAX_ALERTS even though the scan gate runs once per node (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);
    const forms = await floodWithBenignAlerts();

    // One wrapper carries 60 distinct credential fields. The batch loop checks
    // `alerts.length < MAX_ALERTS` once for this node, so only pushAlert's own
    // hard cap keeps the scan from emitting all 60.
    const wrapper = document.createElement("div");
    for (let i = 0; i < 60; i++) {
      const input = document.createElement("input");
      input.type = "password";
      wrapper.appendChild(input);
    }
    document.body.appendChild(wrapper);
    await vi.advanceTimersByTimeAsync(200);

    expect(getMutationAlertCount()).toBe(50);
    expect(alerts.length).toBe(50);

    wrapper.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("admits a post-flood hidden cross-domain iframe into the reserved tail (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);
    const forms = await floodWithBenignAlerts();
    const before = getMutationAlertCount();

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "https://evil.example.com/exfil";
    document.body.appendChild(iframe);
    await vi.advanceTimersByTimeAsync(200);

    expect(alerts.filter((a) => a.type === "suspicious_iframe")).toHaveLength(1);
    expect(getMutationAlertCount()).toBe(before + 1);

    iframe.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("charges one reserved slot per element, so re-adding one node cannot burn the reserve (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);

    const forms = await floodWithBenignAlerts();

    // Re-adding the SAME password field 8 times must not consume 5 reserved
    // slots; otherwise the reserve could be emptied with one element and the
    // suppression oracle would simply move up by RESERVED_SCARCE_ALERT_SLOTS.
    const input = document.createElement("input");
    input.type = "password";
    for (let i = 0; i < 8; i++) {
      document.body.appendChild(input);
      await vi.advanceTimersByTimeAsync(200);
      input.remove();
      await vi.advanceTimersByTimeAsync(200);
    }

    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(1);
    expect(getMutationAlertCount()).toBe(46);

    // A DIFFERENT element still gets its own reserved slot.
    const other = document.createElement("input");
    other.type = "password";
    document.body.appendChild(other);
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(2);

    other.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("does not let pre-flood scarce elements spend the reserved tail when re-added (#413 review)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);

    // These are real scarce signals, but they arrive before the floodable boundary.
    // Their original alerts are retained; the regression is only that reusing the
    // same elements later must not turn them into five new reserved-tail charges.
    const seeded: HTMLInputElement[] = [];
    for (let i = 0; i < 5; i++) {
      const input = document.createElement("input");
      input.type = "password";
      seeded.push(input);
      document.body.appendChild(input);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(5);

    const forms = await floodWithBenignAlerts();
    expect(getMutationAlertCount()).toBe(45);

    // An attacker cannot remove/re-add the already-alerted inputs to exhaust the
    // reserve before injecting the actual fresh credential field.
    for (const input of seeded) {
      input.remove();
      document.body.appendChild(input);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(45);

    const fresh = document.createElement("input");
    fresh.type = "password";
    document.body.appendChild(fresh);
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(46);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(6);

    fresh.remove();
    for (const input of seeded) input.remove();
    for (const form of forms) form.remove();
    stopMutationMonitor();
  });

  it("registers + keeps observing a shadow root attached to a node added after ALL capacity is spent (#413)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    await vi.advanceTimersByTimeAsync(200);
    const baseline = _getShadowObserverCountForTesting();

    // Here the page spends every slot, reserve included. Detection is legitimately
    // over -- but shadow-root DISCOVERY must still run, or the monitor would be
    // blind to the subtree for the rest of AUTO_DISCONNECT_MS.
    const filler = await exhaustAllAlertCapacity();

    const wrapper = document.createElement("div");
    const host = document.createElement("div");
    const sr = host.attachShadow({ mode: "open" });
    const password = document.createElement("input");
    password.type = "password";
    sr.appendChild(password);
    wrapper.appendChild(host);
    document.body.appendChild(wrapper);

    await vi.advanceTimersByTimeAsync(200);

    // Pre-#413, checkAndObserveShadowRoot lived inside the cap-gated
    // processAddedNode, so this root was never registered (count stayed at
    // baseline) and mutation_monitor was blind to it for the rest of the page's
    // life.
    expect(_getShadowObserverCountForTesting()).toBe(baseline + 1);

    // ...and the observer attached to it is live: a nested shadow host added
    // inside that root is itself discovered, which can only happen if the new
    // observer fired and its records flowed through processBatch.
    const nestedHost = document.createElement("div");
    nestedHost.attachShadow({ mode: "open" });
    sr.appendChild(nestedHost);

    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(baseline + 2);

    // MAX_ALERTS still holds: with the reserve already spent there is no capacity
    // left, and that is the intended end state -- not a bypass, because reaching
    // it required 5 genuine scarce alerts the defender already received.
    expect(getMutationAlertCount()).toBe(50);
    expect(alerts.length).toBe(50);

    // Cleanup still tears the newly registered observers down.
    wrapper.remove();
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(baseline);

    for (const input of filler) input.remove();
    stopMutationMonitor();
  });

  it("admits a cross-domain submitter formaction rewrite but not same-origin churn (#812)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));
    const forms = await floodWithBenignAlerts();
    expect(getMutationAlertCount()).toBe(45);

    const form = document.createElement("form");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    // Prime the submitter baseline past the floodable cap: a first sighting
    // is silent in either lane.
    button.setAttribute("formaction", "/collect-a");
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(45);

    // Cross-domain submitter rewrite: scarce, admitted into the reserve.
    button.setAttribute("formaction", "https://evil.example.com/steal");
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(46);
    const submitterAlerts = alerts.filter((a) => a.details.startsWith("Submitter formaction"));
    expect(submitterAlerts).toHaveLength(1);
    expect(submitterAlerts[0]!.severity).toBe("high");

    // Same-origin submitter churn: floodable, refused past the cap.
    const churn = document.createElement("button");
    churn.setAttribute("type", "submit");
    form.appendChild(churn);
    churn.setAttribute("formaction", "/churn-a");
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);
    churn.setAttribute("formaction", "/churn-b");
    await flushMutationObserverDelivery(
      _flushMutationObserverRecordsForTesting, _getPendingMutationCountForTesting,
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(getMutationAlertCount()).toBe(46);

    form.remove();
    for (const flooded of forms) flooded.remove();
    stopMutationMonitor();
  });
});

describe("mutation_monitor batch robustness (#813)", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  function childListRecord(node: Node, kind: "added" | "removed"): MutationRecord {
    return {
      type: "childList",
      target: document.body,
      addedNodes: (kind === "added" ? [node] : []) as unknown as NodeList,
      removedNodes: (kind === "removed" ? [node] : []) as unknown as NodeList,
    } as unknown as MutationRecord;
  }

  it("a throwing record does not skip later records in the same batch (#813)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // A hostile node whose querySelectorAll throws (e.g. a poisoned DOM API on
    // a custom element). processAddedNode calls it for the password/iframe
    // descendant scans, so the first record throws mid-processing.
    const poisoned = document.createElement("div");
    Object.defineProperty(poisoned, "querySelectorAll", {
      value: () => {
        throw new Error("poisoned querySelectorAll");
      },
      configurable: true,
    });

    const input = document.createElement("input");
    input.type = "password";

    // Pre-fix this feed threw out of processBatch and the password record was
    // never processed. Post-fix the throw is contained to its own record.
    _feedMutationRecordsForTesting([
      childListRecord(poisoned, "added"),
      childListRecord(input, "added"),
    ]);
    await vi.advanceTimersByTimeAsync(200);

    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(1);

    stopMutationMonitor();
  });

  it("registers and fully disconnects a deeply nested shadow tree without recursion (#813)", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    // 300 levels of nesting: deep enough to prove the registration and
    // disconnect walks handle depth structurally (explicit worklists, no call
    // stack growth), while staying fast under happy-dom.
    const depth = 300;
    const top = document.createElement("div");
    let parent: Element = top;
    let parentRoot = top.attachShadow({ mode: "open" });
    for (let i = 1; i < depth; i++) {
      const host = document.createElement("div");
      parentRoot.appendChild(host);
      parent = host;
      parentRoot = host.attachShadow({ mode: "open" });
    }
    document.body.appendChild(top);
    await vi.advanceTimersByTimeAsync(200);

    expect(_getShadowObserverCountForTesting()).toBe(depth);

    // Detection into the deepest root must work through the worklist path.
    const input = document.createElement("input");
    input.type = "password";
    parentRoot.appendChild(input);
    await vi.advanceTimersByTimeAsync(200);
    expect(alerts.filter((a) => a.type === "password_injected").length).toBe(1);

    // And removal must tear every nested observer down (no #401-style leak).
    top.remove();
    await vi.advanceTimersByTimeAsync(200);
    expect(_getShadowObserverCountForTesting()).toBe(0);

    stopMutationMonitor();
    expect(parent.isConnected).toBe(false);
  });
});

describe("mutation_monitor submitter overrides (#812)", () => {
  beforeEach(() => {
    _resetMutationState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    _resetMutationState();
    vi.useRealTimers();
  });

  it("alerts HIGH on a post-load cross-domain formaction rewrite", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    form.setAttribute("method", "post");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    // First mutation registers the baseline, matching how the form-action
    // tests prime happy-dom.
    button.setAttribute("formaction", "/collect");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);
    expect(alerts.filter((a) => a.type === "form_action_changed")).toHaveLength(0);

    button.setAttribute("formaction", "https://evil.example.com/steal");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts).toHaveLength(1);
    expect(actionAlerts[0]!.severity).toBe("high");
    expect(actionAlerts[0]!.element).toBe(button);
    expect(actionAlerts[0]!.details).toContain("Submitter formaction changed to cross-domain URL");
    expect(actionAlerts[0]!.details).toContain("evil.example.com");

    form.remove();
    stopMutationMonitor();
  });

  it("keeps a same-origin formaction rewrite at MEDIUM", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    button.setAttribute("formaction", "/collect-a");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    button.setAttribute("formaction", "/collect-b");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts).toHaveLength(1);
    expect(actionAlerts[0]!.severity).toBe("medium");
    expect(actionAlerts[0]!.details).toContain("Submitter formaction changed:");
    expect(actionAlerts[0]!.details).not.toContain("cross-domain");

    form.remove();
    stopMutationMonitor();
  });

  it("alerts MEDIUM on a submitter POST-to-GET downgrade", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    form.setAttribute("method", "post");
    const submit = document.createElement("input");
    submit.setAttribute("type", "submit");
    form.appendChild(submit);
    document.body.appendChild(form);

    submit.setAttribute("formmethod", "post");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);
    expect(alerts.filter((a) => a.type === "form_action_changed")).toHaveLength(0);

    // Uppercase proves the comparison is case-insensitive, like isGetForm.
    submit.setAttribute("formmethod", "GET");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts).toHaveLength(1);
    expect(actionAlerts[0]!.severity).toBe("medium");
    expect(actionAlerts[0]!.element).toBe(submit);
    expect(actionAlerts[0]!.details).toContain("Submitter formmethod downgraded from POST to GET");

    form.remove();
    stopMutationMonitor();
  });

  it("judges a formmethod added at runtime against the POST form it overrides", async () => {
    const alerts: MutationAlert[] = [];
    const form = document.createElement("form");
    form.setAttribute("method", "post");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    // Pin the start-time snapshot to our button, mirroring the pre-existing
    // snapshotted-form test: its formmethod baseline is "" (absent).
    const querySelectorAll = document.querySelectorAll.bind(document);
    const querySpy = vi
      .spyOn(document, "querySelectorAll")
      .mockImplementation((selector: string) => {
        if (selector === "button, input") {
          return [button] as unknown as NodeListOf<Element>;
        }
        return querySelectorAll(selector);
      });

    try {
      startMutationMonitor(document, (a) => alerts.push(a));
    } finally {
      querySpy.mockRestore();
    }

    // The button carried no formmethod at snapshot, but the EFFECTIVE
    // baseline is the POST form's method — gaining formmethod="get" is a
    // downgrade an attribute-only comparison would miss.
    button.setAttribute("formmethod", "get");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts).toHaveLength(1);
    expect(actionAlerts[0]!.severity).toBe("medium");
    expect(actionAlerts[0]!.details).toContain("Submitter formmethod downgraded from POST to GET");

    form.remove();
    stopMutationMonitor();
  });

  it("snapshots a pre-existing submitter formaction baseline at start", async () => {
    const alerts: MutationAlert[] = [];
    const form = document.createElement("form");
    form.setAttribute("action", "/login");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    const querySelectorAll = document.querySelectorAll.bind(document);
    const querySpy = vi
      .spyOn(document, "querySelectorAll")
      .mockImplementation((selector: string) => {
        if (selector === "button, input") {
          return [button] as unknown as NodeListOf<Element>;
        }
        return querySelectorAll(selector);
      });

    try {
      startMutationMonitor(document, (a) => alerts.push(a));
    } finally {
      querySpy.mockRestore();
    }

    // The Magecart shape: a plain pre-existing submitter gains a hostile
    // override with no `action`-attribute mutation on the form.
    button.setAttribute("formaction", "https://evil.example.com/steal");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    const actionAlerts = alerts.filter((a) => a.type === "form_action_changed");
    expect(actionAlerts).toHaveLength(1);
    expect(actionAlerts[0]!.severity).toBe("high");
    expect(actionAlerts[0]!.details).toContain("Submitter formaction changed to cross-domain URL");
    expect(actionAlerts[0]!.details).toContain('(was "")');

    form.remove();
    stopMutationMonitor();
  });

  it("does not alert when a submitter override is unchanged", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    form.setAttribute("method", "post");
    const button = document.createElement("button");
    button.setAttribute("type", "submit");
    form.appendChild(button);
    document.body.appendChild(form);

    button.setAttribute("formaction", "/collect");
    button.setAttribute("formmethod", "post");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    // Re-set the same values: no change, no alert.
    button.setAttribute("formaction", "/collect");
    button.setAttribute("formmethod", "post");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    expect(alerts.filter((a) => a.type === "form_action_changed")).toHaveLength(0);

    form.remove();
    stopMutationMonitor();
  });

  it("does not alert on a formmethod upgrade or case-only rewrite", async () => {
    const alerts: MutationAlert[] = [];
    startMutationMonitor(document, (a) => alerts.push(a));

    const form = document.createElement("form");
    const upgrade = document.createElement("button");
    upgrade.setAttribute("type", "submit");
    const caseOnly = document.createElement("button");
    caseOnly.setAttribute("type", "submit");
    form.appendChild(upgrade);
    form.appendChild(caseOnly);
    document.body.appendChild(form);

    upgrade.setAttribute("formmethod", "get");
    caseOnly.setAttribute("formmethod", "post");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    // GET-to-POST is an upgrade, post-to-POST is a no-op: neither leaks
    // credentials into the URL.
    upgrade.setAttribute("formmethod", "post");
    caseOnly.setAttribute("formmethod", "POST");

    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(150);

    expect(alerts.filter((a) => a.type === "form_action_changed")).toHaveLength(0);

    form.remove();
    stopMutationMonitor();
  });
});
