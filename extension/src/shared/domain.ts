import type { CredentialSettings } from "./storage";
import { isSameCompany } from "./company_sites";
import { PSL_TRIE, PSL_WORDS } from "./psl_trie";

/** 1: a rule from the list's ICANN section (co.uk). 2: from its PRIVATE section (vercel.app). */
type TrieNode = { [label: string]: TrieNode | 1 | 2 };

/**
 * Decode the text trie written by scripts/update-psl.mjs (encodeTrie): entries are
 * comma-separated, a leaf is its bare label, a node is label{children}, prefixed
 * with "+" when the node itself is a public suffix. A bare "-" makes every later
 * entry of its node, at any depth, a PRIVATE one. Nodes have no prototype, so no
 * label can reach Object.prototype.
 */
export function decodePslTrie(text: string): TrieNode {
  const root: TrieNode = Object.create(null);
  const stack: [TrieNode, 1 | 2][] = [];
  let top = root;
  let mark: 1 | 2 = 1;
  // Labels sit at even indexes, each followed by its delimiter (",", "{" or "}").
  const parts = text.split(/([,{}])/);
  for (let k = 0; k < parts.length; k += 2) {
    let label = parts[k] as string;
    const delimiter = parts[k + 1];
    if (delimiter === "{") {
      const child: TrieNode = Object.create(null);
      if (label[0] === "+") {
        label = label.slice(1);
        child[""] = mark;
      }
      top[label] = child;
      stack.push([top, mark]);
      top = child;
    } else {
      if (label === "-") mark = 2;
      else if (label) top[label] = mark;
      if (delimiter === "}") [top, mark] = stack.pop() as [TrieNode, 1 | 2];
    }
  }
  return root;
}

/** Expand one line written by packTrie (scripts/update-psl.mjs) to text decodePslTrie reads. */
export function unpackPslLine(line: string, words: string): string {
  // A symbol is one character, or one of ' ~ ^ _ | @ and one character. A word may use earlier words.
  const runs = new Map<string, string>();
  const unpack = (text: string) => text.replace(/['~^_|@][^]|[^a-z0-9,{}*!+-]/g, (symbol) => runs.get(symbol) ?? symbol);
  for (const word of words.split(" ")) {
    const size = /^['~^_|@]/.test(word) ? 2 : 1;
    runs.set(word.slice(0, size), unpack(word.slice(size)));
  }
  return `${unpack(line)}}`;
}

const NO_RULES: TrieNode = Object.create(null);
let pslLines: Map<string, string> | undefined;
const pslRoots = new Map<string, TrieNode>();

/** The trie below one top-level label: a page needs a handful of them, never all 300. */
function pslRootFor(topLabel: string): TrieNode {
  let root = pslRoots.get(topLabel);
  if (!root) {
    pslLines ??= new Map(PSL_TRIE.split("\n").map((line) => [line.slice(line[0] === "+" ? 1 : 0, line.indexOf("{")), line]));
    const line = pslLines.get(topLabel);
    if (!line) return NO_RULES;
    root = decodePslTrie(unpackPslLine(line, PSL_WORDS));
    pslRoots.set(topLabel, root);
  }
  return root;
}

export function normalizeHost(host: string): string {
  if (!host) return "";
  // Strip all trailing dots (not just one) so the function is idempotent:
  // normalizeHost("a..") must equal normalizeHost(normalizeHost("a..")).
  // NFKC BEFORE lowercase: compatibility characters (fullwidth "ｐａｙｐａｌ",
  // "．" full stop, Roman numerals, Kelvin sign) fold to their canonical forms
  // first, so lookalike matching compares what the user actually sees instead
  // of the raw confusable code points. Idempotent: NFKC output re-normalizes
  // to itself and lowercasing is already stable (incl. Turkish İ -> i̇).
  let h = host.normalize("NFKC").toLowerCase().replace(/\.+$/, "");
  // Unwrap a bracketed IPv6 literal ("[2001:db8::1]" -> "2001:db8::1"). URL
  // hostnames bracket IPv6 literals, but the brackets are not part of the
  // canonical host: leaving them would defeat isIPv6 (so the +35 IP_HOST
  // credential signal never fires for IPv6-literal phishing pages) and make
  // getRegistrableDomain return the bracketed string. Only unwrap when the inner
  // value is an actual IPv6 literal, so a future caller passing an
  // attacker-influenced bracketed string can't have brackets silently stripped
  // (URL.hostname only ever brackets a real IPv6 address). Idempotent: the
  // unwrapped form has no brackets.
  if (h.startsWith("[") && h.endsWith("]")) {
    const inner = h.slice(1, -1);
    if (isIPv6(inner)) h = inner;
  }
  return h;
}

function isIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})(\.\d{1,3}){3}$/);
  if (!m) return false;
  const parts = host.split(".").map((x) => Number(x));
  return parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255);
}

function isIPv6(host: string): boolean {
  if (!host.includes(":")) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(host)) return false;
  // ":::" is never valid, and "::" elision may appear at most once.
  if (host.includes(":::")) return false;
  const firstElision = host.indexOf("::");
  if (firstElision !== -1 && host.indexOf("::", firstElision + 2) !== -1) return false;

  const isGroup = (g: string): boolean => /^[0-9a-fA-F]{1,4}$/.test(g);

  // Validate one side of an optional "::" elision. Returns the number of
  // 16-bit groups, or -1 when invalid. An IPv4 dotted-quad tail (only legal
  // as the final piece of the whole address) counts as two groups.
  const checkSide = (side: string, allowV4Tail: boolean): number => {
    if (side === "") return 0;
    const pieces = side.split(":");
    let count = 0;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i] as string;
      if (p.includes(".")) {
        if (!allowV4Tail || i !== pieces.length - 1 || !isIPv4(p)) return -1;
        count += 2;
      } else {
        if (!isGroup(p)) return -1;
        count += 1;
      }
    }
    return count;
  };

  if (firstElision === -1) {
    // No elision: exactly 8 groups (an embedded dotted quad counts as 2).
    return checkSide(host, true) === 8;
  }
  const left = checkSide(host.slice(0, firstElision), false);
  const right = checkSide(host.slice(firstElision + 2), true);
  if (left < 0 || right < 0) return false;
  // The elision must compress at least one group.
  return left + right <= 7;
}

export function isIPAddress(host: string): boolean {
  const h = normalizeHost(host);
  return isIPv4(h) || isIPv6(h);
}

/**
 * Render a host for safe insertion into a URL authority. normalizeHost /
 * getRegistrableDomain return IPv6 literals UNbracketed ("2001:db8::1"), but a
 * URL authority requires them bracketed ("https://[2001:db8::1]/"); concatenating
 * the bare form yields an invalid URL that throws. Re-bracket an unbracketed IPv6
 * literal; leave hostnames and IPv4 literals unchanged.
 */
export function hostForUrl(host: string): string {
  if (host && !host.startsWith("[") && host.includes(":") && isIPv6(host)) {
    return `[${host}]`;
  }
  return host;
}

function splitLabels(host: string): string[] {
  const h = normalizeHost(host);
  if (!h) return [];
  return h.split(".").filter(Boolean);
}

/**
 * Count how many labels from the right form the public suffix for this host,
 * using the PSL trie.  Returns the number of labels in the public suffix,
 * or 0 if no rule matches (fallback: treat TLD as the public suffix), and how
 * many of them name a hosting service (vercel.app: 2). That is 0 for an ICANN
 * suffix (co.uk), and leaves out a wildcard label, which the customer picks.
 *
 * Algorithm (per https://wiki.mozilla.org/Public_Suffix_List/Algorithm):
 *   Walk labels right-to-left. At each level check:
 *     1. If the current label has an exception marker ("!"), stop — it is NOT
 *        part of the public suffix.
 *     2. If the current label has an exact match in the trie, descend.
 *     3. Else if a wildcard ("*") child exists, use that.
 *     4. Else stop — the trie has no deeper rule.
 */
function pslSuffix(labels: string[]): [length: number, hosting: number] {
  let node: TrieNode = pslRootFor(labels[labels.length - 1] as string);
  let depth = 0;
  let confirmedSuffix = 0;
  let hosting = 0;

  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i] as string;

    // Check for an exact match first. Object.hasOwn so a "__proto__" label
    // (valid in a URL hostname) can't detour the walk onto Object.prototype —
    // the same class classifyDomain already guards. No PSL rule contains such
    // a label, so the detour can only waste cycles today; the walk must still
    // never leave the trie.
    const exactChild = Object.hasOwn(node, label) ? node[label] : undefined;
    if (typeof exactChild === "number") {
      // Compact PSL leaf: this label is a public suffix and has no children.
      return [depth + 1, exactChild === 2 ? depth + 1 : 0];
    }
    if (exactChild !== undefined) {
      // Check exception marker on the matched child
      if (exactChild["!"]) {
        // This label is an exception to a wildcard rule.
        // The public suffix is everything traversed so far (depth),
        // because the exception implies the parent path is a valid suffix.
        confirmedSuffix = depth;
        break;
      }
      node = exactChild;
      depth++;
      // Only confirm this depth if the node is a valid suffix endpoint
      if (node[""]) {
        confirmedSuffix = depth;
        hosting = node[""] === 2 ? depth : 0;
      }
      continue;
    }

    // Check for wildcard
    const wildChild = node["*"];
    if (typeof wildChild === "number") {
      // Compact wildcard leaf: any matching label is a public suffix.
      return [depth + 1, wildChild === 2 ? depth : 0];
    }
    if (wildChild !== undefined) {
      node = wildChild;
      depth++;
      // Wildcard matches always confirm the suffix
      confirmedSuffix = depth;
      continue;
    }

    // No match at this level — stop
    break;
  }

  return [confirmedSuffix, hosting];
}

export function getRegistrableDomain(host: string): string {
  const h = normalizeHost(host);
  if (!h) return "";
  if (isIPAddress(h)) return h;

  const labels = splitLabels(h);
  if (labels.length === 0) return "";

  const [suffixLen] = pslSuffix(labels);

  // If PSL matched nothing, fall back to treating the TLD as the suffix
  const effectiveSuffix = suffixLen > 0 ? suffixLen : 1;

  // The registrable domain is the public suffix + one label to the left
  const regLen = effectiveSuffix + 1;

  if (labels.length <= effectiveSuffix) {
    // The entire hostname IS a public suffix (or shorter) — return as-is
    return h;
  }

  return labels.slice(-regLen).join(".");
}

function subdomainDepth(host: string): number {
  const h = normalizeHost(host);
  if (!h || isIPAddress(h)) return 0;
  const labels = splitLabels(h);
  const regLabels = splitLabels(getRegistrableDomain(h));
  return Math.max(0, labels.length - regLabels.length);
}

function containsPunycode(host: string): boolean {
  return normalizeHost(host)
    .split(".")
    .some((label) => label.startsWith("xn--"));
}

type ScriptClass =
  | "Latin"
  | "Greek"
  | "Cyrillic"
  | "CJK"
  | "Arabic"
  | "Hebrew"
  | "Digit"
  | "Common"
  | "Other";

function charScript(cp: number): ScriptClass {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return "Latin";
  if (cp >= 0x30 && cp <= 0x39) return "Digit";
  if ((cp >= 0x00c0 && cp <= 0x024f) || (cp >= 0x1e00 && cp <= 0x1eff)) return "Latin";
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return "Greek";
  if (
    (cp >= 0x0400 && cp <= 0x052f) ||
    (cp >= 0x2de0 && cp <= 0x2dff) ||
    (cp >= 0xa640 && cp <= 0xa69f)
  ) {
    return "Cyrillic";
  }
  // Han, Hiragana, Katakana, Hangul, and Bopomofo share ONE bucket: a
  // Japanese host legitimately mixes Kanji + Kana, so splitting them would
  // false-positive on ordinary IDNs. Latin+CJK still flags via the bucket pair.
  if (
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
    (cp >= 0x3100 && cp <= 0x312f) || // Bopomofo
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Extension A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0x20000 && cp <= 0x2b739)  // CJK Extensions B-F (astral)
  ) {
    return "CJK";
  }
  if (
    (cp >= 0x0590 && cp <= 0x05ff) || // Hebrew
    (cp >= 0xfb1d && cp <= 0xfb4f)    // Hebrew presentation forms
  ) {
    return "Hebrew";
  }
  if (
    (cp >= 0x0600 && cp <= 0x06ff) || // Arabic
    (cp >= 0x0750 && cp <= 0x077f) || // Arabic Supplement
    (cp >= 0x08a0 && cp <= 0x08ff) || // Arabic Extended-A
    (cp >= 0xfb50 && cp <= 0xfdff) || // Arabic presentation forms-A
    (cp >= 0xfe70 && cp <= 0xfeff)    // Arabic presentation forms-B
  ) {
    return "Arabic";
  }
  if (cp === 0x2d || cp === 0x2e) return "Common";
  return "Other";
}

export function isMixedScript(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  // Punycode labels are ASCII, so also check each decoded xn-- label on its own:
  // xn--pypal-4ve (Cyrillic a in paypal) is mixed; xn--wgv71a (CJK) is not (#1196).
  // Decoded labels count only a mix of the confusable scripts (Latin, Cyrillic,
  // Greek): Latin+CJK labels such as tokyo-<kanji> are ordinary Japanese hosts.
  return hasTwoLetterScripts(h) || h.split(".").some((label) =>
    label.startsWith("xn--") && hasTwoConfusableScripts(decodePunycode(label.slice(4)) ?? ""));
}

function hasTwoConfusableScripts(text: string): boolean {
  const scripts = new Set<ScriptClass>();
  for (const ch of text) {
    const script = charScript(ch.codePointAt(0) ?? 0);
    if (script === "Latin" || script === "Cyrillic" || script === "Greek") scripts.add(script);
  }
  return scripts.size >= 2;
}

function hasTwoLetterScripts(text: string): boolean {
  const scripts = new Set<ScriptClass>();
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const script = charScript(cp);
    if (script === "Digit" || script === "Common") continue;
    scripts.add(script);
    if (scripts.size >= 2) break;
  }

  // Flag any TWO distinct letter scripts (Latin/Cyrillic/Greek/CJK/Arabic/
  // Hebrew). Single-script hosts — including legitimate pure-CJK, pure-Arabic,
  // or pure-Hebrew IDNs — stay unflagged; "Other" (unclassified scripts like
  // Thai or Devanagari) is ignored as before, conservatively.
  let letterScripts = 0;
  for (const s of scripts) {
    if (s !== "Other") letterScripts++;
  }
  return letterScripts >= 2;
}

/**
 * Maximum input length for Levenshtein distance computation.
 * DNS hostnames are limited to 253 characters; anything beyond that
 * is either malformed or adversarial. We bail out early to prevent
 * quadratic time/memory usage on crafted inputs.
 */
const LEVENSHTEIN_MAX_LEN = 253;

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  // Iterate code points, not UTF-16 units: charCodeAt splits surrogate pairs,
  // so one astral character (emoji, CJK Ext B) counted as two edits.
  const aChars = Array.from(a);
  const bChars = Array.from(b);
  const n = aChars.length;
  const m = bChars.length;
  if (n === 0) return m;
  if (m === 0) return n;
  // Guard against pathologically long inputs
  if (n > LEVENSHTEIN_MAX_LEN || m > LEVENSHTEIN_MAX_LEN) {
    return Math.max(n, m);
  }

  const prev = new Array<number>(m + 1);
  const cur = new Array<number>(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;

  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    const ai = aChars[i - 1];
    for (let j = 1; j <= m; j++) {
      const cost = ai === bChars[j - 1] ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    for (let j = 0; j <= m; j++) prev[j] = cur[j] ?? 0;
  }

  return prev[m] ?? m;
}

/** Whether a trusted domain at this edit distance is close enough to count as a look-alike's target. */
type IsNear = (target: string, distance: number) => boolean;

/** A name without what a misspelling adds: other characters, hyphens, digits, doubled or swapped letters. */
const spelling = (label: string): string =>
  [...normalizeHomoglyphs(label).replaceAll("l", "i").replace(/[-\d]/g, "").replace(/(.)\1+/g, "$1")].sort().join("");

/**
 * Short names sit close to each other by chance (ebay/etsy, ikea/nike, ups/usps): no edit counts
 * up to 3 letters and one at 4, unless one name is a misspelling of the other.
 */
function editsAllowed(host: string, target: string): number {
  const [a, b] = [host, target].map((name) => name.split(".")[0]!) as [string, string];
  const key = spelling(a);
  return a === b || (key.length > 1 && key === spelling(b)) ? Infinity : [0, 0, 0, 0, 1][Math.min(a.length, b.length)] ?? Infinity;
}

export function findClosestLookalike(
  currentRegDomain: string,
  trustedRegDomains: string[],
  // The host as the user's browser sees it when currentRegDomain is its IDN
  // skeleton; only an exact match with this one is "the trusted domain itself".
  selfRegDomain: string = currentRegDomain,
  near?: IsNear
): { target: string; distance: number } | null {
  const cur = normalizeHost(currentRegDomain);
  if (!cur) return null;
  const self = normalizeHost(selfRegDomain);

  let best: { target: string; distance: number } | null = null;
  for (const t of trustedRegDomains ?? []) {
    const target = normalizeHost(t);
    if (!target || target === self) continue;
    // Raw and decoded forms both count, so decoding can only add a lookalike hit:
    // a trusted IDN (example.xn--p1acf) stays close to its raw-form spoofs.
    const distance = self && self !== cur
      ? Math.min(levenshtein(cur, target), levenshtein(self, target))
      : levenshtein(cur, target);
    if ((!best || distance < best.distance) && (!near || near(target, distance))) {
      best = { target, distance };
    }
  }

  return best;
}

export function safeUrlParse(url: string, base?: string): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

export interface RiskReason {
  code: string;
  label: string;
  /** The whole site name is a brand's, spelled with look-alike characters. */
  spoof?: true;
}

export interface RiskResult {
  score: number;
  severity: "none" | "low" | "medium" | "high";
  reasons: RiskReason[];
  page: {
    url: string;
    host: string;
    registrableDomain: string;
    isHttps: boolean;
    isTrusted: boolean;
  };
  action: {
    url: string;
    host: string;
    registrableDomain: string;
    isHttps: boolean;
    isTrusted: boolean;
  };
  lookalike: { target: string; distance: number } | null;
}

export function recalcSeverity(score: number): RiskResult["severity"] {
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  if (score >= 15) return "low";
  return "none";
}

export function computeCredentialRisk(params: {
  pageUrl: string;
  actionUrl: string;
  trustedDomains: string[];
  config: CredentialSettings;
}): RiskResult {
  const cfg = params.config;
  const trusted = params.trustedDomains ?? [];

  const page = safeUrlParse(params.pageUrl);
  const action = safeUrlParse(params.actionUrl, params.pageUrl);

  const reasons: RiskReason[] = [];
  let score = 0;

  const pageHost = page ? normalizeHost(page.hostname) : "";
  const actionHost = action ? normalizeHost(action.hostname) : "";
  const pageReg = pageHost ? getRegistrableDomain(pageHost) : "";
  const actionReg = actionHost ? getRegistrableDomain(actionHost) : "";
  const pageHttps = page ? page.protocol === "https:" : false;
  const actionHttps = action ? action.protocol === "https:" : false;
  const pageTrusted = !!(pageReg && trusted.includes(pageReg));
  const actionTrusted = !!(actionReg && trusted.includes(actionReg));

  if (page && !pageHttps) {
    score += 55;
    reasons.push({
      code: "NON_HTTPS_PAGE",
      label: "Page is not HTTPS (credentials can be intercepted)."
    });
  }

  if (action && !actionHttps) {
    score += 45;
    reasons.push({
      code: "NON_HTTPS_ACTION",
      label: "Form action is not HTTPS."
    });
  }

  if (page && page.username) {
    score += 35;
    reasons.push({
      code: "USERINFO_IN_URL",
      label: "URL contains userinfo (the user@host trick)."
    });
  }

  if (pageHost && isIPAddress(pageHost)) {
    score += 35;
    reasons.push({
      code: "IP_HOST",
      label: "Hostname is an IP address (unusual for real login pages)."
    });
  }

  // An IP-literal form destination is as unusual as an IP-literal page, so
  // it carries the same weight. Skipped when the page host is already an IP
  // literal: that case already scored IP_HOST above and must not change.
  // Skipped too when the user trusts both the page and that address: this
  // signal alone would then warn at every sign-in, with nothing left to trust.
  if (
    actionHost && isIPAddress(actionHost) && !(pageHost && isIPAddress(pageHost)) &&
    !(pageTrusted && actionTrusted)
  ) {
    score += 35;
    reasons.push({
      code: "IP_ACTION_HOST",
      label: "Form action hostname is an IP address (unusual for real login destinations)."
    });
  }

  if (pageHost && containsPunycode(pageHost)) {
    score += 25;
    reasons.push({
      code: "PUNYCODE_HOST",
      label: "Hostname contains punycode (xn--). Potential IDN homograph."
    });
  }

  if (pageHost && isMixedScript(pageHost)) {
    score += 25;
    reasons.push({
      code: "MIXED_SCRIPT_HOST",
      label: "Hostname mixes scripts (different alphabets). Potential homograph."
    });
  }

  const depth = pageHost ? subdomainDepth(pageHost) : 0;
  if (depth >= 3) {
    score += 10;
    reasons.push({
      code: "DEEP_SUBDOMAIN",
      label: `Deep subdomain depth (${depth}).`
    });
  }

  if (pageHost && actionHost && pageHost !== actionHost) {
    if (!actionTrusted) {
      score += 18;
      reasons.push({
        code: "CROSS_SITE_ACTION",
        label: "Form submits to a different host than the page."
      });
    } else {
      score += 5;
      reasons.push({
        code: "CROSS_SITE_ACTION_TRUSTED",
        label: "Form submits cross-site, but destination is trusted."
      });
    }
  }

  const maxDistance = Number.isFinite(cfg.similarity.maxDistance)
    ? cfg.similarity.maxDistance
    : 2;
  const isNear: IsNear = (target, distance) =>
    distance <= Math.min(maxDistance, editsAllowed(lookReg, target)) && !isSameCompany(pageReg, target);
  // Lookalike checks run on the decoded IDN skeleton, so xn--pypal-4ve.com is
  // compared as "paypal.com"; any other host is its own skeleton.
  const lookReg = pageHost ? getRegistrableDomain(idnSkeletonHost(pageHost)) : "";
  const lookalike = cfg.similarity.enabled && pageReg
    ? findClosestLookalike(lookReg, trusted, pageReg, isNear)
    : null;

  if (cfg.similarity.enabled) {
    if (lookalike) {
      score += 45;
      reasons.push({
        code: "LOOKALIKE_DOMAIN",
        label: `Domain is similar to trusted domain "${lookalike.target}" (edit distance ${lookalike.distance}).`
      });
    }
  }

  // Enhanced lookalike checks (P1-03)
  if (cfg.similarity.enabled && pageHost) {
    const enhanced = detectLookalike(pageHost, trusted, lookalike, isNear);

    // Homoglyph-normalized Levenshtein (catches paypa1.com -> paypal.com)
    if (enhanced.homoglyphLevenshtein && !lookalike) {
      // Only add if raw Levenshtein didn't already catch it
      score += 45;
      reasons.push({
        code: "HOMOGLYPH_LOOKALIKE",
        label: `Domain resembles trusted domain "${enhanced.homoglyphLevenshtein.target}" after homoglyph normalization (normalized distance ${enhanced.homoglyphLevenshtein.distance}).`
      });
    }

    // Brand keyword in registrable domain (catches paypal-secure.com and
    // obfuscated exact spoofs like paypa1.com / pay-pal.com).
    if (enhanced.brandKeyword) {
      const bk = enhanced.brandKeyword;
      score += 40;
      reasons.push({
        code: "BRAND_KEYWORD_DOMAIN",
        label: bk.exact
          ? `Look-alike domain spoofing brand "${bk.brand}" (impersonating ${bk.canonicalDomain}).`
          : `Domain contains brand keyword "${bk.brand}" with extra characters (impersonating ${bk.canonicalDomain}).`,
        ...(bk.exact && { spoof: true })
      });
    }

    // Subdomain stuffing (catches paypal.login.example.com)
    if (enhanced.subdomainStuffing) {
      score += 35;
      reasons.push({
        code: "SUBDOMAIN_STUFFING",
        label: `Brand name "${enhanced.subdomainStuffing.brand}" is placed in front of an unrelated domain (impersonating ${enhanced.subdomainStuffing.canonicalDomain}).`
      });
    }
  }

  if (!pageTrusted) {
    score += 10;
    reasons.push({
      code: "UNTRUSTED_DOMAIN",
      label: "Domain is not in your trusted list."
    });
  }

  score = Math.max(0, Math.min(100, score));

  const severity = recalcSeverity(score);

  return {
    score,
    severity,
    reasons,
    page: {
      url: page ? page.href : String(params.pageUrl || ""),
      host: pageHost,
      registrableDomain: pageReg,
      isHttps: pageHttps,
      isTrusted: pageTrusted
    },
    action: {
      url: action ? action.href : String(params.actionUrl || ""),
      host: actionHost,
      registrableDomain: actionReg,
      isHttps: actionHttps,
      isTrusted: actionTrusted
    },
    lookalike
  };
}


// ---------------------------------------------------------------------------
// Enhanced lookalike detection (P1-03)
// ---------------------------------------------------------------------------

/**
 * Top 50 phishing-target brands. Each entry is [brand keyword, canonical domain].
 * The brand keyword is used for substring matching; the canonical domain is used
 * for subdomain-stuffing checks.
 */
const BRAND_LIST: ReadonlyArray<readonly [brand: string, domain: string]> = [
  ["google", "google.com"],
  ["gmail", "gmail.com"],
  ["youtube", "youtube.com"],
  ["apple", "apple.com"],
  ["icloud", "icloud.com"],
  ["microsoft", "microsoft.com"],
  ["outlook", "outlook.com"],
  ["amazon", "amazon.com"],
  ["paypal", "paypal.com"],
  ["netflix", "netflix.com"],
  ["facebook", "facebook.com"],
  ["instagram", "instagram.com"],
  ["whatsapp", "whatsapp.com"],
  ["twitter", "twitter.com"],
  ["linkedin", "linkedin.com"],
  ["dropbox", "dropbox.com"],
  ["adobe", "adobe.com"],
  ["spotify", "spotify.com"],
  ["ebay", "ebay.com"],
  ["chase", "chase.com"],
  ["wellsfargo", "wellsfargo.com"],
  ["bankofamerica", "bankofamerica.com"],
  ["citibank", "citibank.com"],
  ["usbank", "usbank.com"],
  ["capitalone", "capitalone.com"],
  ["americanexpress", "americanexpress.com"],
  ["hsbc", "hsbc.com"],
  ["barclays", "barclays.com"],
  ["coinbase", "coinbase.com"],
  ["binance", "binance.com"],
  ["kraken", "kraken.com"],
  ["blockchain", "blockchain.com"],
  ["stripe", "stripe.com"],
  ["shopify", "shopify.com"],
  ["walmart", "walmart.com"],
  ["bestbuy", "bestbuy.com"],
  ["github", "github.com"],
  ["gitlab", "gitlab.com"],
  ["discord", "discord.com"],
  ["reddit", "reddit.com"],
  ["yahoo", "yahoo.com"],
  ["docusign", "docusign.com"],
] as const;

/**
 * Known legitimate domains owned by brands that would otherwise
 * false-positive on brand-keyword detection. Keyed by brand keyword,
 * each value is a set of registrable domains that belong to the brand
 * and should NOT trigger BRAND_KEYWORD_DOMAIN or SUBDOMAIN_STUFFING.
 *
 * This list is intentionally conservative -- only high-traffic domains
 * that users encounter daily are included.
 *
 * AUTHENTICITY BAR (#320): an entry that is a syntactically valid registrable
 * domain but is NOT actually controlled by the named brand is a free pass
 * through lookalike detection -- and an entry that is not registered at all can
 * be bought by anyone. Add an entry only with concrete evidence of brand
 * control (registry RDAP + authoritative nameservers, or vendor documentation),
 * and record that evidence inline. Every entry below was DNS/RDAP-swept on
 * 2026-08-07; all resolve with brand-consistent nameservers.
 *
 * The "<brand>.github.io" entries: GitHub serves that name only to the account
 * of the same name, and on 2026-12-23 api.github.com/orgs/<brand> reported
 * is_verified (GitHub checked the organization's domain) for each one listed.
 * Brands without that mark (paypal, netflix, facebook, ...) are left out.
 *
 * @internal Exported only so tests can assert the registrable-domain invariant
 * (see tests/psl-domain.test.ts). This is the live singleton consulted by
 * `isBrandAlias`; the `ReadonlyMap`/`ReadonlySet` types are compile-time only,
 * so consumers MUST NOT mutate it at runtime -- doing so would corrupt brand
 * detection for the lifetime of the module. Treat strictly as read-only.
 */
export const BRAND_KNOWN_ALIASES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["google", new Set([
    "googleapis.com", "googleusercontent.com", "googlevideo.com",
    "googletagmanager.com", "googlesyndication.com", "googleadservices.com",
    "googleads.com", "googlechrome.com", "googleanalytics.com",
    "googlemail.com", "googledomains.com", "google-analytics.com",
    "google.github.io",
  ])],
  ["microsoft", new Set([
    "microsoftonline.com", "microsoft365.com", "microsoftstream.com",
    "microsoftedge.com", "microsoft.github.io",
  ])],
  ["amazon", new Set([
    // "amazonws.com" (no 'a') is NOT a typosquat of amazonaws.com -- it is
    // Amazon's own defensive registration, so it stays. Evidence 2026-08-07
    // (#320): rdap.verisign.com/com/v1/domain/amazonws.com -> registrar
    // "MarkMonitor Inc.", nameservers NS1/NS2.AMZNDNS.{COM,NET,ORG,CO.UK}
    // (Amazon's corporate DNS, same set that serves amazonpay.com), registered
    // 2004-01-07; its A record 207.171.166.22 falls in ARIN network AMAZON-01
    // (rdap.arin.net/registry/ip/207.171.166.22, registrant "Amazon.com, Inc.").
    // It serves no HTTP content, so it is inert rather than user-visible.
    "amazonaws.com", "amazonws.com", "amazontrust.com",
    "amazonpay.com", "amazoncognito.com",
  ])],
  ["discord", new Set(["discordapp.com", "discord.github.io"])],
  ["reddit", new Set(["redditmedia.com", "redditinc.com", "redditstatic.com", "reddit.github.io"])],
  ["shopify", new Set(["shopifycloud.com", "shopifysvc.com", "shopify.github.io"])],
  ["github", new Set(["githubusercontent.com", "githubassets.com", "github.github.io"])],
  ["gitlab", new Set(["gitlab.io"])],
  ["apple", new Set(["apple-dns.net", "apple.github.io"])],
  ["facebook", new Set(["facebookcorewwwi.onion", "facebookmail.com"])],
  // No "instagram" entry. The former "instagramstatic.com" alias was removed in
  // #320: the domain is UNREGISTERED (2026-08-07 --
  // rdap.verisign.com/com/v1/domain/instagramstatic.com returns HTTP 404, and it
  // is NXDOMAIN at 8.8.8.8), so anyone could register it and inherit exemption
  // from BRAND_KEYWORD_DOMAIN and SUBDOMAIN_STUFFING on a domain containing
  // "instagram". Meta's documented Instagram CDN is cdninstagram.com (RDAP:
  // registrar "RegistrarSafe, LLC", nameservers A-D.NS.INSTAGRAM.COM) -- it is
  // deliberately NOT added here, because adding an allowlist entry loosens
  // detection and should follow an observed false positive, not an audit.
  ["netflix", new Set(["nflxext.com", "nflxvideo.net"])],
  ["stripe", new Set(["stripecdn.com"])],
  ["yahoo", new Set(["yahooapis.com", "yahoodns.net"])],
  ["coinbase", new Set(["coinbasecloud.com"])],
  ["linkedin", new Set(["linkedin.github.io"])],
  ["dropbox", new Set(["dropbox.github.io"])],
  ["adobe", new Set(["adobe.github.io"])],
  ["hsbc", new Set(["hsbc.github.io"])],
  ["binance", new Set(["binance.github.io"])],
  ["blockchain", new Set(["blockchain.github.io"])],
  ["docusign", new Set(["docusign.github.io"])],
]);

/**
 * Check if a registrable domain is a known legitimate alias of a brand.
 */
function isBrandAlias(brand: string, registrableDomain: string): boolean {
  const aliases = BRAND_KNOWN_ALIASES.get(brand);
  return aliases ? aliases.has(registrableDomain) : false;
}


/**
 * Static table of visually confusable character replacements.
 * Maps a confusable substring to its canonical Latin form.
 * Order matters: multi-char patterns must come before single-char ones
 * so that 'rn' is normalized to 'm' before 'r' or 'n' are processed individually.
 */
const HOMOGLYPH_MAP: ReadonlyArray<readonly [from: string, to: string]> = [
  // Multi-char patterns (must come first)
  ["rn", "m"],
  ["vv", "w"],
  // Note: "cl" -> "d" was removed due to high false-positive rate
  // (e.g. "include" -> "indude", "clinic" -> "dinic").
  // Single-char confusables
  ["0", "o"],
  ["1", "l"],
  ["!", "l"],
  ["|", "l"],
  ["5", "s"],
  ["8", "b"],
];

/**
 * Normalize a domain label by replacing visually confusable characters
 * with their canonical Latin equivalents. Works on the lowercased input.
 *
 * This intentionally operates on ASCII-range confusables only.
 * Script-mixing (Cyrillic/Greek homoglyphs) is handled separately by
 * isMixedScript / containsPunycode.
 */
export function normalizeHomoglyphs(input: string): string {
  if (!input) return "";
  let result = input.toLowerCase();
  for (const [from, to] of HOMOGLYPH_MAP) {
    result = result.replaceAll(from, to);
  }
  return result;
}

/**
 * RFC 3492 Punycode decode of one label body (the part after "xn--"), local and
 * allocation-light. Returns null on malformed input instead of throwing.
 */
export function decodePunycode(input: string): string | null {
  // A DNS label is at most 63 characters; anything longer is not a real host.
  if (input.length > 63) return null;
  const delim = input.lastIndexOf("-");
  const basicEnd = Math.max(delim, 0);
  const out: number[] = [];
  for (let j = 0; j < basicEnd; j++) {
    const c = input.charCodeAt(j);
    if (c >= 0x80) return null;
    out.push(c);
  }
  let n = 128;
  let i = 0;
  let bias = 72;
  let pos = basicEnd > 0 ? basicEnd + 1 : 0;
  while (pos < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = 36; ; k += 36) {
      if (pos >= input.length) return null;
      const c = input.charCodeAt(pos++);
      const digit =
        c >= 97 && c <= 122 ? c - 97
        : c >= 65 && c <= 90 ? c - 65
        : c >= 48 && c <= 57 ? c - 22
        : 36;
      if (digit >= 36 || digit > (0x7fffffff - i) / w) return null;
      i += digit * w;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      w *= 36 - t;
    }
    const len = out.length + 1;
    // Bias adaptation (RFC 3492 section 6.1).
    let delta = Math.floor((i - oldi) / (oldi === 0 ? 700 : 2));
    delta += Math.floor(delta / len);
    let k = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      k += 36;
    }
    bias = k + Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff) return null;
    out.splice(i++, 0, n);
  }
  return String.fromCodePoint(...out);
}

/**
 * Cyrillic/Greek/Latin-extended letters that render like a Latin letter, as
 * [code point, Latin letter] (a small subset of the Unicode confusables list,
 * limited to the pairs seen in real homograph phishing; lowercase only since
 * normalizeHost lowercases first).
 */
const CONFUSABLE_LATIN: ReadonlyMap<number, string> = new Map([
  [0x430, "a"], [0x441, "c"], [0x435, "e"], [0x43e, "o"], [0x440, "p"],
  [0x445, "x"], [0x443, "y"], [0x456, "i"], [0x458, "j"], [0x455, "s"],
  [0x4bb, "h"], [0x501, "d"], [0x51b, "q"], [0x51d, "w"], [0x475, "v"],
  [0x4cf, "l"], [0x3bf, "o"], [0x3b1, "a"], [0x3bd, "v"], [0x3c1, "p"],
  [0x3b9, "i"], [0x3ba, "k"], [0x3c5, "u"], [0x3c7, "x"], [0x3f2, "c"],
  [0x261, "g"], [0x251, "a"], [0x131, "i"]
]);

/**
 * Decode every xn-- label and fold confusable letters to Latin, so a punycode
 * homograph (xn--pypal-4ve.com -> "paypal.com") reaches the ASCII lookalike and
 * brand checks. A label stays encoded unless it folds entirely to ASCII, so a
 * plain IDN (xn--mller-kva.de, xn--wgv71a.jp) is returned unchanged and gains
 * no signal. Local only; no network.
 */
export function idnSkeletonHost(host: string): string {
  const h = normalizeHost(host);
  if (!h.includes("xn--")) return h;
  return h
    .split(".")
    .map((label) => {
      if (!label.startsWith("xn--") || label.length > 63) return label;
      try {
        const decoded = decodePunycode(label.slice(4));
        if (decoded === null) return label;
        let folded = "";
        for (const ch of decoded.normalize("NFKC").toLowerCase()) {
          folded += CONFUSABLE_LATIN.get(ch.codePointAt(0) ?? 0) ?? ch;
        }
        // Letters, digits and hyphen only: NFKC can emit dots or slashes that
        // would shift label boundaries.
        return /^[a-z0-9-]+$/.test(folded) ? folded : label;
      } catch {
        return label;
      }
    })
    .join(".");
}

/**
 * Strip hyphens and dots from a string for fuzzy brand-keyword matching.
 * This lets us detect "pay-pal" or "pay.pal" as containing "paypal".
 */
function stripSeparators(s: string): string {
  return s.replace(/[-_.]/g, "");
}

export interface BrandMatch {
  brand: string;
  canonicalDomain: string;
  /**
   * True when the label IS an obfuscated spelling of the brand with NO extra
   * characters (homoglyph and/or separator substitution, e.g. paypa1 / pay-pal),
   * as opposed to a brand-plus-extra match (e.g. paypal-secure). Lets callers pick
   * accurate risk-explanation copy.
   */
  exact?: boolean;
}

/**
 * Lazily-initialized cache mapping each brand's canonical domain string
 * to its registrable domain. Avoids calling getRegistrableDomain(canonical)
 * on every invocation of detectBrandInDomain / detectSubdomainStuffing.
 */
let _brandRegCache: Map<string, string> | null = null;
function getBrandRegDomain(canonical: string): string {
  if (!_brandRegCache) {
    _brandRegCache = new Map();
    for (const [, c] of BRAND_LIST) {
      _brandRegCache.set(c, getRegistrableDomain(c));
    }
  }
  return _brandRegCache.get(canonical) ?? getRegistrableDomain(canonical);
}

/**
 * Returns true if `label` (after normalization) matches the brand keyword
 * at a word-start position. For all brand lengths, the brand must appear
 * at the start of the label (i.e. `startsWith`). This prevents false
 * positives from unrelated words that happen to embed the brand as an
 * interior substring (e.g. "pinstripe" should not match "stripe",
 * "usbankruptcy" should not match "usbank").
 *
 * The label must also be strictly longer than the brand keyword, so that
 * `detectBrandInDomain` doesn't flag the brand's own canonical domain
 * (which has exactly the same length as the keyword).
 */
function brandKeywordMatch(strippedLabel: string, brand: string): boolean {
  if (strippedLabel.length <= brand.length) return false;
  // Require the brand to appear at the start of the label
  return strippedLabel.startsWith(brand);
}

/**
 * Check whether a registrable domain contains a well-known brand keyword
 * with extra characters appended or prepended (e.g. "paypal-secure.com").
 *
 * Returns null if the domain IS the brand's canonical domain (no false positive),
 * or if no brand keyword is found.
 */
export function detectBrandInDomain(
  registrableDomain: string,
  idnFolded = false
): BrandMatch | null {
  const reg = normalizeHost(registrableDomain);
  if (!reg) return null;

  // Extract just the registrable label (everything before the first dot / TLD)
  const dotIdx = reg.indexOf(".");
  if (dotIdx <= 0) return null;
  const label = reg.slice(0, dotIdx);

  // Normalize homoglyphs in the label for comparison
  const normalizedLabel = normalizeHomoglyphs(label);
  const strippedLabel = stripSeparators(normalizedLabel);
  // True when HOMOGLYPH normalization rewrote the label (e.g. "paypa1"->"paypal",
  // "g00gle"->"google", "arnazon"->"amazon"). Such a label is a deliberate
  // confusable spoof, so an EXACT brand match must still be flagged —
  // brandKeywordMatch rejects it via its strict length guard (it only catches
  // brand-plus-extra like "paypal-secure"). The comparison strips separators on
  // BOTH sides, so it is SPECIFIC to homoglyph substitution: a clean label
  // (paypal.org) OR a merely-hyphenated generic/multi-word brand
  // ("block-chain"->"blockchain", "bank-of-america") is NOT flagged — avoiding
  // false positives on legitimate hyphenated dictionary-word domains (#208 R2).
  // Separator-only exact spoofs (pay-pal.com) need a coined-vs-generic-brand
  // distinction + FP measurement and are tracked as a follow-up. (#discovery cycle 3)
  // idnFolded: the caller decoded a punycode host and folded Cyrillic/Greek
  // lookalikes to Latin (idnSkeletonHost). The real brand domain has only ASCII
  // labels, so a folded host that reads as the brand (or an alias) is a spoof.
  const homoglyphRewrote =
    idnFolded || strippedLabel !== stripSeparators(label.toLowerCase());

  for (const [brand, canonical] of BRAND_LIST) {
    const canonicalReg = getBrandRegDomain(canonical);
    // Skip if this IS the brand's own domain
    if (!idnFolded && reg === canonicalReg) continue;
    // Skip known legitimate brand-owned aliases (e.g. microsoftonline.com)
    if (!idnFolded && isBrandAlias(brand, reg)) continue;

    if (brandKeywordMatch(strippedLabel, brand)) {
      return { brand, canonicalDomain: canonicalReg, exact: false };
    }
    // Exact homoglyph spoof (no extra characters) — only when homoglyph
    // normalization rewrote the label, so a clean or merely-hyphenated label
    // stays unflagged.
    if (homoglyphRewrote && strippedLabel === brand) {
      return { brand, canonicalDomain: canonicalReg, exact: true };
    }
  }

  return null;
}

/**
 * Detect subdomain stuffing: a well-known brand name appears as a subdomain
 * label of an unrelated registrable domain.
 *
 * Example: "paypal.login.example.com" -- "paypal" appears as a subdomain
 * but the registrable domain is "example.com", not "paypal.com".
 *
 * On a hosting service anyone can pick the name in front of the suffix, so there
 * the customer's own label counts too, when it is exactly the brand:
 * "paypal.vercel.app", not "paypal.co.uk" (a country suffix).
 *
 * Returns the matched brand info or null.
 */
export function detectSubdomainStuffing(
  fullHost: string,
  /** The host was spelled in other letters, which were folded to these. */
  folded = false
): BrandMatch | null {
  const h = normalizeHost(fullHost);
  if (!h || isIPAddress(h)) return null;

  const reg = getRegistrableDomain(h);
  const labels = splitLabels(h);
  const [, hosting] = pslSuffix(labels);
  // gitlab.company.com and github.company.com are how companies run their own server.
  // Not github.com-login.net or github.c0m.evil.top, nor a name in look-alike letters. Nor where the
  // rest of the address talks of signing in, or is a free host that the public list doesn't have: there
  // the warning at the password box may be the only one, because a script can send it without a form.
  if (!hosting && !folded && /^git(?:lab|hub)$/.test(labels[0]!) && !/^(?:c[o0](?:m|n|rn)?|i[o0]|net|org)(?:-|$)/.test(labels[1]!) &&
    !/(?:l[o0]g|sign)-?[io]n|verify|account(?!an)|password|2fa|\b(?:auth|sso)\b|\b(?:wordpress|weebly|glitch|wixsite|webnode|jimdofree|godaddysites|infinityfreeapp|000webhostapp)\.\w+$/.test(labels.slice(1).join("."))) labels.shift();
  const subCount = labels.length - splitLabels(reg).length;
  // Labels before subCount are subdomains; the rest are the customer's name on a hosting service.
  const names = labels
    .slice(0, hosting ? labels.length - hosting : subCount)
    .map((label) => stripSeparators(normalizeHomoglyphs(label)));

  for (const [brand, canonical] of BRAND_LIST) {
    const canonicalReg = getBrandRegDomain(canonical);
    // Skip if the registrable domain IS the brand's domain
    if (reg === canonicalReg) continue;
    // Skip known legitimate brand-owned aliases
    if (isBrandAlias(brand, reg)) continue;

    // For subdomain stuffing, exact match is the primary signal
    if (names.some((name, i) => name === brand || (i < subCount && brandKeywordMatch(name, brand)))) {
      return { brand, canonicalDomain: canonicalReg };
    }
  }

  return null;
}

/**
 * Enhanced lookalike detection combining:
 * 1. Levenshtein distance against trusted domains (existing, can be precomputed)
 * 2. Homoglyph-normalized Levenshtein (new)
 * 3. Brand keyword in registrable domain (new)
 * 4. Subdomain stuffing (new)
 *
 * @param rawLookalike - Optional precomputed result from findClosestLookalike.
 *   When provided, avoids a redundant O(N) Levenshtein scan over trusted domains.
 */
export function detectLookalike(
  fullHost: string,
  trustedDomains: string[],
  rawLookalike?: { target: string; distance: number } | null,
  near?: IsNear
): {
  levenshtein: { target: string; distance: number } | null;
  homoglyphLevenshtein: { target: string; distance: number } | null;
  brandKeyword: BrandMatch | null;
  subdomainStuffing: BrandMatch | null;
} {
  const rawHost = normalizeHost(fullHost);
  const reg = rawHost ? getRegistrableDomain(rawHost) : "";
  // Compare the decoded IDN skeleton (xn--pypal-4ve.com -> paypal.com); `reg`
  // stays the host as written so the trusted domain itself is never its own lookalike.
  const h = idnSkeletonHost(rawHost);
  const skelReg = h !== rawHost ? getRegistrableDomain(h) : reg;
  // Only a folded registrable domain is a spoof; a folded subdomain of a genuine
  // brand domain (xn--80a.paypal.com) keeps the brand-own-domain exemptions.
  const idnFolded = skelReg !== reg;

  // Use precomputed raw Levenshtein if provided, otherwise compute it
  const lev = rawLookalike !== undefined
    ? rawLookalike
    : (reg ? findClosestLookalike(skelReg, trustedDomains, reg) : null);

  // Homoglyph-normalized Levenshtein: normalize both sides then compare
  let homoglyphLev: { target: string; distance: number } | null = null;
  if (reg) {
    const forms = idnFolded ? [normalizeHomoglyphs(skelReg), normalizeHomoglyphs(reg)] : [normalizeHomoglyphs(skelReg)];
    let best: { target: string; distance: number } | null = null;
    // Null-safe like findClosestLookalike: a nullish trusted list means "no
    // Levenshtein targets", not a TypeError (brand/stuffing checks below still run).
    for (const t of trustedDomains ?? []) {
      const target = normalizeHost(t);
      if (!target || target === reg) continue;
      const normalizedTarget = normalizeHomoglyphs(target);
      if (forms.includes(normalizedTarget) && (!near || near(target, 0))) {
        // Perfect match after normalization -- distance 0
        best = { target, distance: 0 };
        break;
      }
      const dist = Math.min(...forms.map((form) => levenshtein(form, normalizedTarget)));
      if ((!best || dist < best.distance) && (!near || near(target, dist))) {
        best = { target, distance: dist };
      }
    }
    // Only report if the homoglyph distance is better than raw Levenshtein
    if (best && (!lev || best.distance < lev.distance)) {
      homoglyphLev = best;
    }
  }

  const brandKeyword = reg ? detectBrandInDomain(skelReg, idnFolded) : null;
  // Both forms, so decoding can only add a stuffing hit, never hide one.
  const subStuffing =
    detectSubdomainStuffing(rawHost) ?? (h !== rawHost ? detectSubdomainStuffing(h, true) : null);

  return {
    levenshtein: lev,
    homoglyphLevenshtein: homoglyphLev,
    brandKeyword,
    subdomainStuffing: subStuffing,
  };
}
