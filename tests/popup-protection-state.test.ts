// @vitest-environment happy-dom
import { CONSENT_KEY, CONSENT_VERSION } from "../extension/src/shared/consent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { EventLogEntry, SuiteSettings } from "../extension/src/shared/storage";

/**
 * The popup header used to print "armed" with a green dot whatever the real modes
 * were, and the signal chips printed raw reason codes. Both are driven here
 * through the shipped popup.html and popup.ts, with only chrome and storage reads stubbed.
 */
const state = vi.hoisted(() => ({
  modes: { nav: "smart", cred: "smart" },
  settingsFail: false,
  probe: (async () => false) as () => Promise<unknown>,
  log: [] as EventLogEntry[],
  onSettings: (() => {}) as () => void,
  settingsGate: null as Promise<void> | null,
  onTab: (() => {}) as (id: number, change: { status?: string }, tab: { active: boolean }) => void,
}));

vi.mock("../extension/src/shared/storage", async (original) => {
  const mod = await original<typeof import("../extension/src/shared/storage")>();
  return {
    ...mod,
    getSuiteSettings: async (): Promise<SuiteSettings> => {
      if (state.settingsFail) throw new Error("storage offline");
      const { nav, cred } = state.modes;
      await state.settingsGate;
      return mod.normalizeStoredSuiteSettings({
        nav: { defaultMode: nav },
        credential: { mode: cred },
      });
    },
    onSuiteSettingsChange: (cb: () => void) => { state.onSettings = cb; },
    getTrustedDomains: async (): Promise<string[]> => [],
    getEventLog: async (): Promise<EventLogEntry[]> => state.log,
  };
});

const text = (id: string): string => document.getElementById(id)?.textContent?.trim() ?? "";
const dot = (): string => document.getElementById("protectionDot")?.className ?? "";
const header = (): string => document.querySelector(".hero-meta")?.textContent ?? "";
const NO_RECEIVER = "Could not establish connection. Receiving end does not exist.";
const sendMessage = vi.fn(() => state.probe());

async function openPopup(): Promise<void> {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("extension/src/popup/popup.html", "utf8");
  await import("../extension/src/popup/popup");
  await vi.waitFor(() => expect(header()).not.toContain("checking"));
}

describe("popup header shows the real protection state", () => {
  const swallowed = (): void => {};

  beforeEach(() => {
    state.modes = { nav: "smart", cred: "smart" };
    state.settingsFail = false;
    state.settingsGate = null;
    state.probe = async () => false; // the loader's reply: no Picture-in-Picture open
    state.log = [];
    sendMessage.mockClear();
    vi.stubGlobal("chrome", {
      // The popup starts only with consent (#455).
      storage: { local: { get: async () => ({ [CONSENT_KEY]: { granted: true, version: CONSENT_VERSION, at: 1 } }) } },
      tabs: {
        query: async () => [{ id: 7, url: "https://example.com/page" }],
        sendMessage,
        onUpdated: { addListener: (cb: typeof state.onTab) => { state.onTab = cb; } },
      },
      runtime: {
        getManifest: () => ({ version: "test" }),
        onMessage: { addListener: () => {} },
        sendMessage: async () => ({ ok: true, operation: "list", status: "missing", decisions: [] }),
        getURL: (path: string) => `chrome-extension://test/${path}`,
        id: "test-id",
      },
    });
    process.on("unhandledRejection", swallowed);
  });

  afterEach(async () => {
    // Node reports a rejection only after the current task, which may be the test's last.
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.removeListener("unhandledRejection", swallowed);
    vi.unstubAllGlobals();
  });

  it.each([
    ["smart", "smart", "protection on", "on"],
    ["strict", "strict", "protection on", "on"],
    ["off", "off", "protection off", "off"],
    ["off", "smart", "partly on: navigation guard off", "partial"],
    ["strict", "off", "partly on: credential guard off", "partial"],
  ])("nav %s + cred %s reads '%s'", async (nav, cred, expected, tone) => {
    state.modes = { nav, cred };
    await openPopup();
    expect(text("protectionStatus")).toBe(expected);
    expect(dot()).toBe(`status-dot status-dot--${tone}`);
    expect(header()).not.toContain("armed");
    if (tone === "off") expect(sendMessage).not.toHaveBeenCalled();
    else expect(sendMessage).toHaveBeenCalledWith(7, { type: "ns-pip" }, { frameId: 0 });
  });

  it("does not claim protection on a page without the content script", async () => {
    state.probe = async () => { throw new Error(NO_RECEIVER); };
    await openPopup();
    expect(text("protectionStatus")).toBe("not running on this page");
    expect(dot()).toBe("status-dot status-dot--absent");
  });

  it.each([
    ["an unexpected error", async () => { throw new Error("The message port closed before a response was received."); }],
    ["no boolean answer", async () => undefined],
    ["a page that never answers", () => new Promise(() => {})],
  ])("reads unknown on %s", async (_name, probe) => {
    state.probe = probe;
    vi.resetModules();
    document.documentElement.innerHTML = readFileSync("extension/src/popup/popup.html", "utf8");
    await import("../extension/src/popup/popup");
    await vi.waitFor(() => expect(text("protectionStatus")).toBe("protection unknown on this page"), { timeout: 3000 });
    expect(dot()).toBe("status-dot status-dot--unknown");
  });

  it("says a page that was open at a withdrawal is not covered (#455)", async () => {
    state.probe = async () => 0;
    await openPopup();
    expect(text("protectionStatus")).toBe("not running on this page");
  });

  it("does not look at the current tab without consent (#455)", async () => {
    const query = vi.fn(async () => []);
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });
    Object.assign(chrome.tabs, { query });
    Object.assign(chrome.storage.local, { get: async () => ({}) });
    vi.resetModules();
    document.documentElement.innerHTML = readFileSync("extension/src/popup/popup.html", "utf8");
    await import("../extension/src/popup/popup");
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("../onboarding/onboarding.html?popup"));
    expect(query).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("reads unknown, with no mode selected, when settings cannot be read", async () => {
    state.settingsFail = true;
    await openPopup();
    expect(text("protectionStatus")).toBe("protection unknown");
    expect(document.querySelectorAll('.seg-btn[aria-checked="true"]')).toHaveLength(0);
  });

  it("follows a mode change made while the popup is open, ignoring an older slow probe", async () => {
    await openPopup();
    let answerSlow: (value: unknown) => void = () => {};
    state.probe = () => new Promise((resolve) => { answerSlow = resolve; });
    state.onSettings();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    const answerOld = answerSlow;
    state.probe = async () => false;
    state.modes = { nav: "off", cred: "off" };
    state.onSettings();
    await vi.waitFor(() => expect(text("protectionStatus")).toBe("protection off"));
    answerOld(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(text("protectionStatus")).toBe("protection off");
  });

  it("ignores an older refresh whose settings read finishes last", async () => {
    await openPopup();
    let release: () => void = () => {};
    state.settingsGate = new Promise((resolve) => { release = resolve; });
    state.onSettings();
    state.settingsGate = null;
    state.settingsFail = true;
    state.onSettings();
    await vi.waitFor(() => expect(text("protectionStatus")).toBe("protection unknown"));
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(text("protectionStatus")).toBe("protection unknown");
  });

  it("follows the active tab to a page where Heedline does not run", async () => {
    await openPopup();
    expect(text("protectionStatus")).toBe("protection on");
    state.probe = async () => { throw new Error(NO_RECEIVER); };
    state.onTab(8, { status: "complete" }, { active: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(text("protectionStatus")).toBe("protection on");
    state.onTab(7, { status: "complete" }, { active: true });
    await vi.waitFor(() => expect(text("protectionStatus")).toBe("not running on this page"));
  });

  it("shows a sentence shared by several findings once", async () => {
    state.log = [{
      id: "1", ts: Date.now(), kind: "nav_click_block", site: "example.com", score: 80,
      reasons: ["CONTENT_FP", "CONTENT_FP", "CONTENT_FP", "CONTENT_FP", "CONTENT_FP", "UNTRUSTED_DOMAIN"],
    }];
    await openPopup();
    await vi.waitFor(() => expect(document.querySelectorAll(".signal-chip")).toHaveLength(2));
  });

  it("explains stored reason codes in plain words and never prints a raw code", async () => {
    const codes = ["overlay_large_interactive", "UNTRUSTED_DOMAIN", "keyboard_activation", "not_a_known_code"];
    state.log = [{
      id: "1", ts: Date.now(), kind: "nav_click_block", site: "example.com", score: 80, reasons: codes,
    }];
    await openPopup();
    await vi.waitFor(() => expect(document.querySelectorAll(".signal-chip")).toHaveLength(4));
    expect(Array.from(document.querySelectorAll(".signal-chip"), (chip) => chip.textContent)).toEqual([
      "A large overlay is covering the page",
      "This site is not on your trusted list",
      "Activated via keyboard (lower risk)",
      "A signal without a readable description was recorded",
    ]);
    for (const code of codes) expect(text("signals")).not.toContain(code);
  });
});
