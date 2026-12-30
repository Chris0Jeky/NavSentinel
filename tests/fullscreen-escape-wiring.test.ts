// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

/** capture_isolated hears Escape before the page can swallow it, and only then loads the full-screen guard. */
const onEscape = vi.fn();
vi.mock("../extension/src/content/fullscreen_guard", () => ({ onEscape: () => onEscape(), onFullscreenChange: () => {} }));
vi.mock("../extension/src/shared/storage", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/storage")>();
  return {
    ...mod,
    getNavSettings: async () => ({ defaultMode: "smart", debug: false, autoDismissOverlays: false }),
    onNavSettingsChange: () => {},
    appendEvent: async () => {},
    appendPromptOutcome: async () => {},
  };
});
vi.mock("../extension/src/shared/allowlist", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/allowlist")>();
  return { ...mod, getAllowlist: async () => ({}), onAllowlistChange: () => {} };
});
vi.mock("../extension/src/shared/adaptive_scoring", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/adaptive_scoring")>();
  return { ...mod, getEffectiveThresholdAdjustment: async () => 0 };
});
vi.mock("../extension/src/content/chain_info_cache", async (original) => {
  const mod = await original<typeof import("../extension/src/content/chain_info_cache")>();
  return { ...mod, primeChainInfoCache: () => {}, getFreshChainInfo: () => null, handleChainInfoPageShow: () => {} };
});

it("passes a real Escape in full screen on to the guard, and no other key", async () => {
  vi.stubGlobal("chrome", {
    storage: { onChanged: { addListener: () => {} }, local: { get: async () => ({}), set: async () => {} } },
    runtime: {
      sendMessage: (...args: unknown[]) => (typeof args[args.length - 1] === "function" ? undefined : Promise.resolve({})),
      onMessage: { addListener: () => {} },
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getManifest: () => ({ version: "test" }),
      id: "test-id",
      lastError: undefined,
    },
  });
  await import("../extension/src/content/capture_isolated");
  // The page's own listener comes after and stops the key for everyone else.
  window.addEventListener("keydown", (event) => event.stopImmediatePropagation(), true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  let el: Element | null = document.body;
  Object.defineProperty(Document.prototype, "fullscreenElement", { configurable: true, get: () => el });
  const press = async (key: string, trusted = true): Promise<void> => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true });
    Object.defineProperty(event, "isTrusted", { value: trusted });
    document.body.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await press("a");
  await press("Escape", false);
  el = null;
  await press("Escape");
  expect(onEscape).not.toHaveBeenCalled();
  el = document.body;
  await press("Escape");
  expect(onEscape).toHaveBeenCalledTimes(1);
});
