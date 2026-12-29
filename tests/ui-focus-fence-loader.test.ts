// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertUiFocusFence,
  EARLY_FRAME_SUBMIT,
  finalizeUiGuardLoader,
  UI_FENCE_STATE,
  UI_FOCUS_FENCE,
  uiGuardLoaderTemplate,
} from "../scripts/content-loader-contract.mjs";

type FenceRecord = { h: boolean; u: number; a: boolean };

// #1242: the document_start loader records focus before page script runs, and
// (#1244) answers the service worker's PiP query.
describe("document_start focus/PiP fence", () => {
  let deliver: (message: unknown, sender: unknown, respond: (open: unknown) => void) => void = () => {};
  let record: FenceRecord;
  let published: FenceRecord;
  const imports: string[] = [];
  const reports: unknown[] = [];
  const documentPip: { window: object | null } = { window: null };
  const ask = (message: unknown = { type: "ns-pip" }) => {
    const answers: unknown[] = [];
    deliver(message, {}, (open) => answers.push(open));
    return answers;
  };

  beforeAll(() => {
    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (path: string) => path,
        sendMessage: (message: unknown) => { reports.push(message); },
        onMessage: { addListener: (listener: typeof deliver) => { deliver = listener; } },
      },
    });
    vi.stubGlobal("documentPictureInPicture", documentPip);
    // As in the page itself.
    vi.stubGlobal("frameElement", null);
    const { content } = finalizeUiGuardLoader(uiGuardLoaderTemplate("assets/capture.js"));
    // Stand in for the module import; the fence itself runs unmodified.
    const loader = content.replace("await import(", "await __import(");
    vi.stubGlobal("__import", async (url: string) => { imports.push(url); return {}; });
    new Function(loader)();
    record = (globalThis as unknown as { [key: string]: FenceRecord })[UI_FENCE_STATE]!;
    published = { ...record };
  });

  it("publishes a record and still imports the module", () => {
    expect(published).toMatchObject({ u: -Infinity, a: false });
    expect(imports).toEqual(["assets/capture.js"]);
  });

  it("tells the worker at once that a frame of the page's own submits, over the first port only (#1134)", () => {
    const [guard, forged] = [new EventTarget(), new EventTarget()];
    const hand = (port: EventTarget) => {
      const event = new Event("ns-main-port");
      Object.defineProperty(event, "ports", { value: [port] });
      dispatchEvent(event);
    };
    const reported = () => {
      reports.length = 0;
      const cancelled = !guard.dispatchEvent(new Event("submit", { cancelable: true }));
      return [reports.length, cancelled];
    };
    type FrameElement = { src: string; nsSeen?: number };
    interface Win {
      top: Win; parent: Win; document: object; location: { protocol: string; href: string }; frameElement: FrameElement | null;
    }
    const page = { location: { protocol: "https:", href: "https://shop.example/pay" }, frameElement: null } as unknown as Win;
    page.top = page.parent = page;
    // What a frame of another site sees of the windows above it.
    const closed = new Proxy({}, { get() { throw new DOMException("cross-origin", "SecurityError"); } }) as Win;
    const frame = (href: string, src: string | FrameElement | null, parent = page): Win => ({
      top: page, parent, document: {}, location: { protocol: href.slice(0, href.indexOf(":") + 1), href },
      frameElement: typeof src === "string" ? { src } : src,
    });
    try {
      hand(guard);
      hand(forged);
      expect(globalThis.nsMainPort).toBe(guard);
      reports.length = 0;
      forged.dispatchEvent(new Event("submit"));
      expect(reports).toEqual([]);
      expect(reported(), "the page itself").toEqual([1, false]);
    } finally {
      globalThis.nsMainPort = undefined;
    }

    /** Whether the loader, run in that window, passes a submit on. */
    const inWindow = (w: Win, meanwhile?: () => void) => {
      const port = new EventTarget();
      const own = new EventTarget();
      const at = { self: w, ...w, globalThis: {}, addEventListener: own.addEventListener.bind(own), chrome };
      new Function(...Object.keys(at), EARLY_FRAME_SUBMIT)(...Object.values(at));
      const event = new Event("ns-main-port");
      Object.defineProperty(event, "ports", { value: [port] });
      own.dispatchEvent(event);
      meanwhile?.();
      reports.length = 0;
      const cancelled = !port.dispatchEvent(new Event("submit", { cancelable: true }));
      expect(reports).toEqual(cancelled ? [{ type: "ns-submit" }] : []);
      return cancelled;
    };
    const ad = frame("https://shop.example/ad", "https://shop.example/ad");
    expect(inWindow(ad), "the page put it there").toBe(true);
    expect(inWindow(frame("about:blank", "")), "made by the page").toBe(true);
    expect(inWindow(frame("about:blank", "", ad)), "made by such a frame").toBe(true);

    const written = frame("about:blank", "");
    expect(inWindow(written, () => { written.location = page.location; }), "written by the page").toBe(true);

    const bank = { ...frame("https://bank.example/3ds", null), top: closed, parent: closed };
    expect(inWindow(bank), "a bank's page").toBe(false);
    expect(inWindow({ ...frame("about:blank", "", bank), top: closed }), "a frame that the bank made").toBe(false);
    expect(inWindow(frame("https://shop.example/thanks", "https://bank.example/3ds")), "the shop's page after the bank").toBe(false);
    // The answer to a form in the frame may have the address the page put there.
    const element = { src: "https://shop.example/card" };
    expect(inWindow(frame(element.src, element))).toBe(true);
    const answer = frame(element.src, element);
    expect(inWindow(answer), "the frame's second page").toBe(false);
    expect(inWindow(frame("about:blank", "", answer)), "a frame that the second page made").toBe(false);
  });

  it("records a short blur that a later page capture listener stops", () => {
    // Registered after the loader, as any page script is.
    for (const type of ["blur", "focus"]) addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const before = performance.now();
    window.dispatchEvent(new FocusEvent("blur"));
    focus.mockReturnValue(true);
    window.dispatchEvent(new FocusEvent("focus"));
    expect(record.u).toBeGreaterThanOrEqual(before);
    expect(record.h).toBe(true);
    focus.mockRestore();
  });

  it("does not count a blur into a child frame or an element's blur", () => {
    record.u = -Infinity;
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    window.dispatchEvent(new FocusEvent("blur"));
    document.body.dispatchEvent(new FocusEvent("blur"));
    expect(record.u).toBe(-Infinity);
    focus.mockRestore();
  });

  it("records the document going hidden", () => {
    record.u = -Infinity;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    expect(record.u).toBeGreaterThan(-Infinity);
    hidden.mockRestore();
  });

  it("answers a PiP query from this frame's ground truth at query time (#1244)", () => {
    expect(ask()).toEqual([false]);
    // No DOM event is involved: a video whose events never reached a listener still counts.
    Object.defineProperty(document, "pictureInPictureElement", { configurable: true, value: document.createElement("video") });
    expect(ask()).toEqual([true]);
    Reflect.deleteProperty(document, "pictureInPictureElement");
    expect(ask()).toEqual([false]);
    documentPip.window = {};
    expect(ask()).toEqual([true]);
    documentPip.window = null;
    expect(ask()).toEqual([false]);
  });

  it("also answers for a readable descendant frame, and skips one that throws (#1249 review)", () => {
    // happy-dom has no indexed frames: model window.length / window[i] for a two-level tree.
    const grandchild = { length: 0, document: { pictureInPictureElement: null as object | null } };
    const blocked = { length: 0, get document(): never { throw new DOMException("Blocked", "SecurityError"); } };
    const child = { length: 2, 0: blocked, 1: grandchild, document: { pictureInPictureElement: null } };
    Object.defineProperty(window, "length", { configurable: true, value: 1 });
    Object.defineProperty(window, 0, { configurable: true, value: child });
    try {
      expect(ask()).toEqual([false]);
      grandchild.document.pictureInPictureElement = {};
      expect(ask()).toEqual([true]);
    } finally {
      Reflect.deleteProperty(window, 0);
      Reflect.deleteProperty(window, "length");
    }
  });

  it("replies to the tab-wide broadcast only while it sees PiP (#1249)", () => {
    expect(ask({ type: "ns-pip", any: true })).toEqual([]);
    documentPip.window = {};
    expect(ask({ type: "ns-pip", any: true })).toEqual([true]);
    documentPip.window = null;
  });

  it("answers no other message", () => {
    expect(ask({ type: "ns-rollback" })).toEqual([]);
    expect(ask(null)).toEqual([]);
  });

  it("is asserted present, once, before the module import", () => {
    const { content } = finalizeUiGuardLoader(uiGuardLoaderTemplate("assets/capture.js"));
    expect(() => assertUiFocusFence(content)).not.toThrow();
    const moved = content.replace(UI_FOCUS_FENCE, "") + UI_FOCUS_FENCE;
    expect(() => assertUiFocusFence(moved)).toThrow("before the async module import");
    expect(() => assertUiFocusFence(content.replace("const S=", "const T="))).toThrow("missing");
  });
});
