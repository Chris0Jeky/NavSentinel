import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_KEY, CONSENT_VERSION, isConsentGranted } from "../extension/src/shared/consent";

const SCRIPTS = [{ id: "1-capture_isolated", js: ["assets/a.js"] }, { id: "2-main_guard", js: ["assets/b.js"] }];
const YES = { granted: true, version: CONSENT_VERSION, at: 1 };
const OWN_PAGE = { url: "chrome-extension://id/src/onboarding/onboarding.html" };

function createEvent() {
  const listeners: Array<(...args: never[]) => unknown> = [];
  return {
    addListener: (fn: (...args: never[]) => unknown) => { listeners.push(fn); },
    emit: (...args: unknown[]) => listeners.map((fn) => (fn as (...a: unknown[]) => unknown)(...args)),
  };
}

function setup(record?: unknown, registered: Array<{ id: string; js: string[] }> = []) {
  const store: Record<string, unknown> = record === undefined ? {} : { [CONSENT_KEY]: record };
  const onChanged = createEvent();
  const calls: string[] = [];
  const state = { registered: [...registered] };
  const chrome = {
    runtime: { getURL: (path: string) => `chrome-extension://id/${path}` },
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key in store ? { [key]: store[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(store, items);
          for (const [key, newValue] of Object.entries(items)) onChanged.emit({ [key]: { newValue } }, "local");
        }),
        setAccessLevel: vi.fn(async ({ accessLevel }: { accessLevel: string }) => { calls.push(accessLevel); }),
      },
      session: { get: vi.fn(async () => ({ "ns_sw:lastUrl": { 5: "https://visited.example/" } })), set: vi.fn(async () => {}), clear: vi.fn(async () => { calls.push("forget"); }) },
      onChanged,
    },
    scripting: {
      getRegisteredContentScripts: vi.fn(async () => state.registered),
      registerContentScripts: vi.fn(async (scripts: typeof registered) => { calls.push("register"); state.registered = scripts; }),
      unregisterContentScripts: vi.fn(async () => { calls.push("unregister"); state.registered = []; }),
    },
    action: {
      setBadgeText: vi.fn(async () => {}), setBadgeBackgroundColor: vi.fn(async () => {}), setTitle: vi.fn(async () => {}),
    },
    tabs: { query: vi.fn(async () => [{ id: 5 }]), create: vi.fn(async () => ({})) },
  };
  vi.stubGlobal("chrome", chrome);
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => SCRIPTS })));
  return { chrome, store, state, calls };
}

const load = () => import("../extension/src/sw/consent_gate");

describe("consent record", () => {
  it.each([undefined, null, true, "yes", {}, { granted: "true", version: CONSENT_VERSION },
    { granted: true }, { granted: true, version: CONSENT_VERSION - 1 }, { granted: false, version: CONSENT_VERSION },
  ])("does not read %j as a yes", (raw) => {
    expect(isConsentGranted(raw)).toBe(false);
  });
  it("reads a yes to the current disclosure", () => { expect(isConsentGranted(YES)).toBe(true); });
});

describe("consent gate", () => {
  beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("stays off the page and drops browser events without an answer", async () => {
    const { chrome } = setup();
    const gate = await load();
    const seen = vi.fn();
    const listener = gate.whenConsented(seen);
    const message = gate.whenConsentedMessage(seen);
    const work = vi.fn();
    gate.startConsentGate();
    gate.onceConsented(work);
    listener("before the stored answer is read");
    const sendResponse = vi.fn();
    expect(message({ type: "ns-ready" }, { url: "https://site.example/" }, sendResponse)).toBe(true);
    await vi.runAllTimersAsync();
    listener("after");
    expect(message({ type: "ns-ready" }, { url: "https://site.example/" }, sendResponse)).toBeUndefined();
    expect(seen).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
    expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(chrome.storage.local.setAccessLevel).toHaveBeenLastCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
  });

  it("still answers Heedline's own pages while paused, but not a page that imitates the address", async () => {
    setup();
    const gate = await load();
    const seen = vi.fn();
    const message = gate.whenConsentedMessage(seen);
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    message({ type: "ns-suite-import" }, OWN_PAGE, vi.fn());
    expect(seen).toHaveBeenCalledOnce();
    message({ type: "ns-consent" }, { url: "https://site.example/?chrome-extension://id/" }, vi.fn());
    message({ type: "ns-suite-import" }, {}, vi.fn());
    expect(seen).toHaveBeenCalledOnce();
  });

  it("registers the scripts on a yes, delivers held events in order, and answers the page", async () => {
    const { chrome, store, state } = setup(YES);
    const gate = await load();
    const seen: string[] = [];
    const listener = gate.whenConsented((name: string) => { seen.push(name); });
    gate.startConsentGate();
    listener("first");
    listener("second");
    await vi.runAllTimersAsync();
    listener("third");
    expect(seen).toEqual(["first", "second", "third"]);
    expect(state.registered).toEqual(SCRIPTS);
    expect(chrome.storage.local.setAccessLevel).toHaveBeenLastCalledWith({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    const sendResponse = vi.fn();
    expect(gate.whenConsentedMessage(vi.fn())({ type: "ns-consent" }, OWN_PAGE, sendResponse)).toBe(true);
    await vi.runAllTimersAsync();
    expect(sendResponse).toHaveBeenCalledWith({ on: true });
    expect(store[CONSENT_KEY]).toEqual(YES);
  });

  it("leaves matching registrations alone and replaces those from an older version", async () => {
    const same = setup(YES, SCRIPTS);
    (await load()).startConsentGate();
    await vi.runAllTimersAsync();
    expect(same.calls).not.toContain("register");

    vi.resetModules();
    const old = setup(YES, [{ id: "1-capture_isolated", js: ["assets/old.js"] }]);
    (await load()).startConsentGate();
    await vi.runAllTimersAsync();
    expect(old.calls.filter((call) => call.endsWith("register"))).toEqual(["unregister", "register"]);
    expect(old.state.registered).toEqual(SCRIPTS);
  });

  it("stops on withdrawal: no events, no scripts, tab state gone, then no page storage", async () => {
    const { chrome, calls } = setup(YES);
    const gate = await load();
    const { swState } = await import("../extension/src/shared/session_state");
    const seen = vi.fn();
    const listener = gate.whenConsented(seen);
    gate.startConsentGate();
    await swState.hydrate();
    await vi.runAllTimersAsync();
    expect(swState.lastUrlByTab.size).toBe(1);
    calls.length = 0;

    await chrome.storage.local.set({ [CONSENT_KEY]: { granted: false, version: CONSENT_VERSION, at: 2 } });
    await vi.advanceTimersByTimeAsync(100);
    listener();
    expect(seen).not.toHaveBeenCalled();
    // Open pages hear the change first; cutting storage at once would hide it from them.
    expect(calls).toEqual(["unregister", "forget"]);
    expect(swState.lastUrlByTab.size).toBe(0);
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    await vi.runAllTimersAsync();
    expect(calls).toEqual(["unregister", "forget", "TRUSTED_CONTEXTS"]);
    // Work that was still running when the person withdrew can put nothing back.
    swState.lastUrlByTab.set(5, "https://late.example/");
    swState.persistMap(swState.lastUrlByTab, "lastUrl");
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
    await chrome.storage.local.set({ [CONSENT_KEY]: YES });
    await vi.runAllTimersAsync();
    expect(swState.lastUrlByTab.size).toBe(0);
    swState.persistMap(swState.lastUrlByTab, "lastUrl");
    expect(chrome.storage.session.set).toHaveBeenCalled();
  });

  it("undoes a yes that a page script writes while it is being withdrawn", async () => {
    const { chrome, store, state } = setup(YES);
    (await load()).startConsentGate();
    await vi.runAllTimersAsync();
    await chrome.storage.local.set({ [CONSENT_KEY]: { ...YES, granted: false } });
    await vi.advanceTimersByTimeAsync(200);
    await chrome.storage.local.set({ [CONSENT_KEY]: YES });
    await vi.runAllTimersAsync();
    expect(isConsentGranted(store[CONSENT_KEY])).toBe(false);
    expect(state.registered).toEqual([]);
  });

  it.each([false, true])("does not take a page's yes that lands before the first read (a step fails: %s)", async (fails) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { chrome, store, state } = setup(YES);
    const gate = await load();
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    if (fails) chrome.scripting.unregisterContentScripts.mockRejectedValueOnce(new Error("refused"));
    void chrome.storage.local.set({ [CONSENT_KEY]: { ...YES, granted: false } });
    void chrome.storage.local.set({ [CONSENT_KEY]: YES });
    await vi.runAllTimersAsync();
    expect(isConsentGranted(store[CONSENT_KEY])).toBe(false);
    expect(state.registered).toEqual([]);
    // The person's own later yes still works.
    await chrome.storage.local.set({ [CONSENT_KEY]: YES });
    await vi.runAllTimersAsync();
    expect(state.registered).toEqual(SCRIPTS);
  });

  it("stops at once and finishes the other steps when one withdrawal step fails, and says it failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { chrome, calls } = setup(YES);
    const gate = await load();
    const seen = vi.fn();
    const listener = gate.whenConsented(seen);
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    chrome.scripting.unregisterContentScripts.mockRejectedValue(new Error("refused"));
    await chrome.storage.local.set({ [CONSENT_KEY]: { ...YES, granted: false } });
    listener();
    const sendResponse = vi.fn();
    gate.whenConsentedMessage(vi.fn())({ type: "ns-consent" }, OWN_PAGE, sendResponse);
    await vi.runAllTimersAsync();
    expect(seen).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({});
    expect(calls).toContain("forget");
    expect(calls).toContain("TRUSTED_CONTEXTS");
  });

  it("turns on in a browser that cannot restrict local storage", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { chrome, state } = setup(YES);
    chrome.storage.local.setAccessLevel.mockRejectedValue(new Error("session only"));
    const gate = await load();
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    expect(state.registered).toEqual(SCRIPTS);
    await expect(gate.syncConsent()).resolves.toBe(true);
  });

  it("runs waiting start-up work once, when the yes comes later", async () => {
    const { chrome } = setup();
    const gate = await load();
    const work = vi.fn();
    gate.onceConsented(work);
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    expect(work).not.toHaveBeenCalled();
    await chrome.storage.local.set({ [CONSENT_KEY]: YES });
    await vi.runAllTimersAsync();
    await gate.syncConsent();
    expect(work).toHaveBeenCalledOnce();
  });

  it("does not overwrite a yes given while the install question was opening", async () => {
    const { chrome, store } = setup();
    const gate = await load();
    gate.startConsentGate();
    await vi.runAllTimersAsync();
    chrome.storage.local.get.mockImplementationOnce(async () => ({ [CONSENT_KEY]: YES }));
    store[CONSENT_KEY] = YES;
    await gate.askOnInstall("install");
    expect(store[CONSENT_KEY]).toEqual(YES);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("ends on the last answer when accept and withdraw arrive together", async () => {
    const { chrome, state } = setup();
    (await load()).startConsentGate();
    await vi.runAllTimersAsync();
    void chrome.storage.local.set({ [CONSENT_KEY]: YES });
    void chrome.storage.local.set({ [CONSENT_KEY]: { ...YES, granted: false } });
    await vi.runAllTimersAsync();
    expect(state.registered).toEqual([]);
    expect(chrome.storage.local.setAccessLevel).toHaveBeenLastCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it("does not claim protection when the browser refuses the scripts or the answer cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { chrome } = setup(YES);
    chrome.scripting.registerContentScripts.mockRejectedValue(new Error("refused"));
    const gate = await load();
    gate.startConsentGate();
    const sendResponse = vi.fn();
    gate.whenConsentedMessage(vi.fn())({ type: "ns-consent" }, OWN_PAGE, sendResponse);
    const seenAnyway = vi.fn();
    await vi.runAllTimersAsync();
    gate.whenConsented(seenAnyway)();
    expect(sendResponse).toHaveBeenCalledWith({});
    expect(seenAnyway).not.toHaveBeenCalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "!" });

    vi.resetModules();
    const unreadable = setup(YES).chrome;
    unreadable.storage.local.get.mockRejectedValue(new Error("unreadable"));
    const next = await load();
    const seen = vi.fn();
    const listener = next.whenConsented(seen);
    next.startConsentGate();
    listener();
    await vi.runAllTimersAsync();
    expect(seen).not.toHaveBeenCalled();
    expect(unreadable.action.setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
  });

  it.each([
    ["a new install", "install", undefined, 1],
    ["an update from a version that never asked", "update", undefined, 1],
    ["an update after a yes to an older disclosure", "update", { granted: true, version: 0, at: 1 }, 1],
    ["an update after being asked or withdrawing", "update", { granted: false, version: CONSENT_VERSION, at: 1 }, 0],
    ["an update after a yes", "update", YES, 0],
    ["a browser update", "chrome_update", undefined, 0],
  ])("asks at the right time: %s", async (_label, reason, record, opened) => {
    const { chrome } = setup(record);
    const gate = await load();
    gate.startConsentGate();
    await gate.askOnInstall(reason);
    await vi.runAllTimersAsync();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(opened);
  });
});
