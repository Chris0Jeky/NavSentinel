import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALLOWLIST_KEY } from "../extension/src/shared/allowlist";
import { EVENT_LOG_KEY, type EventLogEntry } from "../extension/src/shared/storage";

vi.mock("../extension/src/sw/consent_gate", () => import("./helpers/consented_gate"));

type RuntimeMessage = Record<string, unknown>;
type RuntimeSender = { tab?: { id?: number; url?: string }; frameId?: number };
type SendResponse = (response?: unknown) => void;

type _ChromeMock = ReturnType<typeof createChromeMock>;

function createEvent<T extends (...args: never[]) => void>() {
  const listeners: T[] = [];
  return {
    addListener(listener: T) {
      listeners.push(listener);
    },
    emit(...args: Parameters<T>) {
      for (const listener of listeners) {
        listener(...args);
      }
    }
  };
}

function createChromeMock(options: { deferSends?: boolean } = {}) {
  const { deferSends = false } = options;
  const runtimeOnMessage = createEvent<
    (message: RuntimeMessage, sender: RuntimeSender, sendResponse: SendResponse) => void
  >();
  const runtimeOnInstalled = createEvent<() => void>();
  const runtimeOnStartup = createEvent<() => void>();
  const storageOnChanged = createEvent<
    (changes: Record<string, { oldValue: unknown; newValue: unknown }>, areaName: string) => void
  >();
  const beforeNavigate = createEvent<
    (details: { tabId: number; frameId: number; url: string; timeStamp?: number }) => void
  >();
  const errorOccurred = createEvent<
    (details: { tabId: number; frameId: number; url?: string }) => void
  >();
  const committed = createEvent<
    (details: {
      tabId: number;
      frameId: number;
      url: string;
      transitionType: string;
      transitionQualifiers?: string[];
    }) => void
  >();
  const tabCreated = createEvent<(tab: { id?: number; openerTabId?: number; pendingUrl?: string }) => void>();
  const createdNavigationTarget = createEvent<
    (details: { tabId: unknown; sourceTabId: unknown; sourceFrameId: unknown; url?: string }) => void
  >();
  const tabRemoved = createEvent<(tabId: number) => void>();
  const tabUpdated = createEvent<
    (tabId: number, changeInfo: { status?: string; url?: string }, tab: { url?: string }) => void
  >();
  const sentMessages: Array<{
    tabId: number;
    message: unknown;
    options?: { frameId?: number };
  }> = [];
  // When deferSends is on, sendMessage records the callback here instead of invoking
  // it synchronously, so a send can be kept "in flight" while other events fire — the
  // timing window the #360 triple-send regression depends on.
  const pendingSends: Array<{ tabId: number; message: unknown; done: (() => void) | undefined }> =
    [];
  const localStore: Record<string, unknown> = {};

  return {
    chrome: {
      runtime: {
        onMessage: runtimeOnMessage,
        onInstalled: runtimeOnInstalled,
        onStartup: runtimeOnStartup
      },
      storage: {
        local: {
          async get(keys?: string | string[]) {
            if (keys === undefined) return { ...localStore };
            if (typeof keys === "string") return { [keys]: localStore[keys] };
            return Object.fromEntries(keys.map((key) => [key, localStore[key]]));
          },
          async set(items: Record<string, unknown>) {
            Object.assign(localStore, items);
          },
          async remove(keys: string | string[]) {
            const keyList = typeof keys === "string" ? [keys] : keys;
            for (const key of keyList) {
              delete localStore[key];
            }
          }
        },
        session: {
          _store: {} as Record<string, unknown>,
          async get(keys?: string | string[]) {
            if (keys === undefined) return { ...this._store };
            if (typeof keys === "string") {
              return { [keys]: this._store[keys] };
            }
            const result: Record<string, unknown> = {};
            for (const key of keys) {
              result[key] = this._store[key];
            }
            return result;
          },
          async set(items: Record<string, unknown>) {
            Object.assign(this._store, items);
          },
          async remove(keys: string | string[]) {
            const keyList = typeof keys === "string" ? [keys] : keys;
            for (const key of keyList) {
              delete this._store[key];
            }
          }
        },
        onChanged: storageOnChanged
      },
      action: {
        setBadgeText: vi.fn().mockResolvedValue(undefined),
        setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined),
      },
      webNavigation: {
        onBeforeNavigate: beforeNavigate,
        onCommitted: committed,
        onErrorOccurred: errorOccurred,
        onCreatedNavigationTarget: createdNavigationTarget
      },
      tabs: {
        onCreated: tabCreated,
        onRemoved: tabRemoved,
        onUpdated: tabUpdated,
        onActivated: createEvent(),
        get: vi.fn().mockResolvedValue({}),
        sendMessage: vi.fn(
          (
            tabId: number,
            message: unknown,
            optionsOrCallback?: { frameId?: number } | (() => void),
            callback?: () => void
          ) => {
            const options =
              typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;
            const done = typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
            sentMessages.push({
              tabId,
              message,
              ...(options ? { options } : {})
            });
            if (deferSends) {
              pendingSends.push({ tabId, message, done });
            } else {
              done?.();
            }
          }
        )
      }
    },
    emitBeforeNavigate(details: { tabId: number; frameId: number; url: string; timeStamp?: number }) {
      beforeNavigate.emit({ ...details, timeStamp: Date.now() } as typeof details);
    },
    emitCommitted(details: {
      tabId: number;
      frameId: number;
      url: string;
      transitionType: string;
      transitionQualifiers?: string[];
    }) {
      committed.emit(details);
    },
    emitCreatedNavigationTarget(details: { tabId: number; sourceTabId: number; sourceFrameId: number; url: string; timeStamp: number }) {
      createdNavigationTarget.emit(details);
    },
    emitErrorOccurred(details: { tabId: number; frameId: number; url?: string }) {
      errorOccurred.emit(details);
    },
    emitTabUpdated(
      tabId: number,
      changeInfo: { status?: string; url?: string },
      tab: { url?: string } = {}
    ) {
      tabUpdated.emit(tabId, changeInfo, tab);
    },
    emitTabRemoved(tabId: number) {
      tabRemoved.emit(tabId);
    },
    dispatchRuntimeMessage(message: RuntimeMessage, sender: RuntimeSender = {}) {
      let response: unknown;
      runtimeOnMessage.emit(message, sender, (value) => {
        response = value;
      });
      return response;
    },
    // Resolve a deferred sendMessage callback (deferSends mode). Pass { fail: true } to
    // simulate chrome.runtime.lastError set during the callback (a failed delivery).
    flushSend(index: number, opts: { fail?: boolean } = {}) {
      const send = pendingSends[index];
      if (!send) throw new Error(`no deferred send at index ${index}`);
      // Consume the callback so a second flushSend(index) is a safe no-op rather than
      // silently re-invoking the production send callback a second time.
      const done = send.done;
      if (!done) return;
      send.done = undefined;
      const runtime = this.chrome.runtime as { lastError?: { message: string } };
      if (opts.fail) runtime.lastError = { message: "tab busy" };
      try {
        done();
      } finally {
        if (opts.fail) delete runtime.lastError;
      }
    },
    pendingSends,
    sentMessages,
    localStore
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe("service worker rollback gating", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("allows a same-tab navigation that starts during a fresh gesture window", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 1200 }, { tab: { id: 7 } });
    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitBeforeNavigate({
      tabId: 7,
      frameId: 0,
      url: "https://example.test/destination"
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:02.800Z"));
    mock.emitCommitted({
      tabId: 7,
      frameId: 0,
      url: "https://example.test/destination",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 7 } }) as {
      shouldRollback: boolean;
      entry?: { allowedAtCommit?: boolean };
    };

    expect(response.shouldRollback).toBe(false);
    expect(response.entry?.allowedAtCommit).toBe(true);
    expect(mock.sentMessages).toEqual([]);
  });

  it.each([
    ["leaves a move that began in time and that a slow server redirects", 200, ["server_redirect"], false],
    ["undoes a move that began too late, server redirect or not", 6_000, ["server_redirect"], true],
    ["undoes a commit to another address without a server redirect", 200, [], true],
    ["undoes a move after a held click, however soon after an allowed one", 0, ["server_redirect"], true, true],
  ])("%s", async (_name, begins, transitionQualifiers, undone, held = false) => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");
    const start = Date.now();
    const tab = { id: 7, url: "https://shop.test/" };
    mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 1500 }, { tab });
    mock.dispatchRuntimeMessage({ type: "ns-allow-nav", ttlMs: 5_000 }, { tab });
    if (held) mock.dispatchRuntimeMessage({ type: "ns-allow-nav", ttlMs: 0 }, { tab });
    vi.setSystemTime(start + begins);
    mock.emitBeforeNavigate({ tabId: 7, frameId: 0, url: "https://shop.test/pay" });
    vi.setSystemTime(start + begins + 9_000);
    mock.emitCommitted({ tabId: 7, frameId: 0, url: "https://bank.test/", transitionType: "link", transitionQualifiers });
    expect(mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 7 } }))
      .toMatchObject({ shouldRollback: undone });
  });

  // Times are relative to the click; the new tab opens 20 ms after it.
  it.each([
    ["undoes the old tab's move when the new tab is reported after the click", ["click", "tab"], true],
    ["undoes it when the new tab is reported first", ["tab", "click"], true],
    ["undoes it when the page also asks for that address", ["click", "tab", "ask"], true],
    ["undoes it when the move is reported before the new tab", ["click", "move", "tab"], true],
    ["undoes a form it sends", ["click", "tab", "form"], true],
    ["leaves a form sent after a second click", ["click", "tab", "click2", "form"], false],
    ["leaves a move that an earlier click began", ["click", "move", "click2", "tab2"], false],
    ["leaves the click's move when the person middle-clicks a link", ["click", "own", "tab"], false],
    ["leaves a slow form after such a middle click", ["click", "own", "tab", "late", "form"], false],
    ["undoes it when the middle click came after the new tab", ["click", "ownAfter", "tab"], true],
    ["undoes it when a middle click opened nothing and the tab came later", ["click", "own", "laterTab"], true],
    ["leaves the second click's move when the first click is reported late", ["click2", "click", "tab"], false],
    ["leaves the move after a second click", ["click", "tab", "click2"], false],
    ["leaves the move after a second click that is reported before the new tab", ["click", "click2", "tab"], false],
    ["leaves the move Heedline itself approved", ["click", "tab", "approve"], false],
  ])("one click, one move: %s", async (_name, events, undone) => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");
    const start = Date.now();
    const sender = { tab: { id: 7, url: "https://shop.test/" } };
    const ad = "https://ad.test/";
    const click = (ts: number) => {
      mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 1500, ts }, sender);
      mock.dispatchRuntimeMessage({ type: "ns-allow-nav", ttlMs: 5_000, ts }, sender);
    };
    let transitionType = "link";
    const report: Record<string, () => void> = {
      click: () => click(start),
      click2: () => click(start + 40),
      tab: () => mock.emitCreatedNavigationTarget({
        tabId: 8, sourceTabId: 7, sourceFrameId: 0, url: "https://shop.test/film", timeStamp: start + 20,
      }),
      ask: () => { mock.dispatchRuntimeMessage({ type: "ns-allow-target-nav", url: ad, byPage: true }, sender); },
      own: () => { mock.dispatchRuntimeMessage({ type: "ns-own-tab", ts: start + 10 }, sender); },
      move: () => { vi.setSystemTime(start + 30); mock.emitBeforeNavigate({ tabId: 7, frameId: 0, url: ad }); vi.setSystemTime(start + 60); },
      form: () => { transitionType = "form_submit"; },
      ownAfter: () => { mock.dispatchRuntimeMessage({ type: "ns-own-tab", ts: start + 55 }, sender); },
      late: () => { vi.setSystemTime(start + 5_010); },
      laterTab: () => {
        vi.setSystemTime(start + 1_500);
        mock.emitCreatedNavigationTarget({
          tabId: 8, sourceTabId: 7, sourceFrameId: 0, url: "https://shop.test/film", timeStamp: start + 1_400,
        });
      },
      tab2: () => mock.emitCreatedNavigationTarget({
        tabId: 8, sourceTabId: 7, sourceFrameId: 0, url: "https://shop.test/film", timeStamp: start + 50,
      }),
      approve: () => { mock.dispatchRuntimeMessage({ type: "ns-allow-target-nav", url: ad }, sender); },
    };
    // The slow form must outlast the allowance, so its click is reported at once.
    vi.setSystemTime(events.includes("late") ? start : start + 60);
    for (const event of events) report[event]!();
    if (!events.includes("move")) mock.emitBeforeNavigate({ tabId: 7, frameId: 0, url: ad });
    mock.emitCommitted({
      tabId: 7, frameId: 0, url: ad, transitionType,
      transitionQualifiers: transitionType === "link" ? ["client_redirect"] : [],
    });
    expect(mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 7 } }))
      .toMatchObject({ shouldRollback: undone });
  });

  it("keeps rolling back a delayed same-tab navigation that starts after the gesture window", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage(
      { type: "ns-nav-gesture", ttlMs: 800, url: "https://example.test/origin" },
      { tab: { id: 11, url: "https://example.test/origin" } }
    );
    vi.setSystemTime(new Date("2026-03-17T12:00:02.200Z"));
    mock.emitBeforeNavigate({
      tabId: 11,
      frameId: 0,
      url: "https://elsewhere.test/late"
    });
    mock.emitCommitted({
      tabId: 11,
      frameId: 0,
      url: "https://elsewhere.test/late",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 11 } }) as {
      shouldRollback: boolean;
      entry?: { allowedAtCommit?: boolean; url?: string };
    };

    expect(response.shouldRollback).toBe(true);
    expect(response.entry?.allowedAtCommit).toBe(false);
    expect(response.entry?.url).toBe("https://elsewhere.test/late");
  });

  describe("a form that takes the tab from inside a frame (#898)", () => {
    const TOP = "https://page.test/";
    const commit = async (
      submits: Array<{ frameId: number; own?: boolean | number; at: number }>,
      options: { at?: number; url?: string; allow?: boolean; beginAt?: number; fails?: boolean } = {}
    ) => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      const start = Date.now();
      const tab = { id: 5, url: TOP };
      mock.emitCommitted({ tabId: 5, frameId: 0, url: TOP, transitionType: "link" });
      const url = options.url ?? "https://elsewhere.test/land";
      const details = { tabId: 5, frameId: 0, url };
      const { beginAt = options.at ?? 20_000 } = options;
      let begun = false;
      const begin = () => {
        if (begun) return;
        begun = true;
        vi.setSystemTime(start + beginAt);
        mock.emitBeforeNavigate(details);
        if (options.fails) mock.emitErrorOccurred(details);
      };
      for (const { at, frameId, own } of submits) {
        if (at > beginAt) begin();
        vi.setSystemTime(start + at);
        mock.dispatchRuntimeMessage({ type: "ns-submit", own }, { tab, frameId });
      }
      if (options.allow) mock.dispatchRuntimeMessage({ type: "ns-allow-target-nav", url }, { tab, frameId: 3 });
      begin();
      vi.setSystemTime(start + (options.at ?? 20_000));
      mock.emitCommitted({ ...details, transitionType: "form_submit", transitionQualifiers: [] });
      const { shouldRollback } = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" }, { tab: { id: 5 } }
      ) as { shouldRollback: boolean };
      return { mock, shouldRollback };
    };
    const child = { frameId: 3, at: 19_900 };

    it("is undone, back to the page the person was on", async () => {
      const { mock, shouldRollback } = await commit([child]);
      expect(shouldRollback).toBe(true);
      mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 5 } });
      expect(mock.sentMessages[0]?.message).toMatchObject({ type: "ns-rollback", prevUrl: TOP });
    });

    it.each<[string, Parameters<typeof commit>[0], Parameters<typeof commit>[1], boolean]>([
      ["the frame's message comes after the navigation began", [child], { beginAt: 19_800 }, true],
      ["the frame held its submit back for a while", [{ frameId: 3, at: 100 }], {}, true],
      ["no form was submitted in a frame", [], {}, false],
      ["the page submitted its own form", [{ frameId: 0, at: 19_900 }], {}, false],
      ["the page submitted after a frame did", [{ frameId: 3, at: 100 }, { frameId: 0, at: 19_900 }], {}, false],
      ["a frame submitted while the page's own submit was pending", [{ frameId: 0, at: 19_000 }, child], {}, false],
      ["a frame submitted while the page's own submit waited for a slow server",
        [{ frameId: 0, at: 1_000 }, child], { beginAt: 1_100 }, false],
      ["the page's own submit failed before a frame submitted",
        [{ frameId: 0, at: 1_000 }, child], { beginAt: 1_100, fails: true }, true],
      ["a navigation begins long after the page's submit, just before the frame's message",
        [{ frameId: 0, at: 1_000 }, child], { beginAt: 19_800 }, true],
      ["a frame submitted long after the page did", [{ frameId: 0, at: 100 }, child], {}, true],
      ["the person made the frame's submit", [{ frameId: 3, at: 100 }, { ...child, own: true }], {}, false],
      ["the destination was allowed", [child], { allow: true }, false],
      ["the form stays on the site", [child], { url: "https://www.page.test/next" }, false],
      ["a frame posted after a click in it", [{ ...child, own: 5_000 }], {}, false],
      ["the clicked frame posted again within 5 s of the click",
        [{ frameId: 3, at: 17_000, own: 5_000 }, { frameId: 3, at: 19_900, own: 5_000 }], {}, false],
      ["a sign-in click was held and cancelled, and then the frame's script posted",
        [{ frameId: 3, at: 18_000, own: 5_000 }, { frameId: 3, at: 19_900 }], {}, true],
      ["the frame's script submitted again 3 s after an approved sign-in",
        [{ frameId: 3, at: 16_900, own: true }, { frameId: 3, at: 19_900 }], {}, false],
      ["Enter was reported twice",
        [{ frameId: 3, at: 19_890, own: true }, { frameId: 3, at: 19_900 }], {}, false],
      ["the clicked frame posted again more than 5 s after the click",
        [{ frameId: 3, at: 17_000, own: 5_000 }, { frameId: 3, at: 19_900 }], {}, true],
      ["another frame posted after a click in the first",
        [{ frameId: 3, at: 19_000, own: 5_000 }, { frameId: 4, at: 19_900 }], {}, true],
      ["another frame posted while the clicked frame's post waited for a slow server",
        [{ frameId: 3, at: 1_000, own: 5_000 }, { frameId: 4, at: 19_900 }], { beginAt: 1_100 }, true],
      ["the clicked frame posted again while its first post waited for a slow server",
        [{ frameId: 3, at: 1_000, own: 5_000 }, { frameId: 3, at: 19_900 }], { beginAt: 1_100 }, true],
      ["the clicked frame's post waited for a slow server",
        [{ frameId: 3, at: 1_000, own: 5_000 }], { beginAt: 1_100 }, false],
      ["a clicked frame and then another frame posted while the page's own submit waited",
        [{ frameId: 0, at: 1_000 }, { frameId: 3, at: 2_000, own: 5_000 }, { frameId: 4, at: 3_000 }], { beginAt: 1_100 }, false],
      ["the person clicked in a frame just after its script submitted",
        [{ frameId: 3, at: 19_000 }, { frameId: 3, at: 19_900, own: 5_000 }], {}, false],
      ["the frame's submit is over a minute old", [{ frameId: 3, at: 100 }], { at: 61_000 }, false],
    ])("when %s", async (_name, submits, options, expected) => {
      expect((await commit(submits, options)).shouldRollback).toBe(expected);
    });

    it.each([[3, true], [0, false]])("remembers after a worker restart that frame %s submitted", async (frameId, expected) => {
      const url = "https://elsewhere.test/land";
      const before = createChromeMock();
      vi.stubGlobal("chrome", before.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      before.emitCommitted({ tabId: 5, frameId: 0, url: TOP, transitionType: "link" });
      before.dispatchRuntimeMessage({ type: "ns-submit" }, { tab: { id: 5 }, frameId });
      before.emitBeforeNavigate({ tabId: 5, frameId: 0, url });
      await flushMicrotasks();

      // The server answers only after Chrome has stopped and restarted the worker.
      vi.resetModules();
      vi.setSystemTime(Date.now() + 35_000);
      const after = createChromeMock();
      Object.assign(after.chrome.storage.session._store, before.chrome.storage.session._store);
      vi.stubGlobal("chrome", after.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      after.dispatchRuntimeMessage({ type: "ns-submit" }, { tab: { id: 5 }, frameId: 3 });
      after.emitCommitted({ tabId: 5, frameId: 0, url, transitionType: "form_submit" });
      await flushMicrotasks();
      expect(after.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 5 } }))
        .toMatchObject({ shouldRollback: expected });
    });

    it("counts a frame's submit only for the next page", async () => {
      const { mock } = await commit([child], { url: "https://www.page.test/next" });
      vi.setSystemTime(Date.now() + 1000);
      mock.emitCommitted({ tabId: 5, frameId: 0, url: "https://elsewhere.test/", transitionType: "form_submit" });
      expect(mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 5 } }))
        .toMatchObject({ shouldRollback: false });
    });
  });

  it.each([
    ["the same host", "https://www.example.test/late"],
    ["another host of the site", "https://checkout.example.test/late"],
    ["another main site of the company", "https://www.bbc.co.uk/late", "https://www.bbc.com/origin"]
  ])("leaves a late move to %s alone, and still undoes the hop off the site", async (_label, late, start = "https://www.example.test/origin") => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");
    const tab = { id: 12, url: start };
    const move = (at: string, url: string) => {
      vi.setSystemTime(new Date(at));
      mock.emitBeforeNavigate({ tabId: 12, frameId: 0, url });
      mock.emitCommitted({ tabId: 12, frameId: 0, url, transitionType: "link", transitionQualifiers: ["client_redirect"] });
      return mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 12 } }) as {
        shouldRollback: boolean;
        entry?: { prevUrl?: string; url?: string };
      };
    };

    mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 800 }, { tab });
    // Past the click's allowance, well inside the ten seconds that used to undo it.
    expect(move("2026-03-17T12:00:02.200Z", late).shouldRollback).toBe(false);

    const off = move("2026-03-17T12:00:03.200Z", "https://elsewhere.test/landing");
    expect(off.shouldRollback).toBe(true);
    // Back to the page they clicked on, not to a page that would only send them off again.
    expect(off.entry).toMatchObject({ prevUrl: tab.url, url: "https://elsewhere.test/landing" });
  });

  it.each([
    ["on within a listed company site", "https://www.bbc.co.uk/a", "https://news.bbc.co.uk/b", false],
    ["on within a stranger's site", "https://elsewhere.test/a", "https://www.elsewhere.test/b", true],
    ["from a page anyone can publish to a main site", "https://www.google.com/", "https://www.google.de/", false,
      "https://sites.google.com/a"],
    ["from Microsoft to a page anyone can publish", "https://www.office.com/", "https://outlook.live.com/a", true,
      "https://www.microsoft.com/"],
    ["from Outlook to its product page", "https://outlook.live.com/mail/", "https://www.microsoft.com/outlook", false,
      "https://outlook.live.com/"]
  ])("judges a move %s", async (_label, first, second, undone, start = "https://www.bbc.com/") => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");
    const move = (at: string, url: string) => {
      vi.setSystemTime(new Date(at));
      mock.emitBeforeNavigate({ tabId: 12, frameId: 0, url });
      mock.emitCommitted({ tabId: 12, frameId: 0, url, transitionType: "link", transitionQualifiers: ["client_redirect"] });
      return mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 12 } });
    };
    mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 800 }, { tab: { id: 12, url: start } });
    expect(move("2026-03-17T12:00:10.000Z", first)).toMatchObject({ shouldRollback: first.includes("elsewhere") });
    expect(move("2026-03-17T12:00:17.000Z", second)).toMatchObject({ shouldRollback: undone });
    // Leaving the company still counts from the page the person was on.
    expect(move("2026-03-17T12:00:24.000Z", "https://third.test/")).toMatchObject({
      shouldRollback: true, entry: { prevUrl: start }
    });
  });

  describe("a pair of sites the person approved", () => {
    const SHOP = "https://shop.test/basket";
    const PAY = "https://pay.test/card";
    const start = async (list: Record<string, string[]>) => {
      const mock = createChromeMock();
      mock.localStore[ALLOWLIST_KEY] = list;
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      return mock;
    };
    const move = (mock: _ChromeMock, from: string, to: string, tabId = 5) => {
      // Twice: a tab's first page may move on by itself at first.
      mock.emitCommitted({ tabId, frameId: 0, url: from, transitionType: "link" });
      mock.emitCommitted({ tabId, frameId: 0, url: from, transitionType: "link" });
      mock.emitCommitted({
        tabId, frameId: 0, url: to, transitionType: "link", transitionQualifiers: ["client_redirect"]
      });
    };
    const undone = (mock: _ChromeMock, from: string, to: string, tabId = 5) => {
      move(mock, from, to, tabId);
      return (mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: tabId } }) as {
        shouldRollback: boolean;
      }).shouldRollback;
    };

    it.each([
      ["the approved move", SHOP, PAY, false],
      ["the way back", PAY, SHOP, false],
      ["a move to another site", SHOP, "https://scam.test/", true],
      ["a move from another site", "https://scam.test/", PAY, true],
      ["another host of the approved site", SHOP, "https://user.pay.test/", true],
    ])("judges %s", async (_name, from, to, expected) => {
      expect(undone(await start({ "shop.test": ["pay.test"] }), from, to)).toBe(expected);
    });

    it("still undoes a hop from the approved site to another one", async () => {
      const mock = await start({ "shop.test": ["pay.test"] });
      expect(undone(mock, SHOP, PAY)).toBe(false);
      expect(undone(mock, PAY, "https://scam.test/")).toBe(true);
    });

    it("follows changes made while the worker runs", async () => {
      const mock = await start({});
      const change = (newValue: unknown) =>
        mock.chrome.storage.onChanged.emit({ [ALLOWLIST_KEY]: { oldValue: undefined, newValue } }, "local");
      expect(undone(mock, SHOP, PAY, 1)).toBe(true);
      change({ "shop.test": ["pay.test"] });
      expect(undone(mock, SHOP, PAY, 2)).toBe(false);
      change({});
      expect(undone(mock, SHOP, PAY, 3)).toBe(true);
    });

    it("waits for the list when a move arrives as the worker starts", async () => {
      const mock = createChromeMock();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const get = mock.chrome.storage.local.get;
      mock.chrome.storage.local.get = async (keys) => {
        if (Array.isArray(keys) && keys.includes(ALLOWLIST_KEY)) await gate;
        return get(keys);
      };
      mock.localStore[ALLOWLIST_KEY] = { "shop.test": ["pay.test"] };
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      move(mock, SHOP, PAY);
      await flushMicrotasks();
      release();
      await flushMicrotasks();
      expect(mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 5 } }))
        .toMatchObject({ shouldRollback: false, entry: { url: PAY } });
    });

    it("undoes the move when the list cannot be read", async () => {
      const mock = createChromeMock();
      const get = mock.chrome.storage.local.get;
      mock.chrome.storage.local.get = async (keys) => {
        if (Array.isArray(keys) && keys.includes(ALLOWLIST_KEY)) throw new Error("unreadable");
        return get(keys);
      };
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      expect(undone(mock, SHOP, PAY)).toBe(true);
    });
  });

  describe("ordinary sign-in and payment redirects", () => {
    const SCRIPT = ["client_redirect"];
    const T0 = Date.parse("2026-03-17T12:00:00.000Z");
    const boot = async (session: Record<string, unknown> = {}) => {
      const mock = createChromeMock();
      Object.assign(mock.chrome.storage.session._store, session);
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      await flushMicrotasks();
      const move = (s: number, url: string, transitionType = "link", transitionQualifiers: string[] = [], began = s) => {
        vi.setSystemTime(T0 + began * 1000);
        mock.emitBeforeNavigate({ tabId: 5, frameId: 0, url, timeStamp: Date.now() });
        vi.setSystemTime(T0 + s * 1000);
        mock.emitCommitted({ tabId: 5, frameId: 0, url, transitionType, transitionQualifiers });
        return (mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 5 } }) as {
          shouldRollback: boolean;
        }).shouldRollback;
      };
      const click = (s: number, url: string) => {
        vi.setSystemTime(T0 + s * 1000);
        mock.dispatchRuntimeMessage({ type: "ns-allow-nav", ttlMs: 5000 }, { tab: { id: 5, url } });
      };
      return { mock, move, click };
    };
    const APP = "https://app.corp.test/doc";
    const LOGIN = "https://login.idp.test/authorize";
    const SHOP = "https://shop.test/basket";
    const BANK = "https://bank.test/approve";

    describe("a page that moves the tab again right after it was taken back", () => {
      const NEWS = "https://news.test/story";
      const SCAM = "https://scam.test/win";
      const EVIL = "https://evil.test/";
      const start = async () => {
        const { mock, move, click } = await boot();
        const takeBack = (s: number, from = SCAM, to = NEWS) => {
          vi.setSystemTime(T0 + s * 1000);
          const sender = { tab: { id: 5, url: from } };
          mock.dispatchRuntimeMessage({ type: "ns-begin-rollback", returnUrl: to }, sender);
          mock.dispatchRuntimeMessage({ type: "ns-store-forward", url: from, returnUrl: to }, sender);
          mock.dispatchRuntimeMessage({ type: "ns-allow-nav", ttlMs: 1500 }, sender);
          mock.dispatchRuntimeMessage({ type: "ns-allow-target-nav", url: to, ttlMs: 10_000 }, sender);
          expect(move(s + 0.4, to, "link", SCRIPT)).toBe(false);
        };
        /** The warnings sent once the page has loaded. */
        const warnings = async (url = SCAM) => {
          mock.chrome.tabs.get = vi.fn(async () => ({ id: 5, url, status: "complete", active: true })) as never;
          mock.emitTabUpdated(5, { status: "complete" }, { url, active: true } as never);
          await flushMicrotasks();
          return mock.sentMessages.map((sent) => sent.message as RuntimeMessage)
            .filter((message) => message.type === "ns-tabnab-warning");
        };
        move(0, NEWS, "typed", ["from_address_bar"]);
        expect(move(20, SCAM, "link", SCRIPT)).toBe(true);
        takeBack(20.5);
        return { mock, move, click, takeBack, warnings };
      };
      const WARNING = { type: "ns-tabnab-warning", from: "news.test", kind: "again" };

      it("is left there with a warning, and undone as before when it waits", async () => {
        const { move, takeBack, warnings } = await start();
        expect(move(21.2, SCAM, "link", SCRIPT)).toBe(false);
        expect(await warnings()).toEqual([WARNING]);

        move(40, NEWS, "typed", ["from_address_bar"]);
        expect(move(60, SCAM, "link", SCRIPT)).toBe(true);
        takeBack(60.5);
        expect(move(63, SCAM, "link", SCRIPT)).toBe(true);
        expect(await warnings()).toHaveLength(1);
      });

      it("does not count a click, Back or an address typed after the return", async () => {
        const { move, click, warnings } = await start();
        click(21.1, NEWS);
        expect(move(21.3, SCAM)).toBe(false);
        expect(await warnings()).toEqual([]);
        for (const [type, qualifier] of [["link", "forward_back"], ["typed", "from_address_bar"]] as const) {
          vi.resetModules();
          const again = await start();
          again.move(21.2, "https://old.test/", type, [qualifier]);
          again.move(21.8, SCAM, "link", SCRIPT);
          expect(await again.warnings()).toEqual([]);
        }
      });

      it("keeps the warning when that site moves on within itself before it has loaded", async () => {
        const { move, warnings } = await start();
        move(21.2, SCAM, "link", SCRIPT);
        move(21.4, "https://www.scam.test/prize", "link", SCRIPT);
        expect(await warnings()).toEqual([WARNING]);
      });

      it("names the page that insisted, also when the tab hops on through another site", async () => {
        const { move, warnings } = await start();
        move(21.2, "https://hop.test/", "link", SCRIPT);
        move(21.4, SCAM, "link", SCRIPT);
        expect(await warnings()).toEqual([WARNING]);
      });

      it("ends the circle however slowly the other site answers", async () => {
        const { move, warnings } = await start();
        // The return arrived at 20.9 s. The page moved the tab again at once; the site took 2 s.
        expect(move(23, SCAM, "link", SCRIPT, 21)).toBe(false);
        expect(await warnings()).toEqual([WARNING]);
      });

      it("names no page when another window may have moved the tab", async () => {
        const { mock, move, warnings } = await start();
        mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5 });
        move(21.2, SCAM, "link", SCRIPT);
        expect(await warnings()).toEqual([{ ...WARNING, from: "?" }]);
      });

      it("gives way to the warning about a device sign-in page", async () => {
        const { move, warnings } = await start();
        const DEVICE = "https://microsoft.com/devicelogin";
        move(21.2, DEVICE, "link", SCRIPT);
        expect(await warnings(DEVICE)).toEqual([{ ...WARNING, kind: "devicecode" }]);
      });

      it("gives way to it too when the tab reaches that page through another site", async () => {
        const { move, warnings } = await start();
        const DEVICE = "https://microsoft.com/devicelogin";
        move(21.2, "https://www.scam.test/", "link", SCRIPT);
        move(21.4, DEVICE, "link", SCRIPT);
        expect(await warnings(DEVICE)).toEqual([{ ...WARNING, from: "scam.test", kind: "devicecode" }]);
      });

      it.each([
        ["is reloaded", 26, SCAM, "reload", []],
        ["moves within its own site", 23.5, "https://www.scam.test/prize", "link", SCRIPT],
        ["goes back after an approval on a phone", 50, NEWS, "link", SCRIPT],
      ])("then treats the page like any other when it %s", async (_name, s, url, type, qualifiers) => {
        const { move } = await start();
        move(21.2, SCAM, "link", SCRIPT);
        expect(move(s, url, type, [...qualifiers])).toBe(false);
      });

      it("returns the tab to where it was left, not to the page that goes round in circles", async () => {
        const { move, takeBack } = await start();
        move(21.2, SCAM, "link", SCRIPT);
        expect(move(23.5, EVIL, "link", SCRIPT)).toBe(true);
        takeBack(24, EVIL, SCAM);
        expect(move(24.8, EVIL, "link", SCRIPT)).toBe(false);
      });
    });

    it.each([
      ["a typed address that the server redirects", "typed", ["from_address_bar", "server_redirect"]],
      ["a bookmark that the server redirects", "auto_bookmark", ["server_redirect"]],
      ["a link that opened a new tab", "link", []],
      ["a link that opened a new tab, and that the server redirects", "link", ["server_redirect"]],
    ])("lets the first page after %s go on to its sign-in page", async (_name, type, qualifiers) => {
      const { move } = await boot();
      expect(move(0, APP, type, qualifiers)).toBe(false);
      expect(move(1, LOGIN, "link", SCRIPT)).toBe(false);
      // Much later the page has no such freedom.
      expect(move(30, "https://elsewhere.test/", "link", SCRIPT)).toBe(true);
    });

    it("still undoes a first page's move once it has been open for a while", async () => {
      const { move } = await boot();
      move(0, APP);
      expect(move(6, LOGIN, "link", SCRIPT)).toBe(true);
    });

    it.each(["chrome://new-tab-page/", "chrome://newtab/", "file:///C:/links.html"])(
      "does not claim to undo a link from %s, where it cannot return", async (page) => {
        const { move, mock } = await boot();
        move(0, page, "start_page");
        expect(move(30, "https://mail.example/")).toBe(false);
        mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 5 } });
        expect(mock.sentMessages.filter(({ message }) => (message as { type: string }).type === "ns-rollback")).toEqual([]);
      });

    it.each<[string, string, string[]]>([["a script", "link", SCRIPT], ["a form", "form_submit", []]])(
      "lets the bank return to the shop long after the last click, by %s", async (_name, type, qualifiers) => {
        const { move, click } = await boot();
        move(0, SHOP, "typed", ["from_address_bar"]);
        click(60, SHOP);
        expect(move(60.3, "https://pay.test/3ds", "form_submit")).toBe(false);
        expect(move(61, BANK, "link", SCRIPT)).toBe(false);
        expect(move(120, "https://shop.test/thanks", type, qualifiers)).toBe(false);
        expect(move(180, "https://elsewhere.test/", "link", SCRIPT)).toBe(true);
      });

    it.each([
      ["https://www.google.com/search?q=shop", "https://sites.google.com/view/prize", true],
      ["https://www.google.com/search?q=shop", "https://www.google.com/search?q=shop", false],
      ["https://one.substack.com/p/1", "https://two.substack.com/p/2", true],
      ["https://corp.sharepoint.com/links", "https://stranger.sharepoint.com/form", true],
      ["https://www.shop.test/basket", "https://checkout.shop.test/thanks", false],
    ])("from %s, a late move to %s is undone: %s", async (from, back, undone) => {
      const { move, click } = await boot();
      move(0, from, "typed", ["from_address_bar"]);
      click(60, from);
      expect(move(60.3, BANK)).toBe(false);
      expect(move(120, back, "link", SCRIPT)).toBe(undone);
    });

    it("does not take a late move for the way back while the page that opened the tab can move it", async () => {
      const { mock, move, click } = await boot();
      const SCAM = "https://scam.test/offer";
      const ready = (opener: boolean) => mock.dispatchRuntimeMessage({ type: "ns-ready", opener }, { tab: { id: 5 } });
      const visit = (opener: boolean) => {
        move(0, SCAM, "typed", ["from_address_bar"]);
        ready(opener);
        click(1, SCAM);
        move(1.2, BANK);
        ready(opener);
        return move(61, "https://scam.test/fake-bank", "link", SCRIPT);
      };
      expect(visit(true)).toBe(true);
      expect(visit(false)).toBe(false);
    });

    it("knows the way back to a company's app after its own sign-in page", async () => {
      const { move, click } = await boot();
      const MAIL = "https://mail.google.com/mail/";
      move(0, MAIL, "typed", ["from_address_bar"]);
      click(60, MAIL);
      expect(move(60.3, "https://accounts.google.com/signin")).toBe(false);
      expect(move(61, LOGIN, "link", SCRIPT)).toBe(false);
      expect(move(120, MAIL, "link", SCRIPT)).toBe(false);
    });

    it("forgets the way back once a window that the tab opened moves it", async () => {
      const { mock, move, click } = await boot();
      const SCAM = "https://scam.test/offer";
      const visit = (opened: boolean) => {
        move(0, SCAM, "typed", ["from_address_bar"]);
        click(1, SCAM);
        if (opened) mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5 });
        move(1.2, BANK);
        if (opened) mock.dispatchRuntimeMessage({ type: "ns-dblclick-opener-nav", url: SCAM }, { tab: { id: 9 } });
        return move(61, "https://scam.test/fake-bank", "link", SCRIPT);
      };
      expect(visit(true)).toBe(true);
      expect(visit(false)).toBe(false);
    });

    it.each<[string, (mock: ReturnType<typeof createChromeMock>) => void, boolean]>([
      ["can move the tab", (mock) => {
        mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5 });
        mock.dispatchRuntimeMessage({ type: "ns-ready", opener: true }, { tab: { id: 9 } });
      }, true],
      ["could move the tab before it loaded its next page", (mock) => {
        mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5 });
        for (const opener of [true, false]) mock.dispatchRuntimeMessage({ type: "ns-ready", opener }, { tab: { id: 9 } });
      }, true],
      ["never loads, beside one that can't move the tab", (mock) => {
        for (const tabId of [9, 10]) {
          mock.chrome.webNavigation.onCreatedNavigationTarget
            .emit({ tabId, sourceTabId: 5, sourceFrameId: 0, url: "https://scam.test/204" });
        }
        mock.dispatchRuntimeMessage({ type: "ns-ready", opener: false }, { tab: { id: 10 } });
      }, true],
      ["cannot move the tab", (mock) => {
        mock.chrome.webNavigation.onCreatedNavigationTarget
          .emit({ tabId: 9, sourceTabId: 5, sourceFrameId: 0, url: "https://help.test/" });
        mock.dispatchRuntimeMessage({ type: "ns-ready", opener: false }, { tab: { id: 9 } });
      }, false],
      ["starts at an extension's page", (mock) =>
        mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5, pendingUrl: "chrome-extension://abcdefghijklmnop/page.html" }), true],
      ["the person opened as a new tab", (mock) =>
        mock.chrome.tabs.onCreated.emit({ id: 9, openerTabId: 5, pendingUrl: "chrome://newtab/" }), false],
    ])("after a tab opened a window that %s, a late way back is judged so", async (_name, open, undone) => {
      const { mock, move, click } = await boot();
      const SCAM = "https://scam.test/offer";
      move(0, SCAM, "typed", ["from_address_bar"]);
      open(mock);
      click(1, SCAM);
      expect(move(1.2, BANK)).toBe(false);
      // Any other new tab makes the worker forget windows opened more than 10 seconds ago.
      vi.setSystemTime(T0 + 30_000);
      mock.chrome.tabs.onCreated.emit({ id: 12, openerTabId: 11 });
      mock.dispatchRuntimeMessage({ type: "ns-dblclick-opener-nav", url: "https://scam.test/fake-bank" }, { tab: { id: 9 } });
      expect(move(61, "https://scam.test/fake-bank", "link", SCRIPT)).toBe(undone);
    });

    it("starts over once the person types an address in a tab that a window could move", async () => {
      const { mock, move, click } = await boot();
      move(0, "https://help.test/", "typed", ["from_address_bar"]);
      mock.chrome.webNavigation.onCreatedNavigationTarget
        .emit({ tabId: 9, sourceTabId: 5, sourceFrameId: 0, url: "about:blank" });
      move(40, SHOP, "typed", ["from_address_bar"]);
      click(60, SHOP);
      expect(move(60.3, BANK)).toBe(false);
      expect(move(120, "https://shop.test/thanks", "link", SCRIPT)).toBe(false);
    });

    it.each([[true, true], [false, false]])(
      "lets a tab's first page move on only when no other page can move it (opener: %s)", async (opener, undone) => {
        const { mock, move } = await boot();
        mock.chrome.tabs.onCreated.emit({ id: 5, openerTabId: 4 });
        // Another new tab after 10 seconds makes the worker forget how this one was opened.
        vi.setSystemTime(T0 + 11_000);
        mock.chrome.tabs.onCreated.emit({ id: 12, openerTabId: 11 });
        expect(move(12, BANK)).toBe(false);
        mock.dispatchRuntimeMessage({ type: "ns-ready", opener }, { tab: { id: 5 } });
        expect(move(15, "https://scam.test/fake-bank", "link", SCRIPT)).toBe(undone);
      });

    it("lets an address typed later go on, also in a tab that its opener can move", async () => {
      const { mock, move } = await boot();
      const ready = () => mock.dispatchRuntimeMessage({ type: "ns-ready", opener: true }, { tab: { id: 5 } });
      mock.chrome.tabs.onCreated.emit({ id: 5, openerTabId: 4 });
      move(0, SHOP);
      ready();
      move(300, APP, "typed", ["from_address_bar"]);
      ready();
      expect(move(302, LOGIN, "link", SCRIPT)).toBe(false);
    });

    it("remembers the shop when Chrome has stopped the worker in between", async () => {
      const first = await boot();
      first.move(0, SHOP, "typed", ["from_address_bar"]);
      first.click(60, SHOP);
      first.move(60.3, BANK);
      await flushMicrotasks();
      vi.resetModules();
      const { move } = await boot(first.mock.chrome.storage.session._store);
      expect(move(120, "https://shop.test/thanks", "link", SCRIPT)).toBe(false);
    });

    it("does not take a site it undid for one the person came from", async () => {
      const { mock, move, click } = await boot();
      const SCAM = "https://scam.test/win";
      move(0, SHOP, "typed", ["from_address_bar"]);
      expect(move(20, SCAM, "link", SCRIPT)).toBe(true);
      mock.dispatchRuntimeMessage(
        { type: "ns-begin-rollback", returnUrl: SHOP }, { tab: { id: 5, url: SCAM } });
      click(20.4, SCAM); // Heedline allows its own way back.
      move(20.5, SHOP, "link", SCRIPT);
      expect(move(50, SCAM, "link", SCRIPT)).toBe(true);
    });

    it("does not let a page earn its way in by bouncing the tab through it", async () => {
      const { move } = await boot();
      const SCAM = "https://scam.test/win";
      move(0, SHOP, "typed", ["from_address_bar"]);
      expect(move(1, SCAM, "link", SCRIPT)).toBe(false);
      expect(move(2, SHOP, "link", SCRIPT)).toBe(false);
      expect(move(60, SCAM, "link", SCRIPT)).toBe(true);
    });

    it.each<[string, string, string[]]>([["a form", "form_submit", []], ["a script", "link", SCRIPT]])(
      "does not let a page in that leaves by %s before its undo arrives", async (_name, type, qualifiers) => {
        const { move, click } = await boot();
        const SCAM = "https://scam.test/win";
        move(0, "https://portal.test/", "typed", ["from_address_bar"]);
        click(9, "https://portal.test/");
        move(10, SHOP);
        expect(move(60, SCAM, "link", SCRIPT)).toBe(true);
        move(60.2, SHOP, type, qualifiers);
        expect(move(120, SCAM, "link", SCRIPT)).toBe(true);
      });

    it.each(["about:blank", "about:blank#x"])("judges a move through an empty page (%s) from the page before it", async (empty) => {
      const { move, click } = await boot();
      move(0, SHOP, "typed", ["from_address_bar"]);
      click(20, SHOP);
      move(20.1, empty);
      expect(move(40, "https://scam.test/", "link", SCRIPT)).toBe(true);
    });

    it("drops a site the person left with Back", async () => {
      const { move, click } = await boot();
      const NEWS = "https://news.test/";
      const AD = "https://ad.test/";
      move(0, NEWS, "typed", ["from_address_bar"]);
      click(10, NEWS);
      expect(move(10.2, AD)).toBe(false);
      expect(move(10.5, "https://landing.test/", "link", SCRIPT)).toBe(false);
      move(20, NEWS, "link", ["forward_back"]);
      expect(move(140, AD, "link", SCRIPT)).toBe(true);
    });

    it("keeps the sites before the one that Back returned to", async () => {
      const { move, click } = await boot();
      move(0, SHOP, "typed", ["from_address_bar"]);
      click(10, SHOP);
      move(10.2, "https://pay.test/choose");
      click(20, "https://pay.test/choose");
      move(20.2, BANK);
      move(30, "https://pay.test/choose", "form_submit", ["forward_back"]);
      expect(move(90, "https://shop.test/thanks", "link", SCRIPT)).toBe(false);
    });

    it("drops what came after when the page itself goes back", async () => {
      const { move, click } = await boot();
      const [a, b, c] = ["https://a.test/", "https://b.test/", "https://c.test/"];
      move(0, a, "typed", ["from_address_bar"]);
      click(10, a);
      move(10.2, b);
      click(20, b);
      move(20.2, c);
      expect(move(60, a, "link", SCRIPT)).toBe(false);
      expect(move(120, b, "link", SCRIPT)).toBe(true);
    });

    it("does not let a page bounce its way in while a window it opened is still loading", async () => {
      const { mock, move, click } = await boot();
      const NEWS = "https://news.test/";
      const SCAM = "https://scam.test/win";
      move(0, NEWS, "typed", ["from_address_bar"]);
      mock.chrome.webNavigation.onCreatedNavigationTarget
        .emit({ tabId: 9, sourceTabId: 5, sourceFrameId: 0, url: "https://help.test/" });
      click(10, NEWS);
      move(10.2, SCAM, "link", SCRIPT);
      move(10.4, NEWS, "link", SCRIPT);
      mock.dispatchRuntimeMessage({ type: "ns-ready", opener: false }, { tab: { id: 9 } });
      expect(move(120, SCAM, "link", SCRIPT)).toBe(true);
    });

    it("does not trust a site again that it took the tab back from", async () => {
      const { mock, move, click } = await boot();
      const SCAM = "https://scam.test/win";
      move(0, SCAM, "typed", ["from_address_bar"]);
      click(10, SCAM);
      move(10.2, SHOP);
      mock.chrome.webNavigation.onCreatedNavigationTarget
        .emit({ tabId: 9, sourceTabId: 5, sourceFrameId: 0, url: "https://help.test/" });
      expect(move(60, SCAM, "link", SCRIPT)).toBe(true);
      mock.dispatchRuntimeMessage({ type: "ns-begin-rollback", returnUrl: SHOP }, { tab: { id: 5, url: SCAM } });
      move(60.2, SHOP, "link", SCRIPT);
      mock.dispatchRuntimeMessage({ type: "ns-ready", opener: false }, { tab: { id: 9 } });
      expect(move(120, SCAM, "link", SCRIPT)).toBe(true);
    });

    it("does not send the old tab back to a site for a click that opened a new tab", async () => {
      const { mock, move, click } = await boot();
      const AD = "https://ad.test/";
      move(0, AD, "typed", ["from_address_bar"]);
      click(10, AD);
      move(10.2, SHOP);
      vi.setSystemTime(T0 + 60_000);
      mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 1500, ts: T0 + 60_000 }, { tab: { id: 5, url: SHOP } });
      click(60, SHOP);
      mock.chrome.webNavigation.onCreatedNavigationTarget
        .emit({ tabId: 9, sourceTabId: 5, sourceFrameId: 0, url: "https://shop.test/film", ...{ timeStamp: T0 + 60_020 } });
      mock.dispatchRuntimeMessage({ type: "ns-ready", opener: false }, { tab: { id: 9 } });
      expect(move(60.1, AD, "link", SCRIPT)).toBe(true);
    });

    it("still knows the way back after a sign-in that went through two companies", async () => {
      const { move, click } = await boot();
      move(0, APP, "typed", ["from_address_bar"]);
      click(20, APP);
      move(20.2, LOGIN, "link", SCRIPT);
      move(21, "https://second.test/login", "link", SCRIPT);
      expect(move(60, LOGIN, "link", SCRIPT)).toBe(false);
      expect(move(90, APP, "link", SCRIPT)).toBe(false);
    });

    it("forgets where the tab came from once the person types an address", async () => {
      const { move, click } = await boot();
      move(0, "https://ads.test/", "typed", ["from_address_bar"]);
      click(10, "https://ads.test/");
      move(10.3, SHOP);
      move(30, "https://news.test/", "typed", ["from_address_bar"]);
      expect(move(60, "https://ads.test/", "link", SCRIPT)).toBe(true);
    });
  });

  describe("several script moves in a row", () => {
    const start = "https://www.example.test/origin";
    async function journey() {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");
      const at = (s: number) => vi.setSystemTime(new Date(Date.parse("2026-03-17T12:00:00.000Z") + s * 1000));
      const click = (url: string) => mock.dispatchRuntimeMessage({ type: "ns-nav-gesture", ttlMs: 800 }, { tab: { id: 12, url } });
      const move = (s: number, url: string, transitionType = "link") => {
        at(s);
        mock.emitBeforeNavigate({ tabId: 12, frameId: 0, url });
        mock.emitCommitted({ tabId: 12, frameId: 0, url, transitionType, transitionQualifiers: [] });
        return mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 12 } }) as {
          shouldRollback: boolean;
          entry?: { prevUrl?: string; url?: string };
        };
      };
      at(0);
      click(start);
      return { mock, at, click, move };
    }

    it("still undoes a hop off the site when the landing page moves on before it is ready", async () => {
      const { mock, move } = await journey();
      expect(move(2.2, "https://elsewhere.test/").shouldRollback).toBe(true);
      const next = move(2.3, "https://elsewhere.test/landing");
      expect(next.shouldRollback).toBe(true);
      expect(next.entry).toMatchObject({ prevUrl: start, url: "https://elsewhere.test/landing" });
      mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 12 } });
      expect(mock.chrome.tabs.sendMessage).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ type: "ns-rollback", url: "https://elsewhere.test/landing", prevUrl: start }),
        expect.any(Function)
      );
    });

    it("leaves the return to the starting site alone", async () => {
      const { move } = await journey();
      expect(move(2.2, "https://elsewhere.test/").shouldRollback).toBe(true);
      expect(move(2.4, "https://www.example.test/back").shouldRollback).toBe(false);
    });

    it("returns to the page being read once the moves have settled", async () => {
      const { move } = await journey();
      expect(move(2.2, "https://www.example.test/article").shouldRollback).toBe(false);
      expect(move(13, "https://elsewhere.test/").entry?.prevUrl).toBe("https://www.example.test/article");
    });

    it("keeps a reload of the landing page in the journey", async () => {
      const { move } = await journey();
      move(2.2, "https://elsewhere.test/");
      expect(move(2.4, "https://elsewhere.test/", "reload").entry?.prevUrl).toBe(start);
      expect(move(2.6, "https://elsewhere.test/landing").entry?.prevUrl).toBe(start);
    });

    it("leaves a reload alone when nothing moved the tab before it", async () => {
      const { move } = await journey();
      expect(move(2.2, start, "reload").shouldRollback).toBe(false);
    });

    it("does not start from a page it could not return to", async () => {
      const { click, move } = await journey();
      click("chrome-extension://newtab/index.html");
      move(2.2, "https://shop.test/");
      expect(move(2.6, "https://shop.test/home").shouldRollback).toBe(false);
    });

    it("forgets the journey when the tab closes", async () => {
      const { mock, move } = await journey();
      move(2.2, "https://www.example.test/out");
      mock.emitTabRemoved(12);
      move(2.4, "https://shop.test/");
      expect(move(2.6, "https://shop.test/home").shouldRollback).toBe(false);
    });

    it("starts afresh at a click", async () => {
      const { click, move } = await journey();
      move(2.2, "https://www.example.test/article");
      click("https://www.example.test/article");
      expect(move(4.5, "https://elsewhere.test/").entry?.prevUrl).toBe("https://www.example.test/article");
    });

    it("lets a page reached by a form or an approved move navigate its own site", async () => {
      const form = await journey();
      form.move(2.2, "https://elsewhere.test/");
      form.move(2.4, "https://bank.test/result", "form_submit");
      expect(form.move(3, "https://bank.test/next").shouldRollback).toBe(false);

      form.move(9, "https://third.test/");
      form.mock.dispatchRuntimeMessage({ type: "ns-allow-target-nav", url: "https://third.test/in" }, { tab: { id: 12 } });
      expect(form.move(9.5, "https://third.test/in").shouldRollback).toBe(false);
      expect(form.move(10, "https://third.test/next").shouldRollback).toBe(false);
    });
  });

  it("allows an exact same-tab target that was pre-approved before a slow commit", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://example.test/slow",
        ttlMs: 10_000
      },
      { tab: { id: 13 } }
    );

    vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
    mock.emitCommitted({
      tabId: 13,
      frameId: 0,
      url: "https://example.test/slow",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 13 } }) as {
      shouldRollback: boolean;
      entry?: { allowedAtCommit?: boolean };
    };

    expect(response.shouldRollback).toBe(false);
    expect(response.entry?.allowedAtCommit).toBe(true);
  });

  it("persists a same-tab silent allow only after its approved target commits", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    const silentEvent: EventLogEntry = {
      id: "silent-commit-1",
      ts: Date.now(),
      kind: "nav_silent_allow",
      site: "origin.test",
      destHost: "example.test",
      score: 18,
      reasons: ["nrs_host_mismatch"],
      extra: { threshold: 60 }
    };

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://example.test/slow",
        ttlMs: 10_000,
        silentEvent
      },
      { tab: { id: 113 } }
    );
    await flushMicrotasks();
    expect(mock.localStore[EVENT_LOG_KEY]).toBeUndefined();

    vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
    mock.emitCommitted({
      tabId: 113,
      frameId: 0,
      url: "https://example.test/slow",
      transitionType: "link",
      transitionQualifiers: []
    });
    await flushMicrotasks();

    expect(mock.localStore[EVENT_LOG_KEY]).toEqual([silentEvent]);
  });

  it("persists a GET-form silent allow when the committed URL adds a serialized query", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    const silentEvent: EventLogEntry = {
      id: "silent-get-form-1",
      ts: Date.now(),
      kind: "nav_silent_allow",
      site: "origin.test",
      destHost: "example.test",
      score: 8,
      reasons: ["nrs_form_submit"]
    };

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://example.test/search",
        ttlMs: 10_000,
        matchQueryPrefix: true,
        silentEvent
      },
      { tab: { id: 115 } }
    );

    vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
    mock.emitCommitted({
      tabId: 115,
      frameId: 0,
      url: "https://example.test/search?q=navsentinel",
      transitionType: "form_submit",
      transitionQualifiers: []
    });
    await flushMicrotasks();

    expect(mock.localStore[EVENT_LOG_KEY]).toEqual([silentEvent]);
  });

  it("keeps exact target matching by default for non-form allowances", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    const silentEvent: EventLogEntry = {
      id: "silent-exact-only",
      ts: Date.now(),
      kind: "nav_silent_allow",
      site: "origin.test",
      destHost: "example.test",
      score: 8,
      reasons: ["nrs_link"]
    };

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://example.test/search",
        ttlMs: 10_000,
        silentEvent
      },
      { tab: { id: 116 } }
    );

    vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
    mock.emitCommitted({
      tabId: 116,
      frameId: 0,
      url: "https://example.test/search?q=navsentinel",
      transitionType: "link",
      transitionQualifiers: []
    });
    await flushMicrotasks();

    expect(mock.localStore[EVENT_LOG_KEY]).toBeUndefined();
  });

  it("does not persist a same-tab silent allow when a different URL commits", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    const silentEvent: EventLogEntry = {
      id: "silent-commit-2",
      ts: Date.now(),
      kind: "nav_silent_allow",
      site: "origin.test",
      destHost: "example.test",
      score: 18,
      reasons: ["nrs_host_mismatch"]
    };

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://example.test/slow",
        ttlMs: 10_000,
        silentEvent
      },
      { tab: { id: 114 } }
    );

    vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
    mock.emitCommitted({
      tabId: 114,
      frameId: 0,
      url: "https://other.test/page",
      transitionType: "link",
      transitionQualifiers: []
    });
    await flushMicrotasks();

    expect(mock.localStore[EVENT_LOG_KEY]).toBeUndefined();
  });

  it("does not treat a newly opened child tab's first commit as same-tab rollback", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.chrome.tabs.onCreated.emit({ id: 16, openerTabId: 7 });
    mock.emitCommitted({
      tabId: 16,
      frameId: 0,
      url: "https://example.test/popup",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 16 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
    expect(mock.sentMessages).toEqual([]);
  });

  it("consumes a target allowance after a different top-frame commit", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage(
      {
        type: "ns-allow-target-nav",
        url: "https://target.test/allowed",
        ttlMs: 10_000
      },
      { tab: { id: 15 } }
    );

    vi.setSystemTime(new Date("2026-03-17T12:00:01.000Z"));
    mock.emitCommitted({
      tabId: 15,
      frameId: 0,
      url: "https://other.test/page",
      transitionType: "link",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 15,
      frameId: 0,
      url: "https://target.test/allowed",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 15 } }) as {
      shouldRollback: boolean;
      entry?: { allowedAtCommit?: boolean; url?: string };
    };

    expect(response.shouldRollback).toBe(true);
    expect(response.entry?.allowedAtCommit).toBe(false);
    expect(response.entry?.url).toBe("https://target.test/allowed");
  });

  it("retains the previous top-frame URL from a typed commit for later rollback", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 19,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 19,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 19 } }) as {
      shouldRollback: boolean;
      prevUrl?: string;
      entry?: { prevUrl?: string; allowedAtCommit?: boolean };
    };

    expect(response.shouldRollback).toBe(true);
    expect(response.prevUrl).toBe("https://example.test/origin");
    expect(response.entry?.prevUrl).toBe("https://example.test/origin");
    expect(response.entry?.allowedAtCommit).toBe(false);
  });

  it("does not roll back a cross-site browser Back or Forward traversal (#567)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 20,
      frameId: 0,
      url: "https://current.test/article",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({
      tabId: 20,
      frameId: 0,
      url: "https://previous.test/article"
    });
    mock.emitCommitted({
      tabId: 20,
      frameId: 0,
      url: "https://previous.test/article",
      transitionType: "link",
      transitionQualifiers: ["forward_back"]
    });

    const rollback = mock.dispatchRuntimeMessage(
      { type: "ns-check-rollback" },
      { tab: { id: 20 } }
    ) as { shouldRollback: boolean };
    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://previous.test/article" },
      { tab: { id: 20 } }
    ) as { status?: string; url?: string };

    expect(rollback.shouldRollback).toBe(false);
    expect(forward).toEqual({ status: "none", url: "" });
    expect(mock.sentMessages).toEqual([]);
  });

  it("keeps redirect qualifiers on the same Back/Forward commit inside the traversal boundary (#567)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 22,
      frameId: 0,
      url: "https://current.test/article",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({
      tabId: 22,
      frameId: 0,
      url: "https://previous.test/article"
    });
    mock.emitCommitted({
      tabId: 22,
      frameId: 0,
      url: "https://previous.test/article",
      transitionType: "link",
      transitionQualifiers: ["forward_back", "server_redirect"]
    });

    const rollback = mock.dispatchRuntimeMessage(
      { type: "ns-check-rollback" },
      { tab: { id: 22 } }
    ) as { shouldRollback: boolean };

    expect(rollback.shouldRollback).toBe(false);
  });

  it("still rolls back a later page-initiated redirect after a browser history traversal (#567)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 21,
      frameId: 0,
      url: "https://current.test/article",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({
      tabId: 21,
      frameId: 0,
      url: "https://previous.test/article"
    });
    mock.emitCommitted({
      tabId: 21,
      frameId: 0,
      url: "https://previous.test/article",
      transitionType: "link",
      transitionQualifiers: ["forward_back"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:22.000Z"));
    mock.emitBeforeNavigate({
      tabId: 21,
      frameId: 0,
      url: "https://evil.test/redirected"
    });
    mock.emitCommitted({
      tabId: 21,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    const response = mock.dispatchRuntimeMessage(
      { type: "ns-check-rollback" },
      { tab: { id: 21 } }
    ) as { shouldRollback: boolean; prevUrl?: string };

    expect(response.shouldRollback).toBe(true);
    expect(response.prevUrl).toBe("https://previous.test/article");
  });

  it("clears stale ready state on a new top-frame navigation and waits for the next ready signal", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 23 } });
    mock.emitCommitted({
      tabId: 23,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({
      tabId: 23,
      frameId: 0,
      url: "https://evil.test/redirected"
    });
    mock.emitCommitted({
      tabId: 23,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    expect(mock.sentMessages).toEqual([]);

    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 23 } });

    expect(mock.sentMessages).toEqual([
      {
        tabId: 23,
        message: {
          type: "ns-rollback",
          url: "https://evil.test/redirected",
          prevUrl: "https://example.test/origin",
          qualifiers: ["client_redirect"]
        }
      }
    ]);
  });

  it("retries queued rollback when tab completion wins the ready-message race", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 28 } });
    mock.emitCommitted({
      tabId: 28,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({
      tabId: 28,
      frameId: 0,
      url: "https://evil.test/redirected"
    });
    mock.emitCommitted({
      tabId: 28,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    expect(mock.sentMessages).toEqual([]);

    mock.emitTabUpdated(
      28,
      { status: "complete" },
      { url: "https://evil.test/redirected" }
    );

    expect(mock.sentMessages).toEqual([
      {
        tabId: 28,
        message: {
          type: "ns-rollback",
          url: "https://evil.test/redirected",
          prevUrl: "https://example.test/origin",
          qualifiers: ["client_redirect"]
        }
      }
    ]);
  });

  it("preserves the forward offer while rolling back to the prior top-frame URL", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 24,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 24,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 24 } }
    );

    mock.emitBeforeNavigate({
      tabId: 24,
      frameId: 0,
      url: "https://example.test/origin"
    });

    const rollback = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 24 } }) as {
      shouldRollback: boolean;
    };
    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 24 } }
    ) as { status?: string; url?: string };

    expect(rollback.shouldRollback).toBe(false);
    expect(forward.status).toBe("offer");
    expect(forward.url).toBe("https://evil.test/redirected");

    const consumedForward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 24 } }
    ) as { status?: string; url?: string };
    expect(consumedForward.status).toBe("none");
    expect(consumedForward.url).toBe("");
  });

  it("keeps the forward offer queued until the rolled-back page is ready", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 27,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 27,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 27 } }
    );

    mock.emitBeforeNavigate({
      tabId: 27,
      frameId: 0,
      url: "https://example.test/origin"
    });

    mock.emitTabUpdated(27, { status: "complete", url: "https://example.test/origin" }, {});

    const queuedForward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 27 } }
    ) as { status?: string; url?: string };

    expect(queuedForward.status).toBe("offer");
    expect(queuedForward.url).toBe("https://evil.test/redirected");
    expect(mock.sentMessages).toEqual([]);
  });

  it("sends the forward offer when the rollback return page completes after ready", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 30,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 30,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 30 } }
    );

    mock.emitBeforeNavigate({
      tabId: 30,
      frameId: 0,
      url: "https://example.test/origin"
    });
    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 30 } });
    mock.emitTabUpdated(30, { status: "complete" }, { url: "https://example.test/origin" });

    expect(mock.sentMessages).toContainEqual({
      tabId: 30,
      message: {
        type: "ns-forward-offer",
        url: "https://evil.test/redirected"
      }
    });
  });

  it("carries returnUrl on the pushed forward offer after ns-store-forward enrichment (#774)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 31,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 31,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 31 } }
    );
    // handleRollback enriches the onCommitted offer with the page it is
    // rolling back to; the push must carry it so the tab can drop offers it
    // has moved on from.
    mock.dispatchRuntimeMessage(
      { type: "ns-store-forward", url: "https://evil.test/redirected", returnUrl: "https://example.test/origin" },
      { tab: { id: 31 } }
    );

    mock.emitBeforeNavigate({
      tabId: 31,
      frameId: 0,
      url: "https://example.test/origin"
    });
    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 31 } });
    mock.emitTabUpdated(31, { status: "complete" }, { url: "https://example.test/origin" });

    expect(mock.sentMessages).toContainEqual({
      tabId: 31,
      message: {
        type: "ns-forward-offer",
        url: "https://evil.test/redirected",
        returnUrl: "https://example.test/origin"
      }
    });
  });

  it("preserves the forward offer when the blocked destination aborts during rollback", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 29,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 29,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 29 } }
    );

    mock.emitBeforeNavigate({
      tabId: 29,
      frameId: 0,
      url: "https://example.test/origin"
    });
    mock.emitErrorOccurred({
      tabId: 29,
      frameId: 0,
      url: "https://evil.test/redirected"
    });

    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 29 } }
    ) as { status?: string; url?: string };

    expect(forward.status).toBe("offer");
    expect(forward.url).toBe("https://evil.test/redirected");
  });

  it("keeps the forward offer alive across a repeated abort during rollback (#339)", async () => {
    // onErrorOccurredHandler used to delete rollbackReturnByTab UNCONDITIONALLY even when it
    // preserved the forward offer. The offer is meaningless without its rollbackReturn
    // companion: a SUBSEQUENT event re-evaluates preserveForwardOffer (= forward && rollbackReturn
    // && forward.url===url), finds rollbackReturn gone, and drops the offer. This reproduces that
    // by firing a second abort of the blocked destination.
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 31, frameId: 0, url: "https://example.test/origin",
      transitionType: "typed", transitionQualifiers: []
    });
    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 31, frameId: 0, url: "https://evil.test/redirected",
      transitionType: "link", transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 31 } }
    );
    mock.emitBeforeNavigate({ tabId: 31, frameId: 0, url: "https://example.test/origin" });

    // First abort of the blocked destination (forward.url) -> preserveForwardOffer=true.
    // (No intermediate ns-check-forward assertion here: that message is a CONSUMING one-shot read
    // — it deletes pendingForward when returnUrl matches — so reading mid-sequence would itself
    // drop the offer. The error->before-navigate variant test below covers the cross-handler path.)
    mock.emitErrorOccurred({ tabId: 31, frameId: 0, url: "https://evil.test/redirected" });
    // Second abort re-evaluates preserveForwardOffer. Pre-fix the first abort already deleted
    // rollbackReturnByTab, so this evaluates false and clearPendingTabState drops the offer.
    mock.emitErrorOccurred({ tabId: 31, frameId: 0, url: "https://evil.test/redirected" });

    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 31 } }
    ) as { status?: string; url?: string };

    expect(forward.status).toBe("offer");
    expect(forward.url).toBe("https://evil.test/redirected");
  });

  it("keeps the forward offer alive when a rollback-return before-navigate follows an abort (#339)", async () => {
    // The same pre-fix bug surfaces on the error -> before-navigate path: after onError deletes
    // rollbackReturn, a later onBeforeNavigate to the return URL evaluates preserveForwardOffer=false
    // and drops the offer. The fix guards both handlers, so the offer survives.
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 32, frameId: 0, url: "https://example.test/origin",
      transitionType: "typed", transitionQualifiers: []
    });
    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 32, frameId: 0, url: "https://evil.test/redirected",
      transitionType: "link", transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 32 } }
    );
    mock.emitErrorOccurred({ tabId: 32, frameId: 0, url: "https://evil.test/redirected" });
    // A second before-navigate to the return URL (e.g. browser back / retry) re-evaluates preserve.
    mock.emitBeforeNavigate({ tabId: 32, frameId: 0, url: "https://example.test/origin" });

    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 32 } }
    ) as { status?: string; url?: string };

    expect(forward.status).toBe("offer");
    expect(forward.url).toBe("https://evil.test/redirected");
  });

  it("clears rollback state on an abort for an unrelated URL (negative: !preserveForwardOffer) (#339)", async () => {
    // Boundary check on the !preserveForwardOffer branch: when the error is for a URL other than
    // forward.url, the offer must NOT be preserved and the state is cleaned up. Guards against a
    // future inversion of the guard condition.
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 33, frameId: 0, url: "https://example.test/origin",
      transitionType: "typed", transitionQualifiers: []
    });
    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 33, frameId: 0, url: "https://evil.test/redirected",
      transitionType: "link", transitionQualifiers: ["client_redirect"]
    });
    mock.dispatchRuntimeMessage(
      { type: "ns-begin-rollback", returnUrl: "https://example.test/origin" },
      { tab: { id: 33 } }
    );
    // Error for an UNRELATED url (not forward.url) -> preserveForwardOffer=false -> offer cleared.
    mock.emitErrorOccurred({ tabId: 33, frameId: 0, url: "https://other.test/page" });

    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 33 } }
    ) as { status?: string };
    expect(forward.status).not.toBe("offer");
  });

  it("does not surface a forward offer while already on the forward URL", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage(
      { type: "ns-store-forward", url: "https://example.test/redirected" },
      { tab: { id: 28 } }
    );

    mock.emitTabUpdated(28, { status: "complete", url: "https://example.test/redirected" }, {});

    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/redirected" },
      { tab: { id: 28 } }
    ) as { status?: string; url?: string };

    expect(forward.status).toBe("already_on_forward");
    expect(forward.url).toBe("");

    const repeatedForward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/redirected" },
      { tab: { id: 28 } }
    ) as { status?: string; url?: string };

    expect(repeatedForward.status).toBe("already_on_forward");
    expect(repeatedForward.url).toBe("");
  });

  it("clears queued rollback and forward state when an unrelated top-frame navigation starts", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 26,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 26,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    mock.emitBeforeNavigate({
      tabId: 26,
      frameId: 0,
      url: "https://example.test/fresh"
    });

    const rollback = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 26 } }) as {
      shouldRollback: boolean;
    };
    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/fresh" },
      { tab: { id: 26 } }
    ) as { status?: string; url?: string };

    expect(rollback.shouldRollback).toBe(false);
    expect(forward.status).toBe("none");
    expect(forward.url).toBe("");

    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 26 } });
    expect(mock.sentMessages).toEqual([]);
  });

  it("does not preserve a forward offer when the user later revisits the prior URL", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 30,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 30,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    mock.emitBeforeNavigate({
      tabId: 30,
      frameId: 0,
      url: "https://example.test/origin"
    });

    const rollback = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 30 } }) as {
      shouldRollback: boolean;
    };
    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 30 } }
    ) as { status?: string; url?: string };

    expect(rollback.shouldRollback).toBe(false);
    expect(forward.status).toBe("none");
    expect(forward.url).toBe("");
  });

  it("clears queued rollback and forward state after a top-frame navigation error", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 25,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 25,
      frameId: 0,
      url: "https://evil.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    mock.emitErrorOccurred({
      tabId: 25,
      frameId: 0,
      url: "https://example.test/fresh"
    });

    const rollback = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 25 } }) as {
      shouldRollback: boolean;
    };
    const forward = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://evil.test/redirected" },
      { tab: { id: 25 } }
    ) as { status?: string; url?: string };

    expect(rollback.shouldRollback).toBe(false);
    expect(forward.status).toBe("none");
    expect(forward.url).toBe("");

    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: 25 } });
    expect(mock.sentMessages).toEqual([]);
  });

  it("clears a stale allowed-start entry when a later navigation begins outside the gesture window", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.dispatchRuntimeMessage(
      { type: "ns-nav-gesture", ttlMs: 800, url: "https://example.test/origin" },
      { tab: { id: 17, url: "https://example.test/origin" } }
    );
    vi.setSystemTime(new Date("2026-03-17T12:00:00.300Z"));
    mock.emitBeforeNavigate({
      tabId: 17,
      frameId: 0,
      url: "https://example.test/allowed-start"
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:02.500Z"));
    mock.emitBeforeNavigate({
      tabId: 17,
      frameId: 0,
      url: "https://elsewhere.test/late"
    });
    mock.emitCommitted({
      tabId: 17,
      frameId: 0,
      url: "https://elsewhere.test/late",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 17 } }) as {
      shouldRollback: boolean;
      entry?: { allowedAtCommit?: boolean; url?: string };
    };

    expect(response.shouldRollback).toBe(true);
    expect(response.entry?.allowedAtCommit).toBe(false);
    expect(response.entry?.url).toBe("https://elsewhere.test/late");
  });

  it("does not roll back a server redirect that follows a typed navigation", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 40,
      frameId: 0,
      url: "https://live.com",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitCommitted({
      tabId: 40,
      frameId: 0,
      url: "https://login.live.com/",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 40 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("does not roll back a client redirect that follows a typed navigation within TTL", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 41,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitCommitted({
      tabId: 41,
      frameId: 0,
      url: "https://example.test/redirected",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 41 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("rolls back a client redirect after the typed-origin TTL expires", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 44,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 44,
      frameId: 0,
      url: "https://evil.test/delayed-client",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 44 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("rolls back a server redirect after the typed-origin TTL expires", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 42,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:06.000Z"));
    mock.emitCommitted({
      tabId: 42,
      frameId: 0,
      url: "https://evil.test/delayed",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 42 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("clears typed origin when a non-redirect link navigation commits", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 43,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:03.000Z"));
    mock.emitCommitted({
      tabId: 43,
      frameId: 0,
      url: "https://example.test/clicked-link",
      transitionType: "link",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:04.000Z"));
    mock.emitCommitted({
      tabId: 43,
      frameId: 0,
      url: "https://evil.test/redirect-after-click",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 43 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("treats auto_bookmark the same as typed for typed-origin tracking", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 50,
      frameId: 0,
      url: "https://bookmarked.test/",
      transitionType: "auto_bookmark",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.300Z"));
    mock.emitCommitted({
      tabId: 50,
      frameId: 0,
      url: "https://bookmarked.test/landing",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 50 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("clears typed-origin state when a tab is removed", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 51,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    mock.emitTabRemoved(51);

    mock.emitCommitted({
      tabId: 51,
      frameId: 0,
      url: "https://example.test/new-tab",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 51,
      frameId: 0,
      url: "https://evil.test/reuse-tab-id",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 51 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("ignores sub-frame commits for typed-origin tracking", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 52,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    mock.emitCommitted({
      tabId: 52,
      frameId: 1,
      url: "https://other.test/iframe",
      transitionType: "link",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.300Z"));
    mock.emitCommitted({
      tabId: 52,
      frameId: 0,
      url: "https://example.test/redirect-target",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 52 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("preserves typed origin across chained redirects within TTL", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 53,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.100Z"));
    mock.emitCommitted({
      tabId: 53,
      frameId: 0,
      url: "https://example.test/hop1",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitCommitted({
      tabId: 53,
      frameId: 0,
      url: "https://example.test/hop2",
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.400Z"));
    mock.emitCommitted({
      tabId: 53,
      frameId: 0,
      url: "https://example.test/final",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 53 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("clears typed origin on navigation error so subsequent redirects are checked", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 54,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitErrorOccurred({ tabId: 54, frameId: 0, url: "https://example.test/error" });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.400Z"));
    mock.emitCommitted({
      tabId: 54,
      frameId: 0,
      url: "https://evil.test/after-error",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 54 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("does not roll back same-registrable-domain navigations (e.g. amazon.com login redirect)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 60,
      frameId: 0,
      url: "https://www.amazon.com/",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 60,
      frameId: 0,
      url: "https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.amazon.com",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 60 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("allows link-classified navigations within typed-origin window (e.g. live.com SSO chain)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 61,
      frameId: 0,
      url: "https://live.com",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.200Z"));
    mock.emitCommitted({
      tabId: 61,
      frameId: 0,
      url: "https://login.live.com/",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:00.500Z"));
    mock.emitCommitted({
      tabId: 61,
      frameId: 0,
      url: "https://outlook.live.com/mail/",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:01.500Z"));
    mock.emitCommitted({
      tabId: 61,
      frameId: 0,
      url: "https://www.microsoft.com/en-gb/outlook",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 61 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("refreshes typed-origin clock on redirect chain hops", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 62,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:04.500Z"));
    mock.emitCommitted({
      tabId: 62,
      frameId: 0,
      url: "https://hop1.test/redirect",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:09.000Z"));
    mock.emitCommitted({
      tabId: 62,
      frameId: 0,
      url: "https://hop2.test/final",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 62 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("still rolls back cross-domain navigations outside typed-origin window", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 63,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 63,
      frameId: 0,
      url: "https://evil.test/phish",
      transitionType: "link",
      transitionQualifiers: []
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 63 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("enforces absolute deadline cap on long redirect chains (15s max)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 64,
      frameId: 0,
      url: "https://example.test/typed",
      transitionType: "typed",
      transitionQualifiers: []
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:04.500Z"));
    mock.emitCommitted({
      tabId: 64,
      frameId: 0,
      url: "https://hop1.test/redirect",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:09.000Z"));
    mock.emitCommitted({
      tabId: 64,
      frameId: 0,
      url: "https://hop2.test/redirect",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    vi.setSystemTime(new Date("2026-03-17T12:00:13.500Z"));
    mock.emitCommitted({
      tabId: 64,
      frameId: 0,
      url: "https://hop3.test/redirect",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    // T=18s: within 5s sliding window of hop3 (T=13.5s) but past 15s absolute deadline
    vi.setSystemTime(new Date("2026-03-17T12:00:18.000Z"));
    mock.emitCommitted({
      tabId: 64,
      frameId: 0,
      url: "https://evil.test/final",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 64 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(true);
  });

  it("keeps redirect chains across onBeforeNavigate but clears explicit user boundaries", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 67,
      frameId: 0,
      url: "https://redirector.test/first",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"],
    });
    vi.setSystemTime(new Date("2026-03-17T12:00:01.000Z"));
    mock.emitBeforeNavigate({ tabId: 67, frameId: 0, url: "https://redirector.test/second" });
    mock.emitCommitted({
      tabId: 67,
      frameId: 0,
      url: "https://landing.test/second",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"],
    });

    const beforeBoundary = mock.dispatchRuntimeMessage(
      { type: "ns-get-chain-info" },
      { tab: { id: 67 } },
    ) as { depth: number; expiresAt: number };
    expect(beforeBoundary.depth).toBe(2);
    expect(beforeBoundary.expiresAt).toBe(Date.now() + 15_000);

    vi.setSystemTime(new Date("2026-03-17T12:00:02.000Z"));
    mock.emitCommitted({
      tabId: 67,
      frameId: 0,
      url: "https://typed.test/",
      transitionType: "typed",
      transitionQualifiers: [],
    });
    const afterTyped = mock.dispatchRuntimeMessage(
      { type: "ns-get-chain-info" },
      { tab: { id: 67 } },
    ) as { depth: number };
    expect(afterTyped.depth).toBe(0);

    // A history traversal is another explicit boundary, including when the
    // entry's original transition type was link.
    mock.emitCommitted({
      tabId: 67,
      frameId: 0,
      url: "https://history.test/",
      transitionType: "link",
      transitionQualifiers: ["forward_back"],
    });
    const afterHistory = mock.dispatchRuntimeMessage(
      { type: "ns-get-chain-info" },
      { tab: { id: 67 } },
    ) as { depth: number };
    expect(afterHistory.depth).toBe(0);
  });

  it("starts a fresh chain when an address-bar or bookmark boundary redirects", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    let journeyStart = Date.parse("2026-03-17T12:00:00.000Z");
    for (const [tabId, transitionType, transitionQualifiers] of [
      [68, "auto_bookmark", ["server_redirect"]],
      [69, "link", ["from_address_bar", "client_redirect"]],
      [70, "link", ["forward_back", "server_redirect"]],
    ] as const) {
      vi.setSystemTime(new Date(journeyStart));
      mock.emitCommitted({
        tabId,
        frameId: 0,
        url: "https://old-redirect.test/first",
        transitionType: "link",
        transitionQualifiers: ["server_redirect"],
      });
      vi.setSystemTime(new Date(journeyStart + 1_000));
      mock.emitCommitted({
        tabId,
        frameId: 0,
        url: "https://old-landing.test/second",
        transitionType: "link",
        transitionQualifiers: ["server_redirect"],
      });
      expect((mock.dispatchRuntimeMessage(
        { type: "ns-get-chain-info" },
        { tab: { id: tabId } },
      ) as { depth: number }).depth).toBe(2);

      vi.setSystemTime(new Date(journeyStart + 2_000));
      mock.emitCommitted({
        tabId,
        frameId: 0,
        url: "https://explicit-navigation.test/redirected",
        transitionType,
        transitionQualifiers: [...transitionQualifiers],
      });

      // The redirect commit becomes the first hop of a new journey; it cannot
      // extend the unrelated chain that preceded the explicit user boundary.
      expect((mock.dispatchRuntimeMessage(
        { type: "ns-get-chain-info" },
        { tab: { id: tabId } },
      ) as { depth: number }).depth).toBe(0);

      vi.setSystemTime(new Date(journeyStart + 3_000));
      mock.emitCommitted({
        tabId,
        frameId: 0,
        url: "https://fresh-landing.test/final",
        transitionType: "link",
        transitionQualifiers: ["server_redirect"],
      });
      expect((mock.dispatchRuntimeMessage(
        { type: "ns-get-chain-info" },
        { tab: { id: tabId } },
      ) as { depth: number }).depth).toBe(2);
      journeyStart += 10_000;
    }
  });

  it("exempts same-domain redirect with expired gesture (registrable-domain check)", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    mock.emitCommitted({
      tabId: 65,
      frameId: 0,
      url: "https://www.example.test/home",
      transitionType: "typed",
      transitionQualifiers: []
    });

    // Well past typed-origin window (11s > 5s TTL)
    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitCommitted({
      tabId: 65,
      frameId: 0,
      url: "https://www.example.test/login",
      transitionType: "link",
      transitionQualifiers: ["server_redirect"]
    });

    const response = mock.dispatchRuntimeMessage({ type: "ns-check-rollback" }, { tab: { id: 65 } }) as {
      shouldRollback: boolean;
    };

    expect(response.shouldRollback).toBe(false);
  });

  it("does not offer a forward to an unrelated page when returnUrl is set", async () => {
    const mock = createChromeMock();
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    // Store a forward offer with a specific returnUrl
    mock.dispatchRuntimeMessage(
      { type: "ns-store-forward", url: "https://evil.test/redirected", returnUrl: "https://example.test/origin" },
      { tab: { id: 71 } }
    );

    // An unrelated page checks for forward offers — should not consume it
    const unrelated = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://other.test/unrelated" },
      { tab: { id: 71 } }
    ) as { status?: string; url?: string };

    expect(unrelated.status).toBe("none");
    expect(unrelated.url).toBe("");

    // The correct return page checks — should get the offer
    const correct = mock.dispatchRuntimeMessage(
      { type: "ns-check-forward", currentUrl: "https://example.test/origin" },
      { tab: { id: 71 } }
    ) as { status?: string; url?: string };

    expect(correct.status).toBe("offer");
    expect(correct.url).toBe("https://evil.test/redirected");
  });

  describe("TTL clamping", () => {
    it("clamps ttlMs above MAX_TTL_MS (30s) — target expired after 30s", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-nav", ttlMs: 1200 },
        { tab: { id: 80 } }
      );
      vi.setSystemTime(new Date("2026-03-17T12:00:00.100Z"));
      mock.emitCommitted({
        tabId: 80, frameId: 0,
        url: "https://origin.test/page",
        transitionType: "link", transitionQualifiers: []
      });

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "https://evil.test/slow", ttlMs: 120_000 },
        { tab: { id: 80 } }
      );

      // Intermediate: at T+15s the clamped allowance (30s) is still active
      // Use a separate tab to avoid consuming the target allowance on tab 80
      mock.dispatchRuntimeMessage(
        { type: "ns-allow-nav", ttlMs: 1200 },
        { tab: { id: 180 } }
      );
      vi.setSystemTime(new Date("2026-03-17T12:00:00.100Z"));
      mock.emitCommitted({
        tabId: 180, frameId: 0,
        url: "https://origin.test/page",
        transitionType: "link", transitionQualifiers: []
      });
      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "https://evil.test/slow", ttlMs: 120_000 },
        { tab: { id: 180 } }
      );
      vi.setSystemTime(new Date("2026-03-17T12:00:15.000Z"));
      mock.emitCommitted({
        tabId: 180, frameId: 0,
        url: "https://evil.test/slow",
        transitionType: "link", transitionQualifiers: []
      });
      const midResponse = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 180 } }
      ) as { shouldRollback: boolean };
      expect(midResponse.shouldRollback).toBe(false);

      // At T+31s the clamped TTL (30s, not 120s) has expired on tab 80
      vi.setSystemTime(new Date("2026-03-17T12:00:31.000Z"));
      mock.emitCommitted({
        tabId: 80, frameId: 0,
        url: "https://evil.test/slow",
        transitionType: "link", transitionQualifiers: []
      });

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 80 } }
      ) as { shouldRollback: boolean };

      expect(response.shouldRollback).toBe(true);
    });

    it("falls back to default TTL for NaN ttlMs", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "https://example.test/nan", ttlMs: NaN },
        { tab: { id: 81 } }
      );

      vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
      mock.emitCommitted({
        tabId: 81, frameId: 0,
        url: "https://example.test/nan",
        transitionType: "link", transitionQualifiers: []
      });

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 81 } }
      ) as { shouldRollback: boolean; entry?: { allowedAtCommit?: boolean } };

      expect(response.shouldRollback).toBe(false);
      expect(response.entry?.allowedAtCommit).toBe(true);
    });

    it("falls back to default TTL for negative ttlMs", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "https://example.test/neg", ttlMs: -1 },
        { tab: { id: 82 } }
      );

      vi.setSystemTime(new Date("2026-03-17T12:00:03.500Z"));
      mock.emitCommitted({
        tabId: 82, frameId: 0,
        url: "https://example.test/neg",
        transitionType: "link", transitionQualifiers: []
      });

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 82 } }
      ) as { shouldRollback: boolean; entry?: { allowedAtCommit?: boolean } };

      expect(response.shouldRollback).toBe(false);
      expect(response.entry?.allowedAtCommit).toBe(true);
    });
  });

  describe("URL protocol validation", () => {
    it("rejects javascript: URLs in ns-allow-target-nav", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-nav", ttlMs: 1200 },
        { tab: { id: 83 } }
      );
      vi.setSystemTime(new Date("2026-03-17T12:00:00.100Z"));
      mock.emitCommitted({
        tabId: 83, frameId: 0,
        url: "https://origin.test/page",
        transitionType: "link", transitionQualifiers: []
      });

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "javascript:alert(1)", ttlMs: 10_000 },
        { tab: { id: 83 } }
      );

      vi.setSystemTime(new Date("2026-03-17T12:00:06.000Z"));
      mock.emitCommitted({
        tabId: 83, frameId: 0,
        url: "https://evil.test/redirected",
        transitionType: "link", transitionQualifiers: []
      });

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 83 } }
      ) as { shouldRollback: boolean };

      expect(response.shouldRollback).toBe(true);
    });

    it("rejects data: URLs in ns-allow-target-nav", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-nav", ttlMs: 1200 },
        { tab: { id: 84 } }
      );
      vi.setSystemTime(new Date("2026-03-17T12:00:00.100Z"));
      mock.emitCommitted({
        tabId: 84, frameId: 0,
        url: "https://origin.test/page",
        transitionType: "link", transitionQualifiers: []
      });

      mock.dispatchRuntimeMessage(
        { type: "ns-allow-target-nav", url: "data:text/html,<h1>pwned</h1>", ttlMs: 10_000 },
        { tab: { id: 84 } }
      );

      vi.setSystemTime(new Date("2026-03-17T12:00:06.000Z"));
      mock.emitCommitted({
        tabId: 84, frameId: 0,
        url: "https://evil.test/redirected",
        transitionType: "link", transitionQualifiers: []
      });

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: { id: 84 } }
      ) as { shouldRollback: boolean };

      expect(response.shouldRollback).toBe(true);
    });
  });

  describe("defensive sendResponse for undefined tabId", () => {
    it("ns-check-rollback responds with shouldRollback:false when sender has no tab", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        {}
      ) as { shouldRollback: boolean } | undefined;

      expect(response).toBeDefined();
      expect(response!.shouldRollback).toBe(false);
    });

    it("ns-check-rollback responds with shouldRollback:false when sender.tab.id is undefined", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-rollback" },
        { tab: {} }
      ) as { shouldRollback: boolean } | undefined;

      expect(response).toBeDefined();
      expect(response!.shouldRollback).toBe(false);
    });

    it("ns-check-forward responds with status:none when sender has no tab", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-forward", currentUrl: "https://example.test/" },
        {}
      ) as { status: string; url: string } | undefined;

      expect(response).toBeDefined();
      expect(response!.status).toBe("none");
      expect(response!.url).toBe("");
    });

    it("ns-check-forward responds with status:none when sender.tab.id is undefined", async () => {
      const mock = createChromeMock();
      vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
      await import("../extension/src/sw/sw");

      const response = mock.dispatchRuntimeMessage(
        { type: "ns-check-forward", currentUrl: "https://example.test/" },
        { tab: {} }
      ) as { status: string; url: string } | undefined;

      expect(response).toBeDefined();
      expect(response!.status).toBe("none");
      expect(response!.url).toBe("");
    });
  });
});

describe("service worker rollback in-flight guard (#360)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function rollbackSendsFor(mock: ReturnType<typeof createChromeMock>, url: string): number {
    return mock.sentMessages.filter(
      (m) => (m.message as { type?: string; url?: string }).type === "ns-rollback" &&
        (m.message as { url?: string }).url === url
    ).length;
  }

  // A completed send for an OLDER rollback entry must not clear the in-flight marker of a
  // NEWER entry that replaced it in the same tab. Pre-fix the marker was keyed on tabId, so
  // the older send's callback freed the tab and a later onUpdated re-dispatched the newer
  // entry a THIRD time (duplicate modal). Tab+URL string keying scopes each marker to its
  // own destination URL, so A's callback cannot clear B's key even though they share the
  // same tab (A and B carry different URLs). (#360)
  it("does not re-dispatch a newer rollback entry after an older in-flight send for the same tab resolves", async () => {
    const mock = createChromeMock({ deferSends: true });
    vi.stubGlobal("chrome", mock.chrome as unknown as typeof globalThis.chrome);
    await import("../extension/src/sw/sw");

    const TAB = 40;
    // A and B are on DIFFERENT registrable domains from their respective predecessors
    // (origin -> A is cross-site; A -> B is cross-site) so both commits are treated as
    // suspicious cross-site redirects and each queues a rollback. (Same-registrable
    // redirects take the benign early-return at sw.ts and would not queue.)
    const URL_A = "https://evil-a.test/a";
    const URL_B = "https://evil-b.test/b";

    // Benign origin commit so later redirects carry a prevUrl.
    mock.emitCommitted({
      tabId: TAB,
      frameId: 0,
      url: "https://example.test/origin",
      transitionType: "typed",
      transitionQualifiers: []
    });

    // First suspicious redirect (entry A). beforeNavigate clears readyTabs; ns-ready then
    // re-marks the tab ready before the commit lands, so onCommitted dispatches A directly
    // and that send is left in flight (deferred).
    vi.setSystemTime(new Date("2026-03-17T12:00:11.000Z"));
    mock.emitBeforeNavigate({ tabId: TAB, frameId: 0, url: URL_A });
    mock.dispatchRuntimeMessage({ type: "ns-ready" }, { tab: { id: TAB } });
    mock.emitCommitted({
      tabId: TAB,
      frameId: 0,
      url: URL_A,
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    expect(rollbackSendsFor(mock, URL_A)).toBe(1);
    expect(mock.pendingSends.length).toBe(1); // A still in flight

    // Second suspicious redirect (entry B) after the 6s suppress window, WITHOUT an
    // intervening beforeNavigate (the rare window): it overwrites the slot with B while the
    // tab is still ready, so onCommitted dispatches B too. Now A and B are both in flight.
    vi.setSystemTime(new Date("2026-03-17T12:00:18.000Z"));
    mock.emitCommitted({
      tabId: TAB,
      frameId: 0,
      url: URL_B,
      transitionType: "link",
      transitionQualifiers: ["client_redirect"]
    });
    expect(rollbackSendsFor(mock, URL_B)).toBe(1);
    expect(mock.pendingSends.length).toBe(2); // A and B both in flight

    // The older send (A) resolves. Its callback must only clear A's marker, leaving B's.
    mock.flushSend(0);

    // A later tab-completion event must NOT re-dispatch B (it is still in flight).
    mock.emitTabUpdated(TAB, { status: "complete" }, { url: URL_B });

    // Pre-fix this produced a third send (B twice). With entry-identity guarding, B is sent
    // exactly once.
    expect(rollbackSendsFor(mock, URL_B)).toBe(1);

    // Resolving B then clears its entry; no further sends on subsequent completion events.
    mock.flushSend(1);
    mock.emitTabUpdated(TAB, { status: "complete" }, { url: URL_B });
    expect(rollbackSendsFor(mock, URL_B)).toBe(1);
  });
});
