// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installMainWorldNatives, takeGuardPort } from "./helpers/main-world-natives";

/**
 * The real guard while the isolated world is still loading, then after the mode
 * arrives. Tests always run in order: the mode is unknown until the test that sends it.
 * Dispatched click events are in popup-tricks.spec.ts: happy-dom events lack the
 * prototype getters the guard reads.
 */
const SOURCE = "__navsentinel__";
const SESSION = "before-mode";
const AD = "https://ads.test/offer";
const messages: Array<Record<string, unknown>> = [];
let port: MessagePort;
const open = vi.fn(() => null);
const click = vi.fn();
const requestSubmit = vi.fn();
/** What the guard tells the isolated loader at once, on the port the two share. */
const early = vi.fn();
/** Whether the loader takes a submit for one of the page's own frames. */
let passesOn = true;
let clock = 1_000;

const sync = async () => {
  const before = messages.filter((message) => message.type === "ns-pong").length;
  port.postMessage({ source: SOURCE, v: 1, session: SESSION, type: "ns-ping" });
  await vi.waitFor(() => expect(messages.filter((message) => message.type === "ns-pong").length).toBe(before + 1));
};
const send = async (type: string, data: Record<string, unknown> = {}) => {
  port.postMessage({ source: SOURCE, v: 1, session: SESSION, type, ...data });
  await sync();
};
/** Everything held since the last call. */
const held = async () => {
  await sync();
  const blocked = messages.filter((message) => message.type === "ns-nav-blocked");
  messages.splice(0, messages.length, ...messages.filter((message) => message.type === "ns-pong"));
  return blocked;
};
function link(target: string, attached: boolean): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = AD;
  if (target) anchor.target = target;
  if (attached) document.body.append(anchor);
  return anchor;
}

beforeAll(async () => {
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  vi.stubGlobal("__navsentinelMainDateNow", () => clock);
  await installMainWorldNatives();
  const bind = (fn: (...args: never[]) => unknown) => Function.prototype.call.bind(fn);
  vi.stubGlobal("__navsentinelMainGetAttribute", bind(Element.prototype.getAttribute));
  vi.stubGlobal("__navsentinelMainFormTarget", bind(
    Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "target")!.get!));
  Object.defineProperty(window, "open", { value: open, writable: true, configurable: true });
  HTMLElement.prototype.click = click;
  HTMLFormElement.prototype.requestSubmit = requestSubmit;
  if (typeof document.execCommand !== "function") {
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
  }
  // happy-dom events do not work on Node's ports.
  const dispatch = EventTarget.prototype.dispatchEvent;
  const portPrototype = Object.getPrototypeOf(new MessageChannel().port1) as object;
  EventTarget.prototype.dispatchEvent = function (event) {
    if (Object.getPrototypeOf(this) !== portPrototype) return dispatch.call(this, event);
    early(this, event.type);
    return !passesOn;
  };
  port = await takeGuardPort(() => import("../extension/src/content/main_guard"));
  port.onmessage = (event: MessageEvent) => messages.push(event.data as Record<string, unknown>);
  port.start();
  port.postMessage({ source: SOURCE, type: "ns-bridge-open", v: 1, session: SESSION });
  await vi.waitFor(() => expect(messages.some((message) => message.type === "ns-bridge-ready")).toBe(true));
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  port.close();
});

describe("the guard before and after the mode arrives", { shuffle: false }, () => {
  it("holds a plain new-tab link in the document, which nothing else judges yet", async () => {
    link("_blank", true).click();
    expect(click).not.toHaveBeenCalled();
    expect(await held()).toEqual([expect.objectContaining({ kind: "window_open", url: AD })]);
    link("", true).click();
    expect(click).toHaveBeenCalledTimes(1);
    expect(await held()).toEqual([]);
  });

  it("lets a new frame's guard send that frame's form, not one of the page above (#1134)", async () => {
    const above = document.implementation.createHTMLDocument("above");
    const location = {} as Location;
    Object.defineProperty(above, "location", { value: location });
    const top = vi.spyOn(window, "top", "get").mockReturnValue({ location } as Window);
    try {
      for (const owner of [document, above]) {
        const element = owner.body.appendChild(owner.createElement("form"));
        element.setAttribute("action", AD);
        element.target = "_top";
        HTMLFormElement.prototype.requestSubmit.call(element);
      }
    } finally {
      top.mockRestore();
    }
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(requestSubmit.mock.contexts[0]).toBe(document.querySelector("form"));
    expect(early.mock.calls, "one report, for the frame's own form").toEqual([[port, "submit"]]);
    requestSubmit.mockClear();
    await sync();
    expect(messages.map((message) => message.type), "a frame's own form clears nothing for the tab").not.toContain("ns-allow-target-nav");
    expect(await held()).toEqual([expect.objectContaining({ kind: "form_request_submit", url: AD })]);
  });

  it("leaves the form of another site's frame as it was, for a bank's result page (#1134)", async () => {
    const top = vi.spyOn(window, "top", "get").mockReturnValue({ location: {} } as Window);
    const element = document.body.appendChild(document.createElement("form"));
    element.setAttribute("action", AD);
    element.target = "_top";
    passesOn = false;
    try {
      element.requestSubmit();
    } finally {
      passesOn = true;
      top.mockRestore();
    }
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    await sync();
    expect(messages.map((message) => message.type)).toContain("ns-allow-target-nav");
    await held();
    requestSubmit.mockClear();
  });

  it("reports a frame's form that takes the tab before it is sent, and clears nothing for it (#1134)", async () => {
    const top = vi.spyOn(window, "top", "get").mockReturnValue({ location: {} } as Window);
    const element = document.body.appendChild(document.createElement("form"));
    element.setAttribute("action", AD);
    element.target = "_top";
    const send = () => {
      early.mockClear();
      requestSubmit.mockClear();
      element.requestSubmit();
      expect(requestSubmit).toHaveBeenCalledTimes(1);
    };
    try {
      send();
      expect(early.mock.calls).toEqual([[port, "submit"]]);
      expect(early.mock.invocationCallOrder[0]).toBeLessThan(requestSubmit.mock.invocationCallOrder[0]!);
      await sync();
      expect(messages.map((message) => message.type)).not.toContain("ns-allow-target-nav");
      expect(await held()).toEqual([]);
    } finally {
      top.mockRestore();
    }
    // The page's own form, as a sign-in page sends while it loads. The report keeps an
    // earlier frame from counting as the last to submit. The loader cancels only a frame's.
    passesOn = false;
    send();
    passesOn = true;
    expect(early.mock.calls).toEqual([[port, "submit"]]);
    await sync();
    expect(messages.map((message) => message.type)).toContain("ns-allow-target-nav");
    await held();
    requestSubmit.mockClear();
  });

  it.each(["submit()", "a scripted click"])("does not report a frame's form that stays in the frame, by %s (#1134)", async (by) => {
    const top = vi.spyOn(window, "top", "get").mockReturnValue({ location: {} } as Window);
    const element = document.body.appendChild(document.createElement("form"));
    element.setAttribute("action", AD);
    const button = element.appendChild(document.createElement("button"));
    early.mockClear();
    try {
      if (by === "submit()") element.submit();
      else button.click();
    } finally {
      top.mockRestore();
    }
    expect(early).not.toHaveBeenCalled();
    await held();
    requestSubmit.mockClear();
  });

  it("keeps a held popup until the mode arrives, then gives it five seconds", async () => {
    window.open(`${AD}?1`);
    window.open(`${AD}?2`);
    const [first, second] = await held();
    expect(open).not.toHaveBeenCalled();
    clock += 60_000;
    await send("ns-config", { mode: "smart" });
    clock += 4_000;
    await send("ns-allow-action", { id: first!.id });
    expect(open).toHaveBeenCalledTimes(1);
    clock += 2_000;
    await send("ns-allow-action", { id: second!.id });
    expect(open).toHaveBeenCalledTimes(1);
  });

  describe("scripted clicks on links, with the mode known", () => {
    it("leaves a plain new-tab link in the document to the isolated world", async () => {
      click.mockClear();
      link("_blank", true).click();
      expect(click).toHaveBeenCalledTimes(1);
      expect(await held()).toEqual([]);
    });

    it.each([
      ["named window in the document", () => link("ad1", true).click()],
      ["link outside the document", () => link("_blank", false).click()],
      ["content of a web component inside a link", () => {
        const host = document.createElement("div");
        const inner = document.createElement("span");
        host.attachShadow({ mode: "open" }).append(inner);
        const anchor = link("_blank", false);
        anchor.append(host);
        inner.click();
      }],
    ])("holds a %s", async (_name, act) => {
      click.mockClear();
      act();
      expect(click).not.toHaveBeenCalled();
      expect(await held()).toEqual([expect.objectContaining({ kind: "window_open", url: AD })]);
    });
  });

  describe("forms that open a window", () => {
    function form(target: string): HTMLFormElement {
      const element = document.createElement("form");
      element.action = AD;
      element.target = target;
      document.body.append(element);
      return element;
    }

    it("judges the submitter's target, not a frame the form itself names", async () => {
      const frame = document.createElement("iframe");
      frame.name = "player";
      document.body.append(frame);
      const element = form("player");
      const button = document.createElement("button");
      button.setAttribute("formtarget", "_blank");
      element.append(button);
      await send("ns-allow", { allowOpen: false, allowRedirect: true });
      element.requestSubmit(button);
      expect(requestSubmit).not.toHaveBeenCalled();
      expect(await held()).toEqual([expect.objectContaining({ kind: "form_request_submit" })]);
    });

    it("does not believe a window name the page defined itself", async () => {
      Object.defineProperty(window, "name", { value: "ad", configurable: true });
      const element = form("ad");
      await send("ns-allow", { allowOpen: false, allowRedirect: true });
      element.requestSubmit();
      expect(requestSubmit).not.toHaveBeenCalled();
      expect(await held()).toHaveLength(1);
    });
  });
});
