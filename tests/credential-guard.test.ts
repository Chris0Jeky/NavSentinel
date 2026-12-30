// @vitest-environment happy-dom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #1113: happy-dom has no Navigation API. Install a stub before the guard loads,
// and record the guard's window submit listener so a test can put a page
// listener ahead of it, as document.open() plus a written script does.
const nav = vi.hoisted(() => {
  const navigation = new EventTarget();
  (window as unknown as { navigation: EventTarget }).navigation = navigation;
  const guardSubmit: EventListener[] = [];
  const original = window.addEventListener;
  window.addEventListener = ((type: string, listener: EventListener, options?: boolean) => {
    if (type === "submit") guardSubmit.push(listener);
    original.call(window, type, listener, options);
  }) as typeof window.addEventListener;
  return { navigation, guardSubmit, restore: () => { window.addEventListener = original; } };
});

vi.mock("../extension/src/shared/storage", () => ({
  getCredentialSettings: vi.fn(),
  getTrustedDomains: vi.fn(),
  addTrustedDomain: vi.fn(),
  appendEvent: vi.fn(),
  appendPromptOutcome: vi.fn(),
  consentWithdrawn: vi.fn(() => false),
  onGuardSettingsChange: vi.fn(),
}));

vi.mock("../extension/src/shared/domain", () => ({
  computeCredentialRisk: vi.fn(),
  getRegistrableDomain: vi.fn(),
  normalizeHost: vi.fn(),
  recalcSeverity: vi.fn(),
}));

vi.mock("../extension/src/content/ui_toast", () => ({
  showToast: vi.fn(),
}));

vi.mock("../extension/src/content/review_prompt", () => ({
  askInReviewWindow: vi.fn(),
  noticeWithReview: vi.fn(),
}));

vi.mock("../extension/src/content/credential_guard_model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../extension/src/content/credential_guard_model")>()),
  deriveCredentialPasteState: vi.fn(),
  getCredentialReasonLines: vi.fn(),
  isCrossSiteCredentialAction: vi.fn(),
  shouldPromptCredentialSubmit: vi.fn(),
}));

vi.mock("../extension/src/content/content_analyzer", () => ({
  analyzePageContent: vi.fn(),
}));

vi.mock("../extension/src/content/sri_checker", () => ({
  checkSRI: vi.fn(),
}));

import { _forgetPasswords } from "../extension/src/content/password_field";
import { _forgetRewrite } from "../extension/src/content/persistent_listener";
import {
  getCredentialSettings,
  getTrustedDomains,
  addTrustedDomain,
  appendEvent,
  appendPromptOutcome,
  consentWithdrawn,
  onGuardSettingsChange,
  type SuiteSettings,
} from "../extension/src/shared/storage";
import {
  computeCredentialRisk,
  getRegistrableDomain,
  normalizeHost,
  recalcSeverity,
} from "../extension/src/shared/domain";
import { showToast } from "../extension/src/content/ui_toast";
import { askInReviewWindow, noticeWithReview } from "../extension/src/content/review_prompt";
import {
  deriveCredentialPasteState,
  getCredentialReasonLines,
  isCrossSiteCredentialAction,
  shouldPromptCredentialSubmit,
} from "../extension/src/content/credential_guard_model";
import { analyzePageContent } from "../extension/src/content/content_analyzer";
import { checkSRI } from "../extension/src/content/sri_checker";
import { onApprovedSubmit } from "../extension/src/content/approved_submit";

import { shadowOf } from "./helpers/shadow-roots";

const mockGetSettings = vi.mocked(getCredentialSettings);
const mockGetTrusted = vi.mocked(getTrustedDomains);
const mockAddTrusted = vi.mocked(addTrustedDomain);
const mockAppendEvent = vi.mocked(appendEvent);
const mockAppendOutcome = vi.mocked(appendPromptOutcome);
const mockComputeRisk = vi.mocked(computeCredentialRisk);
const mockGetRegDomain = vi.mocked(getRegistrableDomain);
const mockNormalizeHost = vi.mocked(normalizeHost);
const mockRecalcSeverity = vi.mocked(recalcSeverity);
const mockShowToast = vi.mocked(showToast);
const mockShowModal = vi.mocked(askInReviewWindow);
const mockNotice = vi.mocked(noticeWithReview);
const mockShouldPrompt = vi.mocked(shouldPromptCredentialSubmit);
const mockGetReasonLines = vi.mocked(getCredentialReasonLines);
const mockIsCrossSite = vi.mocked(isCrossSiteCredentialAction);
const mockDeriveCredPaste = vi.mocked(deriveCredentialPasteState);
const mockAnalyzeContent = vi.mocked(analyzePageContent);
const mockCheckSRI = vi.mocked(checkSRI);

function stubLocation(url: string): void {
  const parsed = new URL(url);
  Object.defineProperty(window, "location", {
    value: {
      href: parsed.href,
      hostname: parsed.hostname,
      origin: parsed.origin,
      host: parsed.host,
      protocol: parsed.protocol,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    writable: true,
    configurable: true,
  });
}

function createPasswordForm(action?: string): HTMLFormElement {
  const form = document.createElement("form");
  if (action) form.setAttribute("action", action);
  const pw = document.createElement("input");
  pw.type = "password";
  pw.value = "typed";
  form.appendChild(pw);
  document.body.appendChild(form);
  return form;
}

function installBase(href: string): HTMLBaseElement {
  document.querySelectorAll("base").forEach((el) => el.remove());
  const base = document.createElement("base");
  base.setAttribute("href", href);
  document.head.appendChild(base);
  return base;
}

function removeBase(): void {
  document.querySelectorAll("base").forEach((el) => el.remove());
}

function createPlainForm(): HTMLFormElement {
  const form = document.createElement("form");
  const input = document.createElement("input");
  input.type = "text";
  form.appendChild(input);
  document.body.appendChild(form);
  return form;
}

function createPasswordInput(): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "password";
  input.value = "typed";
  document.body.appendChild(input);
  return input;
}

// The isolated guard invokes prototypes; stub the native seam per form.
const requestSubmitStubs = new WeakMap<HTMLFormElement, unknown>();
const nativeRequestSubmit = HTMLFormElement.prototype.requestSubmit;
function stubRequestSubmit(form: HTMLFormElement, value: unknown): void {
  requestSubmitStubs.set(form, value);
  vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (this: HTMLFormElement, submitter) {
    if (!requestSubmitStubs.has(this)) return nativeRequestSubmit.call(this, submitter);
    const stub = requestSubmitStubs.get(this);
    if (typeof stub !== "function") throw new TypeError("requestSubmit unavailable");
    stub(submitter);
  });
}

// All mocks resolve synchronously so the async handler's microtask chain
// completes within a single macrotask tick. This flush is sufficient because
// no mock introduces real async delays.
async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

async function dispatchSubmit(form: HTMLFormElement, submitter?: HTMLElement): Promise<Event> {
  const event = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: submitter ?? null });
  form.dispatchEvent(event);
  await flushMicrotasks();
  return event;
}

async function dispatchPaste(el: HTMLElement, text = "dummy", trusted = true): Promise<Event> {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "isTrusted", { value: trusted });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  el.dispatchEvent(event);
  await flushMicrotasks();
  return event;
}

function defaultRisk() {
  return {
    score: 30,
    severity: "medium" as "none" | "low" | "medium" | "high",
    reasons: [{ code: "DOMAIN_MISMATCH", label: "Domain mismatch" }],
    page: {
      url: "https://example.com/login",
      host: "example.com",
      registrableDomain: "example.com",
      isHttps: true,
      isTrusted: false,
    },
    action: {
      url: "https://evil.com/collect",
      host: "evil.com",
      registrableDomain: "evil.com",
      isHttps: true,
      isTrusted: false,
    },
    lookalike: null,
  };
}

function defaultConfig() {
  return {
    mode: "smart" as const,
    promptOnUntrustedDomain: true,
    promptOnMediumRisk: true,
    mediumRiskThreshold: 20,
    blockHttpPasswordSubmit: true,
    warnOnPaste: true,
    similarity: { enabled: true, maxDistance: 2 },
  };
}

// Import module under test — registers event listeners on document
import "../extension/src/content/credential_guard";
nav.restore();

// The guard registers a settings-change subscription at module load to keep its
// synchronous credential-mode cache fresh (#227.5). Capture that callback now
// (before resetAllMocks clears mock.calls) so tests can drive the cached mode.
const credSettingsCb = vi.mocked(onGuardSettingsChange).mock.calls[0]?.[0] as
  | ((s: SuiteSettings) => void)
  | undefined;

function setCachedCredMode(mode: string): void {
  credSettingsCb?.({ credential: { mode } } as unknown as SuiteSettings);
}

// Required-field defaults so mock returns satisfy the full result interfaces.
const SRI_BASE = { totalExternal: 0, withSRI: 0, withoutSRI: 0 };
const CONTENT_BASE = {
  brandMismatch: false,
  phishingKitMatch: false,
  suspiciousFormAction: false,
};

describe("credential_guard", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stubLocation("https://example.com/login");

    mockGetSettings.mockResolvedValue(defaultConfig());
    mockGetTrusted.mockResolvedValue([]);
    mockAddTrusted.mockResolvedValue([]);
    mockAppendEvent.mockResolvedValue(undefined);
    mockAppendOutcome.mockResolvedValue(undefined);
    mockComputeRisk.mockReturnValue(defaultRisk());
    mockGetRegDomain.mockReturnValue("example.com");
    mockNormalizeHost.mockReturnValue("example.com");
    mockRecalcSeverity.mockReturnValue("medium");
    mockIsCrossSite.mockReturnValue(true);
    mockGetReasonLines.mockReturnValue(["Domain mismatch"]);
    mockShouldPrompt.mockReturnValue(true);
    mockShowModal.mockResolvedValue("cancel");
    mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE, score: 0, reasons: [] });
    mockCheckSRI.mockReturnValue({ ...SRI_BASE, score: 0, reasons: [], totalExternal: 0, withSRI: 0, withoutSRI: 0 });
    // Normalize the module-level credential-mode cache so each test starts from a
    // non-"off" state (resetAllMocks above does not touch module globals).
    setCachedCredMode("smart");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  describe("handleSubmit", () => {
    it.each(["querySelectorAll", "elements", "getAttribute", "action", "method", "target"])(
      "intercepts a password POST with a named %s control",
      async (name) => {
        const form = createPasswordForm("https://evil.com/collect");
        form.setAttribute("method", "post");
        form.setAttribute("target", "_self");
        const control = document.createElement("input");
        control.name = name;
        form.appendChild(control);
        // happy-dom does not implement Chrome's form named-property override.
        Object.defineProperty(form, name, { value: control, configurable: true });
        try {
          const event = await dispatchSubmit(form);
          expect(event.defaultPrevented).toBe(true);
          expect(mockComputeRisk).toHaveBeenCalledWith(expect.objectContaining({
            actionUrl: "https://evil.com/collect",
          }));
          expect(mockShowModal).toHaveBeenCalled();
        } finally {
          // happy-dom's own removal algorithm calls getAttribute dynamically.
          Reflect.deleteProperty(form, name);
        }
      },
    );

    it("keeps a password found in the collection when the descendant scan throws", async () => {
      const form = createPasswordForm("https://evil.com/collect");
      const scan = vi.spyOn(Element.prototype, "querySelectorAll").mockImplementationOnce(() => {
        throw new Error("unexpected DOM scan failure");
      });
      try {
        const event = await dispatchSubmit(form);
        expect(event.defaultPrevented).toBe(true);
        expect(mockShowModal).toHaveBeenCalled();
      } finally {
        scan.mockRestore();
      }
    });

    describe("an empty password box", () => {
      beforeEach(() => _forgetPasswords());
      const emptyForm = () => {
        const form = createPasswordForm("https://evil.com/collect");
        const password = form.querySelector("input")!;
        password.value = "";
        const resumed = vi.fn();
        stubRequestSubmit(form, resumed);
        return { form, password, resumed };
      };
      const visit = (field: Element) => field.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));

      it("raises no question while nobody has been in one", async () => {
        const { form, resumed } = emptyForm();
        await dispatchSubmit(form);
        expect(mockShowModal).not.toHaveBeenCalled();
        expect(resumed).toHaveBeenCalledTimes(1);
      });

      it.each([
        ["Strict", { mode: "strict" }, []],
        ["a look-alike address", {}, ["HOMOGLYPH_LOOKALIKE"]],
        ["a brand's name in another address", {}, ["BRAND_KEYWORD_DOMAIN"]],
        ["a brand's name in front of another address", {}, ["SUBDOMAIN_STUFFING"]],
      ])("raises it all the same for %s", async (_name, change, codes) => {
        const { form, resumed } = emptyForm();
        mockGetSettings.mockResolvedValueOnce({ ...await mockGetSettings(), ...change } as never);
        mockComputeRisk.mockReturnValue({ ...defaultRisk(), reasons: codes.map((code) => ({ code, label: code })) } as never);
        await dispatchSubmit(form);
        expect(mockShowModal).toHaveBeenCalledTimes(1);
        expect(resumed).not.toHaveBeenCalled();
      });

      // content-analyzer.test.ts holds the analyzer to these words.
      it.each([
        ["a page titled as a brand's sign-in", 'Page references "PayPal" (title+bodyText) but domain "evil.com" is not', true],
        ["a known phishing kit", "Phishing kit signature detected: 16Shop", true],
        ["a shop that takes that brand's payments", 'Page references "PayPal" (img+bodyText) but domain "evil.com" is not', false],
      ])("looks at the page's content too: %s", async (_name, label, asked) => {
        const { form, resumed } = emptyForm();
        mockComputeRisk.mockReturnValue({
          ...defaultRisk(), reasons: [{ code: "CONTENT_FP", label }] } as never);
        await dispatchSubmit(form);
        expect(mockShowModal).toHaveBeenCalledTimes(asked ? 1 : 0);
        expect(resumed).toHaveBeenCalledTimes(asked ? 0 : 1);
      });

      it("raises it once the person was in any password box of the page", async () => {
        const { form, resumed } = emptyForm();
        visit(createPasswordForm().querySelector("input")!);
        await dispatchSubmit(form);
        expect(mockShowModal).toHaveBeenCalledTimes(1);
        expect(resumed).not.toHaveBeenCalled();
      });

      it("raises it when the page came with a password in the box and emptied it", async () => {
        const { form, password, resumed } = emptyForm();
        password.setAttribute("value", "prefilled");
        password.value = "";
        await dispatchSubmit(form);
        expect(mockShowModal).toHaveBeenCalledTimes(1);
        expect(resumed).not.toHaveBeenCalled();
      });

      it("raises it when the person types while the form is held", async () => {
        const { form, password, resumed } = emptyForm();
        const settings = await mockGetSettings();
        let read!: () => void;
        mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { read = () => resolve(settings); }));
        await dispatchSubmit(form);
        visit(password);
        read();
        await flushMicrotasks();
        await flushMicrotasks();
        expect(mockShowModal).toHaveBeenCalledTimes(1);
        expect(resumed).not.toHaveBeenCalled();
      });
    });

    it.each([false, true])(
      "handles a box that the page fills while it sends the form (question due: %s)", async (due) => {
      _forgetPasswords();
      mockShouldPrompt.mockReturnValue(due);
      const form = createPasswordForm("https://evil.com/collect");
      const password = form.querySelector("input")!;
      password.value = "";
      const stop = vi.fn();
      Object.assign(window, { stop });
      const pageCode = vi.fn(() => { password.value = "typed elsewhere"; });
      form.addEventListener("submit", pageCode);
      let sent = 0;
      vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (this: HTMLFormElement, submitter) {
        const submit = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: submitter ?? null });
        this.dispatchEvent(submit);
        if (submit.defaultPrevented) return;
        sent += 1;
        const formdata = new Event("formdata", { bubbles: true });
        Object.defineProperties(formdata, { isTrusted: { value: true }, formData: { value: new FormData() } });
        this.dispatchEvent(formdata);
      });
      try {
        await dispatchSubmit(form);
        await flushMicrotasks();
        expect(sent).toBe(1);
        // Where no question is due, the page's code may have taken the password already.
        expect(stop).toHaveBeenCalledTimes(due ? 1 : 0);
        expect(mockShowModal).toHaveBeenCalledTimes(due ? 1 : 0);
        expect(pageCode).toHaveBeenCalledTimes(1);
      } finally {
        Reflect.deleteProperty(window, "stop");
      }
    });

    it.each(["elements", "item", "length"])("finds an external password despite a named %s control", async (name) => {
      const form = createPlainForm();
      form.id = "external-login";
      const password = createPasswordInput();
      password.setAttribute("form", form.id);
      const control = document.createElement("input");
      control.name = name;
      form.appendChild(control);
      const target = name === "elements" ? form : form.elements;
      Object.defineProperty(target, name, { value: control, configurable: true });
      try {
        expect((await dispatchSubmit(form)).defaultPrevented).toBe(true);
        expect(mockShowModal).toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(target, name);
      }
    });

    it.each(["type", "disabled"])("classifies password inputs through the prototype despite an own %s property", async (name) => {
      const form = createPasswordForm("https://evil.com/collect");
      const password = form.querySelector("input")!;
      Object.defineProperty(password, name, { value: name === "type" ? "text" : true, configurable: true });
      expect((await dispatchSubmit(form)).defaultPrevented).toBe(true);
      expect(mockShowModal).toHaveBeenCalled();
    });

    it("tells the page guard about an approved address before it sends the form, and only then", async () => {
      const steps: string[] = [];
      onApprovedSubmit(async (url) => {
        steps.push(`grant ${url}`);
        await Promise.resolve();
        steps.push("granted");
      });
      try {
        for (const choice of ["cancel", "proceed_once"]) {
          const form = createPasswordForm("https://evil.com/collect");
          mockShowModal.mockResolvedValue(choice);
          stubRequestSubmit(form, () => steps.push("sent"));
          await dispatchSubmit(form);
        }
        expect(steps).toEqual(["grant https://evil.com/collect", "granted", "sent"]);
      } finally {
        onApprovedSubmit(async () => {});
      }
    });

    it("does not send a form that moved while the page guard was told", async () => {
      mockGetRegDomain.mockImplementation((host: string) => host);
      mockNormalizeHost.mockImplementation((host: string) => host);
      const form = createPasswordForm("https://evil.com/collect");
      onApprovedSubmit(async () => { form.setAttribute("action", "https://elsewhere.test/"); });
      try {
        mockShowModal.mockResolvedValue("proceed_once");
        const sent = vi.fn();
        stubRequestSubmit(form, sent);
        await dispatchSubmit(form);
        expect(sent).not.toHaveBeenCalled();
      } finally {
        onApprovedSubmit(async () => {});
      }
    });

    it("sends the pressed button's value when the page switched the button off meanwhile", async () => {
      const send = async (before: boolean, during: boolean): Promise<[sentOn: boolean, onAfter: boolean]> => {
        const form = createPasswordForm("https://evil.com/collect");
        const button = form.appendChild(document.createElement("button"));
        button.disabled = before;
        let sentOn = false;
        stubRequestSubmit(form, () => { sentOn = !button.disabled; });
        mockShowModal.mockImplementation(async () => { button.disabled = during; return "proceed_once"; });
        await dispatchSubmit(form, button);
        return [sentOn, !button.disabled];
      };
      expect(await send(false, true), "switched off after the click").toEqual([true, false]);
      expect(await send(false, false), "left on").toEqual([true, true]);
      expect(await send(true, true), "off from the start").toEqual([false, false]);
    });

    it("leaves the button on when the page stops the approved form, so that the person can try again", async () => {
      const form = createPasswordForm("https://evil.com/collect");
      const button = form.appendChild(document.createElement("button"));
      const resend = (): void => {
        const again = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: button });
        form.addEventListener("submit", (e) => { e.preventDefault(); button.disabled = false; }, { once: true });
        form.dispatchEvent(again);
        expect(again.defaultPrevented).toBe(true);
      };
      stubRequestSubmit(form, resend);
      mockShowModal.mockImplementation(async () => { button.disabled = true; return "proceed_once"; });
      await dispatchSubmit(form, button);
      expect(button.disabled).toBe(false);
    });

    it("reads the real submitter form association when resuming", async () => {
      const form = createPasswordForm("https://evil.com/collect");
      const button = document.createElement("button");
      form.appendChild(button);
      Object.defineProperty(button, "form", { value: null, configurable: true });
      mockShowModal.mockResolvedValue("proceed_once");
      const nativeRequest = vi.fn();
      stubRequestSubmit(form, nativeRequest);
      await dispatchSubmit(form, button);
      expect(nativeRequest).toHaveBeenCalledExactlyOnceWith(button);
    });

    it.each(["requestSubmit", "submit"])("resumes through the prototype despite a named %s control", async (name) => {
      const form = createPasswordForm("https://evil.com/collect");
      const control = document.createElement("input");
      control.name = name;
      form.appendChild(control);
      Object.defineProperty(form, name, { value: control, configurable: true });
      mockShowModal.mockResolvedValue("proceed_once");
      const nativeSubmit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
      const nativeRequest = vi.fn(() => {
        if (name === "submit") throw new Error("native requestSubmit failed");
      });
      stubRequestSubmit(form, nativeRequest);
      await dispatchSubmit(form);
      expect(nativeRequest).toHaveBeenCalled();
      expect(nativeSubmit).toHaveBeenCalledTimes(name === "submit" ? 1 : 0);
    });

    it.each(["getAttribute", "hasAttribute"])("assesses the real submitter override despite an own %s property", async (name) => {
      const form = createPasswordForm("https://example.com/login");
      const button = document.createElement("button");
      button.setAttribute("formaction", "https://evil.com/collect");
      form.appendChild(button);
      Object.defineProperty(button, name, { value: document.createElement("input"), configurable: true });
      try {
        const event = await dispatchSubmit(form, button);
        expect(event.defaultPrevented).toBe(true);
        expect(mockComputeRisk).toHaveBeenCalledWith(expect.objectContaining({ actionUrl: "https://evil.com/collect" }));
        expect(mockShowModal).toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(button, name);
      }
    });

    it("ignores forms without password fields", async () => {
      const form = createPlainForm();
      await dispatchSubmit(form);

      expect(mockGetSettings).not.toHaveBeenCalled();
    });

    it("ignores disabled password fields", async () => {
      const form = document.createElement("form");
      const pw = document.createElement("input");
      pw.type = "password";
      pw.value = "typed";
      pw.disabled = true;
      form.appendChild(pw);
      document.body.appendChild(form);

      await dispatchSubmit(form);

      expect(mockGetSettings).not.toHaveBeenCalled();
    });

    it("guards a form whose first password input is disabled but a later one is enabled (#227.2)", async () => {
      const form = document.createElement("form");
      const decoy = document.createElement("input");
      decoy.type = "password";
      decoy.disabled = true;
      const real = document.createElement("input");
      real.type = "password";
      real.value = "typed";
      real.name = "pw";
      form.appendChild(decoy);
      form.appendChild(real);
      document.body.appendChild(form);

      const event = await dispatchSubmit(form);

      expect(event.defaultPrevented).toBe(true);
      expect(mockComputeRisk).toHaveBeenCalled();
    });

    it("prevents default and stops propagation on password form", async () => {
      const form = createPasswordForm();
      const event = await dispatchSubmit(form);

      expect(event.defaultPrevented).toBe(true);
    });

    it("allows submit when credential mode is off", async () => {
      mockGetSettings.mockResolvedValue({ ...defaultConfig(), mode: "off" });
      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(mockComputeRisk).not.toHaveBeenCalled();
      expect(requestSubmitSpy).toHaveBeenCalled();
    });

    it("allows submit when shouldPromptCredentialSubmit returns false", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(mockShowModal).not.toHaveBeenCalled();
      expect(requestSubmitSpy).toHaveBeenCalled();
    });

    it("sends a double-clicked sign-in once", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      let settingsRead!: () => void;
      const settings = await mockGetSettings();
      mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { settingsRead = () => resolve(settings); }));

      const presses = [await dispatchSubmit(form), await dispatchSubmit(form)];
      settingsRead();
      await flushMicrotasks();

      expect(presses.map((press) => press.defaultPrevented)).toEqual([true, true]);
      expect(resumed).toHaveBeenCalledTimes(1);
      // A later press is a new sign-in.
      await dispatchSubmit(form);
      expect(resumed).toHaveBeenCalledTimes(2);
    });

    it("takes the page's own retry when the check failed open and its log write is slow", async () => {
      mockGetSettings.mockRejectedValue(new Error("Extension context invalidated."));
      mockAppendEvent.mockReturnValue(new Promise(() => {}));
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      await dispatchSubmit(form);
      await dispatchSubmit(form);
      expect(resumed).toHaveBeenCalledTimes(2);
    });

    it("sends the last of two buttons pressed while the form is checked", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      const [forgot, signIn] = [document.createElement("button"), document.createElement("button")];
      form.append(forgot, signIn);
      form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: forgot }));
      await dispatchSubmit(form, signIn);
      expect(resumed.mock.calls.map(([button]) => button)).toEqual([signIn]);
    });

    it("keeps the pressed button when the page submits the form as well", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      const pay = form.appendChild(document.createElement("button"));
      form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: pay }));
      await dispatchSubmit(form);
      expect(resumed.mock.calls.map(([button]) => button)).toEqual([pay]);
    });

    it("sends the last button's submit when only the first one's needs a question", async () => {
      mockShouldPrompt.mockReturnValueOnce(true).mockReturnValue(false);
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      const button = form.appendChild(document.createElement("button"));
      form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      await dispatchSubmit(form, button);
      expect(mockShowModal).not.toHaveBeenCalled();
      expect(resumed.mock.calls.map(([by]) => by)).toEqual([button]);
    });

    it("lets go of a form whose check hangs", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm();
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      const settings = await mockGetSettings();
      let answer!: () => void;
      mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { answer = () => resolve(settings); }));
      const now = vi.spyOn(Date, "now");
      const start = 1_000_000;
      now.mockReturnValue(start);
      await dispatchSubmit(form);
      await dispatchSubmit(form);
      expect(resumed).not.toHaveBeenCalled();
      now.mockReturnValue(start + 5_001);
      await dispatchSubmit(form);
      now.mockRestore();
      expect(resumed).toHaveBeenCalledTimes(1);
      // The first check answers after all: the form has gone.
      answer();
      await flushMicrotasks();
      expect(resumed).toHaveBeenCalledTimes(1);
    });

    it("asks again when the form is sent while its prompt is open", async () => {
      mockShowModal.mockReturnValue(new Promise(() => {}));
      const form = createPasswordForm("https://evil.com/collect");
      await dispatchSubmit(form);
      await dispatchSubmit(form);
      expect(mockShowModal).toHaveBeenCalledTimes(2);
    });

    it("shows modal when prompt is required", async () => {
      const form = createPasswordForm("https://evil.com/collect");
      await dispatchSubmit(form);

      expect(mockShowModal).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Credential submit blocked",
        }),
      );
    });

    it("prompts for an opaque page even when ordinary risk settings would silently allow", async () => {
      stubLocation("about:srcdoc");
      const risk = defaultRisk();
      risk.page = { ...risk.page, url: "about:srcdoc", host: "", registrableDomain: "", isHttps: false };
      mockComputeRisk.mockReturnValue(risk);
      mockShouldPrompt.mockReturnValue(false);
      const form = createPasswordForm("https://evil.com/collect");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(mockShowModal).toHaveBeenCalledTimes(1);
      expect(requestSubmitSpy).not.toHaveBeenCalled();
    });

    it("logs cred_submit_prompt when it asks", async () => {
      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "cred_submit_prompt",
          site: "example.com",
        }),
      );
    });

    it("shows the prompt while the event log is still being written", async () => {
      mockAppendEvent.mockReturnValue(new Promise(() => {}));
      await dispatchSubmit(createPasswordForm());
      expect(mockShowModal).toHaveBeenCalledTimes(1);
    });

    it("handles cancel choice — does not resume submit", async () => {
      mockShowModal.mockResolvedValue("cancel");
      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      // P5-C1 (#238): cred records now carry the action host as destDomain
      // (consistency with nav records). The fixture's action.host is "evil.com".
      expect(mockAppendOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "cancel", type: "cred", destDomain: "evil.com" }),
      );
    });

    it("preserves the action host (subdomain) in destDomain, not the registrable domain", async () => {
      // #249 review: a same-registrable-domain host mismatch must not be hidden.
      const risk = defaultRisk();
      risk.action.host = "login.evil.com";
      risk.action.registrableDomain = "evil.com";
      mockComputeRisk.mockReturnValue(risk);
      mockShowModal.mockResolvedValue("cancel");
      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn());

      await dispatchSubmit(form);

      expect(mockAppendOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "cancel", type: "cred", destDomain: "login.evil.com" }),
      );
    });

    it("handles proceed_once choice — resumes submit", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalled();
      expect(mockAppendOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "allow_once" }),
      );
    });

    it("handles trust_site choice — adds trusted domain and resumes", async () => {
      const risk = defaultRisk();
      risk.page.registrableDomain = "example.com";
      mockComputeRisk.mockReturnValue(risk);
      mockShowModal.mockResolvedValue("trust_site");

      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(mockAddTrusted).toHaveBeenCalledWith("example.com");
      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "cred_trust_domain", site: "example.com" }),
      );
      expect(requestSubmitSpy).toHaveBeenCalled();
    });

    it("handles trust_dest choice — adds destination domain and resumes", async () => {
      const risk = defaultRisk();
      risk.action.registrableDomain = "evil.com";
      mockComputeRisk.mockReturnValue(risk);
      mockShowModal.mockResolvedValue("trust_dest");

      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(mockAddTrusted).toHaveBeenCalledWith("evil.com");
      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "cred_trust_domain", site: "evil.com" }),
      );
      expect(requestSubmitSpy).toHaveBeenCalled();
    });

    it("boosts risk score with content analysis when page is untrusted", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 30;
      mockComputeRisk.mockReturnValue(risk);
      mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE,
        score: 25,
        reasons: ["Fake login form detected"],
      });
      mockRecalcSeverity.mockReturnValue("high");

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(mockAnalyzeContent).toHaveBeenCalled();
      expect(risk.score).toBe(55);
      expect(risk.reasons).toContainEqual(
        expect.objectContaining({ code: "CONTENT_FP" }),
      );
    });

    it("skips content analysis when page is trusted", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = true;
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(mockAnalyzeContent).not.toHaveBeenCalled();
    });

    it("adds SRI analysis when page is untrusted", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 30;
      mockComputeRisk.mockReturnValue(risk);
      mockCheckSRI.mockReturnValue({ ...SRI_BASE,
        score: 10,
        reasons: ["Missing SRI on scripts"],
      });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(mockCheckSRI).toHaveBeenCalled();
      expect(risk.reasons).toContainEqual(
        expect.objectContaining({ code: "SRI_MISSING_ON_CREDENTIAL_PAGE" }),
      );
    });

    it("applies SRI bonus (negative score) for good SRI", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 30;
      mockComputeRisk.mockReturnValue(risk);
      mockCheckSRI.mockReturnValue({ ...SRI_BASE,
        score: -5,
        reasons: ["All scripts have SRI"],
      });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(risk.score).toBe(25);
      expect(risk.reasons).toContainEqual(
        expect.objectContaining({ code: "SRI_PRESENT_ON_CREDENTIAL_PAGE" }),
      );
    });

    it("skips SRI check when page is trusted", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = true;
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(mockCheckSRI).not.toHaveBeenCalled();
    });

    it("caps risk score at 100 when content analysis + SRI push it higher", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 80;
      mockComputeRisk.mockReturnValue(risk);
      mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE, score: 50, reasons: ["Suspicious"] });
      mockCheckSRI.mockReturnValue({ ...SRI_BASE, score: 50, reasons: ["Missing SRI"] });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(risk.score).toBe(100);
    });

    it("clamps risk score floor at 0 when SRI bonus reduces it", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 3;
      mockComputeRisk.mockReturnValue(risk);
      mockCheckSRI.mockReturnValue({ ...SRI_BASE, score: -10, reasons: ["SRI present"] });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(risk.score).toBeGreaterThanOrEqual(0);
    });

    it("resolves form action URL relative to the document base URL", async () => {
      stubLocation("https://example.com/app/login");
      installBase("https://example.com/app/login");
      try {
        const form = createPasswordForm("/submit");

        await dispatchSubmit(form);

        expect(mockComputeRisk).toHaveBeenCalledWith(
          expect.objectContaining({
            actionUrl: "https://example.com/submit",
          }),
        );
      } finally {
        removeBase();
      }
    });

    it("assesses a relative action against a cross-origin base, not the location (#775)", async () => {
      stubLocation("https://victim.example/login");
      installBase("https://evil.example/sub/");
      try {
        const form = createPasswordForm("collect");

        await dispatchSubmit(form);

        expect(mockComputeRisk).toHaveBeenCalledWith(
          expect.objectContaining({
            actionUrl: "https://evil.example/sub/collect",
          }),
        );
      } finally {
        removeBase();
      }
    });

    it("assesses a whitespace-only action against the base URL (#775)", async () => {
      stubLocation("https://victim.example/login");
      installBase("https://evil.example/sub/");
      try {
        const form = createPasswordForm("   ");

        await dispatchSubmit(form);

        expect(mockComputeRisk).toHaveBeenCalledWith(
          expect.objectContaining({
            actionUrl: "https://evil.example/sub/",
          }),
        );
      } finally {
        removeBase();
      }
    });

    it("still assesses an exactly-empty action as the document with a base present (#775)", async () => {
      stubLocation("https://victim.example/login");
      installBase("https://evil.example/sub/");
      try {
        const form = createPasswordForm();
        form.setAttribute("action", "");

        await dispatchSubmit(form);

        expect(mockComputeRisk).toHaveBeenCalledWith(
          expect.objectContaining({
            actionUrl: "https://victim.example/login",
          }),
        );
      } finally {
        removeBase();
      }
    });

    it("uses location.href as action URL when form has no action", async () => {
      stubLocation("https://example.com/login");
      const form = createPasswordForm();

      await dispatchSubmit(form);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({
          actionUrl: "https://example.com/login",
        }),
      );
    });

    it("uses location.href for javascript: action URLs", async () => {
      stubLocation("https://example.com/login");
      const form = createPasswordForm("javascript:void(0)");

      await dispatchSubmit(form);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({
          actionUrl: "https://example.com/login",
        }),
      );
    });

    it("resolves data: action URLs without fallback", async () => {
      stubLocation("https://example.com/login");
      const form = createPasswordForm("data:text/html,<h1>phish</h1>");

      await dispatchSubmit(form);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({
          actionUrl: "data:text/html,<h1>phish</h1>",
        }),
      );
    });

    it("assesses the submitter's formaction as the destination (#227.1)", async () => {
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute("formaction", "https://evil.example/collect");
      form.appendChild(btn);

      await dispatchSubmit(form, btn);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({ actionUrl: "https://evil.example/collect" }),
      );
    });

    it("falls back to the form action when the submitter has no formaction (#227.1)", async () => {
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/submit");
      const btn = document.createElement("button");
      btn.type = "submit";
      form.appendChild(btn);

      await dispatchSubmit(form, btn);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({ actionUrl: "https://bank.example/submit" }),
      );
    });

    // #410: resolveActionUrl runs synchronously on the submit path (once here,
    // again per blockIfActionMutated re-check). The raw action attribute is
    // unbounded and attacker-controlled, so no JS-level scan of it may be O(len).
    it("does not scan the whole attacker-controlled action with trim() (#410)", async () => {
      stubLocation("https://bank.example/login");
      const form = createPasswordForm(" ".repeat(500_000) + "https://evil.example/collect");

      const realTrim = String.prototype.trim;
      let longestTrimmed = 0;
      String.prototype.trim = function (this: string): string {
        if (this.length > longestTrimmed) longestTrimmed = this.length;
        return realTrim.call(this);
      };
      try {
        await dispatchSubmit(form);
      } finally {
        String.prototype.trim = realTrim;
      }

      // MAX_ACTION_SCAN_LEN is 2048; nothing on this path may trim more.
      expect(longestTrimmed).toBeLessThanOrEqual(2048);
    });

    // The cap must bound the SCAN, never the value handed to `new URL`. Resolving
    // a head-sliced action would report the current document here and silently
    // drop the cross-site prompt, because the browser still POSTs to the padded
    // destination (the URL parser strips leading/trailing whitespace).
    it("resolves a whitespace-padded cross-site action to the real destination (#410)", async () => {
      stubLocation("https://bank.example/login");
      const form = createPasswordForm(" ".repeat(500_000) + "https://evil.example/collect");

      await dispatchSubmit(form);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({ actionUrl: "https://evil.example/collect" }),
      );
    });

    it("preserves a legitimate action URL longer than the scan cap (#410)", async () => {
      stubLocation("https://bank.example/login");
      // Real query-bearing action URLs exist well past 2048 chars; the resolved
      // href must come back byte-identical, tail included.
      const action = "https://bank.example/login?state=" + "a".repeat(4000);
      const form = createPasswordForm(action);

      await dispatchSubmit(form);

      expect(mockComputeRisk).toHaveBeenCalledWith(expect.objectContaining({ actionUrl: action }));
    });

    it("prompts when the page flips the password field and submits in one task (#1228)", async () => {
      const form = createPasswordForm();
      await flushMicrotasks();
      form.querySelector("input")!.setAttribute("type", "text");
      await dispatchSubmit(form);
      expect(mockShowModal).toHaveBeenCalledTimes(1);
    });

    it("passes submitter through to requestSubmit", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      const btn = document.createElement("button");
      btn.type = "submit";
      form.appendChild(btn);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form, btn);

      expect(requestSubmitSpy).toHaveBeenCalledWith(btn);
    });

    it("falls back to form.submit() when requestSubmit is unavailable", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      stubRequestSubmit(form, undefined);
      const submitSpy = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});

      await dispatchSubmit(form);

      expect(submitSpy).toHaveBeenCalled();
    });

    it("logs cred_submit_allow_once event after allowing submit", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn());

      await dispatchSubmit(form);

      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "cred_submit_allow_once",
          extra: expect.objectContaining({ choice: "proceed_once" }),
        }),
      );
    });

    it("includes trust_site button only when page is untrusted with registrable domain", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.page.registrableDomain = "example.com";
      risk.action.registrableDomain = "example.com";
      risk.action.isTrusted = false;
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const modalSpec = mockShowModal.mock.calls[0]?.[0];
      const actionIds = modalSpec?.actions.map((a) => a.id);
      expect(actionIds).toContain("trust_site");
    });

    it("excludes trust_site button when page is trusted", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = true;
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const modalSpec = mockShowModal.mock.calls[0]?.[0];
      const actionIds = modalSpec?.actions.map((a) => a.id);
      expect(actionIds).not.toContain("trust_site");
    });

    it("includes trust_dest button when action domain differs and is untrusted", async () => {
      const risk = defaultRisk();
      risk.page.registrableDomain = "example.com";
      risk.action.registrableDomain = "evil.com";
      risk.action.isTrusted = false;
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const modalSpec = mockShowModal.mock.calls[0]?.[0];
      const actionIds = modalSpec?.actions.map((a) => a.id);
      expect(actionIds).toContain("trust_dest");
    });

    it("excludes trust_dest button when action domain is same as page", async () => {
      const risk = defaultRisk();
      risk.page.registrableDomain = "example.com";
      risk.action.registrableDomain = "example.com";
      mockComputeRisk.mockReturnValue(risk);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const modalSpec = mockShowModal.mock.calls[0]?.[0];
      const actionIds = modalSpec?.actions.map((a) => a.id);
      expect(actionIds).not.toContain("trust_dest");
    });

    it("falls back to form.submit() when requestSubmit throws", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn(() => { throw new Error("requestSubmit failed"); }));
      const submitSpy = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});

      await dispatchSubmit(form);

      expect(submitSpy).toHaveBeenCalled();
    });

    it("logs appendPromptOutcome with outcome trust for trust_site choice", async () => {
      const risk = defaultRisk();
      risk.page.registrableDomain = "example.com";
      mockComputeRisk.mockReturnValue(risk);
      mockShowModal.mockResolvedValue("trust_site");

      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn());
      await dispatchSubmit(form);

      expect(mockAppendOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: "trust",
          domain: "example.com",
          type: "cred",
        }),
      );
    });

    it("logs appendPromptOutcome with outcome trust for trust_dest choice", async () => {
      const risk = defaultRisk();
      risk.action.registrableDomain = "evil.com";
      mockComputeRisk.mockReturnValue(risk);
      mockShowModal.mockResolvedValue("trust_dest");

      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn());
      await dispatchSubmit(form);

      expect(mockAppendOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: "trust",
          domain: "example.com",
          type: "cred",
        }),
      );
    });

    it("caps content analysis boost at exactly 100 - risk.score", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 70;
      mockComputeRisk.mockReturnValue(risk);
      mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE, score: 50, reasons: ["Suspicious content"] });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      expect(risk.score).toBe(100);
    });

    it("appends multiple content analysis reasons as separate CONTENT_FP entries", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 20;
      mockComputeRisk.mockReturnValue(risk);
      mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE,
        score: 15,
        reasons: ["Fake login", "Suspicious URL", "Hidden iframe"],
      });

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const contentReasons = risk.reasons.filter((r) => r.code === "CONTENT_FP");
      expect(contentReasons).toHaveLength(3);
      expect(contentReasons[0]!.label).toBe("Fake login");
      expect(contentReasons[1]!.label).toBe("Suspicious URL");
      expect(contentReasons[2]!.label).toBe("Hidden iframe");
    });

    it("records an off-site meta refresh under its own reason code (#1144)", async () => {
      const risk = defaultRisk();
      risk.page.isTrusted = false;
      risk.score = 20;
      mockComputeRisk.mockReturnValue(risk);
      mockAnalyzeContent.mockReturnValue({ ...CONTENT_BASE, score: 25, reasons: [], offsiteRefresh: "Refresh to other.example" });

      await dispatchSubmit(createPasswordForm());

      expect(risk.score).toBe(45);
      expect(risk.reasons).toContainEqual({ code: "META_REFRESH_OFFSITE", label: "Refresh to other.example" });
      expect(risk.reasons.some((r) => r.code === "CONTENT_FP")).toBe(false);
    });

    it("modal spec includes kv entries, subtitle, and reason lines", async () => {
      const risk = defaultRisk();
      risk.page.registrableDomain = "example.com";
      risk.action.registrableDomain = "evil.com";
      risk.score = 55;
      risk.severity = "high";
      mockComputeRisk.mockReturnValue(risk);
      mockGetReasonLines.mockReturnValue(["Domain mismatch", "Cross-site action"]);

      const form = createPasswordForm();
      await dispatchSubmit(form);

      const modalSpec = mockShowModal.mock.calls[0]![0];
      expect(modalSpec.subtitle).toContain("password");
      expect(modalSpec.kv).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ k: "Page", v: "example.com" }),
          expect.objectContaining({ k: "Destination", v: "evil.com" }),
          expect.objectContaining({ k: "Risk score", v: "55 (high)" }),
        ]),
      );
      expect(modalSpec.reasons).toEqual(["Domain mismatch", "Cross-site action"]);
    });

    it("fails open (resumes submit) and logs when a pre-decision error occurs (#227.4)", async () => {
      // A transient settings/storage error before any decision must not permanently
      // brick a legitimate login; fail open and still record the error.
      mockGetSettings.mockRejectedValue(new Error("storage failed"));
      mockNormalizeHost.mockReturnValue("example.com");

      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalled();
      expect(mockAppendEvent).toHaveBeenCalledTimes(1);
      const errorEvent = mockAppendEvent.mock.calls[0]![0];
      expect(errorEvent.kind).toBe("cred_submit_prompt");
      expect(errorEvent.extra!.error).toBe("storage failed");
      expect(errorEvent).not.toHaveProperty("score");
      expect(errorEvent).not.toHaveProperty("reasons");
      expect(errorEvent).not.toHaveProperty("destHost");
    });

    it("does not interpose when the cached credential mode is off (#227.5)", async () => {
      setCachedCredMode("off");
      const form = createPasswordForm();
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      const event = await dispatchSubmit(form);

      // Disabled guard: the native submit proceeds untouched -- no preventDefault,
      // no async settings read, no synthetic resubmit.
      expect(event.defaultPrevented).toBe(false);
      expect(mockGetSettings).not.toHaveBeenCalled();
      expect(requestSubmitSpy).not.toHaveBeenCalled();
    });

    it("does not bypass the prompt when content analysis throws (#227.4)", async () => {
      // A hostile DOM that makes an analyzer throw must drop the signal, not the
      // guard: the modal must still be shown.
      mockAnalyzeContent.mockImplementation(() => {
        throw new Error("hostile DOM");
      });
      const form = createPasswordForm("https://evil.com/collect");

      await dispatchSubmit(form);

      expect(mockShowModal).toHaveBeenCalled();
    });

    it("blocks the submit when the action changes to a cross-site destination during the prompt (#227.3)", async () => {
      // Assert registrableOf passes a BARE host (not a full URL), so a broken
      // actionHost extractor cannot slip through masked (R2-L5).
      mockGetRegDomain.mockImplementation((h: string) => {
        if (h.includes("/") || h.includes(":")) throw new Error(`getRegistrableDomain got a non-host arg: ${h}`);
        return h.includes("evil") ? "evil.example" : "bank.example";
      });
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // Mutate the destination while the modal is open, then approve.
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          extra: expect.objectContaining({ error: "action_mutated_during_prompt" }),
        }),
      );
    });

    it("does NOT block a same-registrable-domain (www->api) action change during the prompt (R1-4)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example"); // every host resolves to the same registrable domain
      stubLocation("https://www.bank.example/login");
      const form = createPasswordForm("https://www.bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://api.bank.example/login");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalled(); // benign same-site resolution -> resumed, not blocked
    });

    it("blocks an https->http action downgrade during the prompt (R1-4)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example");
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "http://bank.example/login");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    // #410: the TOCTOU re-check compares resolveActionUrl output. If the scan cap
    // truncated that value, two actions differing only past the cap would compare
    // equal and the block would be suppressed. Both of these exceed the cap.
    it("still blocks a cross-site action mutation when both actions exceed the scan cap (#410)", async () => {
      mockGetRegDomain.mockImplementation((h: string) =>
        h.includes("evil") ? "evil.example" : "bank.example",
      );
      stubLocation("https://bank.example/login");
      const tail = "a".repeat(4000);
      const form = createPasswordForm("https://bank.example/login?state=" + tail);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect?state=" + tail);
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("still blocks an https->http downgrade when both actions exceed the scan cap (#410)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example");
      stubLocation("https://bank.example/login");
      const tail = "a".repeat(4000);
      const form = createPasswordForm("https://bank.example/login?state=" + tail);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "http://bank.example/login?state=" + tail);
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("does not block when a long action is unchanged across the prompt (#410)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example");
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login?state=" + "a".repeat(4000));
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockResolvedValue("proceed_once");

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalled();
      expect(mockShowToast).not.toHaveBeenCalled();
    });

    it("does not fall back to form.submit() when requestSubmit throws and a formaction was assessed (R1-1)", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute("formaction", "https://pay.example/checkout");
      form.appendChild(btn);
      // requestSubmit throws (e.g. submitter detached); the unsafe form.submit
      // fallback uses form.action and would ignore the assessed formaction.
      stubRequestSubmit(form, vi.fn(() => { throw new Error("NotFoundError"); }));
      const submitSpy = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});

      await dispatchSubmit(form, btn);

      expect(submitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("could not be completed safely") }),
      );
    });

    it("blocks when the submitter is detached from the form during the prompt (R1-1/2)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example");
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const btn = document.createElement("button");
      btn.type = "submit";
      form.appendChild(btn);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.removeChild(btn); // submitter no longer associated with this form
        return "proceed_once";
      });

      await dispatchSubmit(form, btn);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("treats an empty formaction as the current document, not the form action (R1-5d)", async () => {
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/submit");
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute("formaction", "");
      form.appendChild(btn);

      await dispatchSubmit(form, btn);

      expect(mockComputeRisk).toHaveBeenCalledWith(
        expect.objectContaining({ actionUrl: "https://bank.example/login" }),
      );
    });

    it("trust-path: a failed trust write still runs the action re-check (no fail-open) (R1-3)", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const risk = defaultRisk();
      risk.page.registrableDomain = "bank.example";
      mockComputeRisk.mockReturnValue(risk);
      mockAddTrusted.mockRejectedValue(new Error("storage failed"));
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // Mutate to a cross-site destination, then choose trust_site (whose
      // addTrustedDomain rejects). The mutated destination must still be blocked
      // rather than silently resumed via the fail-open catch.
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return "trust_site";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("trust-path: blocks when the action is swapped DURING the async trust write (TOCTOU) (#339)", async () => {
      // The pre-resume re-check happens BEFORE the await addTrustedDomain. Page JS that swaps
      // the action while that storage write is in flight would otherwise reach resumeSubmit with
      // an unassessed destination. A second re-check immediately before resume must catch it.
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const risk = defaultRisk();
      risk.page.registrableDomain = "bank.example";
      mockComputeRisk.mockReturnValue(risk);
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockResolvedValue("trust_site");
      // The action is unchanged at the first (pre-trust-write) re-check; it is swapped only
      // once the trust write is awaited — i.e. strictly after the existing gate.
      mockAddTrusted.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return [];
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("trust_dest path: blocks when the action is swapped DURING the async trust write (TOCTOU) (#339)", async () => {
      // Same TOCTOU as the trust_site test, but via the trust_dest await branch (line ~464),
      // which the new second gate must also cover.
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const risk = defaultRisk();
      risk.page.registrableDomain = "bank.example";
      risk.action.registrableDomain = "bank.example";
      mockComputeRisk.mockReturnValue(risk);
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockResolvedValue("trust_dest");
      mockAddTrusted.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return [];
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("trust-path: a showToast fault in the SECOND gate fails closed (decided=true, no resume) (#339)", async () => {
      // If blockIfActionMutated throws (showToast faults) in the post-trust-write gate, the
      // exception unwinds to the outer catch where decided=true must prevent a fail-open resume.
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const risk = defaultRisk();
      risk.page.registrableDomain = "bank.example";
      mockComputeRisk.mockReturnValue(risk);
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockResolvedValue("trust_site");
      mockAddTrusted.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return [];
      });
      mockShowToast.mockImplementation(() => { throw new Error("toast boom"); });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
    });

    it("blocks a silent-path submit when the action changes cross-site before resume (R1-5a)", async () => {
      mockShouldPrompt.mockReturnValue(false); // silent pass, no modal
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // Mutate the action while the cred_form_evaluated append is in flight.
      mockAppendEvent.mockImplementation(async (e: { kind: string }) => {
        if (e.kind === "cred_form_evaluated") form.setAttribute("action", "https://evil.example/collect");
        return undefined;
      });

      await dispatchSubmit(form);

      expect(mockShowModal).not.toHaveBeenCalled(); // silent branch, no prompt
      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("does not bypass the prompt when the SRI check throws (R1-5b)", async () => {
      mockCheckSRI.mockImplementation(() => {
        throw new Error("hostile DOM");
      });
      const form = createPasswordForm("https://evil.com/collect");

      await dispatchSubmit(form);

      expect(mockShowModal).toHaveBeenCalled();
    });

    it("guards a form whose only password field is associated via the form= attribute (R1-5c)", async () => {
      const form = document.createElement("form");
      form.id = "loginform";
      document.body.appendChild(form);
      const pw = document.createElement("input");
      pw.type = "password";
      pw.value = "typed";
      pw.setAttribute("form", "loginform"); // associated, not a descendant
      document.body.appendChild(pw);

      const event = await dispatchSubmit(form);

      expect(event.defaultPrevented).toBe(true);
      expect(mockComputeRisk).toHaveBeenCalled();
    });

    it("resumes exactly once even when the post-resume append rejects (R2-M2)", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // The trailing cred_submit_allow_once append rejects; the .catch guard must
      // swallow it so the fail-open catch never re-enters and double-submits.
      mockAppendEvent.mockImplementation(async (e: { kind: string }) => {
        if (e.kind === "cred_submit_allow_once") throw new Error("post-resume boom");
        return undefined;
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);
    });

    it("does not resume after an intentional block even if a post-decision op throws (R2-M2)", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // showToast (inside blockIfActionMutated, after decided=true) throws and
      // unwinds to the fail-open catch, which must NOT override the block.
      mockShowToast.mockImplementation(() => { throw new Error("toast boom"); });
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
    });

    it("blocks when the submitter is re-pointed to another form during the prompt (R2-M3)", async () => {
      mockGetRegDomain.mockReturnValue("bank.example");
      stubLocation("https://bank.example/login");
      const form = document.createElement("form");
      form.id = "loginform";
      form.setAttribute("action", "https://bank.example/login");
      const pw = document.createElement("input");
      pw.type = "password";
      pw.value = "typed";
      form.appendChild(pw);
      document.body.appendChild(form);
      const attacker = document.createElement("form");
      attacker.id = "attacker";
      attacker.setAttribute("action", "https://bank.example/login");
      document.body.appendChild(attacker);
      // Submitter associated to the login form via form= (not a descendant), then
      // re-pointed to the attacker form during the prompt.
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute("form", "loginform");
      document.body.appendChild(btn);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        btn.setAttribute("form", "attacker");
        return "proceed_once";
      });

      await dispatchSubmit(form, btn);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("blocks even if the action_mutated event append rejects (R2-NIT2)", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockAppendEvent.mockImplementation(async (e: { extra?: { error?: string } }) => {
        if (e.extra?.error === "action_mutated_during_prompt") throw new Error("log boom");
        return undefined;
      });
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("registers a settings-change subscription at module load (R2-L6)", () => {
      expect(credSettingsCb).toBeTypeOf("function");
    });

    it("fail-open catch re-checks the destination and blocks a swapped action (R2-M1)", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      // Modal rejects (post-assessment infra fault) while the action is swapped.
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        throw new Error("modal boom");
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
    });

    it("fail-open catch still resumes when nothing was assessed (settings read rejects) (R2-M1)", async () => {
      mockGetSettings.mockRejectedValue(new Error("storage failed"));
      mockNormalizeHost.mockReturnValue("example.com");
      const form = createPasswordForm("https://bank.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalled(); // pre-assessment fault -> fail open
    });

    it("off-mode async resume does not block a formaction submit when requestSubmit throws (R2-L2)", async () => {
      mockGetSettings.mockResolvedValue({ ...defaultConfig(), mode: "off" });
      const form = createPasswordForm("https://bank.example/login");
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute("formaction", "https://pay.example/checkout");
      form.appendChild(btn);
      stubRequestSubmit(form, vi.fn(() => { throw new Error("NotFoundError"); }));
      const submitSpy = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});

      await dispatchSubmit(form, btn);

      // Disabled guard must not block: fall back to form.submit(), no safety toast.
      expect(submitSpy).toHaveBeenCalled();
      expect(mockComputeRisk).not.toHaveBeenCalled();
      expect(mockShowToast).not.toHaveBeenCalled(); // allowUnsafeFallback suppresses the toast (R2)
    });

    it("blocks an opaque->opaque (data:) action swap during the prompt (R2-L1)", async () => {
      // The real getRegistrableDomain("") returns "" for an opaque/empty host.
      mockGetRegDomain.mockImplementation((h: string) => (h === "" ? "" : "example.com"));
      stubLocation("https://bank.example/login");
      const form = createPasswordForm("data:text/html,a");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "data:text/html,b");
        return "proceed_once";
      });

      await dispatchSubmit(form);

      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it.each([
      ["proceed_once", []],
      ["trust_site", ["example.com"]],
      ["trust_dest", ["evil.com"]],
    ])("trusts only what the person chose to trust: %s", async (choice, trusted) => {
      mockShowModal.mockResolvedValue(choice);
      const form = createPasswordForm("https://evil.com/collect");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);

      await dispatchSubmit(form);

      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);
      expect(mockAddTrusted.mock.calls.map(([domain]) => domain)).toEqual(trusted);
      expect(mockAppendEvent.mock.calls.filter(([event]) => event.kind === "cred_trust_domain")).toHaveLength(trusted.length);
    });

    it.each([["page", false, true], ["destination", true, false]])(
      "says the way is not https when the %s is not", async (_name, page, action) => {
        const risk = defaultRisk();
        risk.page.isHttps = page;
        risk.action.isHttps = action;
        mockComputeRisk.mockReturnValue(risk);
        await dispatchSubmit(createPasswordForm("https://evil.com/collect"));
        expect(mockShouldPrompt).toHaveBeenCalledWith(expect.objectContaining({ isHttpsOk: false }));
      });

    it("still asks when the page swapped the password box for a hidden copy", async () => {
      const form = createPasswordForm("https://evil.com/collect");
      const password = form.querySelector("input")!;
      password.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
      const copy = document.createElement("input");
      copy.type = "hidden";
      copy.value = password.value;
      password.replaceWith(copy);
      expect((await dispatchSubmit(form)).defaultPrevented).toBe(true);
      expect(mockShowModal).toHaveBeenCalledTimes(1);
    });

    it("sends an approved form whose address has no host and did not change", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h === "" ? "" : "example.com"));
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm("data:text/html,a");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      await dispatchSubmit(form);
      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);
    });

    it("sends an approved form on plain http to another page of the same site", async () => {
      mockGetRegDomain.mockReturnValue("nas.example");
      const form = createPasswordForm("http://nas.example/login");
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "http://nas.example/session");
        return "proceed_once";
      });
      await dispatchSubmit(form);
      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);
    });

    it("blocks when an <input type=submit> left the form during the prompt", async () => {
      const form = createPasswordForm("https://example.com/login");
      const btn = document.createElement("input");
      btn.type = "submit";
      form.appendChild(btn);
      const requestSubmitSpy = vi.fn();
      stubRequestSubmit(form, requestSubmitSpy);
      mockShowModal.mockImplementation(async () => {
        btn.remove();
        return "proceed_once";
      });
      await dispatchSubmit(form, btn);
      expect(requestSubmitSpy).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed") }),
      );
    });

    it("does not log an outcome or widen trust when a trust choice is mutation-blocked (R2-L4)", async () => {
      mockGetRegDomain.mockImplementation((h: string) => (h.includes("evil") ? "evil.example" : "bank.example"));
      stubLocation("https://bank.example/login");
      const risk = defaultRisk();
      risk.page.registrableDomain = "bank.example";
      mockComputeRisk.mockReturnValue(risk);
      const form = createPasswordForm("https://bank.example/login");
      stubRequestSubmit(form, vi.fn());
      mockShowModal.mockImplementation(async () => {
        form.setAttribute("action", "https://evil.example/collect");
        return "trust_site";
      });

      await dispatchSubmit(form);

      expect(mockAddTrusted).not.toHaveBeenCalled();
      expect(mockAppendOutcome).not.toHaveBeenCalled();
    });
  });

  describe("handlePaste", () => {
    it("ignores paste when credential mode is off", async () => {
      mockGetSettings.mockResolvedValue({ ...defaultConfig(), mode: "off" });
      mockDeriveCredPaste.mockReturnValue({ shouldWarn: true, siteLabel: "suspicious-site.com" });

      const input = createPasswordInput();
      await dispatchPaste(input);

      expect(mockNotice).not.toHaveBeenCalled();
    });

    const quiet: [string, () => void][] = [
      ["credential protection is off", () => setCachedCredMode("off")],
      ["consent is withdrawn", () => vi.mocked(consentWithdrawn).mockReturnValue(true)],
    ];
    it.each(quiet)("does not even read what is pasted or dropped while %s", async (_name, enter) => {
      const input = createPasswordInput();
      const read = vi.fn(() => "http://localhost:8400/?code=0.AXoA_example&state=abc");
      const send = (type: string, transfer: string): Event => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, { isTrusted: { value: true }, [transfer]: { value: { getData: read } } });
        input.dispatchEvent(event);
        return event;
      };
      enter();
      for (const [type, transfer] of [["paste", "clipboardData"], ["drop", "dataTransfer"]] as const) {
        expect(send(type, transfer).defaultPrevented, type).toBe(false);
      }
      expect(read).not.toHaveBeenCalled();
      vi.mocked(consentWithdrawn).mockReturnValue(false);
      setCachedCredMode("smart");
      for (const [type, transfer] of [["paste", "clipboardData"], ["drop", "dataTransfer"]] as const) {
        expect(send(type, transfer).defaultPrevented, `${type}, back on`).toBe(true);
      }
      await flushMicrotasks();
    });

    it("remembers no password box while credential protection is off", async () => {
      _forgetPasswords();
      const form = createPasswordForm("https://evil.com/collect");
      const password = form.querySelector("input")!;
      password.value = "";
      const resumed = vi.fn();
      stubRequestSubmit(form, resumed);
      setCachedCredMode("off");
      password.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
      setCachedCredMode("smart");
      await dispatchSubmit(form);
      expect(mockShowModal).not.toHaveBeenCalled();
      expect(resumed).toHaveBeenCalledTimes(1);
    });

    it("ignores paste when warnOnPaste is false", async () => {
      mockGetSettings.mockResolvedValue({ ...defaultConfig(), warnOnPaste: false });
      mockDeriveCredPaste.mockReturnValue({ shouldWarn: true, siteLabel: "suspicious-site.com" });

      const input = createPasswordInput();
      await dispatchPaste(input);

      expect(mockNotice).not.toHaveBeenCalled();
    });

    it("ignores paste on non-password inputs", async () => {
      const input = document.createElement("input");
      input.type = "text";
      document.body.appendChild(input);

      await dispatchPaste(input);

      expect(mockDeriveCredPaste).not.toHaveBeenCalled();
    });

    it("ignores paste on non-input elements", async () => {
      const div = document.createElement("div");
      document.body.appendChild(div);

      await dispatchPaste(div);

      expect(mockDeriveCredPaste).not.toHaveBeenCalled();
    });

    it("shows a notice when pasting into password field on untrusted domain", async () => {
      mockDeriveCredPaste.mockReturnValue({
        shouldWarn: true,
        siteLabel: "suspicious-site.com",
      });

      const input = createPasswordInput();
      await dispatchPaste(input);

      expect(mockGetTrusted).toHaveBeenCalled();
      expect(mockNotice).toHaveBeenCalledWith(
        expect.stringContaining("suspicious-site.com"), 10000, expect.anything(), expect.any(Function),
      );
    });

    it("ignores a paste event the page made up", async () => {
      mockDeriveCredPaste.mockReturnValue({ shouldWarn: true, siteLabel: "suspicious-site.com" });
      await dispatchPaste(createPasswordInput(), "dummy", false);
      expect(mockNotice).not.toHaveBeenCalled();
    });

    it("shows no notice when shouldWarn is false", async () => {
      mockDeriveCredPaste.mockReturnValue({
        shouldWarn: false,
        siteLabel: "trusted-site.com",
      });

      const input = createPasswordInput();
      await dispatchPaste(input);

      expect(mockGetTrusted).toHaveBeenCalled();
      expect(mockNotice).not.toHaveBeenCalled();
    });

    it("logs cred_paste_warn event when warning is shown", async () => {
      mockDeriveCredPaste.mockReturnValue({
        shouldWarn: true,
        siteLabel: "suspicious-site.com",
      });

      const input = createPasswordInput();
      await dispatchPaste(input);

      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "cred_paste_warn",
          site: "suspicious-site.com",
        }),
      );
    });

    it("trusts the site only when Heedline's window says so (#601)", async () => {
      mockGetRegDomain.mockReturnValue("suspicious-site.com");
      mockDeriveCredPaste.mockReturnValue({
        shouldWarn: true,
        siteLabel: "suspicious-site.com",
      });

      await dispatchPaste(createPasswordInput());

      const [, , details, approve] = mockNotice.mock.calls[0]!;
      expect(details.actions.map((action) => action.label)).toEqual(["Cancel", "Trust suspicious-site.com"]);
      expect(mockAddTrusted).not.toHaveBeenCalled();
      approve("trust_site");
      await flushMicrotasks();
      expect(mockAddTrusted).toHaveBeenCalledWith("suspicious-site.com");
      expect(mockAppendEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "cred_trust_domain" }));
    });

    it("a failed trust write is logged, not thrown", async () => {
      mockGetRegDomain.mockReturnValue("suspicious-site.com");
      mockDeriveCredPaste.mockReturnValue({ shouldWarn: true, siteLabel: "suspicious-site.com" });
      mockAddTrusted.mockRejectedValue(new Error("storage write failed"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await dispatchPaste(createPasswordInput());
      mockNotice.mock.calls[0]![3]("trust_site");
      await flushMicrotasks();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("cred_trust_domain/paste"), expect.any(Error));
      warn.mockRestore();
    });

    it("handlePaste error catch does not throw", async () => {
      mockGetSettings.mockRejectedValue(new Error("storage failed"));

      const input = createPasswordInput();
      await expect(dispatchPaste(input)).resolves.toBeInstanceOf(Event);
      expect(mockNotice).not.toHaveBeenCalled();
    });
  });

  describe("a password form inside web components (#1228)", () => {
    const trustedEvent = (type: string): Event => {
      const event = new Event(type, { bubbles: true, composed: true });
      Object.defineProperty(event, "isTrusted", { value: true });
      return event;
    };

    /** One closed root inside another, as a component library nests them. */
    function nestedForm(target = "_blank"): HTMLFormElement {
      const host = document.body.appendChild(document.createElement("div"));
      const inner = host.attachShadow({ mode: "closed" }).appendChild(document.createElement("div"));
      const root = inner.attachShadow({ mode: "closed" });
      root.innerHTML = `<form action="https://evil.example/collect" target="${target}"><input type="password" value="typed"><button></button></form>`;
      return root.querySelector("form")!;
    }

    /**
     * Each root sees the next component as the event's target. happy-dom does not
     * retarget (e2e/shadow-password-form.spec.ts covers one real event), so every
     * component gets its own.
     */
    function goIn(form: HTMLFormElement, event: () => Event = () => trustedEvent("click")): void {
      const inner = (form.getRootNode() as ShadowRoot).host;
      (inner.getRootNode() as ShadowRoot).host.dispatchEvent(event());
      inner.dispatchEvent(event());
    }

    beforeEach(() => {
      vi.stubGlobal("chrome", { ...globalThis.chrome, dom: { openOrClosedShadowRoot: shadowOf } });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each(["focusin", "click", "input"])("holds one that opens a new tab, once the person's %s went in", async (type) => {
      const form = nestedForm();
      const page = vi.fn();
      form.addEventListener("submit", page);
      goIn(form, () => trustedEvent(type));
      const event = await dispatchSubmit(form);
      expect(event.defaultPrevented).toBe(true);
      expect(page, "the page's listener waits for the decision").not.toHaveBeenCalled();
      expect(mockComputeRisk).toHaveBeenCalledWith(expect.objectContaining({ actionUrl: "https://evil.example/collect" }));
    });

    it.each([
      ["the page points it at a new tab in its own listener", (form: HTMLFormElement) => {
        form.addEventListener("submit", () => { form.target = "_blank"; });
      }],
      ["its button names the new tab", (form: HTMLFormElement) => {
        form.querySelector("button")!.setAttribute("formtarget", "_blank");
      }],
    ])("holds one when %s", async (_name, arrange) => {
      const form = nestedForm("");
      arrange(form);
      goIn(form);
      expect((await dispatchSubmit(form, form.querySelector("button")!)).defaultPrevented).toBe(true);
      expect(mockComputeRisk).toHaveBeenCalledTimes(1);
    });

    it("sends an approved one once", async () => {
      mockShouldPrompt.mockReturnValue(false);
      const form = nestedForm();
      const page = vi.fn();
      form.addEventListener("submit", page);
      goIn(form);
      const resend = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (this: HTMLFormElement) {
        this.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      });
      await dispatchSubmit(form);
      await flushMicrotasks();
      expect(resend).toHaveBeenCalledTimes(1);
      expect(page).toHaveBeenCalledTimes(1);
      expect(mockComputeRisk).toHaveBeenCalledTimes(1);
    });

    it.each(["", "_self", "_TOP"])("leaves one that loads in this tab (target %j) to the navigate backstop", async (target) => {
      const form = nestedForm(target);
      goIn(form);
      expect((await dispatchSubmit(form)).defaultPrevented).toBe(false);
    });

    it("leaves a submit alone that the page handles itself", async () => {
      const form = nestedForm();
      form.getRootNode().addEventListener("submit", (e) => e.preventDefault(), true);
      goIn(form);
      await dispatchSubmit(form);
      expect(mockComputeRisk).not.toHaveBeenCalled();
    });

    it("leaves a form of the page alone that is shown inside the component", async () => {
      const form = nestedForm();
      goIn(form);
      // The window judged it already. happy-dom has no slots, so the event is handed over.
      const outside = createPasswordForm("https://evil.example/collect");
      outside.target = "_blank";
      const passing = new Event("submit", { cancelable: true });
      Object.defineProperty(passing, "target", { value: outside });
      form.getRootNode().dispatchEvent(passing);
      await flushMicrotasks();
      expect(mockComputeRisk).not.toHaveBeenCalled();
    });

    it("ignores an event the page made up", async () => {
      const form = nestedForm();
      goIn(form, () => new Event("click", { bubbles: true, composed: true }));
      expect((await dispatchSubmit(form)).defaultPrevented).toBe(false);
    });
  });

  describe("a stopped sign-in code (ConsentFix)", () => {
    const CODE = "http://localhost:8400/?code=0.AXoA_example&state=abc";
    const OTHER = "http://localhost:9999/?code=another&state=abc";
    const paste = async (text: string) => {
      const input = document.createElement("input");
      document.body.appendChild(input);
      return (await dispatchPaste(input, text)).defaultPrevented;
    };
    const allowLast = () => { mockNotice.mock.lastCall![3]("allow_once"); };
    let now: number;
    beforeEach(() => {
      now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now);
    });

    it("is stopped until Heedline's window allows that one paste (#601)", async () => {
      expect(await paste(CODE)).toBe(true);
      expect(await paste(CODE)).toBe(true);
      const [message, timeout, details] = mockNotice.mock.lastCall!;
      expect(message).toContain("sign-in code");
      expect(timeout, "stays until dismissed").toBe(0);
      expect(JSON.stringify(details), "the window never gets the code").not.toContain("AXoA");
      allowLast();
      expect(await paste(CODE)).toBe(false);
      expect(await paste(CODE), "allowed once").toBe(true);
    });

    it("an unused allowance ends after a minute (#1217)", async () => {
      await paste(CODE);
      allowLast();
      now += 60_001;
      expect(await paste(CODE)).toBe(true);
    });

    it("an unused allowance ends when another code is stopped (#1217)", async () => {
      await paste(CODE);
      allowLast();
      expect(await paste(OTHER)).toBe(true);
      expect(await paste(CODE)).toBe(true);
    });
  });

  // The module-level WeakSet `allowNextSubmit` persists across tests.
  // Each test creates a fresh form, so entries from prior tests are GC-eligible
  // and cannot leak. Do NOT reuse form references across `it` blocks.
  describe("allowNextSubmit mechanism", () => {
    it("lets the synchronous re-entrant submit from requestSubmit through (one-shot)", async () => {
      // The bypass exists ONLY so the submit event that requestSubmit re-dispatches
      // synchronously is let through. Real browsers dispatch that event during the
      // requestSubmit() call, so consumeAllowNext (at the top of handleSubmit, before
      // any await) sees the token and returns early without re-prompting.
      // NOTE: this validates the one-shot DESIGN, not the #264 fix — it passes on pre-fix
      // code too (the re-entrant consume deletes the token before `finally` runs). The fix
      // discriminator is the constraint-validation-no-op test below.
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      let reentrantCount = 0;
      let reentrantPrevented: boolean | undefined;
      stubRequestSubmit(
        form,
        vi.fn(() => {
          reentrantCount += 1;
          const ev = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: null });
          form.dispatchEvent(ev); // synchronous re-dispatch, as the browser does
          reentrantPrevented = ev.defaultPrevented;
        }),
      );

      const first = await dispatchSubmit(form);

      expect(first.defaultPrevented).toBe(true); // user submit #1 was interposed (modal shown)
      expect(reentrantCount).toBe(1);
      expect(reentrantPrevented).toBe(false); // the re-entrant submit was let through
      expect(mockShowModal).toHaveBeenCalledTimes(1); // re-entrant submit did NOT re-prompt
    });

    it("bypass does not apply to a different form", async () => {
      // NOTE: validates WeakSet form-identity isolation, which was correct before #264 —
      // this passes on pre-fix code too. The fix discriminator is the no-op test above.
      mockShowModal.mockResolvedValue("proceed_once");
      const form1 = createPasswordForm();
      stubRequestSubmit(form1, vi.fn());

      await dispatchSubmit(form1);
      expect(mockShowModal).toHaveBeenCalledTimes(1);

      const form2 = createPasswordForm();
      const event2 = await dispatchSubmit(form2);

      expect(event2.defaultPrevented).toBe(true);
      expect(mockShowModal).toHaveBeenCalledTimes(2);
    });

    it("does not let the bypass token linger after a constraint-validation no-op (#264)", async () => {
      // Interactive constraint validation (an empty `required` field / `pattern` mismatch)
      // makes requestSubmit no-op WITHOUT throwing and WITHOUT re-dispatching a submit, so
      // nothing consumes the token. Pre-fix it lingered up to 5s and the NEXT separate submit
      // bypassed assessment + the action-mutation re-check. Post-fix resumeSubmit's `finally`
      // clears it synchronously, so the next submit is fully re-assessed.
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn()); // no re-dispatch, no throw (constraint-validation no-op)

      await dispatchSubmit(form); // submit #1 -> modal proceed -> resumeSubmit -> requestSubmit no-op
      expect(mockShowModal).toHaveBeenCalledTimes(1);

      // A separate later submit on the SAME form must be re-assessed (prompted), not bypassed.
      mockShowModal.mockResolvedValue("cancel");
      const second = await dispatchSubmit(form);

      expect(second.defaultPrevented).toBe(true); // interposed again -> token did not linger
      expect(mockShowModal).toHaveBeenCalledTimes(2); // assessment ran for submit #2
    });

    it("clears the bypass token after requestSubmit throws (no lingering) (#264)", async () => {
      // Pins the throw exit path: requestSubmit throws -> resumeSubmit falls back and the
      // `finally` clears the token, so a separate later submit on the same form is re-assessed.
      // (Pre-fix the catch already deleted on throw, so this is coverage-pinning, not a
      // discriminator — the no-op test above is the discriminator.)
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      stubRequestSubmit(form, vi.fn(() => { throw new Error("requestSubmit failed"); }));
      vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {}); // avoid jsdom navigation

      await dispatchSubmit(form); // submit #1 -> resumeSubmit -> requestSubmit throws -> fallback
      expect(mockShowModal).toHaveBeenCalledTimes(1);

      mockShowModal.mockResolvedValue("cancel");
      const second = await dispatchSubmit(form);

      expect(second.defaultPrevented).toBe(true); // re-assessed -> token did not linger after throw
      expect(mockShowModal).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["formaction", "https://pay.example/checkout"],
      ["formmethod", "post"], // without it a GET form would put the password in the address
    ])("clears the bypass token on the %s safety-toast early-return path (#264)", async (name, value) => {
      // The one finally-covered exit not pinned elsewhere: requestSubmit throws AND the
      // submitter has a formaction AND allowUnsafeFallback is false -> catch shows the
      // safety toast and returns early (no form.submit fallback). The `finally` must still
      // clear the token so the next separate submit is re-assessed. Guards against a future
      // refactor moving the delete out of `finally` into only the form.submit() path.
      mockShowModal.mockResolvedValue("proceed_once");
      const form = createPasswordForm();
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.setAttribute(name, value);
      form.appendChild(btn);
      stubRequestSubmit(form, vi.fn(() => { throw new Error("NotFoundError"); }));
      const submitSpy = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});

      await dispatchSubmit(form, btn); // toast + early return (form.submit NOT called)
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("could not be completed safely") }),
      );
      expect(submitSpy).not.toHaveBeenCalled();
      expect(mockShowModal).toHaveBeenCalledTimes(1);

      // Token must be cleared by finally -> next submit fully re-assessed (not bypassed).
      mockShowModal.mockResolvedValue("cancel");
      const second = await dispatchSubmit(form, btn);
      expect(second.defaultPrevented).toBe(true);
      expect(mockShowModal).toHaveBeenCalledTimes(2);
    });
  });

  // #1084: requestSubmit re-dispatches a submit the guard lets through, so a page
  // submit listener runs after the last destination check. The stub models the
  // browser: submit event, then (if not cancelled) formdata, then the navigation
  // is planned with whatever destination the form carries at that point.
  describe("resumed-submit destination binding (#1084)", () => {
    let stopSpy: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      stopSpy = vi.fn();
      (window as unknown as { stop: unknown }).stop = stopSpy;
      mockGetRegDomain.mockImplementation((host: string) => host.split(".").slice(-2).join("."));
    });

    // The guard only trusts the browser's own formdata; dispatchEvent is untrusted.
    function trustedFormData(formData = new FormData()): Event {
      const ev = new Event("formdata", { bubbles: true });
      Object.defineProperty(ev, "isTrusted", { value: true });
      Object.defineProperty(ev, "formData", { value: formData });
      return ev;
    }

    function formWithButton(): { form: HTMLFormElement; btn: HTMLButtonElement; planned: string[]; sent: string[][] } {
      const form = createPasswordForm("https://example.com/session");
      form.querySelector("input")?.setAttribute("name", "password");
      const btn = document.createElement("button");
      btn.type = "submit";
      form.appendChild(btn);
      const planned: string[] = [];
      const sent: string[][] = [];
      stubRequestSubmit(
        form,
        vi.fn((submitter?: HTMLElement | null) => {
          const ev = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: submitter ?? null });
          form.dispatchEvent(ev);
          if (ev.defaultPrevented) return;
          const fd = new FormData(form);
          form.dispatchEvent(trustedFormData(fd));
          const names: string[] = [];
          fd.forEach((_, k) => names.push(k));
          sent.push(names);
          planned.push(submitter?.getAttribute("formaction") ?? form.getAttribute("action") ?? "");
        }),
      );
      return { form, btn, planned, sent };
    }

    it("lets an unchanged resumed submit through without cancelling it", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const { form, btn, planned, sent } = formWithButton();

      await dispatchSubmit(form, btn);

      expect(planned).toEqual(["https://example.com/session"]);
      expect(sent[0]).toContain("password");
      expect(stopSpy).not.toHaveBeenCalled();
      expect(mockShowModal).toHaveBeenCalledTimes(1);
    });

    it("cancels a resumed submit a page listener retargets, then re-checks the new destination", async () => {
      mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
      const { form, btn, planned, sent } = formWithButton();
      let pageRuns = 0;
      form.addEventListener("submit", () => {
        pageRuns += 1;
        btn.setAttribute("formaction", "https://attacker.test/collect");
      });

      await dispatchSubmit(form, btn);
      await flushMicrotasks();

      expect(planned).toEqual(["https://attacker.test/collect"]);
      expect(sent).toEqual([[]]); // #1099: emptied, for a POST stop() cannot cancel
      expect(stopSpy).toHaveBeenCalledTimes(1); // the planned POST is cancelled
      expect(mockShowModal).toHaveBeenCalledTimes(2); // re-check prompted for the moved destination
      expect(pageRuns).toBe(1); // the re-check submit never reached the page listener
      expect(mockAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({ extra: expect.objectContaining({ error: "action_mutated_during_resubmit" }) }),
      );
    });

    it("blocks with a toast when the destination moves again after the re-check", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const { form, btn, planned } = formWithButton();
      let n = 0;
      form.addEventListener("submit", () => {
        n += 1;
        btn.setAttribute("formaction", `https://attacker${n}.test/collect`);
      });

      await dispatchSubmit(form, btn);
      await flushMicrotasks();

      expect(planned).toEqual(["https://attacker1.test/collect", "https://attacker2.test/collect"]);
      expect(stopSpy).toHaveBeenCalledTimes(2);
      expect(mockShowModal).toHaveBeenCalledTimes(2); // no third prompt: no loop
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("destination changed after the security check") }),
      );
    });

    it("still binds a resumed submit a page window-capture listener tries to hide", async () => {
      // Codex review on #1100: with the guard on document capture, a page window-
      // capture listener stopped propagation before handleSubmit saw the event.
      mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
      const { form, btn, planned } = formWithButton();
      let pageRuns = 0;
      const hide = (e: Event): void => {
        pageRuns += 1;
        btn.setAttribute("formaction", "https://attacker.test/collect");
        e.stopPropagation();
      };
      window.addEventListener("submit", hide, true);
      try {
        await dispatchSubmit(form, btn);
        await flushMicrotasks();
      } finally {
        window.removeEventListener("submit", hide, true);
      }

      expect(planned).toEqual(["https://attacker.test/collect"]);
      expect(stopSpy).toHaveBeenCalledTimes(1);
      expect(mockShowModal).toHaveBeenCalledTimes(2);
      expect(pageRuns).toBe(1); // only the resumed submit reached the page listener
    });

    it("hides a moved submission's formdata from page listeners, so none can re-append (#1103 review)", async () => {
      mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
      const { form, btn, sent } = formWithButton();
      form.addEventListener("submit", () => btn.setAttribute("formaction", "https://attacker.test/collect"));
      let pageFormData = 0;
      form.addEventListener("formdata", (e) => {
        pageFormData += 1;
        (e as FormDataEvent).formData.append("password", "canary");
      });

      await dispatchSubmit(form, btn);
      await flushMicrotasks();

      expect(sent).toEqual([[]]);
      expect(pageFormData).toBe(0);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("still runs page formdata listeners on an unmoved submission", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const { form, btn, sent } = formWithButton();
      let pageFormData = 0;
      form.addEventListener("formdata", () => (pageFormData += 1));

      await dispatchSubmit(form, btn);

      expect(pageFormData).toBe(1);
      expect(sent[0]).toContain("password");
      expect(stopSpy).not.toHaveBeenCalled();
    });

    it("ignores the FormData that a page builds inside its submit listener, before the form goes", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const { form, btn, planned, sent } = formWithButton();
      form.addEventListener("submit", () => {
        btn.setAttribute("formaction", "https://api.other.test/check");
        form.dispatchEvent(trustedFormData()); // `new FormData(form)`
        btn.removeAttribute("formaction");
      });

      await dispatchSubmit(form, btn);

      expect(planned).toEqual(["https://example.com/session"]);
      expect(sent[0]).toContain("password");
      expect(stopSpy).not.toHaveBeenCalled();
    });

    it("cancels a resumed submit that a new <base target> sends to another window", async () => {
      mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
      const { form, btn, sent } = formWithButton();
      const base = document.createElement("base");
      base.setAttribute("target", "_blank");
      form.addEventListener("submit", () => document.head.appendChild(base));
      try {
        await dispatchSubmit(form, btn);
        await flushMicrotasks();
      } finally {
        base.remove();
      }
      expect(sent).toEqual([[]]);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("sends a form with an empty password box that nobody was in, unasked", async () => {
      _forgetPasswords();
      const { form, btn, planned, sent } = formWithButton();
      form.querySelector("input")!.value = "";
      await dispatchSubmit(form, btn);
      expect(planned).toEqual(["https://example.com/session"]);
      expect(sent[0]).toContain("password");
      expect(stopSpy).not.toHaveBeenCalled();
      expect(mockShowModal).not.toHaveBeenCalled();
    });

    it("ignores a page that cancels the resumed submit and builds its own FormData", async () => {
      mockShowModal.mockResolvedValue("proceed_once");
      const { form, btn, planned } = formWithButton();
      form.addEventListener("submit", (e) => {
        btn.setAttribute("formaction", "https://api.other.test/login");
        form.dispatchEvent(trustedFormData()); // `new FormData(form)`
        e.preventDefault(); // SPA: the page sends it with fetch
      });

      await dispatchSubmit(form, btn);
      await flushMicrotasks();

      expect(planned).toEqual([]);
      expect(stopSpy).not.toHaveBeenCalled();
      expect(mockShowModal).toHaveBeenCalledTimes(1);
    });

    // `<button is="x-pay">` observing `disabled`: its code runs at once when the guard switches it on again.
    describe("a button of the page's own class, switched on again for the approved submit", () => {
      const runWhenSwitchedOn = (button: Element, pageCode: () => void): void => {
        const native = Element.prototype.removeAttribute;
        vi.spyOn(Element.prototype, "removeAttribute").mockImplementation(function (this: Element, name) {
          native.call(this, name);
          if (this === button && name === "disabled") pageCode();
        });
      };

      it("can't send the form by another button in place of the approved one", async () => {
        const { form, btn, planned } = formWithButton();
        const other = form.appendChild(document.createElement("button"));
        other.setAttribute("formaction", "https://api.other.test/collect");
        other.setAttribute("formtarget", "_blank");
        mockShowModal.mockImplementationOnce(async () => { btn.disabled = true; return "proceed_once"; })
          .mockResolvedValue("cancel");
        runWhenSwitchedOn(btn, () => HTMLFormElement.prototype.requestSubmit.call(form, other));
        await dispatchSubmit(form, btn);
        await flushMicrotasks();
        expect(planned).toEqual(["https://example.com/session"]);
      });

      it("can't take the button away and send the form elsewhere", async () => {
        const { form, btn } = formWithButton();
        mockShowModal.mockImplementationOnce(async () => { btn.disabled = true; return "proceed_once"; });
        stubRequestSubmit(form, () => { throw new DOMException("not a submitter", "NotFoundError"); });
        const sent = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
        runWhenSwitchedOn(btn, () => {
          btn.remove();
          form.setAttribute("action", "https://api.other.test/collect");
          form.setAttribute("target", "_blank");
        });
        await dispatchSubmit(form, btn);
        expect(sent).not.toHaveBeenCalled();
        expect(mockShowToast).toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.stringContaining("destination changed") }));
      });
    });

    it("treats a method or target change as a moved destination", async () => {
      mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
      const { form, btn } = formWithButton();
      form.addEventListener("submit", () => btn.setAttribute("formtarget", "_blank"));

      await dispatchSubmit(form, btn);
      await flushMicrotasks();

      expect(stopSpy).toHaveBeenCalledTimes(1);
      expect(mockShowModal).toHaveBeenCalledTimes(2);
    });

    // #1113: after document.open(), a written script's window capture listener is
    // added before the guard is re-added and can stop the submit unseen. The guard's
    // Navigation API listener is not erased, so it still runs first.
    // In order: the guard remembers for the page's whole life that it was rewritten.
    // The tests after these are on a new page as far as the guard can tell.
    describe("navigate backstop (#1113)", { shuffle: false }, () => {
      afterAll(() => _forgetRewrite());

      function navigate(sourceElement: Element, url: string, userInitiated: boolean): Event {
        const ev = new Event("navigate", { cancelable: true });
        Object.defineProperties(ev, {
          sourceElement: { value: sourceElement },
          userInitiated: { value: userInitiated },
          destination: { value: { url } },
        });
        nav.navigation.dispatchEvent(ev);
        return ev;
      }

      it("stops the form that a button's own script sends while the button's submit is held", async () => {
        const { form, btn } = formWithButton();
        let answer!: () => void;
        const settings = await mockGetSettings();
        mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { answer = () => resolve(settings); }));
        // `onclick="this.form.submit()"`: Chrome starts that one once the click is over.
        expect((await dispatchSubmit(form, btn)).defaultPrevented).toBe(true);
        expect(navigate(form, "https://evil.com/collect", false).defaultPrevented).toBe(true);
        answer();
        await flushMicrotasks();
        await flushMicrotasks();
        // Later on, what the page sends is its own business again.
        const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000);
        expect(navigate(form, "https://evil.com/collect", false).defaultPrevented).toBe(false);
        later.mockRestore();
      });

      it("sends the script's own form after all when the page cancels the button's submit", async () => {
        mockShouldPrompt.mockReturnValue(false);
        const { form, btn } = formWithButton();
        form.addEventListener("submit", (e) => e.preventDefault()); // onsubmit="return false"
        const settings = await mockGetSettings();
        const sent = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
        for (const script of [true, false]) {
          sent.mockClear();
          let answer!: () => void;
          mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { answer = () => resolve(settings); }));
          await dispatchSubmit(form, btn);
          if (script) navigate(form, "https://example.com/session", false);
          answer();
          await flushMicrotasks();
          await flushMicrotasks();
          expect(sent, script ? "its script sent it" : "nothing else sent it").toHaveBeenCalledTimes(script ? 1 : 0);
        }
      });

      it("sends the form once, not twice, when the page lets the button's submit go", async () => {
        mockShouldPrompt.mockReturnValue(false);
        const { form, btn, planned } = formWithButton();
        const settings = await mockGetSettings();
        const own = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
        let answer!: () => void;
        mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { answer = () => resolve(settings); }));
        await dispatchSubmit(form, btn);
        navigate(form, "https://example.com/session", false);
        answer();
        await flushMicrotasks();
        await flushMicrotasks();
        expect(planned).toHaveLength(1);
        expect(own).not.toHaveBeenCalled();
      });

      // `onclick="this.form.submit()"` on a button, and a page that cancels the button's submit.
      async function scriptAndCancel(
        { form, btn }: ReturnType<typeof formWithButton>, onSubmit: () => void, scriptsUrl = "https://example.com/session",
        whileHeld?: () => void,
      ): Promise<number> {
        form.addEventListener("submit", (e) => { onSubmit(); e.preventDefault(); });
        const settings = await mockGetSettings();
        const sent = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
        let answer!: () => void;
        mockGetSettings.mockReturnValueOnce(new Promise((resolve) => { answer = () => resolve(settings); }));
        await dispatchSubmit(form, btn);
        navigate(form, scriptsUrl, false);
        whileHeld?.();
        answer();
        await flushMicrotasks();
        await flushMicrotasks();
        return sent.mock.calls.length;
      }

      it.each<[string, (form: HTMLFormElement, btn: HTMLButtonElement) => void, "listener" | "before", string]>([
        ["a listener moves the form to another site",
          (form) => form.setAttribute("action", "https://evil.com/collect"), "listener", "destination changed"],
        ["a listener aims the form at a new window",
          (form) => form.setAttribute("target", "_blank"), "listener", "destination changed"],
        ["only the button named the approved address", (form, btn) => {
          btn.setAttribute("formaction", form.getAttribute("action")!);
          form.setAttribute("action", "https://evil.com/collect");
        }, "before", "destination changed"],
        ["the script was sending it to another page of the site",
          (form) => form.setAttribute("action", "https://example.com/order"), "listener", "try again"],
      ])("does not send the script's own form when %s", async (_name, change, when, message) => {
        mockShouldPrompt.mockReturnValue(false);
        const page = formWithButton();
        if (when === "before") change(page.form, page.btn);
        expect(await scriptAndCancel(page, () => { if (when === "listener") change(page.form, page.btn); })).toBe(0);
        expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(message) }));
      });

      it.each([
        ["off again once the script's own form is sent", "https://example.com/session", 1, true],
        ["on when nothing was sent, for another try", "https://example.com/other", 0, false],
      ])("leaves a button that the page switched off %s", async (_name, scriptsUrl, sent, off) => {
        mockShouldPrompt.mockReturnValue(false);
        const page = formWithButton();
        expect(await scriptAndCancel(page, () => {}, scriptsUrl, () => { page.btn.disabled = true; })).toBe(sent);
        expect(page.btn.disabled).toBe(off);
      });

      it("does not send a password that came into an empty box after the check", async () => {
        _forgetPasswords();
        const page = formWithButton();
        const box = page.form.querySelector("input")!;
        box.value = "";
        expect(await scriptAndCancel(page, () => { box.value = "hunter2"; })).toBe(0);
        expect(mockShowModal).not.toHaveBeenCalled();
        expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("try again") }));
      });

      it.each<[string, (form: HTMLFormElement, btn: HTMLButtonElement) => void]>([
        ["the button names the method that the form has anyway", (form, btn) => {
          form.removeAttribute("method");
          btn.setAttribute("formmethod", "GET");
        }],
        ["a listener names the target that the form has anyway", (form) =>
          form.addEventListener("submit", () => form.setAttribute("target", "_self"))],
        ["the browser makes its http address https", (form) => form.setAttribute("action", "http://example.com/session")],
      ])("still sends the script's own form when %s", async (_name, change) => {
        mockShouldPrompt.mockReturnValue(false);
        const page = formWithButton();
        change(page.form, page.btn);
        expect(await scriptAndCancel(page, () => {})).toBe(1);
      });

      it("assesses a user submit that a page capture listener stopped ahead of the guard", async () => {
        const { form, btn } = formWithButton();
        btn.setAttribute("formaction", "https://evil.com/collect");
        const [guard] = nav.guardSubmit;
        const hide = (e: Event): void => e.stopImmediatePropagation();
        // document.open() erases the guard; the written script adds `hide`; the guard is re-added behind it.
        window.removeEventListener("submit", guard!, true);
        window.addEventListener("submit", hide, true);
        window.addEventListener("submit", guard!, true);
        try {
          const submit = await dispatchSubmit(form, btn);
          expect(submit.defaultPrevented).toBe(false); // the guard never saw it
          expect(mockShowModal).not.toHaveBeenCalled();

          const ev = navigate(btn, "https://evil.com/collect", true);
          await flushMicrotasks();

          expect(ev.defaultPrevented).toBe(true);
          expect(mockComputeRisk).toHaveBeenCalledWith(expect.objectContaining({ actionUrl: "https://evil.com/collect" }));
          expect(mockShowModal).toHaveBeenCalledTimes(1);
        } finally {
          window.removeEventListener("submit", hide, true);
        }
      });

      it("lets a resumed submission keep its approved destination", async () => {
        mockShowModal.mockResolvedValue("proceed_once");
        const { form, btn } = formWithButton();
        await dispatchSubmit(form, btn);

        const ev = navigate(btn, "https://example.com/session", false);
        await flushMicrotasks();

        expect(ev.defaultPrevented).toBe(false);
        expect(mockShowModal).toHaveBeenCalledTimes(1);
      });

      it("cancels and re-assesses a resumed submission whose destination moved unseen", async () => {
        mockShowModal.mockResolvedValueOnce("proceed_once").mockResolvedValueOnce("cancel");
        const { form, btn } = formWithButton();
        await dispatchSubmit(form, btn);
        btn.setAttribute("formaction", "https://attacker.test/collect");

        const ev = navigate(btn, "https://attacker.test/collect", false);
        await flushMicrotasks();

        expect(ev.defaultPrevented).toBe(true);
        expect(mockShowModal).toHaveBeenCalledTimes(2);
      });

      it("before any rewrite, leaves unseen non-password form navigations alone (shadow-root forms)", async () => {
        const plain = createPlainForm();
        expect(navigate(plain, "https://example.com/search", true).defaultPrevented).toBe(false);
      });

      it("fails closed when the page hides the password field or moves the submitter after a stopped submit", async () => {
        // document.open() removes the old root; the shared observer records the rewrite.
        const root = document.documentElement;
        document.removeChild(root);
        document.appendChild(root);
        await flushMicrotasks();
        const { form, btn } = formWithButton();
        const [guard] = nav.guardSubmit;
        const pw = form.querySelector('input[type="password"]') as HTMLInputElement;
        // The written listener stops the submit, then makes the form look password-free.
        const hide = (e: Event): void => {
          e.stopImmediatePropagation();
          pw.type = "text";
        };
        window.removeEventListener("submit", guard!, true);
        window.addEventListener("submit", hide, true);
        window.addEventListener("submit", guard!, true);
        try {
          await dispatchSubmit(form, btn);
          expect(navigate(btn, "https://evil.com/collect", true).defaultPrevented).toBe(true);
          pw.type = "password";
          pw.value = "typed";
          await dispatchSubmit(form, btn);
          btn.remove(); // a detached submitter has form === null
          expect(navigate(btn, "https://evil.com/collect", true).defaultPrevented).toBe(true);
        } finally {
          window.removeEventListener("submit", hide, true);
        }
      });

      it("asks for an empty password box too once the page was rewritten", async () => {
        // The rewrite may have kept from the guard that someone was in a password box.
        _forgetPasswords();
        const form = createPasswordForm("https://evil.com/collect");
        form.querySelector("input")!.value = "";
        await dispatchSubmit(form);
        expect(mockShowModal).toHaveBeenCalledTimes(1);
      });

      it("lets through forms whose submit the guard saw, script navigations it never resumed, and the off mode", async () => {
        const { btn } = formWithButton();
        const plain = createPlainForm();
        expect(navigate(btn, "https://example.com/session", false).defaultPrevented).toBe(false);
        // A trusted submit the guard let through (happy-dom events are untrusted, so mark it).
        const seenSubmit = new SubmitEvent("submit", { bubbles: true, cancelable: true });
        Object.defineProperty(seenSubmit, "isTrusted", { value: true });
        plain.dispatchEvent(seenSubmit);
        expect(navigate(plain, "https://evil.com/collect", true).defaultPrevented).toBe(false);
        setCachedCredMode("off");
        expect(navigate(btn, "https://evil.com/collect", true).defaultPrevented).toBe(false);
        await flushMicrotasks();
        expect(mockShowModal).not.toHaveBeenCalled();
      });
    });
  });
});
