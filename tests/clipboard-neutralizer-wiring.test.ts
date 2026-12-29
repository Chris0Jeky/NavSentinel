// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * capture_isolated's ClickFix wiring for the lazy clipboard neutralizer (#1169),
 * driven through the REAL bridge client (harness as in
 * capture-bridge-handshake.test.ts). The warning toast and event must stay
 * synchronous and unchanged whatever the neutralizer does, and only the
 * receipt that is itself command-like may reach it.
 */

const LURE = "<div>Verify you are human: press Win+R, then Ctrl+V and press Enter</div>";
const NS_SOURCE = "__navsentinel__";
// The existing ClickFix warning: the dialog wording, or the overlay-free wording from #1182.
const WARNING = /^Heedline (detected a fake verification dialog|saw this page copy a command)/;

const appendEvent = vi.fn(async (_entry: unknown) => {});
const showToast = vi.fn((_opts: { message: string }) => {});
const onClickFixReceipt = vi.fn(async (_input: unknown): Promise<boolean> => {
  throw new Error("neutralizer failed");
});

vi.mock("../extension/src/shared/storage", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/storage")>();
  return {
    ...mod,
    getNavSettings: async () => ({ defaultMode: "smart", debug: false, autoDismissOverlays: false }),
    onNavSettingsChange: () => {},
    appendEvent: (entry: unknown) => appendEvent(entry),
    appendPromptOutcome: vi.fn(async () => {}),
  };
});
vi.mock("../extension/src/content/ui_toast", async (original) => {
  const mod = await original<typeof import("../extension/src/content/ui_toast")>();
  return { ...mod, showToast: (opts: { message: string }) => showToast(opts) };
});
vi.mock("../extension/src/content/clipboard_neutralizer", () => ({
  onClickFixReceipt: (input: unknown) => onClickFixReceipt(input),
}));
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

interface BridgeMessage { source?: string; type?: string; v?: number; session?: string; [key: string]: unknown }

const channel = new MessageChannel();
let session = "";
let warn: ReturnType<typeof vi.spyOn>;

async function waitFor(condition: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function sendWrite(looksLikeCommand: boolean): void {
  channel.port1.postMessage({
    source: NS_SOURCE, type: "ns-clipboard-write", v: 1, session,
    ts: Date.now(), contentLength: 40, looksLikeCommand,
  });
}

beforeAll(async () => {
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
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  channel.port1.onmessage = (event: MessageEvent<BridgeMessage>) => { session = event.data.session ?? ""; };
  globalThis.nsMainPort = channel.port2;
  // Lure text with no layout: happy-dom gives the text-pattern detection only.
  document.body.innerHTML = LURE;
  await import("../extension/src/content/capture_isolated");
  await waitFor(() => session !== "", "ns-bridge-open");
  channel.port1.postMessage({ source: NS_SOURCE, type: "ns-bridge-ready", v: 1, session });
  await waitFor(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1", "bridge ready");
  // Let initSettings apply the mocked Smart mode.
  await new Promise((resolve) => setTimeout(resolve, 50));
});

// The page warns at most once in ten seconds, so each test starts a minute after the last.
const realNow = Date.now;
let minutes = 0;
beforeEach(() => {
  minutes++;
  Date.now = () => realNow() + minutes * 60_000;
  vi.clearAllMocks();
  document.body.innerHTML = LURE;
});

afterAll(() => {
  Date.now = realNow;
  globalThis.nsMainPort = undefined;
  channel.port1.close();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

describe("ClickFix clipboard neutralizer wiring (#1169)", () => {
  it("keeps the existing warning when the neutralizer fails, and passes the current receipt", async () => {
    sendWrite(true);
    await waitFor(() => showToast.mock.calls.length > 0, "warning toast");
    expect(showToast.mock.calls[0]![0].message).toMatch(WARNING);
    await waitFor(() => onClickFixReceipt.mock.calls.length === 1, "neutralizer call");
    expect(onClickFixReceipt.mock.calls[0]![0]).toMatchObject({ command: true, mode: "smart", detected: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(appendEvent).toHaveBeenCalledTimes(1);
    const entry = appendEvent.mock.calls[0]![0] as { kind: string; reasons: string[] };
    expect(entry.kind).toBe("clickfix_detected");
    expect(entry.reasons).not.toContain("clipboard_neutralized");
  });

  it("never sends a benign receipt to the neutralizer, even after a command write", async () => {
    sendWrite(true);
    await waitFor(() => onClickFixReceipt.mock.calls.length === 1, "neutralizer call");
    sendWrite(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onClickFixReceipt).toHaveBeenCalledTimes(1);
  });
});

// Instructions shown after the copy (#1218, #1234): when the later looks happen and what they may do.
describe("later looks after a copied command", () => {
  const timers: { run: () => void; ms: number }[] = [];
  const delays = [1500, 1500, 1500, 10_500];

  /** Run the next look, which must be the only one waiting, and return its delay. */
  async function look(): Promise<number> {
    await waitFor(() => timers.length > 0, "the next look");
    expect(timers).toHaveLength(1);
    const { run, ms } = timers.shift()!;
    run();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return ms;
  }

  beforeEach(() => {
    timers.length = 0;
    document.body.innerHTML = "<p>Nothing to see</p>";
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
      // No delay at all would be a fifth look, past the end of the list.
      if (ms !== undefined && !delays.includes(ms)) return real(run, ms, ...rest);
      timers.push({ run, ms: ms ?? -1 });
      return 0;
    }) as typeof setTimeout);
  });
  afterEach(() => { vi.mocked(globalThis.setTimeout).mockRestore(); vi.mocked(document.hasFocus).mockRestore(); });

  it("looks four times, and only the first three may overwrite the clipboard", async () => {
    sendWrite(true);
    for (const delay of delays) expect(await look()).toBe(delay);
    expect(timers).toHaveLength(0);
    // The copy itself, then the looks at 1.5, 3 and 4.5 s; the one at 15 s only warns.
    expect(onClickFixReceipt).toHaveBeenCalledTimes(4);
  });

  it("does not overwrite once the window lost focus, and stops when the instructions appear", async () => {
    sendWrite(true);
    await look();
    expect(onClickFixReceipt).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("blur"));
    await look();
    expect(onClickFixReceipt).toHaveBeenCalledTimes(2);
    document.body.innerHTML = LURE;
    await look();
    expect(timers).toHaveLength(0);
  });

  it("starts over at a newer command, leaving the older looks without effect", async () => {
    sendWrite(true);
    await waitFor(() => timers.length === 1, "the first look");
    const older = timers.shift()!;
    sendWrite(true);
    await waitFor(() => timers.length === 1, "the newer command's look");
    onClickFixReceipt.mockClear();
    older.run();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(timers).toHaveLength(1);
    expect(onClickFixReceipt).not.toHaveBeenCalled();
    for (const delay of delays) expect(await look()).toBe(delay);
  });
});
