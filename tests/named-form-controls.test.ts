// @vitest-environment happy-dom
/**
 * A form's controls hide the form's own members by name, in the extension's world too:
 * with <input name="getAttribute"> in it, form.getAttribute is that input. Calling it throws,
 * and a click listener that throws judges nothing. So whatever a page names its fields, every
 * check must answer as it does for a field with a plain name.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findClickFixOverlay } from "../extension/src/content/clickfix_detector";
import { buildClickContextFromEvents, buildKeyboardClickContext } from "../extension/src/content/dom_builder";
import { isScarewareFullscreen } from "../extension/src/content/fullscreen_guard";
import { isHonestLinkClick } from "../extension/src/content/honest_link";
import * as mutationMonitor from "../extension/src/content/mutation_monitor";
import { formSubmitIntentUrl } from "../extension/src/content/nav_authority";
import { _resetOverlaySuppressionGroupForTest, bindOverlayCleanupMonitor, suppressOverlayElement } from "../extension/src/content/overlay_cleanup";

vi.mock("../extension/src/shared/storage", () => ({ appendEvent: vi.fn(() => Promise.resolve()) }));
bindOverlayCleanupMonitor(mutationMonitor);

/** Every member that Heedline's page checks read from an element. */
const MEMBERS = [
  "assignedSlot", "childNodes", "children", "className", "closest", "contains", "getAttribute", "getBoundingClientRect",
  "getRootNode", "hasAttribute", "id", "isConnected", "lastChild", "matches", "nodeType", "ownerDocument", "parentElement",
  "previousSibling", "querySelector", "querySelectorAll", "shadowRoot", "style", "tagName", "textContent",
];

const COVER = "position:fixed;z-index:99999;display:block;opacity:1";

/**
 * Hide `name` behind a control, as Chrome does. happy-dom does not hide members a form already
 * has, and reads them itself, so its own code still gets the real ones.
 */
function nameControl(form: HTMLFormElement, name: string): HTMLFormElement {
  const control = document.createElement("input");
  control.type = "hidden";
  form.append(control);
  control.setAttribute("name", name);
  Object.defineProperty(form, name, {
    configurable: true,
    // Line 1 of the stack is this getter, line 2 is happy-dom's proxy around the form, line 3 is the reader.
    get: () => new Error().stack!.split("\n")[3]!.includes("happy-dom") ? Reflect.get(HTMLFormElement.prototype, name, form) : control,
  });
  return form;
}

const at = (stack: Element[]) => ({ ts: 0, x: 50, y: 50, stack, top: stack[0]! });

/** An ordinary link is a small part of the window; everything else here covers it. */
function ask(label: string, name: string): unknown {
  const side = label.startsWith("an ordinary link") ? 10_000 : 1000;
  Object.assign(window, { innerWidth: side, innerHeight: side });
  const answer = CHECKS[label]!(name);
  mutationMonitor._resetMutationState();
  _resetOverlaySuppressionGroupForTest();
  return answer;
}

/** What each check says about a page whose forms hold a control called `name`. */
const CHECKS: Record<string, (name: string) => unknown> = {
  "an invisible link inside the form, over a button": (name) => {
    document.body.innerHTML = `<button>Play</button><form><a target="_blank" href="/x" style="opacity:0.01"></a></form>`;
    const [button, form, trap] = ["button", "form", "a"].map((tag) => document.querySelector(tag)!);
    nameControl(form as HTMLFormElement, name);
    return buildClickContextFromEvents({ down: null, click: at([trap!, button!, form!, document.body]) });
  },
  "a click on a cover, with the form below it": (name) => {
    document.body.innerHTML = "<div></div><form></form>";
    const form = nameControl(document.querySelector("form")!, name);
    return buildClickContextFromEvents({ down: null, click: at([document.querySelector("div")!, form, document.body]) });
  },
  "a click on the form itself": (name) => {
    document.body.innerHTML = `<form role="button" aria-label="Play" style="opacity:0.01">Play<span>now</span></form><a href="/x">x</a>`;
    const form = nameControl(document.querySelector("form")!, name);
    return [
      buildClickContextFromEvents({ down: null, click: at([form, document.querySelector("a")!]) }),
      buildClickContextFromEvents({ down: null, click: at([document.querySelector("span")!, form]) }),
      buildKeyboardClickContext(form),
      formSubmitIntentUrl(form, "https://site.test/"),
    ];
  },
  "where a submit button sends the form": (name) => {
    document.body.innerHTML = `<form action="https://other.test/go"><button>Go</button></form>`;
    nameControl(document.querySelector("form")!, name);
    return formSubmitIntentUrl(document.querySelector("button"), "https://site.test/");
  },
  "an ordinary link around the form": (name) => {
    document.body.innerHTML = "<a>Home</a>";
    const anchor = document.querySelector("a")!;
    anchor.append(document.createElement("form"));
    const form = nameControl(document.querySelector("form")!, name);
    document.elementsFromPoint = () => [form, anchor, document.body];
    return isHonestLinkClick({
      mode: "smart", isTopFrame: true, isTrusted: true, isSameTabAnchor: true, anchor, target: form,
      at: { x: 50, y: 50 }, cdsReasons: [], nrsFactors: ["nrs_redirect_chain_depth"],
    });
  },
  "an ordinary link inside the form": (name) => {
    document.body.innerHTML = "<form><a>Home</a></form>";
    const anchor = document.querySelector("a")!;
    const form = nameControl(document.querySelector("form")!, name);
    document.elementsFromPoint = () => [anchor, form, document.body];
    return isHonestLinkClick({
      mode: "smart", isTopFrame: true, isTrusted: true, isSameTabAnchor: true, anchor, target: anchor,
      at: { x: 50, y: 50 }, cdsReasons: [], nrsFactors: ["nrs_redirect_chain_depth"],
    });
  },
  "what a page changes after it loaded": (name) => {
    document.body.innerHTML = `<form action="/ok"></form>`;
    const form = nameControl(document.querySelector("form")!, name);
    const alerts: string[] = [];
    mutationMonitor.startMutationMonitor(document, (alert) => alerts.push(`${alert.type} ${alert.details}`));
    const record = (change: Partial<MutationRecord>) => ({ addedNodes: [], removedNodes: [], ...change }) as unknown as MutationRecord;
    HTMLFormElement.prototype.setAttribute.call(form, "action", "https://other.test/steal");
    const added = nameControl(document.createElement("form"), name);
    HTMLFormElement.prototype.setAttribute.call(added, "style", COVER);
    const [password, frame, after] = [document.createElement("input"), document.createElement("iframe"), document.createElement("div")];
    password.type = "password";
    frame.setAttribute("src", "https://other.test/frame");
    after.setAttribute("style", COVER);
    HTMLFormElement.prototype.append.call(added, password, frame);
    document.body.append(added, after);
    mutationMonitor._feedMutationRecordsForTesting([
      record({ type: "attributes", attributeName: "action", target: form }),
      record({ type: "childList", target: document.body, addedNodes: [added, after] as unknown as NodeList }),
    ]);
    vi.runAllTimers();
    return alerts;
  },
  "an overlay that is a form, hidden and brought back": (name) => {
    document.body.innerHTML = `<form style="${COVER}"></form>`;
    const form = nameControl(document.querySelector("form")!, name);
    const display = () => getComputedStyle(form).display;
    const undo = suppressOverlayElement(form);
    const hidden = display();
    return [hidden, undo?.(), display()];
  },
  "a cover one level inside the form": (name) => {
    document.body.innerHTML = `<form><p style="${COVER}"></p></form>`;
    nameControl(document.querySelector("form")!, name);
    return findClickFixOverlay(document)?.localName;
  },
  "a support scam in full screen": (name) => {
    document.body.innerHTML = `<main><form><p>Your computer has been locked. Virus detected.</p><p>Call Microsoft Support now at 1-800-555-0142.</p></form></main>`;
    const form = nameControl(document.querySelector("form")!, name);
    return [isScarewareFullscreen(document.querySelector("main")!), isScarewareFullscreen(form)];
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 700));
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

for (const label of Object.keys(CHECKS)) {
  it.each(MEMBERS)(`${label}: a field named %s changes nothing`, (name) => {
    expect(ask(label, name)).toEqual(ask(label, "plain"));
  });
}

it("compares answers that mean something", () => {
  const answers = Object.fromEntries(Object.keys(CHECKS).map((label) => [label, ask(label, "plain")]));
  expect(answers).toMatchObject({
    "an invisible link inside the form, over a button": { top: { tag: "A", opacity: 0.01 }, underlying: { tag: "BUTTON" } },
    "a click on a cover, with the form below it": { top: { tag: "DIV" } },
    "a click on the form itself": [{ top: { tag: "FORM", opacity: 0.01 } }, {}, { top: { tag: "FORM" } }, null],
    "where a submit button sends the form": "https://other.test/go",
    "an ordinary link around the form": true,
    "an ordinary link inside the form": true,
    "an overlay that is a form, hidden and brought back": ["none", true, "block"],
    "a cover one level inside the form": "p",
    "a support scam in full screen": [{ scare: true }, { scare: true }],
  });
  const changes = (answers["what a page changes after it loaded"] as string[]).map((line) => line.split(" ")[0]);
  expect(changes.sort()).toEqual(["form_action_changed", "overlay_injected", "overlay_injected", "password_injected", "suspicious_iframe"]);
});
