// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { findClickFixOverlay } from "../extension/src/content/clickfix_detector";

/**
 * capture_isolated loads the page-change monitor late and hands it the overlay search, which that
 * file must not import itself. Without it the monitor would run and quietly find fewer overlays.
 */
const start = vi.fn((_doc: Document, _onAlert: unknown, _options: { findOverlay?: unknown }) => {});
const scan = vi.fn((_doc: Document) => false);

vi.mock("../extension/src/content/mutation_monitor", async (original) => ({
  ...await original<typeof import("../extension/src/content/mutation_monitor")>(),
  startMutationMonitor: (...args: Parameters<typeof start>) => start(...args),
  scanExistingForegroundOverlay: (doc: Document) => scan(doc),
}));
vi.mock("../extension/src/shared/storage", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/storage")>();
  return {
    ...mod,
    getNavSettings: async () => ({ defaultMode: "smart", debug: false, autoDismissOverlays: true }),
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

it("starts the monitor once, after the page, with the overlay search in hand", async () => {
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
  expect(start).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(scan).toHaveBeenCalledWith(document), { timeout: 5000 });
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0]![2].findOverlay).toBe(findClickFixOverlay);
});
