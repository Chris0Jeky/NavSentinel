/**
 * login-form-actions.mjs — login-form survey helpers for measure-fp.mjs (#801).
 *
 * measure-fp never focuses or submits a credential form, so its prompt-based FP
 * rate cannot see a credential-scoring change such as IP_ACTION_HOST. These
 * helpers record where each visited page's password forms would submit, so a
 * run also measures how often legitimate sites post logins to an IP literal.
 * Nothing here types into, focuses or submits a form.
 */

import { isIP } from "node:net";

/**
 * Runs inside one document (pass to frame.evaluate for each frame). Returns the resolved action URL
 * of every form that contains a password field. `form.action` is already
 * resolved by the browser and falls back to the document URL when the attribute
 * is missing or empty. A submit control's `formaction` override is included too.
 *
 * @returns {{ pageUrl: string, actionUrl: string }[]}
 */
export function collectLoginFormActionsInPage() {
  const out = [];
  const seen = new Set();
  const push = (actionUrl) => {
    if (typeof actionUrl !== "string" || seen.has(actionUrl)) return;
    seen.add(actionUrl);
    out.push({ pageUrl: document.location.href, actionUrl });
  };
  for (const form of Array.from(document.forms)) {
    // Associated controls, not only descendants: a password field or submit
    // button outside the <form> can join it with form="id", as the shipped
    // credential guard also counts. form.elements already includes them in a
    // browser; the id lookup covers DOMs that do not.
    const controls = new Set(Array.from(form.elements));
    if (form.id) {
      for (const el of Array.from(document.querySelectorAll("[form]"))) {
        if (el.getAttribute("form") === form.id) controls.add(el);
      }
    }
    const list = Array.from(controls);
    // The type property is lower-cased, so TYPE="PASSWORD" still matches.
    const hasPassword = list.some((el) => el.tagName === "INPUT" && /** @type {HTMLInputElement} */ (el).type === "password");
    if (!hasPassword) continue;
    push(form.action || document.location.href);
    for (const el of list) {
      if (!el.hasAttribute("formaction")) continue;
      const override = /** @type {HTMLButtonElement | HTMLInputElement} */ (el).formAction;
      if (override) push(override);
    }
  }
  return out;
}

/**
 * True when a URL hostname is an IPv4 or IPv6 literal. URL parsing already
 * canonicalises IPv4 forms (0x7f.1 becomes 127.0.0.1); IPv6 keeps brackets.
 *
 * @param {string} hostname
 */
export function hostIsIpLiteral(hostname) {
  if (typeof hostname !== "string" || hostname === "") return false;
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return isIP(bare) !== 0;
}

/**
 * Adds the action host and an IP-literal flag to collected entries. Entries
 * whose action is not an http(s) URL are dropped (javascript:, about:blank).
 *
 * @param {{ pageUrl: string, actionUrl: string }[]} entries
 * @returns {{ pageUrl: string, actionUrl: string, actionHost: string, ipLiteral: boolean }[]}
 */
export function classifyLoginFormActions(entries) {
  const out = [];
  for (const entry of entries ?? []) {
    let url;
    try {
      url = new URL(entry.actionUrl, entry.pageUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    out.push({
      pageUrl: entry.pageUrl,
      actionUrl: url.href,
      actionHost: url.hostname,
      ipLiteral: hostIsIpLiteral(url.hostname),
    });
  }
  return out;
}
