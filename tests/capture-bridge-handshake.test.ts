// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The real capture_isolated bridge client (#186): it takes the port its
 * document_start loader received, opens the bridge on it, and never offers a
 * port to the page. The test plays the MAIN guard's end of the channel.
 */

const NS_SOURCE = "__navsentinel__";

const settings = vi.hoisted(() => {
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => { load = resolve; });
  return { loaded, load: () => load() };
});
vi.mock("../extension/src/shared/storage", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/storage")>();
  return {
    ...mod,
    getNavSettings: async () => {
      await settings.loaded;
      return { defaultMode: "off", debug: false, autoDismissOverlays: false };
    },
    onNavSettingsChange: () => {},
    appendEvent: vi.fn(async () => {}),
    appendPromptOutcome: vi.fn(async () => {}),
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
  return {
    ...mod,
    primeChainInfoCache: () => {},
    getFreshChainInfo: () => null,
    handleChainInfoPageShow: () => {},
  };
});

interface BridgeMessage { source?: string; type?: string; v?: number; session?: string; [key: string]: unknown }

const channel = new MessageChannel();
const received: BridgeMessage[] = [];
const posted = vi.fn();
let realPostMessage!: typeof window.postMessage;
let warn: ReturnType<typeof vi.spyOn>;

function installChrome(): void {
  const sendMessage = (...args: unknown[]): unknown => {
    // Callback-style (rollback/forward polling): never respond — the polls
    // stall without scheduling follow-ups. Promise-style: resolve.
    if (typeof args[args.length - 1] === "function") return undefined;
    return Promise.resolve({});
  };
  vi.stubGlobal("chrome", {
    storage: {
      onChanged: { addListener: () => {} },
      local: { get: async () => ({}), set: async () => {} },
    },
    runtime: {
      sendMessage,
      onMessage: { addListener: () => {} },
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getManifest: () => ({ version: "test" }),
      id: "test-id",
      lastError: undefined,
    },
  });
}

async function waitFor(condition: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (condition()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeAll(async () => {
  installChrome();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  realPostMessage = window.postMessage;
  window.postMessage = posted as typeof window.postMessage;
  channel.port1.onmessage = (event: MessageEvent) => received.push(event.data as BridgeMessage);
  globalThis.nsMainPort = channel.port2;
  await import("../extension/src/content/capture_isolated");
});

afterAll(() => {
  window.postMessage = realPostMessage;
  globalThis.nsMainPort = undefined;
  channel.port1.close();
  channel.port2.close();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

// One handshake, step by step, then a page without a guard.
describe("capture_isolated bridge (real client)", { shuffle: false }, () => {
  it("waits for the settings, so popups held while loading meet the real mode", async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
    settings.load();
  });

  it("opens the bridge on the loader's port and posts nothing to the page", async () => {
    await waitFor(() => received.length > 0, "ns-bridge-open");
    expect(received).toEqual([{ source: NS_SOURCE, type: "ns-bridge-open", v: 1, session: expect.stringMatching(/.{16,}/) }]);
    expect(posted).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute("data-navsentinel-bridge-ready")).toBe(false);
  });

  it("ignores a ready from another session, then flushes its buffer on the real one", async () => {
    const { session } = received[0]!;
    channel.port1.postMessage({ source: NS_SOURCE, type: "ns-bridge-ready", v: 1, session: "wrong-session" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.documentElement.hasAttribute("data-navsentinel-bridge-ready")).toBe(false);

    channel.port1.postMessage({ source: NS_SOURCE, type: "ns-bridge-ready", v: 1, session });
    await waitFor(() => received.some((m) => m.type === "ns-config") && received.some((m) => m.type === "ns-ping"),
      "flushed ns-config + ns-ping");
    expect(document.documentElement.getAttribute("data-navsentinel-bridge-ready")).toBe("1");
    expect(received.every((message) => message.session === session)).toBe(true);
    expect(received.filter((message) => message.type === "ns-bridge-open")).toHaveLength(1);

    channel.port1.postMessage({
      source: NS_SOURCE, type: "ns-nav-blocked", v: 1, session, id: "early", kind: "window_open", url: "https://example.test/",
    });
    await waitFor(() => received.some((m) => m.type === "ns-allow-action" && m.id === "early"), "Off approves the held popup");
  });

  it("tells the page guard about an approved sign-in, and waits until it has read that", async () => {
    const { allowApprovedSubmit } = await import("../extension/src/content/approved_submit");
    const { session } = received[0]!;
    const start = received.length;
    let done = false;
    const told = allowApprovedSubmit("https://login.test/session").then(() => { done = true; });
    await waitFor(() => received.slice(start).some((m) => m.type === "ns-ping"), "the question after the grant");
    expect(received.slice(start)).toEqual([
      expect.objectContaining({
        type: "ns-allow", allowOpen: false, allowRedirect: true, restrictRedirectTarget: true,
        redirectTarget: "https://login.test/session", gestureTs: expect.any(Number),
      }),
      expect.objectContaining({ type: "ns-ping" }),
    ]);
    expect(done).toBe(false);
    channel.port1.postMessage({ source: NS_SOURCE, type: "ns-pong", v: 1, session });
    await told;

    // A page guard that is gone must not keep an approved sign-in waiting.
    await allowApprovedSubmit("https://login.test/session");
  });

  it("without a MAIN guard, warns and stays unready instead of looking for a port in the page", async () => {
    vi.resetModules();
    document.documentElement.removeAttribute("data-navsentinel-bridge-ready");
    globalThis.nsMainPort = undefined;
    await import("../extension/src/content/capture_isolated");
    await waitFor(() => warn.mock.calls.flat().join(" ").includes("MAIN world guard is missing"), "the warning");
    expect(posted).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute("data-navsentinel-bridge-ready")).toBe(false);
  });
});
