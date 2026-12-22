// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubVisibleUi, armVisibleControl } from "./helpers/visible-ui";
import { shadowOf } from "./helpers/shadow-roots";
stubVisibleUi();
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

type ToastModule = typeof import("../extension/src/content/ui_toast");

let showToast: ToastModule["showToast"];
let controlToast: ToastModule["controlToast"];
let activateOwnedToastControl: ToastModule["activateOwnedToastControl"];
let showOverlayCleanupToast: ToastModule["showOverlayCleanupToast"];

async function loadModule(): Promise<void> {
  const mod = await import("../extension/src/content/ui_toast");
  showToast = mod.showToast;
  controlToast = mod.controlToast;
  activateOwnedToastControl = (host, path) => {
    const button = path.find((node) => node instanceof HTMLElement) as HTMLElement | undefined;
    return mod.activateOwnedToastControl(host, path, button ? armVisibleControl(button) : undefined);
  };
  showOverlayCleanupToast = mod.showOverlayCleanupToast;
}

describe("ui_toast", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    document.body.innerHTML = "";
    document.documentElement.querySelectorAll("#__navsentinel_toast_host").forEach((n) => n.remove());
    await loadModule();
  });

  afterEach(() => {
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    document.documentElement.querySelectorAll("#__navsentinel_toast_host").forEach((n) => n.remove());
    document.body.innerHTML = "";
  });

  function getHost(): HTMLElement | null {
    return document.documentElement.querySelector("#__navsentinel_toast_host");
  }

  function getRoot(): ShadowRoot | null {
    return shadowOf(getHost());
  }

  function getWraps(): NodeListOf<Element> {
    return getRoot()?.querySelectorAll(".wrap") ?? ([] as unknown as NodeListOf<Element>);
  }

  function getWrap(): Element | null {
    return getRoot()?.querySelector(".wrap") ?? null;
  }

  function getButtons(): HTMLButtonElement[] {
    const wrap = getWrap();
    if (!wrap) return [];
    return Array.from(wrap.querySelectorAll("button"));
  }

  function showBriefRecovery(message: string, undo: () => void): void {
    showToast({
      message,
      actions: [{ label: "Undo", onClick: undo }],
      persistent: true,
      briefRecovery: true,
    });
  }

  it("says why a press was refused and keeps the notice open for another try", async () => {
    const allow = vi.fn();
    showToast({ message: "Blocked popup", actions: [{ label: "Allow once", onClick: allow }] });
    vi.advanceTimersByTime(3900);
    const { activateOwnedToastControl: press } = await import("../extension/src/content/ui_toast");
    // No event: never approvable, whatever the timing.
    expect(press(getHost(), [getButtons()[0]])).toBe(false);
    expect(getWrap()!.querySelector(".body")!.textContent).toBe("Blocked popup (not ready yet, press again)");
    vi.advanceTimersByTime(2500);
    expect(getWrap(), "the refusal restarts the four seconds").not.toBeNull();
    expect(allow).not.toHaveBeenCalled();
    activateOwnedToastControl(getHost(), [getButtons()[0]]);
    expect(allow).toHaveBeenCalledTimes(1);
  });

  describe("host and shadow DOM setup", () => {
    it("reattaches a removed host when a new warning arrives", () => {
      showToast({ message: "First warning", timeoutMs: 0 });
      const host = getHost()!;
      const showPopover = vi.fn();
      Object.defineProperty(host, "showPopover", { value: showPopover, configurable: true });
      host.remove();
      showToast({ message: "Next warning", timeoutMs: 0 });
      expect(getHost()).toBe(host);
      expect(host.isConnected).toBe(true);
      expect(shadowOf(host)!.textContent).toContain("Next warning");
      expect(showPopover).toHaveBeenCalledOnce();
    });

    it("creates host element on first showToast call", () => {
      expect(getHost()).toBeNull();
      showToast({ message: "Test" });
      expect(getHost()).not.toBeNull();
      expect(getHost()!.id).toBe("__navsentinel_toast_host");
      expect(getHost()!.parentElement).toBe(document.documentElement);
    });

    it("gives page script no reference to the toast's controls (closed root, #1142)", () => {
      showToast({ message: "Blocked", timeoutMs: 0, actions: [{ label: "Allow once", onClick: vi.fn() }] });
      const host = getHost()!;
      expect(host.shadowRoot).toBeNull();
      expect(host.querySelector("button")).toBeNull();
      expect(document.querySelectorAll("button")).toHaveLength(0);
      expect(getButtons().map((button) => button.textContent)).toEqual(["Allow once", "Dismiss"]);
    });

    describe("fence path truncated at the closed host (#1142)", () => {
      async function allowOnceToast(): Promise<{
        mod: ToastModule;
        host: HTMLElement;
        allow: ReturnType<typeof vi.fn>;
      }> {
        const mod = await import("../extension/src/content/ui_toast");
        const allow = vi.fn();
        showToast({ message: "Blocked", timeoutMs: 0, actions: [{ label: "Allow once", onClick: allow }] });
        return { mod, host: getHost()!, allow };
      }

      it("activates the focused control for keyboard input", async () => {
        const { mod, host, allow } = await allowOnceToast();
        getButtons()[0]!.focus();
        vi.advanceTimersByTime(1000);
        const keyup = new KeyboardEvent("keyup", { key: "Enter" });
        expect(mod.activateOwnedToastControl(host, [host, document.documentElement, document, window], keyup)).toBe(true);
        expect(allow).toHaveBeenCalledOnce();
      });

      // The fence delivers the press and then the click (#1203); the root hit-tests by x.
      function pointerOver(x: number): void {
        vi.mocked(ShadowRoot.prototype.elementFromPoint).mockImplementation(() => getButtons()[x < 150 ? 0 : 1]!);
      }
      function press(mod: ToastModule, host: HTMLElement, x: number) {
        pointerOver(x);
        return mod.activateOwnedToastControl(host, [host, document, window], new PointerEvent("pointerdown", { clientX: x, clientY: 40 }));
      }
      function release(mod: ToastModule, host: HTMLElement, x: number) {
        pointerOver(x);
        return mod.activateOwnedToastControl(host, [host, document, window], new MouseEvent("click", { detail: 1, clientX: x, clientY: 40 }));
      }

      it("activates the hit control for pointer input", async () => {
        const { mod, host, allow } = await allowOnceToast();
        vi.advanceTimersByTime(1000);
        expect(press(mod, host, 120)).toBe(false);
        expect(allow).not.toHaveBeenCalled();
        expect(release(mod, host, 120)).toBe(true);
        expect(allow).toHaveBeenCalledOnce();
      });

      it("refuses a click released over a control other than the pressed one (#1203)", async () => {
        const { mod, host, allow } = await allowOnceToast();
        vi.advanceTimersByTime(1000);
        press(mod, host, 180); // Dismiss
        expect(release(mod, host, 120)).toBe(false); // Allow once moved under the pointer
        expect(release(mod, host, 120)).toBe(false); // no press on Allow once at all
        expect(allow).not.toHaveBeenCalled();
        expect(getButtons()).toHaveLength(2);
      });

      it("clears the press after each click delivery (#1236)", async () => {
        const { mod, host, allow } = await allowOnceToast();
        vi.advanceTimersByTime(1000);
        press(mod, host, 120); // Allow once
        expect(release(mod, host, 180)).toBe(false); // abandoned over Dismiss
        expect(release(mod, host, 120)).toBe(false); // a later click with no press of its own
        expect(allow).not.toHaveBeenCalled();
      });

      it("activates nothing for keyboard input with no toast control focused", async () => {
        const { mod, host, allow } = await allowOnceToast();
        vi.advanceTimersByTime(1000);
        const keyup = new KeyboardEvent("keyup", { key: "Enter" });
        expect(mod.activateOwnedToastControl(host, [host, document, window], keyup)).toBe(false);
        expect(allow).not.toHaveBeenCalled();
        expect(getButtons()).toHaveLength(2);
      });
    });

    it("host has fixed positioning at bottom-right with max z-index and style isolation", () => {
      showToast({ message: "Test" });
      const h = getHost()!;
      expect(h.style.all).toBe("initial");
      expect(h.style.position).toBe("fixed");
      expect(h.style.right).toBe("16px");
      expect(h.style.bottom).toBe("16px");
      expect(h.style.zIndex).toBe("2147483647");
    });

    it("injects stylesheet into shadow root", () => {
      showToast({ message: "Test" });
      const styles = getRoot()!.querySelectorAll("style");
      expect(styles.length).toBe(1);
      expect(styles[0]!.textContent).toContain(".wrap");
    });

    it("reuses host on subsequent calls (idempotent)", () => {
      showToast({ message: "First" });
      const firstHost = getHost();
      showToast({ message: "Second" });
      const secondHost = getHost();
      expect(firstHost).toBe(secondHost);
    });

    it("only has one style element after multiple calls", () => {
      showToast({ message: "First" });
      showToast({ message: "Second" });
      showToast({ message: "Third" });
      const styles = getRoot()!.querySelectorAll("style");
      expect(styles.length).toBe(1);
    });
  });

  describe("toast rendering", () => {
    it("renders wrap with role=alert", () => {
      showToast({ message: "Alert message" });
      const wrap = getWrap();
      expect(wrap).not.toBeNull();
      expect(wrap!.getAttribute("role")).toBe("alert");
    });

    it("displays the message text in the body", () => {
      showToast({ message: "Password field detected" });
      const body = getWrap()!.querySelector(".body");
      expect(body).not.toBeNull();
      expect(body!.textContent).toBe("Password field detected");
    });

    it("renders NavSentinel label in header", () => {
      showToast({ message: "Test" });
      const label = getWrap()!.querySelector(".head-label");
      expect(label).not.toBeNull();
      expect(label!.textContent).toBe("Heedline");
    });

    it("renders pulsing dot before label in header", () => {
      showToast({ message: "Test" });
      const head = getWrap()!.querySelector(".head")!;
      const children = Array.from(head.children);
      expect(children[0]!.className).toBe("head-dot");
      expect(children[1]!.className).toBe("head-label");
    });

    it("always renders a Dismiss button", () => {
      showToast({ message: "Test" });
      const buttons = getButtons();
      const dismissBtn = buttons.find((b) => b.textContent === "Dismiss");
      expect(dismissBtn).toBeDefined();
      expect(dismissBtn!.classList.contains("danger")).toBe(true);
    });

    it("activates the owned control found on a fenced trusted event path", () => {
      showToast({ message: "Test", timeoutMs: 0 });
      const dismiss = getButtons().find((button) => button.textContent === "Dismiss")!;
      const path = [dismiss, dismiss.parentElement, getWrap(), getRoot(), getHost(), document.documentElement, document, window];

      expect(activateOwnedToastControl(getHost(), path)).toBe(true);
      expect(getWraps()).toHaveLength(0);
    });

    it("ignores a forged host, a page element, and a stale control", () => {
      showToast({ message: "First", timeoutMs: 0 });
      const stale = getButtons().find((button) => button.textContent === "Dismiss")!;
      showToast({ message: "Current", timeoutMs: 0 });
      const host = getHost()!;

      // A page-created host that copies the extension's id and a bait control
      // that copies every attribute of the real one.
      const fakeHost = document.createElement("div");
      fakeHost.id = "__navsentinel_toast_host";
      const bait = document.createElement("div");
      for (const attribute of Array.from(getButtons()[0]!.attributes)) {
        bait.setAttribute(attribute.name, attribute.value);
      }
      expect(activateOwnedToastControl(fakeHost, [bait, fakeHost, document, window])).toBe(false);

      // The real host with a page element on the path, and with a control
      // from a card that was already replaced.
      const pageButton = document.createElement("button");
      expect(activateOwnedToastControl(host, [pageButton, host, document, window])).toBe(false);
      expect(activateOwnedToastControl(host, [stale, host, document, window])).toBe(false);

      expect(getWraps()).toHaveLength(1);
      expect(getWrap()!.querySelector(".body")!.textContent).toBe("Current");
    });

    it("places the host in the top layer as a manual popover when supported", async () => {
      const showPopover = vi.fn();
      Object.defineProperty(HTMLElement.prototype, "showPopover", {
        configurable: true,
        value: showPopover,
      });
      try {
        vi.resetModules();
        await loadModule();
        showToast({ message: "Test", timeoutMs: 0 });
        const host = getHost()!;
        expect(host.getAttribute("popover")).toBe("manual");
        expect(showPopover).toHaveBeenCalledTimes(1);
        expect(showPopover.mock.instances[0]).toBe(host);
      } finally {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).showPopover;
      }
    });

    it("sets message via textContent, not innerHTML (XSS-safe)", () => {
      showToast({ message: "<script>alert(1)</script>" });
      const body = getWrap()!.querySelector(".body");
      expect(body!.textContent).toBe("<script>alert(1)</script>");
      expect(body!.innerHTML).not.toContain("<script>");
    });

    it("sets action label via textContent, not innerHTML (XSS-safe)", () => {
      showToast({
        message: "Test",
        actions: [{ label: "<img src=x onerror=alert(1)>", onClick: vi.fn() }],
      });
      const actionBtn = getButtons().find((b) => b.textContent?.includes("<img"))!;
      expect(actionBtn).toBeDefined();
      expect(actionBtn.innerHTML).not.toContain("<img");
    });

    it("renders buttons inside the .row element", () => {
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick: vi.fn() }],
      });
      const row = getWrap()!.querySelector(".row");
      expect(row).not.toBeNull();
      const rowButtons = row!.querySelectorAll("button");
      expect(rowButtons.length).toBe(2);
    });

    it("replaces previous toast when showing a new one", () => {
      showToast({ message: "First" });
      expect(getWraps().length).toBe(1);
      showToast({ message: "Second" });
      expect(getWraps().length).toBe(1);
      expect(getWrap()!.querySelector(".body")!.textContent).toBe("Second");
    });

    it("replaces a card without treating replacement as user dismissal", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Overlay hidden", onDismiss, timeoutMs: 0 });

      showToast({ message: "New warning" });

      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("keeps a persistent cleanup Undo card beside an unrelated warning", () => {
      const undo = vi.fn();
      showToast({
        message: "Overlays hidden",
        actions: [{ label: "Undo", onClick: undo }],
        timeoutMs: 0,
        persistent: true,
      });

      showToast({ message: "Unrelated warning", timeoutMs: 0 });

      expect(getWraps()).toHaveLength(2);
      const messages = Array.from(getWraps(), (wrap) =>
        wrap.querySelector(".body")?.textContent,
      );
      expect(messages).toEqual(["Overlays hidden", "Unrelated warning"]);
      const undoButton = Array.from(getRoot()!.querySelectorAll("button"))
        .find((button) => button.textContent === "Undo") as HTMLButtonElement;
      activateOwnedToastControl(getHost(), [undoButton]);
      expect(undo).toHaveBeenCalledTimes(1);
      expect(getWraps()).toHaveLength(1);
    });

    it("removes only the persistent card when its feature is switched off", () => {
      showToast({ message: "Overlays hidden", timeoutMs: 0, persistent: true });
      showToast({ message: "Unrelated warning", timeoutMs: 0 });

      controlToast();

      expect(getWraps()).toHaveLength(1);
      expect(getWrap()!.querySelector(".body")!.textContent).toBe("Unrelated warning");
    });

    it("renders brief recovery as a compact Undo-only status", () => {
      showBriefRecovery("Overlay hidden; still watching.", vi.fn());

      const wrap = getWrap()!;
      expect(wrap.classList.contains("brief-recovery")).toBe(true);
      expect(wrap.getAttribute("role")).toBe("status");
      expect(wrap.getAttribute("aria-live")).toBe("polite");
      expect(getButtons().map((button) => button.textContent)).toEqual(["Undo"]);
    });

    it("showOverlayCleanupToast uses the brief persistent Undo contract", () => {
      const undo = vi.fn();
      showOverlayCleanupToast(undo);

      const wrap = getWrap()!;
      expect(wrap.classList.contains("brief-recovery")).toBe(true);
      expect(wrap.getAttribute("role")).toBe("status");
      expect(wrap.querySelector(".body")!.textContent).toBe("Overlay hidden; still watching.");
      expect(getButtons().map((button) => button.textContent)).toEqual(["Undo"]);

      activateOwnedToastControl(getHost(), [getButtons()[0]!]);
      expect(undo).toHaveBeenCalledTimes(1);
      expect(getWraps()).toHaveLength(0);
    });

    it("expires brief recovery after two seconds without invoking Undo", () => {
      const undo = vi.fn();
      const onDismiss = vi.fn();
      showToast({
        message: "Overlay hidden; still watching.",
        actions: [{ label: "Undo", onClick: undo }],
        onDismiss,
        persistent: true,
        briefRecovery: true,
      });

      vi.advanceTimersByTime(2799);
      expect(getWraps()).toHaveLength(1);
      vi.advanceTimersByTime(1);

      expect(getWraps()).toHaveLength(0);
      expect(undo).not.toHaveBeenCalled();
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });

  describe("action buttons", () => {
    it("renders action buttons with correct labels", () => {
      showToast({
        message: "Test",
        actions: [
          { label: "Trust site", onClick: vi.fn() },
          { label: "Details", onClick: vi.fn() },
        ],
      });
      const buttons = getButtons();
      const labels = buttons.map((b) => b.textContent);
      expect(labels).toContain("Trust site");
      expect(labels).toContain("Details");
    });

    it("action buttons have the action class", () => {
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick: vi.fn() }],
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust");
      expect(actionBtn!.classList.contains("action")).toBe(true);
    });

    it("calls onClick when action button is clicked", () => {
      const onClick = vi.fn();
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick }],
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      activateOwnedToastControl(getHost(), [actionBtn]);
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("removes toast after action button click", () => {
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick: vi.fn() }],
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      activateOwnedToastControl(getHost(), [actionBtn]);
      expect(getWraps().length).toBe(0);
    });

    it("removes toast even if onClick throws", () => {
      showToast({
        message: "Test",
        actions: [{
          label: "Trust",
          onClick: () => { throw new Error("callback error"); },
        }],
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      expect(() => activateOwnedToastControl(getHost(), [actionBtn])).toThrow("callback error");
      expect(getWraps().length).toBe(0);
    });

    it("does not call onDismiss when action throws and timer fires", () => {
      const onDismiss = vi.fn();
      showToast({
        message: "Test",
        timeoutMs: 5000,
        actions: [{ label: "Trust", onClick: () => { throw new Error("boom"); } }],
        onDismiss,
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      expect(() => activateOwnedToastControl(getHost(), [actionBtn])).toThrow();
      vi.advanceTimersByTime(5000);
      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("renders no action buttons when actions is empty", () => {
      showToast({ message: "Test", actions: [] });
      const buttons = getButtons();
      expect(buttons).toHaveLength(1);
      expect(buttons[0]!.textContent).toBe("Dismiss");
    });

    it("renders no action buttons when actions is omitted", () => {
      showToast({ message: "Test" });
      const buttons = getButtons();
      expect(buttons).toHaveLength(1);
      expect(buttons[0]!.textContent).toBe("Dismiss");
    });

    it("buttons are focusable with focus-visible styling defined", () => {
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick: vi.fn() }],
      });
      const styles = getRoot()!.querySelector("style")!.textContent!;
      expect(styles).toContain("button:focus-visible");
      const buttons = getButtons();
      for (const btn of buttons) {
        expect(btn.tabIndex).not.toBe(-1);
      }
    });

    it("Dismiss button is last in the row", () => {
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick: vi.fn() }],
      });
      const buttons = getButtons();
      expect(buttons[buttons.length - 1]!.textContent).toBe("Dismiss");
    });
  });

  describe("dismiss behavior", () => {
    it("clicking Dismiss removes the toast", () => {
      showToast({ message: "Test" });
      const dismissBtn = getButtons().find((b) => b.textContent === "Dismiss")!;
      activateOwnedToastControl(getHost(), [dismissBtn]);
      expect(getWraps().length).toBe(0);
    });

    it("clicking Dismiss calls onDismiss callback", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", onDismiss });
      const dismissBtn = getButtons().find((b) => b.textContent === "Dismiss")!;
      activateOwnedToastControl(getHost(), [dismissBtn]);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("double-clicking Dismiss calls onDismiss only once", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", onDismiss });
      const dismissBtn = getButtons().find((b) => b.textContent === "Dismiss")!;
      activateOwnedToastControl(getHost(), [dismissBtn]);
      activateOwnedToastControl(getHost(), [dismissBtn]);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("clicking Dismiss without onDismiss does not throw", () => {
      showToast({ message: "Test" });
      const dismissBtn = getButtons().find((b) => b.textContent === "Dismiss")!;
      expect(() => activateOwnedToastControl(getHost(), [dismissBtn])).not.toThrow();
      expect(getWraps().length).toBe(0);
    });

    it("does not bubble toast clicks into page document or window listeners", () => {
      const documentClick = vi.fn();
      const windowClick = vi.fn();
      document.addEventListener("click", documentClick);
      window.addEventListener("click", windowClick);
      showToast({ message: "Test" });

      getButtons().find((button) => button.textContent === "Dismiss")!.click();

      expect(documentClick).not.toHaveBeenCalled();
      expect(windowClick).not.toHaveBeenCalled();
      document.removeEventListener("click", documentClick);
      window.removeEventListener("click", windowClick);
    });

    it("does not call onDismiss if an action was clicked before dismiss", () => {
      const onDismiss = vi.fn();
      const onClick = vi.fn();
      showToast({
        message: "Test",
        actions: [{ label: "Trust", onClick }],
        onDismiss,
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      activateOwnedToastControl(getHost(), [actionBtn]);
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });

  describe("auto-dismiss timeout", () => {
    it("auto-dismisses after default 4000ms", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", onDismiss });
      expect(getWraps().length).toBe(1);

      vi.advanceTimersByTime(3999);
      expect(getWraps().length).toBe(1);
      expect(onDismiss).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(getWraps().length).toBe(0);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("uses custom timeoutMs when provided", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", timeoutMs: 10000, onDismiss });
      vi.advanceTimersByTime(9999);
      expect(getWraps().length).toBe(1);
      expect(onDismiss).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(getWraps().length).toBe(0);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("does not call onDismiss on auto-dismiss if action was clicked", () => {
      const onDismiss = vi.fn();
      showToast({
        message: "Test",
        timeoutMs: 5000,
        actions: [{ label: "Trust", onClick: vi.fn() }],
        onDismiss,
      });
      const actionBtn = getButtons().find((b) => b.textContent === "Trust")!;
      activateOwnedToastControl(getHost(), [actionBtn]);

      vi.advanceTimersByTime(5000);
      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("does not auto-dismiss if manually dismissed first", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", timeoutMs: 5000, onDismiss });

      const dismissBtn = getButtons().find((b) => b.textContent === "Dismiss")!;
      activateOwnedToastControl(getHost(), [dismissBtn]);
      expect(onDismiss).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(5000);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("does not auto-dismiss when timeoutMs is 0", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", timeoutMs: 0, onDismiss });
      vi.advanceTimersByTime(100000);
      expect(getWraps().length).toBe(1);
      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("does not auto-dismiss when timeoutMs is negative", () => {
      const onDismiss = vi.fn();
      showToast({ message: "Test", timeoutMs: -1, onDismiss });
      vi.advanceTimersByTime(100000);
      expect(getWraps().length).toBe(1);
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });

  describe("synthetic activation rejection (#783)", () => {
    it("ignores a page-synthesized click on an action button", () => {
      const onClick = vi.fn();
      showToast({ message: "Test", timeoutMs: 0, actions: [{ label: "Allow", onClick }] });
      const actionBtn = getButtons().find((button) => button.textContent === "Allow")!;
      actionBtn.click();
      expect(onClick).not.toHaveBeenCalled();
      expect(getWraps().length).toBe(1);
    });

    it("ignores a page-dispatched click event on an action button", () => {
      const onClick = vi.fn();
      showToast({ message: "Test", timeoutMs: 0, actions: [{ label: "Allow", onClick }] });
      const actionBtn = getButtons().find((button) => button.textContent === "Allow")!;
      actionBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(onClick).not.toHaveBeenCalled();
      expect(getWraps().length).toBe(1);
    });
  });

  describe("toast replacement interaction with timeout", () => {
    it("replacing toast fires only the second onDismiss, not the first", () => {
      const onDismiss1 = vi.fn();
      const onDismiss2 = vi.fn();
      showToast({ message: "First", timeoutMs: 5000, onDismiss: onDismiss1 });

      showToast({ message: "Second", timeoutMs: 7000, onDismiss: onDismiss2 });
      expect(onDismiss1).not.toHaveBeenCalled();

      vi.advanceTimersByTime(5000);
      expect(onDismiss1).not.toHaveBeenCalled();
      expect(onDismiss2).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2000);
      expect(onDismiss2).toHaveBeenCalledTimes(1);
      expect(onDismiss1).not.toHaveBeenCalled();
      expect(getWraps().length).toBe(0);
    });
  });

  describe("one Dismiss per card (#869)", () => {
    function labels(): string[] {
      return getButtons().map((button) => button.textContent ?? "");
    }

    it("a rollback-shaped card renders Proceed and a single Dismiss", () => {
      showToast({
        message: "Heedline rolled back a suspicious redirect to example.test",
        actions: [{ label: "Proceed", onClick: vi.fn() }],
        timeoutMs: 0,
      });
      expect(labels()).toEqual(["Proceed", "Dismiss"]);
    });

    it("a ClickFix-shaped card records its dismissal through the only Dismiss, once", () => {
      const recordDismiss = vi.fn();
      showToast({ message: "fake verification dialog", onDismiss: recordDismiss, timeoutMs: 0 });
      expect(labels()).toEqual(["Dismiss"]);

      // Trusted activation goes through the owned-control relay (#783): a page
      // synthetic .click() never reaches the action. A second activation of the
      // removed card is refused, so the outcome is recorded exactly once.
      const dismiss = getButtons()[0]!;
      const host = getHost();
      expect(activateOwnedToastControl(host, [dismiss, host, document, window])).toBe(true);
      expect(activateOwnedToastControl(host, [dismiss, host, document, window])).toBe(false);
      expect(recordDismiss).toHaveBeenCalledTimes(1);
    });

    it("no extension source passes its own Dismiss action: the card always renders one", () => {
      // A caller-supplied Dismiss beside the built-in one rendered two identically
      // named controls, announced twice by screen readers.
      const root = resolve("extension/src");
      const offenders = (readdirSync(root, { recursive: true }) as string[])
        .filter((file) => file.endsWith(".ts"))
        .filter((file) => /label:\s*["'`]Dismiss["'`]/.test(readFileSync(join(root, file), "utf8")));
      expect(offenders).toEqual([]);
    });
  });
});
