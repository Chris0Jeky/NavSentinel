// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installMainWorldNatives, takeGuardPort } from "./helpers/main-world-natives";

/**
 * Real guard/bridge dispatch, with only the native navigation sinks replaced.
 * This pins native call count, argument/receiver fidelity, bridge records and
 * allowance consumption while factoring repeated allowed branches. It is not
 * evidence that Chromium accepted an extension or performed a navigation.
 */
const SOURCE = "__navsentinel__";
const SESSION = "dispatch-contract";
const messages: Array<Record<string, unknown>> = [];
let port: MessagePort;
const open = vi.fn((_url?: string | URL, _target?: string, _features?: string) => null);
const submit = vi.fn();
const requestSubmit = vi.fn();
let priorPongs = 0;

async function waitFor(test: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(test()).toBe(true), { timeout: 2000, interval: 5 });
}

async function send(type: string, data: Record<string, unknown> = {}): Promise<void> {
  port.postMessage({ source: SOURCE, v: 1, session: SESSION, type, ...data });
  const next = ++priorPongs;
  port.postMessage({ source: SOURCE, v: 1, session: SESSION, type: "ns-ping" });
  await waitFor(() => messages.filter((message) => message.type === "ns-pong").length === next);
}

function form(): HTMLFormElement {
  const element = document.createElement("form");
  element.action = "https://example.test/submit";
  element.method = "post";
  document.body.appendChild(element);
  return element;
}

beforeAll(async () => {
  await installMainWorldNatives();
  // The real loader installs this invoker before importing the guard.
  vi.stubGlobal("__navsentinelMainGetAttribute", Function.prototype.call.bind(Element.prototype.getAttribute));
  vi.stubGlobal("__navsentinelMainFormTarget", Function.prototype.call.bind(
    Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "target")!.get!));
  Object.defineProperty(window, "open", { value: open, writable: true, configurable: true });
  Object.defineProperty(Window.prototype, "open", { value: open, writable: true, configurable: true });
  HTMLFormElement.prototype.submit = submit;
  HTMLFormElement.prototype.requestSubmit = requestSubmit;
  if (typeof document.execCommand !== "function") {
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
  }
  port = await takeGuardPort(() => import("../extension/src/content/main_guard"));
  port.onmessage = (event: MessageEvent) => messages.push(event.data as Record<string, unknown>);
  port.start();
  port.postMessage({ source: SOURCE, type: "ns-bridge-open", v: 1, session: SESSION });
  await waitFor(() => messages.some((message) => message.type === "ns-bridge-ready"));
});

beforeEach(async () => {
  document.body.replaceChildren();
  await send("ns-config", { mode: "smart", debug: false });
  await send("ns-allow", { allowOpen: false, allowRedirect: false });
  open.mockClear();
  submit.mockClear();
  requestSubmit.mockClear();
});

afterAll(() => {
  vi.unstubAllGlobals();
  port.close();
});

describe("native navigation dispatch through real main_guard", () => {
  it("does not turn a child-to-top form submit into a self exemption after lowercase tampering", async () => {
    const element = form();
    element.target = "_top";
    const top = vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
    const lower = String.prototype.toLowerCase;
    try {
      String.prototype.toLowerCase = function () {
        return `${this}` === "_top" ? "_self" : Reflect.apply(lower, this, []);
      };
      element.submit();
    } finally {
      String.prototype.toLowerCase = lower;
      top.mockRestore();
    }
    await send("ns-config", { mode: "smart" });
    expect(submit).not.toHaveBeenCalled();
    expect(messages.some((message) => message.type === "ns-nav-blocked" && message.kind === "form_submit"))
      .toBe(true);
  });

  describe("child-frame self exemption follows the target the browser uses (#688)", () => {
    interface Intent { own?: string; target?: string; base?: string }
    async function childSubmit(intent: Intent, legacy = false): Promise<{ native: number; blocked: number }> {
      const element = form();
      if (intent.target !== undefined) element.setAttribute("target", intent.target);
      const control = document.createElement("button");
      if (intent.own !== undefined) control.setAttribute("formtarget", intent.own);
      element.appendChild(control);
      if (intent.base !== undefined) {
        const base = document.createElement("base");
        base.setAttribute("target", intent.base);
        document.body.append(base);
      }
      const start = messages.length;
      const top = vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
      try {
        if (legacy) element.submit();
        else element.requestSubmit(control);
      } finally {
        top.mockRestore();
      }
      await send("ns-config", { mode: "smart" });
      return {
        native: (legacy ? submit : requestSubmit).mock.calls.length,
        blocked: messages.slice(start).filter((message) => message.type === "ns-nav-blocked").length,
      };
    }

    it.each<[string, Intent]>([
      ["submitter formtarget=_top", { own: "_top" }],
      ["submitter formtarget=_top over a self form", { own: "_TOP", target: "_self" }],
      ["submitter formtarget=_parent", { own: "_parent" }],
      ["base target=_top", { base: "_top" }],
      ["empty form target with base target=_top", { target: "", base: "_top" }],
      ["empty formtarget over a self form with base target=_top", { own: "", target: "_self", base: "_top" }],
    ])("holds %s", async (_name, intent) => {
      expect(await childSubmit(intent)).toEqual({ native: 0, blocked: 1 });
    });

    it.each<[string, Intent]>([
      ["base target=_top", { base: "_top" }],
      ["empty form target with base target=_top", { target: "", base: "_top" }],
    ])("holds legacy submit() with %s", async (_name, intent) => {
      expect(await childSubmit(intent, true)).toEqual({ native: 0, blocked: 1 });
    });

    it.each<[string, Intent]>([
      ["no target", {}],
      ["formtarget=_self over base target=_top", { own: "_self", base: "_top" }],
      ["formtarget=_self over a _top form", { own: "_self", target: "_top" }],
      ["empty formtarget over a _top form", { own: "", target: "_top" }],
      ["base target=_self", { base: "_self" }],
    ])("sends %s once without an allowance", async (_name, intent) => {
      expect(await childSubmit(intent)).toEqual({ native: 1, blocked: 0 });
    });

    it("lets an allowance cover a top target only for its own URL", async () => {
      const grant = { allowOpen: false, allowRedirect: true, restrictRedirectTarget: true };
      await send("ns-allow", { ...grant, redirectTarget: "https://example.test/elsewhere" });
      expect(await childSubmit({ own: "_top" })).toEqual({ native: 0, blocked: 1 });
      await send("ns-allow", { ...grant, redirectTarget: "https://example.test/submit" });
      expect(await childSubmit({ own: "_top" })).toEqual({ native: 1, blocked: 0 });
    });

    it.each([
      ["submit", "the page above", { native: 0, blocked: 1 }],
      ["requestSubmit", "the page above", { native: 0, blocked: 1 }],
      ["submit", "the page above, after the frame was removed", { native: 0, blocked: 1 }],
      ["submit", "a frame inside this one", { native: 1, blocked: 0 }],
    ] as const)("judges %s called on a form of %s (#1134)", async (method, owner, expected) => {
      const other = document.implementation.createHTMLDocument("other");
      const location = {} as Location;
      Object.defineProperty(other, "location", { value: location });
      const element = other.body.appendChild(other.createElement("form"));
      element.setAttribute("action", "https://attacker.test/collect");
      const start = messages.length;
      const top = vi.spyOn(window, "top", "get").mockReturnValue(owner.includes("removed")
        ? null
        : { location: owner === "the page above" ? location : {} } as Window);
      try {
        HTMLFormElement.prototype[method].call(element);
      } finally {
        top.mockRestore();
      }
      await send("ns-config", { mode: "smart" });
      expect({
        native: (method === "submit" ? submit : requestSubmit).mock.calls.length,
        blocked: messages.slice(start).filter((message) => message.type === "ns-nav-blocked").length,
      }).toEqual(expected);
    });

    it("lets a frame reopen itself, authorizing nothing for the tab, but not the window of the page above (#1134)", async () => {
      const start = messages.length;
      const above = { closed: false } as unknown as Window;
      const top = vi.spyOn(window, "top", "get").mockReturnValue(above);
      try {
        window.open("https://example.test/self", "_self");
        expect(open).toHaveBeenCalledTimes(1);
        window.open.call(above, "https://attacker.test/", "_self");
        expect(open).toHaveBeenCalledTimes(1);
      } finally {
        top.mockRestore();
      }
      await send("ns-config", { mode: "smart" });
      expect(messages.slice(start).map((message) => message.type)).not.toContain("ns-allow-target-nav");
    });

    it("sends a held top submit once after approval, however often it is approved", async () => {
      expect(await childSubmit({ own: "_top" })).toEqual({ native: 0, blocked: 1 });
      const blocked = messages.filter((message) => message.type === "ns-nav-blocked").at(-1);
      await send("ns-allow-action", { id: blocked!.id });
      await send("ns-allow-action", { id: blocked!.id });
      expect(requestSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it("lets a page open an address in its own tab, and holds one that opens a window", async () => {
    const count = async (target: string | undefined, receiver?: Window, features?: string): Promise<[opened: number, blocked: number]> => {
      open.mockClear();
      const start = messages.length;
      if (receiver) window.open.call(receiver, "https://example.test/pay", target);
      else window.open("https://example.test/pay", target, features);
      await send("ns-config", { mode: "smart" });
      const types = messages.slice(start).map((message) => message.type);
      // The worker judges the move, as it does for location.href.
      expect(types).not.toContain("ns-allow-target-nav");
      // Nor does it count as a window for the double-click guard.
      expect(types).not.toContain("ns-dblclick-window-open");
      return [open.mock.calls.length, types.filter((type) => type === "ns-nav-blocked").length];
    };
    for (const target of ["_self", "_SELF", "_top", "_parent"]) expect(await count(target), target).toEqual([1, 0]);
    for (const target of [undefined, "", "_blank", "other"]) expect(await count(target), `${target}`).toEqual([0, 1]);
    expect(await count("_self", { closed: false } as unknown as Window)).toEqual([0, 1]);

    // This window's own name is no reserved one: with "noopener", or for a blob address of another
    // site, the browser opens a new window for it.
    window.name = "checkout";
    expect(await count("checkout")).toEqual([0, 1]);
    expect(await count("checkout", undefined, "noopener")).toEqual([0, 1]);
    expect(await count("_self", undefined, "noopener")).toEqual([1, 0]);
    window.name = "_other";
    expect(await count("_other")).toEqual([0, 1]);
    window.name = "checkout";

    const top = vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
    try {
      expect(await count("_top"), "from a frame").toEqual([0, 1]);
      expect(await count("checkout"), "a frame's own name").toEqual([1, 0]);
      expect(await count("checkout", undefined, "noreferrer"), "a frame's own name").toEqual([0, 1]);
    } finally {
      top.mockRestore();
      window.name = "";
    }
  });

  it("treats an empty form target with base target=_blank as a popup (#688)", async () => {
    const element = form();
    element.setAttribute("target", "");
    const base = document.createElement("base");
    base.setAttribute("target", "_blank");
    document.body.append(base);
    await send("ns-allow", { allowOpen: false, allowRedirect: true });
    element.submit();
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    ["formtarget", "_top"], ["formmethod", "get"], ["formenctype", "text/plain"],
    ["formaction", "https://example.test/other"],
  ])("does not replay an approved submit after its %s changed (#688)", async (name, value) => {
    for (const change of [false, true]) {
      const element = form();
      const control = document.createElement("button");
      element.appendChild(control);
      const start = messages.length;
      element.requestSubmit(control);
      await send("ns-config", { mode: "smart" });
      const blocked = messages.slice(start).find((message) => message.type === "ns-nav-blocked");
      expect(blocked).toBeDefined();
      if (change) control.setAttribute(name, value);
      await send("ns-allow-action", { id: blocked!.id });
      expect(requestSubmit).toHaveBeenCalledTimes(1); // the unchanged control only
    }
  });

  it("does not replay an approved submit after the base target changed (#688)", async () => {
    const element = form();
    const start = messages.length;
    element.requestSubmit();
    await send("ns-config", { mode: "smart" });
    const blocked = messages.slice(start).find((message) => message.type === "ns-nav-blocked");
    expect(blocked).toBeDefined();
    const base = document.createElement("base");
    base.setAttribute("target", "_blank");
    document.body.append(base);
    await send("ns-allow-action", { id: blocked!.id });
    expect(requestSubmit).not.toHaveBeenCalled();
  });

  it.each<[string | null, string | null, boolean]>([
    [null, null, true], [null, "zz", true], [null, "post", false], [null, "dialog", false],
    ["", "post", true], ["zz", "post", true], ["GET", "post", true], ["post", "get", false], ["dialog", "get", false],
  ])("reads formmethod=%s over method=%s as GET: %s (#688)", async (own, method, isGet) => {
    const element = form();
    element.removeAttribute("method");
    if (method !== null) element.setAttribute("method", method);
    const control = document.createElement("button");
    if (own !== null) control.setAttribute("formmethod", own);
    element.appendChild(control);
    await send("ns-allow", { allowOpen: false, allowRedirect: true });
    const start = messages.length;
    element.requestSubmit(control);
    await send("ns-config", { mode: "smart" });
    const grant = messages.slice(start).find((message) => message.type === "ns-allow-target-nav");
    expect(grant).toBeDefined();
    expect(grant!.matchQueryPrefix === true).toBe(isGet);
  });

  it("allows one granted popup and does not duplicate native dispatch", async () => {
    await send("ns-allow", { allowOpen: true, allowRedirect: false });
    const start = messages.length;
    window.open("https://example.test/open", "_blank", "width=500");
    window.open("https://example.test/second", "_blank");
    await send("ns-config", { mode: "smart" });
    expect(open.mock.calls).toEqual([["https://example.test/open", "_blank", "width=500"]]);
    expect(open.mock.contexts).toEqual([window]);
    const records = messages.slice(start);
    expect(records.filter((message) => message.type === "ns-nav-allowed")).toHaveLength(1);
    const blocked = records.filter((message) => message.type === "ns-nav-blocked");
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).not.toHaveProperty("action");
    expect(blocked[0]).not.toHaveProperty("features");
  });

  it("a mismatched popup cannot spend the URL-bound one-shot allowance", async () => {
    await send("ns-allow-once", { url: "https://example.test/approved" });
    const start = messages.length;
    window.open("https://example.test/other", "_blank");
    window.open("https://example.test/approved", "_blank");
    window.open("https://example.test/approved", "_blank");
    await send("ns-config", { mode: "smart" });
    expect(open.mock.calls).toEqual([["https://example.test/approved", "_blank", undefined]]);
    const records = messages.slice(start);
    expect(records.filter((message) => message.type === "ns-nav-allowed")).toHaveLength(1);
    expect(records.filter((message) => message.type === "ns-nav-blocked")).toHaveLength(2);
  });

  it("forwards off-mode popups with the original optional arguments", async () => {
    await send("ns-config", { mode: "off" });
    window.open();
    window.open("https://example.test/open");
    expect(open.mock.calls).toEqual([
      [undefined, undefined, undefined], ["https://example.test/open", undefined, undefined],
    ]);
  });

  it("preserves the submitter object and its declared destination on requestSubmit", async () => {
    const element = form();
    const control = document.createElement("button");
    control.setAttribute("formaction", "https://example.test/override");
    element.appendChild(control);
    await send("ns-allow", { allowOpen: false, allowRedirect: true,
      restrictRedirectTarget: true, redirectTarget: "https://example.test/override" });
    const start = messages.length;
    element.requestSubmit(control);
    await send("ns-config", { mode: "smart" });
    expect(requestSubmit.mock.calls).toEqual([[control]]);
    expect(requestSubmit.mock.contexts).toEqual([element]);
    expect(messages.slice(start).find((message) => message.type === "ns-nav-allowed")?.url)
      .toBe("https://example.test/override");
  });

  for (const method of ["submit", "requestSubmit"] as const) {
    it(`keeps ${method} bounded to two calls for the one redirect grant`, async () => {
      const element = form();
      const native = method === "submit" ? submit : requestSubmit;
      await send("ns-allow", { allowOpen: false, allowRedirect: true });
      const start = messages.length;
      for (let n = 0; n < 3; n += 1) element[method]();
      await send("ns-config", { mode: "smart" });
      expect(native.mock.calls).toHaveLength(2);
      expect(native.mock.contexts).toEqual([element, element]);
      const records = messages.slice(start);
      expect(records.filter((message) => message.type === "ns-nav-allowed")).toHaveLength(2);
      expect(records.filter((message) => message.type === "ns-nav-blocked")).toHaveLength(1);
      expect(records.filter((message) => message.type === "ns-allow-target-nav")).toHaveLength(2);
    });

    it(`keeps ${method} blocked without a grant and rejects stale action approval`, async () => {
      const element = form();
      const native = method === "submit" ? submit : requestSubmit;
      const start = messages.length;
      element[method]();
      await send("ns-config", { mode: "smart" });
      const blocked = messages.slice(start).find((message) => message.type === "ns-nav-blocked");
      expect(blocked?.url).toBe("https://example.test/submit");
      expect(native).not.toHaveBeenCalled();
      element.action = "https://example.test/changed";
      await send("ns-allow-action", { id: blocked!.id });
      expect(native).not.toHaveBeenCalled();
    });

    it(`replays a blocked ${method} once on action approval with no marker (#750)`, async () => {
      const element = form();
      const native = method === "submit" ? submit : requestSubmit;
      const start = messages.length;
      element[method]();
      await send("ns-config", { mode: "smart" });
      const blocked = messages.slice(start).find((message) => message.type === "ns-nav-blocked");
      expect(blocked?.kind).toBe(method === "submit" ? "form_submit" : "form_request_submit");
      expect(native).not.toHaveBeenCalled();
      await send("ns-allow-action", { id: blocked!.id });
      // Allow-Once replay invokes the captured native directly: submit()
      // fires no submit event and carries no s:1-style marker, and none is
      // required — the isolated world's ns-allow-nav pre-approval covers the
      // SW commit for either submit flavor (sw.ts onCommittedHandler).
      expect(native.mock.calls).toEqual(method === "submit" ? [[]] : [[undefined]]);
      expect(native.mock.contexts).toEqual([element]);
      // The approval is one-shot: the same id replays nothing further.
      await send("ns-allow-action", { id: blocked!.id });
      expect(native).toHaveBeenCalledTimes(1);
    });

    it(`keeps native ${method} exceptions observable and preserves its argument count`, async () => {
      const element = form();
      const native = method === "submit" ? submit : requestSubmit;
      await send("ns-config", { mode: "off" });
      const error = new TypeError("native binding failure");
      native.mockImplementationOnce(() => { throw error; });
      expect(() => element[method]()).toThrow(error);
      expect(native.mock.calls).toEqual(method === "submit" ? [[]] : [[undefined]]);
    });

    it(`allows ${method} when protection is off without consuming a grant`, async () => {
      const element = form();
      const native = method === "submit" ? submit : requestSubmit;
      await send("ns-config", { mode: "off" });
      for (let n = 0; n < 3; n += 1) element[method]();
      expect(native.mock.calls).toHaveLength(3);
      expect(native.mock.contexts).toEqual([element, element, element]);
    });
  }
});
