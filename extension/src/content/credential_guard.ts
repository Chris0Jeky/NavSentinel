import {
  addTrustedDomain,
  appendEvent,
  appendPromptOutcome,
  getCredentialSettings,
  getTrustedDomains,
  consentWithdrawn, onGuardSettingsChange,
  type CredMode
} from "../shared/storage";
import { computeCredentialRisk, getRegistrableDomain, normalizeHost, recalcSeverity } from "../shared/domain";
import { showToast } from "./ui_toast";
import { askInReviewWindow, noticeWithReview } from "./review_prompt";
import {
  deriveCredentialPasteState,
  getCredentialPageUrl,
  getCredentialReasonLines,
  isCrossSiteCredentialAction,
  shouldPromptCredentialSubmit
} from "./credential_guard_model";
import { checkSRI } from "./sri_checker";
import {
  isCredentialField, isPasswordTypeInput, isAnyPasswordRemembered, isRememberedPasswordForm, isVisiblePasswordField, queryPasswordInputs,
  rememberFlippedPasswords, rememberPasswordInput,
} from "./password_field";
import { addPersistentListener, documentRewritten } from "./persistent_listener";
import { isAuthCodePaste } from "./consentfix";
import { allowApprovedSubmit } from "./approved_submit";
import { domAttribute, domProperty } from "./dom_access";

const allowNextSubmit = new WeakSet<HTMLFormElement>();
/** Buttons that were on when their submit was held. Many pages switch theirs off right after a click. */
const pressedWhileOn = new WeakSet<HTMLElement>();

// The phishing-content fingerprints are read only after a password submit has
// been held and the async settings reads are done, so they load lazily and stay
// out of the always-on credential chunk (perf budget). A failed load is retried
// on the next submit; meanwhile it drops the signal like a thrown analyzer.
let contentAnalyzer: Promise<typeof import("./content_analyzer")> | null = null;

function loadContentAnalyzer(): Promise<typeof import("./content_analyzer")> {
  return contentAnalyzer ??= import("./content_analyzer").catch((err: unknown) => {
    contentAnalyzer = null;
    throw err;
  });
}

// In this isolated world, self.origin is the browser's inherited security
// origin, unlike location.origin ("null" in about:blank/about:srcdoc).
function pageIdentity(): URL {
  return new URL(getCredentialPageUrl(location.href, self.origin));
}

// #227.5: the credential mode, cached synchronously so handleSubmit can decide
// whether to interpose BEFORE preventDefault. When the guard is disabled it must
// not interpose at all (no preventDefault, no synthetic resubmit). Primed once at
// init and kept current via the settings-change subscription; while it is still
// unknown, handleSubmit falls back to the async settings read.
// Note (R1 finding 6): an off->on flip has a one-submit propagation lag -- a
// submit fired before the settings-change event lands is not interposed on. The
// reverse (on->off) is always safe, and the lag is not attacker-forceable.
let cachedCredMode: CredMode | undefined;
void (async () => {
  try {
    cachedCredMode = (await getCredentialSettings()).mode;
  } catch {
    /* leave undefined; handleSubmit reads settings async until the cache primes */
  }
})();
onGuardSettingsChange((s) => {
  cachedCredMode = s.credential.mode;
});

// One-shot bypass token for the synchronous re-entrant submit dispatched by resumeSubmit:
// presence in the set means "let the next submit through". #264's `finally` clears it on
// every exit path of resumeSubmit, and the genuine re-entrant submit consumes it
// synchronously during requestSubmit (same tick), so a WeakSet (presence = valid) is exactly
// equivalent to the former WeakMap<form, expiry> + `now <= expiry` check — the timestamp/TTL
// was permanently moot (always fresh whenever the token was present). (#282)
function markAllowNext(form: HTMLFormElement): void {
  allowNextSubmit.add(form);
}

function consumeAllowNext(form: HTMLFormElement): boolean {
  if (!allowNextSubmit.has(form)) return false;
  allowNextSubmit.delete(form);
  return true;
}

function isPasswordForm(form: HTMLFormElement): boolean {
  try {
    // A flip and a submit in one page task: the observer has not been told yet (#1228).
    rememberFlips(typeFlips.takeRecords());
    // #1220: a form whose password field was seen stays a password form after the
    // page flips, swaps, disables or copies that field.
    if (isRememberedPasswordForm(form)) return true;
    return credentialFields(form).length > 0;
  } catch {
    // Classification failure must not discard a password seen in form.elements.
    return true;
  }
}

/**
 * Whether the form may have a secret to send. An empty box does not, as long as nobody was in
 * a password box on this page: some sites put the whole page in one form, so a search button
 * sends the login box too. A page that rewrote its document may have kept that from the guard.
 */
function holdsPassword(form: HTMLFormElement): boolean {
  try {
    rememberFlips(typeFlips.takeRecords());
    return documentRewritten() || isAnyPasswordRemembered() || credentialFields(form).some((el) =>
      domProperty(HTMLInputElement.prototype, el, "value") !== "" || domAttribute(el, "value"));
  } catch {
    return true;
  }
}

function credentialFields(form: HTMLFormElement): HTMLInputElement[] {
  // Consider every password input the form can actually submit, not just the
  // first descendant. `form.querySelector` returns the first match in document
  // order, so a disabled-first decoy ("<input type=password disabled>" before a
  // real enabled field) made this return false and skipped the guard entirely.
  // We also include inputs associated via the `form=` attribute (declared
  // outside the form element) which `form.elements` exposes but a descendant
  // query misses. Union both sources for resilience across DOM implementations,
  // then require at least one ENABLED password field (#227.2).
  const seen = new Set<Element>();
  const collection = domProperty(HTMLFormElement.prototype, form, "elements");
  if (collection) {
    for (let i = 0; i < domProperty(HTMLCollection.prototype, collection, "length"); i++) {
      const el = HTMLCollection.prototype.item.call(collection, i);
      if (el) seen.add(el);
    }
  }
  queryPasswordInputs(form).forEach((el) => seen.add(el));
  return Array.from(seen).filter((el): el is HTMLInputElement =>
    el instanceof HTMLInputElement &&
    isCredentialField(el) &&
    !domProperty(HTMLInputElement.prototype, el, "disabled")
  );
}

/**
 * Max chars of a raw `action`/`formaction` attribute that resolveActionUrl will
 * scan in JS. The attribute has no length limit and is attacker-controlled, and
 * resolveActionUrl runs synchronously on the submit path (once in handleSubmit
 * plus once per blockIfActionMutated re-check, ~3x per submission), so a
 * multi-MB value made the old `.trim()` + `.toLowerCase()` an O(MB) main-thread
 * scan exactly when the security prompt should appear. Sibling of
 * content_analyzer's MAX_FORM_ACTION_LEN; 2048 comfortably covers real
 * query-bearing action URLs. (#410)
 */
const MAX_ACTION_SCAN_LEN = 2048;

function resolveActionUrl(form: HTMLFormElement, submitter: HTMLElement | null): string {
  try {
    // requestSubmit(submitter) honors the submitter's formaction per the HTML
    // spec, so that is where the password is actually POSTed -- assess that
    // destination, not just the form's action. A submitter carrying the
    // formaction attribute (even empty, which the browser resolves to the current
    // document) overrides the form action; otherwise fall back to it (#227.1).
    const rawAttr = (submitter && domAttribute(submitter, "formaction")) ?? domAttribute(form, "action") ?? "";

    // #410: bound the JS-level scan only -- head-slice a probe before trim().
    // Deliberately NOT the content_analyzer pattern of resolving the *sliced*
    // value: this function is the credential path's source of truth for the
    // destination host, so truncating it would be a bypass, not a hardening. An
    // action padded with >MAX_ACTION_SCAN_LEN of leading whitespace followed by
    // "https://evil.example/collect" still POSTs there (the URL parser strips
    // leading/trailing C0-and-space), so resolving a whitespace-only slice would
    // report the current document and silently drop the cross-site prompt. It
    // would also make two differing actions compare byte-equal in
    // blockIfActionMutated and suppress the TOCTOU block. So the full attribute
    // is handed to `new URL` (native, and whitespace-stripping) and only the
    // emptiness probe is capped.
    const probe = rawAttr.length > MAX_ACTION_SCAN_LEN
      ? rawAttr.slice(0, MAX_ACTION_SCAN_LEN)
      : rawAttr;
    // Exactly-empty resolves to the current document per the spec empty rule
    // (this also preserves the R1-5d formaction contract). Whitespace-only is
    // NOT empty: the parser strips it and resolves to the BASE url, which
    // differs from the document when a <base> element is present.
    if (rawAttr.length === 0) return location.href;
    // Whitespace-only within the cap means whitespace-only overall -> the base
    // URL. Past the cap we cannot say that cheaply, so fall through and let
    // `new URL` decide (a wholly-whitespace value resolves to base too).
    if (!probe.trim() && rawAttr.length <= MAX_ACTION_SCAN_LEN) {
      return new URL("", document.baseURI).href;
    }

    // Resolve against the document BASE url, like the browser's form submission
    // algorithm: resolving against location.href lets a cross-origin <base>
    // element smuggle a relative action cross-site past a same-site assessment.
    const resolved = new URL(rawAttr, document.baseURI);
    // Scheme test on the parsed protocol rather than a lowercased prefix of the
    // raw string: same result without an O(len) toLowerCase allocation, and it
    // also catches schemes the URL parser normalizes (mixed case, embedded tabs
    // or newlines) that the old string prefix check missed.
    if (resolved.protocol === "javascript:") return location.href;
    return resolved.href;
  } catch {
    return location.href;
  }
}

function actionHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function registrableOf(url: string): string {
  const host = actionHost(url);
  return getRegistrableDomain(host) || host;
}

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

// Not a mutation if the resolved destination is byte-identical. Otherwise compare
// at the granularity the risk model uses (registrable domain), plus an explicit
// https->http downgrade, so a benign same-site www->api action resolution is not
// hard-blocked while a cross-site swap or scheme downgrade still is (R1 finding 4).
// Opaque-host schemes (data:/blob:/mailto:) all map to an empty registrable, so an
// opaque->opaque swap must NOT be treated as equal (R2 L1) -- the byte-identical
// fast path already lets a truly-unchanged opaque action through.
function actionMoved(assessedActionUrl: string, liveActionUrl: string): boolean {
  if (liveActionUrl === assessedActionUrl) return false;
  const liveReg = registrableOf(liveActionUrl);
  const assessedReg = registrableOf(assessedActionUrl);
  const sameRegistrable = liveReg !== "" && assessedReg !== "" && liveReg === assessedReg;
  const downgraded = isHttpsUrl(assessedActionUrl) && !isHttpsUrl(liveActionUrl);
  return !sameRegistrable || downgraded;
}

const DEST_CHANGED_MSG =
  "This form's destination changed after the security check, so the submission was blocked. Resubmit to re-check it.";

const TRY_AGAIN_MSG =
  "The sign-in could not be completed safely (the submit control changed). Please try again.";

// #1084: requestSubmit re-dispatches a trusted submit event that handleSubmit lets
// through, so page `submit` listeners run AFTER the last destination check and
// BEFORE the browser reads the action, method and target. Bind the resumed
// submission to the destination in force when it resumed: the action (with
// actionMoved's tolerance) plus the exact method and target.
function resolveDestination(form: HTMLFormElement, submitter: HTMLElement | null): [string, string] {
  const attr = (name: string, formName: string): string =>
    (submitter && domAttribute(submitter, name)) ?? domAttribute(form, formName) ?? "";
  // A form with no target falls back to the first <base target>.
  const base = document.querySelector("base[target]");
  const method = attr("formmethod", "method").toLowerCase();
  return [
    resolveActionUrl(form, submitter),
    // As the browser reads them: any other method is a GET, and no target is this frame.
    (method === "post" || method === "dialog" ? method : "get") + " " +
      (attr("formtarget", "target") || (base && domAttribute(base, "target")) || "_self")
  ];
}

type ResumeBinding = {
  form: HTMLFormElement;
  submitter: HTMLElement | null;
  approved: [string, string];
  /** The resumed submit event; handleSubmit records it ahead of every page listener. */
  event?: Event;
  moved?: boolean;
  /** It was let through because it had no password to send. */
  empty?: boolean;
  /** Sent without its button after all (submitWithoutButton). */
  sent?: boolean;
};

let resumeBinding: ResumeBinding | null = null;
// #1113: the destination each resumed form was approved for, and the forms whose
// submit the guard saw and let through; both are read by the navigate listener.
const resumedTo = new WeakMap<HTMLFormElement, string>();
const submitSeen = new WeakSet<Element>();
// One automatic re-check per moved resubmission (settleResumeBinding).
const recheckRequested = new WeakSet<HTMLFormElement>();
const rechecking = new WeakSet<HTMLFormElement>();

// `formdata` fires once every submit listener has run. Measured in Chromium, the
// action, method, target and base URL are already fixed by then (formdata-time
// changes to any of them are ignored), so this reads exactly the destination the
// browser will use. formdata is not cancelable; settleResumeBinding cancels.
function handleFormData(evt: Event): void {
  const b = resumeBinding;
  // Only the browser's own formdata; a page could replay a synthetic one after
  // restoring the approved destination.
  if (!b || !evt.isTrusted || evt.target !== b.form) return;
  // A page's own `new FormData(form)` inside its submit listener also fires
  // formdata; only the submission's own one counts (submit dispatch finished and
  // not cancelled).
  const e = b.event;
  if (!e || e.eventPhase || e.defaultPrevented) return;
  const [action, rest] = resolveDestination(b.form, b.submitter);
  b.moved ||= actionMoved(b.approved[0], action) || rest !== b.approved[1] || (!!b.empty && holdsPassword(b.form));
  // #1099: window.stop() cannot cancel a POST aimed at another browsing context
  // (a new window, _top, _parent). Empty the entry list the browser is about to
  // send: measured in Chromium, that POST then carries no form data.
  if (!b.moved) return;
  // No page formdata listener may put the entries back: the guard is first in
  // the path (window capture, document_start).
  evt.stopImmediatePropagation();
  const fd = (evt as FormDataEvent).formData;
  const names: string[] = [];
  fd.forEach((_, k) => names.push(k));
  for (const k of names) fd.delete(k);
}

function settleResumeBinding(b: ResumeBinding): void {
  if (!b.moved) return;
  // Cancels the planned form navigation in this frame and its child frames. A
  // POST aimed at another browsing context still goes out, emptied by
  // handleFormData (#1099).
  window.stop();
  void appendEvent({
    kind: "cred_submit_prompt",
    site: normalizeHost(pageIdentity().hostname),
    url: pageIdentity().href,
    destHost: actionHost(resolveActionUrl(b.form, b.submitter)),
    extra: { error: "action_mutated_during_resubmit" }
  }).catch(console.warn);
  // A page handler that sets the same destination on every submit (legacy SSO
  // forms do) would otherwise be blocked forever. Assess the destination it
  // moved to, once: handleSubmit intercepts this submit before any page
  // listener, so the user is prompted for the real destination. A second move
  // blocks.
  if (!rechecking.delete(b.form)) {
    recheckRequested.add(b.form);
    try {
      HTMLFormElement.prototype.requestSubmit.call(b.form, b.submitter);
      return;
    } catch {
      // The submitter left the form; block below.
    } finally {
      recheckRequested.delete(b.form);
    }
  }
  showToast({ message: DEST_CHANGED_MSG, timeoutMs: 10000 });
}

/**
 * form.submit() ignores the button, and page code may have run since the check: send the form only
 * where the approved submit was going. `scriptsUrl` is where the page's own script was sending it.
 */
function submitWithoutButton(b: ResumeBinding, scriptsUrl?: string, unchecked?: boolean): void {
  if (!unchecked) {
    const [action, rest] = resolveDestination(b.form, null);
    const moved = actionMoved(b.approved[0], action) || rest !== b.approved[1];
    const from = scriptsUrl?.split(/[?#]/)[0];
    const to = action.split(/[?#]/)[0]!;
    // The browser itself may have made the script's address https (upgrade-insecure-requests).
    if (moved || (b.empty && holdsPassword(b.form)) ||
      (from !== undefined && from !== to && from !== to.replace(/^http:/, "https:"))) {
      showToast({ message: moved ? DEST_CHANGED_MSG : TRY_AGAIN_MSG, timeoutMs: 10000 });
      return;
    }
  }
  try {
    HTMLFormElement.prototype.submit.call(b.form);
    b.sent = true;
  } catch (e) {
    console.warn("[NavSentinel] form submit fallback failed:", e);
  }
}

function resumeSubmit(
  form: HTMLFormElement,
  submitter: HTMLElement | null,
  opts?: { allowUnsafeFallback?: boolean; empty?: boolean }
): void {
  const binding: ResumeBinding = {
    form,
    submitter,
    approved: resolveDestination(form, submitter),
    ...(opts?.empty && { empty: true })
  };
  // The browser leaves a button that is off out of what it sends, and then the server may not
  // know what was asked. It was on when the person pressed it, so it is on again for this task.
  // Only now, with the approved destination read, and before the form may pass: a button of the
  // page's own class runs page code at once when this attribute goes.
  if (submitter && pressedWhileOn.delete(submitter) && domAttribute(submitter, "disabled") !== null) {
    Element.prototype.removeAttribute.call(submitter, "disabled");
    queueMicrotask(() => {
      // A page that stopped the form may have switched the button on for another try: leave it on.
      if (!binding.event?.defaultPrevented || binding.sent) Element.prototype.setAttribute.call(submitter, "disabled", "");
    });
  }
  // requestSubmit re-dispatches the submit event SYNCHRONOUSLY; mark a one-shot
  // bypass so our own handler lets that re-entrant event through (and consumes it
  // via consumeAllowNext at the top of handleSubmit, before any await).
  markAllowNext(form);
  resumeBinding = binding;
  resumedTo.set(form, binding.approved[0]);
  // The page has its submit now, so its next one is new.
  inCheck.delete(form);
  buttonHeldAt.delete(form);

  try {
    HTMLFormElement.prototype.requestSubmit.call(form, submitter);
  } catch {
    // requestSubmit failed (e.g. the submit control was detached or re-associated
    // during the await window). Nothing was submitted; the `finally` below revokes
    // the one-shot bypass on every exit path (throw, no-op, and success).
    // form.submit() ignores the submitter's formaction and always POSTs to
    // form.action, so when a formaction override was assessed (#227.1) falling
    // back would send credentials to an UNASSESSED destination. Fail closed and
    // tell the user instead of silently downgrading the target (R1 finding 1) --
    // UNLESS the caller assessed nothing (off mode / pre-assessment fail-open),
    // where blocking a disabled guard would be a regression (R2 L2).
    // The same holds for formmethod: a GET form would put the password in the address.
    if (
      submitter && !opts?.allowUnsafeFallback &&
      (domAttribute(submitter, "formaction") ?? domAttribute(submitter, "formmethod")) !== null
    ) {
      showToast({ message: TRY_AGAIN_MSG, timeoutMs: 8000 });
      return;
    }
    submitWithoutButton(binding, undefined, opts?.allowUnsafeFallback);
  } finally {
    // #264: scope the bypass to the SYNCHRONOUS re-dispatch only. The genuine
    // re-entrant submit fired (and consumed the token) during requestSubmit above,
    // so this clear is a no-op for it. But if requestSubmit no-ops without throwing
    // -- interactive constraint validation (an empty `required` field / `pattern`
    // mismatch fires `invalid` and silently does not submit) -- nothing consumes the
    // token. Clearing it here (synchronously, after the re-dispatch window) stops it
    // lingering and bypassing assessment + the action-mutation re-check on the next
    // submit. (#282: the bypass is a WeakSet one-shot — presence is the token, no TTL.)
    allowNextSubmit.delete(form);
    resumeBinding = null;
    settleResumeBinding(binding);
    // A page that cancels the button's submit counts on its script's own, which was stopped.
    const scriptsUrl = scriptStopped.get(form);
    scriptStopped.delete(form);
    if (scriptsUrl !== undefined && !binding.moved && binding.event?.defaultPrevented) {
      submitWithoutButton(binding, scriptsUrl);
    }
  }
}

// #227.3 (TOCTOU): the action is assessed once, then the handler awaits storage
// writes and the modal. Page JS can mutate the form action during that window so
// requestSubmit() POSTs the password to a destination that was never assessed
// (the modal showed the old one). Re-resolve immediately before resuming and, if
// the origin no longer matches what we evaluated, block instead of submitting --
// the user can resubmit to trigger a fresh evaluation. Returns true when the
// submit was blocked (caller must NOT resume).
async function blockIfActionMutated(
  form: HTMLFormElement,
  submitter: HTMLElement | null,
  assessedActionUrl: string,
  pageSite: string,
  pageUrl: string
): Promise<boolean> {
  const liveActionUrl = resolveActionUrl(form, submitter);
  // A submitter whose form association changed during the prompt (detached, or
  // re-pointed via the form= attribute) would make requestSubmit target a
  // different form/formaction than we assessed -- treat that as a destination
  // change (R1 finding 1/2).
  const submitterReassociated =
    (submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) &&
    domProperty(submitter instanceof HTMLButtonElement ? HTMLButtonElement.prototype : HTMLInputElement.prototype,
      submitter, "form") !== form;
  if (!submitterReassociated && !actionMoved(assessedActionUrl, liveActionUrl)) return false;

  const liveHost = actionHost(liveActionUrl);
  await appendEvent({
    kind: "cred_submit_prompt",
    site: pageSite,
    url: pageUrl,
    destHost: liveHost,
    extra: { error: "action_mutated_during_prompt", liveDestHost: liveHost }
  }).catch((err) => {
    console.warn("[NavSentinel] event log append failed (action_mutated):", err);
  });
  showToast({
    message: DEST_CHANGED_MSG,
    timeoutMs: 10000
  });
  return true;
}

/** Forms whose held submit is being checked: the button pressed, and when. */
const inCheck = new WeakMap<HTMLFormElement, { by: HTMLElement | null; at: number }>();
/** When the submit of a form's button was held. The form is not sent yet. */
const buttonHeldAt = new WeakMap<HTMLFormElement, number>();
const SAME_CLICK_MS = 1000;
/** Forms whose own script's submit was stopped meanwhile, and where it was going. */
const scriptStopped = new WeakMap<HTMLFormElement, string>();
/** A check that hangs must not lock the form. */
const CHECK_HOLDS_MS = 5000;

async function handleSubmit(evt: SubmitEvent): Promise<void> {
  const form = evt.target;
  if (!(form instanceof HTMLFormElement) || !isPasswordForm(form)) return;
  if (consumeAllowNext(form)) {
    if (resumeBinding?.form === form) resumeBinding.event = evt;
    return;
  }
  const recheck = recheckRequested.delete(form);

  // #227.5: when the guard is disabled, do not interpose at all. Only interpose
  // (preventDefault + synthetic resubmit) when the cached mode is not "off". While
  // the cache is unknown we fall through and re-check via the async settings read.
  if (cachedCredMode === "off") return;

  const submitter = evt.submitter;
  const empty = !holdsPassword(form);

  evt.preventDefault();
  if (submitter && domAttribute(submitter, "disabled") === null) pressedWhileOn.add(submitter);
  evt.stopImmediatePropagation();
  // The page can't disable its button while its submit is held, so the second press of a
  // double click arrives too. Sending both would sign in or pay twice. Another button is a
  // new choice and goes on. A submit without one is the page's own (`onclick="form.submit()"`
  // on the button itself) and must not cost the form the button's value.
  const at = Date.now();
  const earlier = inCheck.get(form);
  if (earlier && !recheck && (!submitter || earlier.by === submitter) && at - earlier.at < CHECK_HOLDS_MS) return;
  if (recheck) rechecking.add(form);
  else rechecking.delete(form);
  const held = { by: submitter, at };
  inCheck.set(form, held);
  if (submitter) buttonHeldAt.set(form, at);
  scriptStopped.delete(form);

  // #227.4: once the native submit is cancelled, an unexpected error before a
  // decision must fail OPEN (resume) rather than silently brick a legitimate
  // login. `decided` records that we have already resumed or intentionally
  // blocked so the catch never double-submits and never overrides an intentional
  // block.
  let decided = false;
  // Hoisted so the fail-open catch can re-check the destination before resuming
  // (R2 M1). undefined until resolved inside the try.
  let assessedActionUrl: string | undefined;

  try {
    const cfg = await getCredentialSettings();
    if (cfg.mode === "off") {
      decided = true;
      // Guard disabled -> never block; allow the form.submit() fallback (R2 L2).
      resumeSubmit(form, submitter, { allowUnsafeFallback: true });
      return;
    }

    const trusted = await getTrustedDomains();
    assessedActionUrl = resolveActionUrl(form, submitter);
    const risk = computeCredentialRisk({
      pageUrl: pageIdentity().href,
      actionUrl: assessedActionUrl,
      trustedDomains: trusted,
      config: cfg
    });

    // Content fingerprinting: boost risk when page content signals phishing.
    // Skip entirely for trusted domains -- they have already been allowlisted
    // by the user and content analysis would only produce false positives.
    // #227.4: a hostile page controls the DOM these analyzers read, so isolate
    // their failures -- a thrown analyzer must drop its signal, never escape to
    // the fail-open catch and bypass the prompt.
    if (!risk.page.isTrusted) {
      try {
        const pageHost = normalizeHost(pageIdentity().hostname);
        const pageDomain = getRegistrableDomain(pageHost) || pageHost;
        const { analyzePageContent } = await loadContentAnalyzer();
        const contentAnalysis = analyzePageContent(document, pageDomain);
        if (contentAnalysis.score > 0) {
          const boost = Math.min(contentAnalysis.score, 100 - risk.score);
          risk.score = Math.min(100, risk.score + boost);
          for (let i = 0; i < contentAnalysis.reasons.length; i++) {
            risk.reasons.push({ code: "CONTENT_FP", label: contentAnalysis.reasons[i] ?? "" });
          }
          if (contentAnalysis.offsiteRefresh) {
            risk.reasons.push({ code: "META_REFRESH_OFFSITE", label: contentAnalysis.offsiteRefresh });
          }
          risk.severity = recalcSeverity(risk.score);
        }
      } catch (err) {
        console.warn("[NavSentinel] content analysis failed (signal skipped):", err);
      }
    }

    // SRI awareness: flag missing subresource integrity on credential pages.
    // Skip entirely for trusted domains -- consistent with content analysis above.
    if (!risk.page.isTrusted) {
      try {
        const page = pageIdentity();
        const sriAnalysis = checkSRI(document, page.href, page.origin);
        if (sriAnalysis.score !== 0) {
          risk.score = Math.max(0, Math.min(100, risk.score + sriAnalysis.score));
          const sriCode = sriAnalysis.score > 0 ? "SRI_MISSING_ON_CREDENTIAL_PAGE" : "SRI_PRESENT_ON_CREDENTIAL_PAGE";
          for (let i = 0; i < sriAnalysis.reasons.length; i++) {
            risk.reasons.push({ code: sriCode, label: sriAnalysis.reasons[i] ?? "" });
          }
          risk.severity = recalcSeverity(risk.score);
        }
      } catch (err) {
        console.warn("[NavSentinel] SRI check failed (signal skipped):", err);
      }
    }

    const crossSite = isCrossSiteCredentialAction(risk);
    const isHttpsOk = risk.page.isHttps && risk.action.isHttps;
    const pageSite = risk.page.registrableDomain || risk.page.host;

    const asks =
      // An opaque page has no trusted identity; enabled guards must prompt.
      !risk.page.host ||
      shouldPromptCredentialSubmit({
        mode: cfg.mode,
        riskScore: risk.score,
        pageTrusted: risk.page.isTrusted,
        actionTrusted: risk.action.isTrusted,
        isHttpsOk,
        crossSite,
        config: cfg
      });
    // Strict still asks, and so do an address and a page that imitate another: what goes out
    // beside the empty box, such as a name or a code, may be what such a page is after. A brand
    // in the page's text or pictures is not enough, because many shops show those.
    const spares = empty && risk.page.host && cfg.mode !== "strict" &&
      !risk.reasons.some(({ code, label }) =>
        /LOOKALIKE|BRAND_KEYWORD|STUFFING|MIXED_SCRIPT|^CONTENT_FP(?:Page references .* \(title|Phishing kit)/.test(code + label));
    if (!asks || spares) {
      // P5-B1 (#236): record the silently-passed credential form so the journal
      // and tuning corpus capture safe-form ground truth, not just blocked
      // submits. Await the SW-backed append before resubmitting so the normal
      // form navigation cannot tear down the content-script context first.
      decided = true;
      await appendEvent({
        kind: "cred_form_evaluated",
        site: pageSite,
        url: risk.page.url,
        destHost: risk.action.registrableDomain || risk.action.host,
        score: risk.score,
        reasons: risk.reasons.map((r) => r.code),
        extra: { severity: risk.severity, crossSite, threshold: cfg.mediumRiskThreshold, ...(empty && { empty }) }
      }).catch((err) => {
        console.warn("[NavSentinel] event log append failed (cred_form_evaluated):", err);
      });
      // Even on the silent path the destination must not have moved during the
      // (short) append window before we resume (#227.3).
      if (await blockIfActionMutated(form, submitter, assessedActionUrl, pageSite, risk.page.url)) {
        return;
      }
      // A later press took over while this check hung: that one sends the form.
      if (inCheck.get(form) !== held) return;
      // Unless someone typed a password in the meantime: then the question comes after all.
      if (!(asks && holdsPassword(form))) {
        // Where nothing is asked anyway, a box that fills up now is no reason to stop the form:
        // the page's own code would run twice, and could scramble a password it already took.
        resumeSubmit(form, submitter, { empty: asks && empty });
        return;
      }
      decided = false;
    }

    // #227.4: guard the pre-modal log so a storage hiccup here cannot throw the
    // whole handler into the fail-open catch (which would resume without ever
    // showing the prompt).
    // Not awaited: on a busy disk this write takes seconds, and the prompt must not wait for it.
    void appendEvent({
      kind: "cred_submit_prompt",
      site: pageSite,
      url: risk.page.url,
      destHost: risk.action.registrableDomain || risk.action.host,
      score: risk.score,
      reasons: risk.reasons.map((r) => r.code),
      extra: { severity: risk.severity }
    }).catch((err) => {
      console.warn("[NavSentinel] event log append failed (cred_submit_prompt):", err);
    });

    // A later press that took over sends the form or asks for itself.
    if (inCheck.get(form) !== held) return;
    // From here a new submit replaces the prompt.
    inCheck.delete(form);
    const choice = await askInReviewWindow({
      title: "Credential submit blocked",
      subtitle: "You are about to submit a form containing a password field. Verify the domain before proceeding.",
      kv: [
        { k: "Page", v: risk.page.registrableDomain || risk.page.host || "(unknown)" },
        { k: "Destination", v: risk.action.registrableDomain || risk.action.host || "(unknown)" },
        { k: "Risk score", v: `${risk.score} (${risk.severity})` }
      ],
      reasons: getCredentialReasonLines(risk.reasons),
      actions: [
        { id: "cancel", label: "Cancel", kind: "danger" },
        { id: "proceed_once", label: "Proceed once", kind: "primary" },
        ...(!risk.page.isTrusted && risk.page.registrableDomain
          ? [{ id: "trust_site", label: `Trust ${risk.page.registrableDomain}`, kind: "primary" as const }]
          : []),
        ...(risk.action.registrableDomain &&
        risk.action.registrableDomain !== risk.page.registrableDomain &&
        !risk.action.isTrusted
          ? [
              {
                id: "trust_dest",
                label: `Trust destination ${risk.action.registrableDomain}`,
                kind: "primary" as const
              }
            ]
          : [])
      ]
    });

    const credDomain = risk.page.registrableDomain || risk.page.host;
    const credReasons = risk.reasons.map((r) => r.code);
    // Capture the action (destination) HOST so cred records carry the same
    // source->dest pairing as nav records (which store the hostname), preserving
    // any subdomain that triggered the prompt — a same-registrable-domain host
    // mismatch (login.x.com -> secure.x.com) would be hidden by registrableDomain
    // (P5-C1 / #238 consistency fix).
    const credDest = risk.action.host || risk.action.registrableDomain || undefined;

    const recordOutcome = (outcome: "cancel" | "trust" | "allow_once"): void => {
      void appendPromptOutcome({
        domain: credDomain,
        ...(credDest ? { destDomain: credDest } : {}),
        type: "cred",
        score: risk.score,
        outcome,
        reasons: credReasons
      }).catch((e) => { console.warn(`[NavSentinel] prompt outcome append failed (${outcome}):`, e); });
    };

    if (choice === "cancel") {
      decided = true;
      recordOutcome("cancel");
      return;
    }

    // Terminal decision. Re-check the destination FIRST -- a mutation-blocked
    // submit must NOT log a completed allow/trust or widen trust to a destination
    // the user only saw pre-mutation (R2 L4) -- and locking `decided` here keeps a
    // trust-write fault from fail-opening past this gate (R1-3). The user approved
    // the destination they were shown; refuse if page JS swapped it (#227.3).
    decided = true;
    if (await blockIfActionMutated(form, submitter, assessedActionUrl, pageSite, risk.page.url)) {
      return;
    }

    recordOutcome(choice === "trust_site" || choice === "trust_dest" ? "trust" : "allow_once");

    // Trust writes are .catch-guarded so a failed write is non-fatal (log and
    // proceed with the approved submit) and cannot unwind to the fail-open catch.
    if (choice === "trust_site" && risk.page.registrableDomain) {
      await addTrustedDomain(risk.page.registrableDomain).catch((e) => {
        console.warn("[NavSentinel] addTrustedDomain failed (trust_site):", e);
      });
      void appendEvent({
        kind: "cred_trust_domain",
        site: risk.page.registrableDomain,
        url: risk.page.url
      }).catch((e) => { console.warn("[NavSentinel] event log append failed (cred_trust_domain):", e); });
    }

    if (choice === "trust_dest" && risk.action.registrableDomain) {
      await addTrustedDomain(risk.action.registrableDomain).catch((e) => {
        console.warn("[NavSentinel] addTrustedDomain failed (trust_dest):", e);
      });
      void appendEvent({
        kind: "cred_trust_domain",
        site: risk.action.registrableDomain,
        url: risk.page.url,
        destHost: risk.action.registrableDomain
      }).catch((e) => { console.warn("[NavSentinel] event log append failed (cred_trust_domain/dest):", e); });
    }

    await allowApprovedSubmit(assessedActionUrl).catch(() => {});

    // Required because the grant above, and the addTrustedDomain awaits before it, yield
    // the event loop (chrome.storage), so page JS can swap the form action AFTER the earlier
    // re-check (before the trust writes) but BEFORE this resume — a TOCTOU on the extension's
    // core security boundary. Re-validate one last time: blockIfActionMutated reads the live
    // action synchronously and returns false synchronously when unchanged, and resumeSubmit
    // then runs with no further await — so only microtasks (never page macrotasks / event
    // handlers) can run between the read and the submit, leaving no window to swap the action.
    // The trust write still happens first (an approved domain is persisted before the submit
    // navigates away); this only gates the resume on the destination the user approved.
    // A throw here cannot fail open: `decided` is already true, so the catch
    // below refuses to resume. (#339)
    if (await blockIfActionMutated(form, submitter, assessedActionUrl, pageSite, risk.page.url)) {
      return;
    }
    try {
      // The person approved this submit, so the worker must not undo it (#898).
      chrome.runtime.sendMessage({ type: "ns-submit", own: true });
    } catch {
      // ignore: the approved submit still goes ahead
    }
    resumeSubmit(form, submitter);

    await appendEvent({
      kind: "cred_submit_allow_once",
      site: pageSite,
      url: risk.page.url,
      destHost: risk.action.registrableDomain || risk.action.host,
      score: risk.score,
      reasons: risk.reasons.map((r) => r.code),
      extra: { choice }
    }).catch((err) => {
      console.warn("[NavSentinel] event log append failed (cred_submit_allow_once):", err);
    });
  } catch (e) {
    // #227.4: fail open on an unexpected pre-decision error -- a transient storage
    // or service-worker fault must not permanently brick a legitimate login.
    // Analyzer exceptions are contained above, so this path is reached only by
    // infra faults we do not control, not by attacker-shaped DOM. `decided`
    // guards against double-submit and against overriding an intentional block.
    if (!decided) {
      // R2 M1: if we got far enough to assess a destination, re-check it before
      // failing open so a post-assessment fault concurrent with a page-JS action
      // swap cannot resume the POST to an unassessed destination. If nothing was
      // assessed yet (settings/trust read rejected) the fault is not
      // attacker-reachable; fail open (allow the fallback) to avoid bricking.
      try {
        if (
          assessedActionUrl !== undefined &&
          (await blockIfActionMutated(
            form,
            submitter,
            assessedActionUrl,
            normalizeHost(pageIdentity().hostname),
            pageIdentity().href
          ))
        ) {
          // mutated during the fault -> do not resume
        } else {
          resumeSubmit(
            form,
            submitter,
            assessedActionUrl === undefined ? { allowUnsafeFallback: true } : undefined
          );
        }
      } catch {
        resumeSubmit(form, submitter, { allowUnsafeFallback: true });
      }
    }
    try {
      await appendEvent({
        kind: "cred_submit_prompt",
        site: normalizeHost(pageIdentity().hostname),
        url: pageIdentity().href,
        extra: { error: e instanceof Error ? e.message : String(e) }
      });
    } catch (logErr) {
      console.warn("[NavSentinel] event log append failed (cred_submit_prompt/error):", logErr, "original:", e);
    }
  } finally {
    if (inCheck.get(form) === held) inCheck.delete(form);
  }
}

async function handlePaste(evt: ClipboardEvent): Promise<void> {
  // A page can dispatch its own paste event, and this notice would then replace a
  // stronger warning and close its window. Only the person's own paste counts.
  if (cachedCredMode === "off" || !evt.isTrusted) return;
  try {
    const cfg = await getCredentialSettings();
    if (cfg.mode === "off" || !cfg.warnOnPaste) return;

    const t = evt.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (!isCredentialField(t)) return;

    const trusted = await getTrustedDomains();
    const host = normalizeHost(pageIdentity().hostname);
    const reg = getRegistrableDomain(host);
    const pasteState = deriveCredentialPasteState(pageIdentity().href, trusted);
    if (!pasteState.shouldWarn) return;

    noticeWithReview(`You pasted into a password field on an untrusted domain: ${pasteState.siteLabel}.`, 10000, {
      title: "Password pasted on an untrusted site",
      subtitle: "The page already has what you pasted. Trust this site only if you know it: Heedline then stops warning you about passwords there.",
      kv: [{ k: "Page", v: host || pasteState.siteLabel }],
      actions: [
        { id: "cancel", label: "Cancel", kind: "danger" },
        { id: "trust_site", label: `Trust ${reg}`, kind: "primary" },
      ],
    }, () => {
      void (async () => {
        await addTrustedDomain(reg);
        await appendEvent({ kind: "cred_trust_domain", site: reg, url: pageIdentity().href });
      })().catch((e: unknown) => {
        console.warn("[NavSentinel] event log append failed (cred_trust_domain/paste):", e);
      });
    });

    await appendEvent({ kind: "cred_paste_warn", site: pasteState.siteLabel, url: pageIdentity().href });
  } catch (e) {
    console.warn("[NavSentinel] credential paste handler failed:", e);
  }
}

// Window capture, registered at document_start: ahead of every page submit
// listener, so page script cannot stop a submit before the guard sees it.
// #1105: document.open() erases these (window included); the helper re-adds them.
addPersistentListener(window, "submit", (e) => {
  void handleSubmit(e as SubmitEvent);
  // handleSubmit cancels synchronously; a submit it held is not "let through". The
  // submitter is kept too, for pages that swap the button out while submitting.
  if (!e.defaultPrevented && e.isTrusted && e.target instanceof HTMLFormElement) {
    submitSeen.add(e.target);
    const submitter = (e as SubmitEvent).submitter;
    if (submitter) submitSeen.add(submitter);
  }
});
// #1220: remember password fields (and their forms) while they still look like one, so
// a later flip, swap or copy is caught. The observer sees a type flip even on a field
// that was never focused; an observer on `document` survives document.open() (see
// persistent_listener.ts) and reads no style.
const rememberWhenOn = (e: Event): void => { if (cachedCredMode !== "off") rememberPasswordInput(e); };
addPersistentListener(window, "focusin", rememberWhenOn);
addPersistentListener(window, "input", rememberWhenOn);
const rememberFlips = (records: MutationRecord[]): void => { if (!consentWithdrawn()) rememberFlippedPasswords(records); };
const typeFlips = new MutationObserver(rememberFlips);
const observeFlips = (root: Node): void => typeFlips.observe(root, {
  subtree: true, attributes: true, attributeFilter: ["type"], attributeOldValue: true,
});
observeFlips(document);
addPersistentListener(document, "paste", (e) => void handlePaste(e as ClipboardEvent));
// ConsentFix: stop a pasted or dropped loopback sign-in URL that carries an OAuth code.
// Window capture keeps it out of the field and away from the field's own listeners (a page
// listener added on window capture before this loader finished still sees a paste). The
// only way through is Heedline's own window, which a page cannot reach (#601).
let consentFixAllowed: string | null = null;
let consentFixAllowedAt = 0;
/** An allowance nobody used must not wait for a later paste (#1217). */
const CONSENTFIX_ALLOW_MS = 60_000;
function guardConsentFix(e: Event, text: string): void {
  if (cachedCredMode === "off" || !e.isTrusted) return;
  const host = pageIdentity().hostname;
  if (!isAuthCodePaste(text, host)) return;
  const allowed = consentFixAllowed === text && Date.now() - consentFixAllowedAt < CONSENTFIX_ALLOW_MS;
  consentFixAllowed = null;
  if (allowed) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  noticeWithReview(
    "Heedline stopped this: it is a sign-in code for your account. Whoever asks you to paste or send it is almost certainly trying to take over your account.",
    0,
    {
      title: "Sign-in code stopped",
      subtitle: "You pasted or dropped a code that signs in to your account. Anyone who gets it can use your account without your password. No real check or support person needs it. Allow it only if you are a developer testing your own sign-in: then paste it again within a minute.",
      kv: [{ k: "Page", v: normalizeHost(host) || "(unknown)" }],
      actions: [
        { id: "cancel", label: "Cancel", kind: "danger" },
        { id: "allow_once", label: "Allow once (I meant to)", kind: "primary" },
      ],
    },
    () => {
      consentFixAllowed = text;
      consentFixAllowedAt = Date.now();
    },
  );
  void appendEvent({
    kind: "cred_paste_warn",
    site: normalizeHost(host),
    url: pageIdentity().href,
    reasons: ["CONSENTFIX_PASTE_BLOCKED"],
  }).catch(() => {});
}
// Off or withdrawn: the text is not even read.
const mayReadText = (): boolean => cachedCredMode !== "off" && !consentWithdrawn();
addPersistentListener(window, "paste", (e) => {
  if (mayReadText()) guardConsentFix(e, (e as ClipboardEvent).clipboardData?.getData("text/plain") ?? "");
});
addPersistentListener(window, "drop", (e) => {
  if (mayReadText()) guardConsentFix(e, (e as DragEvent).dataTransfer?.getData("text/plain") ?? "");
});
addPersistentListener(window, "formdata", handleFormData);

// #1170: fetch-based kits never submit a form. Once per page, the first focus of a
// visible password field lazily checks the page address (warn-only toast). A page can
// focus the field before this script has loaded, so typing in it counts too.
let focusChecked = false;
const checkAddress = (e: Event): void => {
  const t = e.composedPath()[0];
  if (!e.isTrusted || focusChecked || cachedCredMode === "off" || !(t instanceof HTMLInputElement) ||
    !isPasswordTypeInput(t) || !isVisiblePasswordField(t)) return;
  focusChecked = true;
  void import("./credential_focus_warning")
    .then((m) => m.warnOnPasswordFocus(pageIdentity().href, t))
    .catch((err) => { console.warn("[NavSentinel] password focus check failed:", err); });
};
for (const type of ["focusin", "input"]) addPersistentListener(window, type, checkAddress);

// #1113: a script written by document.write() in the same task as document.open()
// adds its window capture listener before the helper above re-adds the guard, so it
// can stop a submit unseen. document.open() does not erase listeners on the
// Navigation API object, so this one stays ahead of every page listener. A user
// password-form navigation whose submit the guard never saw is cancelled and
// assessed. After a rewrite, an unseen one fails closed whatever the form looks like
// now (the page can switch the password field's type or move the submitter after
// submitting); before one, forms in shadow roots (whose submit never reaches the
// window) must keep working. A resumed form is re-assessed if it left its approved
// destination.
// ponytail: same-frame only; a submit targeting another window or frame stays open (#1186),
// except inside a component (guardRootSubmit).
type FormNavigateEvent = Event & { sourceElement?: Element | null; userInitiated: boolean; destination: { url: string } };
(self as { navigation?: EventTarget }).navigation?.addEventListener("navigate", (e) => {
  const n = e as FormNavigateEvent;
  const s = n.sourceElement;
  // A link has no .form; a submitter detached after its submit has form === null.
  const owner = s instanceof HTMLFormElement ? s : (s as HTMLButtonElement | null | undefined)?.form;
  if (owner === undefined || cachedCredMode === "off") return;
  const form = owner instanceof HTMLFormElement ? owner : null;
  // `onclick="form.submit()"` on a button sends the form before the button does, and the button's
  // own submit would replace it. That one is held now, so this one must not go out in its place,
  // without the button's value.
  if (form && s === form && Date.now() - (buttonHeldAt.get(form) ?? 0) < SAME_CLICK_MS) {
    scriptStopped.set(form, n.destination.url);
    return void n.preventDefault();
  }
  const approved = form ? resumedTo.get(form) : undefined;
  const seen = (!!form && submitSeen.has(form)) || (!!s && submitSeen.has(s));
  if (form) {
    resumedTo.delete(form);
    submitSeen.delete(form);
  }
  if (approved !== undefined ? !actionMoved(approved, n.destination.url) : seen || !n.userInitiated) return;
  const credential = !!form && isPasswordForm(form);
  if (!credential && !documentRewritten()) return;
  n.preventDefault();
  if (credential) void handleSubmit({
    target: form,
    submitter: s === form ? null : s,
    preventDefault() {},
    stopImmediatePropagation() {}
  } as unknown as SubmitEvent);
});

// #1228: inside a web component `submit` and `formdata` never leave its shadow root. The
// backstop above still sees a form that loads in this frame, after the page's own handlers.
// Two things got past it: a form that opens another tab, window or frame, and a password box
// in the component turned into text before it was sent. So the guard also listens in the
// root, from the moment the person focuses, clicks or types in the component: those events
// do reach the window. A root inside that root is found the same way, one level at a time.
// Adding a listener again does nothing.

/** Whether this submit loads outside this frame, where the backstop cannot see it. */
function leavesFrame(form: HTMLFormElement, submitter: HTMLElement | null): boolean {
  const base = Document.prototype.querySelector.call(document, "base[target]");
  const target = (submitter && domAttribute(submitter, "formtarget")) ?? domAttribute(form, "target") ??
    (base && domAttribute(base, "target")) ?? "";
  return !(top === window ? /^(_self|_top|_parent)?$/i : /^(_self)?$/i).test(target);
}
const judgedInRoot = new WeakSet<Event>();
/**
 * Runs before and after the page's own listeners, which can still change the target.
 * Only for the root's own form: one that the page places into a component from outside
 * passes through the root too, but the window has already judged it.
 */
function guardRootSubmit(e: Event): void {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || Node.prototype.getRootNode.call(form) !== e.currentTarget || e.defaultPrevented ||
    judgedInRoot.has(e) || !leavesFrame(form, (e as SubmitEvent).submitter)) return;
  judgedInRoot.add(e);
  // Not marked as seen: the backstop must still judge this form when it next stays here.
  void handleSubmit(e as SubmitEvent);
}
function guardRoot(e: Event): void {
  // In every root, the target is the outermost component on the event's way in.
  const host = e.target;
  if (!e.isTrusted || !(host instanceof HTMLElement)) return;
  const root = globalThis.chrome?.dom?.openOrClosedShadowRoot(host);
  if (!root) return;
  observeFlips(root);
  root.addEventListener("submit", guardRootSubmit, true);
  root.addEventListener("submit", guardRootSubmit);
  root.addEventListener("formdata", handleFormData, true);
  for (const type of ROOT_ENTRY) {
    root.addEventListener(type, rememberWhenOn, true);
    root.addEventListener(type, guardRoot, true);
  }
}
const ROOT_ENTRY = ["focusin", "click", "input"];
for (const type of ROOT_ENTRY) addPersistentListener(window, type, guardRoot);
