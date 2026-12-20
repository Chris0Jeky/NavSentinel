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
 * Runs inside the page (pass to page.evaluate). Returns the resolved action URL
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
    // The type property is lower-cased, so TYPE="PASSWORD" still matches.
    const hasPassword = Array.from(form.querySelectorAll("input")).some((input) => input.type === "password");
    if (!hasPassword) continue;
    push(form.action || document.location.href);
    for (const control of Array.from(form.querySelectorAll("[formaction]"))) {
      const override = /** @type {HTMLButtonElement | HTMLInputElement} */ (control).formAction;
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
