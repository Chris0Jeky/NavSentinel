import { domAttribute, domProperty } from "./dom_access";

/**
 * Shared password-field visibility helper (#196).
 *
 * The SRI credential gate (`sri_checker.ts`) and content fingerprinting
 * (`content_analyzer.ts`) must agree on what counts as a "real", user-facing
 * password input: a field hidden inline via `display:none` /
 * `visibility:hidden` is a decoy/honeypot and must NOT trip credential-page
 * signals (#192, #195). Before this module each consumer carried its own copy
 * of the check, kept in sync only by a cross-reference comment.
 *
 * Implementation: we read the element's inline CSSStyleDeclaration
 * (`input.style`) — the browser's own parse of the `style` attribute. This is:
 *   - INLINE-SCOPE-ONLY by construction. `element.style` reflects only the
 *     inline `style` attribute, never stylesheets, classes, the `hidden`
 *     attribute, or computed/cascaded values. That is the exact surface the
 *     prior code (and #195) covered and the surface an attacker controls on a
 *     static phishing page. Expanding to `getComputedStyle` / the `hidden`
 *     attribute would shift the false-positive/negative profile and is a
 *     separate, threat-validation-gated decision.
 *   - ROBUST. It uses the browser's real CSS tokenizer, so it cannot be fooled
 *     by the decoys that defeated the prior raw-substring check
 *     (`style.includes("display:none")`): a hiding keyword inside an unrelated
 *     property (`content:'display:none'`), inside a quoted value with an
 *     embedded `;` (`content:'a;display:none;b'`), a CSS-invalid multi-token
 *     value (`display:none none`), CSS comments, casing, and `!important` are
 *     all resolved correctly by the engine. (#196 first hand-parsed the
 *     attribute string; an adversarial review showed that re-implementing the
 *     CSS tokenizer re-opened several of those evasions, so we delegate to the
 *     engine instead.)
 *
 * Tests run under happy-dom, whose inline-CSS parser is a close but imperfect
 * match for Chrome (naive about `;` inside quoted values, does not strip CSS
 * comments, does not lowercase property names). The cases happy-dom matches
 * Chrome on are asserted in password-field.test.ts; the engine-distinguishing
 * cases it diverges on (embedded `;`-in-quotes, uppercase property, CSS
 * comments) are correct in the real runtime (Chrome) and are pinned by
 * `tests/e2e/password-field-css-engine.spec.ts` (#201).
 *
 * Scope note: hiding via the `hidden` attribute, a class/stylesheet, computed
 * style, `visibility:collapse`, `opacity:0`, or off-screen positioning is
 * intentionally NOT consulted here (inline `display`/`visibility` only). Tests
 * that assert such fields "visible" are residual-scope markers, not correctness
 * claims; broadening the model (with FP/TP measurement) is tracked in #199.
 */

// Credential fields and their forms seen while they still looked like one (#1220).
// A page can flip `type` to text, swap in a clone, or copy the value to a hidden
// input just before submit, so the submit-time check remembers both.
const seenFields = new WeakSet<Element>();
const seenForms = new WeakSet<Element>();

// Types that never render typed text; everything else (including unknown types,
// which the browser treats as text) can be masked with `-webkit-text-security`.
const UNMASKABLE = new Set([
  "hidden", "checkbox", "radio", "file", "submit", "reset", "button", "image",
  "range", "color", "date", "datetime-local", "month", "week", "time",
]);

function isCssMasked(el: Element, type: string): boolean {
  if (UNMASKABLE.has(type)) return false;
  try {
    const v = getComputedStyle(el).getPropertyValue("-webkit-text-security").trim();
    return v !== "" && v !== "none";
  } catch {
    return false;
  }
}

/**
 * ASCII case-insensitive `type=password` match for an element. (#820)
 *
 * The `type` attribute is an enumerated keyword: per spec the browser matches
 * it ASCII case-insensitively (`type="PASSWORD"` renders a native masked
 * field), so an exact `input[type="password"]` selector misses it. The match
 * is done programmatically on purpose: the CSS `[type=password i]` flag
 * throws in the happy-dom test harness, while `getAttribute` returns the raw
 * attribute verbatim in every engine and lowercasing in JS reproduces the
 * spec semantics exactly (no whitespace trimming on either side: like the
 * browser, `type="password "` does NOT match).
 *
 * Type only, with no style reads: this is shared by scoring lanes that must
 * stay cheap. The credential guard uses {@link isCredentialField} instead.
 */
export function isPasswordTypeInput(el: Element): boolean {
  return (
    domProperty(Element.prototype, el, "tagName").toLowerCase() === "input" &&
    (domAttribute(el, "type") ?? "").toLowerCase() === "password"
  );
}

/**
 * True for an input the user types a secret into, however it is disguised
 * (#1220); used by the credential guard only. Beyond `type=password` it is true
 * for an input remembered as one (a later flip to text/hidden does not change
 * what it holds), one with an `autocomplete` of current-password (new-password
 * is widely set on ordinary fields only to stop autofill), and a text-like input rendered as dots via
 * `-webkit-text-security`. Pure: it remembers nothing.
 */
export function isCredentialField(el: HTMLInputElement): boolean {
  if (isPasswordTypeInput(el) || seenFields.has(el)) return true;
  const ac = (domAttribute(el, "autocomplete") ?? "").toLowerCase().split(/\s+/);
  if (ac.includes("current-password")) return true;
  return isCssMasked(el, (domAttribute(el, "type") ?? "").toLowerCase());
}

let anyRemembered = false;
/** True once any password field of this page was remembered: the page may copy it anywhere. */
export function isAnyPasswordRemembered(): boolean {
  return anyRemembered;
}

/** Exposed for testing only. */
export function _forgetPasswords(): void {
  anyRemembered = false;
}

/** True when a password field of this form was remembered. */
export function isRememberedPasswordForm(form: HTMLFormElement): boolean {
  return seenForms.has(form);
}

function remember(el: HTMLInputElement): void {
  anyRemembered = true;
  seenFields.add(el);
  const form = domProperty(HTMLInputElement.prototype, el, "form");
  if (form) seenForms.add(form);
}

/**
 * Event listener (focusin, input): remember a credential field and its form,
 * and any form on the event path, while it still looks like one. Style is read
 * on focusin only, so typing in a plain text field costs nothing extra.
 */
export function rememberPasswordInput(e: Event): void {
  const path = e.composedPath();
  const t = path[0];
  if (!(t instanceof HTMLInputElement)) return;
  if (!isPasswordTypeInput(t) && !(e.type === "focusin" && isCredentialField(t))) return;
  remember(t);
  for (const n of path) if (n instanceof HTMLFormElement) seenForms.add(n);
}

/** MutationObserver callback (attribute `type`, with old values): remember inputs that were password. */
export function rememberFlippedPasswords(records: MutationRecord[]): void {
  for (const r of records) {
    const t = r.target;
    if (t instanceof HTMLInputElement && (r.oldValue ?? "").toLowerCase() === "password") remember(t);
  }
}

/**
 * All password-typed inputs under a root, with the case-insensitive semantics
 * of {@link isPasswordTypeInput}. Shared by every consumer that used to carry
 * its own `input[type="password"]` selector. (#820)
 */
export function queryPasswordInputs(root: ParentNode): Element[] {
  const prototype = root instanceof Element ? Element.prototype
    : root instanceof Document ? Document.prototype : DocumentFragment.prototype;
  const all = prototype.querySelectorAll.call(root, "input");
  const out: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i]!;
    if (isPasswordTypeInput(el)) out.push(el);
  }
  return out;
}

/**
 * True when a password input is a "real" credential field: not disabled and not
 * inline-hidden via `display:none` / `visibility:hidden`. Exported for granular
 * unit testing; runtime consumers use {@link hasVisiblePasswordField}.
 */
export function isVisiblePasswordField(input: HTMLInputElement): boolean {
  if (!(input instanceof HTMLInputElement) || domProperty(HTMLInputElement.prototype, input, "disabled")) return false;
  // `.style` (ElementCSSInlineStyle) is mixed into HTML/SVG/MathML elements but
  // NOT a plain Element. A password input matched inside a non-HTML document
  // (e.g. an application/xml page under the <all_urls> match) is such a plain
  // element: it is not a rendered HTML credential field and has no inline style.
  // Treat it as not-visible rather than dereferencing undefined — the old
  // getAttribute("style") path was total over any Element and never threw.
  const style = domProperty(HTMLElement.prototype, input, "style");
  if (!style) return false;
  return style.display !== "none" && style.visibility !== "hidden";
}

/**
 * True when the document has at least one visible (non-disabled, non
 * inline-hidden) password input. The credential-page gate shared by the SRI
 * checker and content fingerprinting.
 */
export function hasVisiblePasswordField(doc: Document): boolean {
  const inputs = queryPasswordInputs(doc);
  for (let i = 0; i < inputs.length; i++) {
    if (isVisiblePasswordField(inputs[i] as HTMLInputElement)) return true;
  }
  return false;
}
