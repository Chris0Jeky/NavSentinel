// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertCredentialSubmitHold, credentialLoaderTemplate } from "../scripts/content-loader-contract.mjs";

const loader = credentialLoaderTemplate("assets/guard.js");
let settle: { load: () => void; fail: () => void };
let messages: unknown[];
let sent: [HTMLFormElement, HTMLElement | null | undefined][];

function form(html: string): HTMLFormElement {
  document.body.innerHTML = `<form>${html}<button>Go</button></form>`;
  return document.querySelector("form")!;
}

/** True when the submit went through at once. */
function submit(target: HTMLFormElement, trusted = true): boolean {
  const event = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: target.querySelector("button") });
  Object.defineProperty(event, "isTrusted", { value: trusted });
  return target.dispatchEvent(event);
}

beforeEach(() => {
  sent = [];
  // As the browser does: a button that is no longer the form's own is refused.
  HTMLFormElement.prototype.requestSubmit = function (submitter) {
    if (submitter && !this.contains(submitter)) throw new DOMException("not owned", "NotFoundError");
    sent.push([this, submitter]);
  };
  messages = [];
  Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true, writable: true });
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path, sendMessage: (message: unknown) => { messages.push(message); } } });
  vi.stubGlobal("__import", () => new Promise((resolve, reject) => {
    settle = { load: () => resolve({}), fail: () => reject(new Error("gone")) };
  }));
  new Function(loader.replace("await import(", "await __import("))();
});

describe("a password form sent before the credential guard has loaded", () => {
  it.each(["load", "fail"] as const)("is held, then sent once with its button when the module is done (%s)", async (end) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const target = form('<input type="password">');
    const page = vi.fn();
    target.addEventListener("submit", page);
    expect(submit(target)).toBe(false);
    expect(submit(target)).toBe(false);
    expect(page).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    settle[end]();
    await vi.waitFor(() => expect(sent).toEqual([[target, target.querySelector("button")]]));
    expect(submit(target), "nothing is held afterwards").toBe(true);
    vi.restoreAllMocks();
  });

  it("goes without a button the page removed, unless that button named the destination", async () => {
    const target = form('<input type="password">');
    submit(target);
    target.querySelector("button")!.remove();
    settle.load();
    await vi.waitFor(() => expect(sent).toEqual([[target, undefined]]));
  });

  it.each([["formaction", "/login"], ["formmethod", "post"]])("stays when the removed button named its own %s", async (name, value) => {
    const target = form('<input type="password">');
    target.querySelector("button")!.setAttribute(name, value);
    submit(target);
    target.querySelector("button")!.remove();
    settle.load();
    await new Promise((done) => setTimeout(done, 0));
    expect(submit(target), "the hold has ended").toBe(true);
    expect(sent).toEqual([]);
  });

  it.each([true, false])("tells the worker whether a person sent it (%s)", async (person) => {
    Object.assign(navigator, { userActivation: { isActive: person } });
    const target = form('<input type="password">');
    submit(target);
    Object.assign(navigator, { userActivation: { isActive: false } });
    expect(messages).toEqual([]);
    settle.load();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(messages).toEqual(person ? [{ type: "ns-submit", own: true }] : []);
  });

  it("holds neither a form without a password nor a submit the page made up", () => {
    expect(submit(form('<input type="text">'))).toBe(true);
    expect(submit(form('<input type="password">'), false)).toBe(true);
  });

  it("is asserted at build time", () => {
    expect(() => assertCredentialSubmitHold(loader)).not.toThrow();
    expect(() => assertCredentialSubmitHold(loader.replace("addEventListener('submit',hold,true);", ""))).toThrow();
    expect(() => assertCredentialSubmitHold(loader.replace(".finally(release)", ""))).toThrow();
  });
});
