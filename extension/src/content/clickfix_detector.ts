/**
 * ClickFix / fake CAPTCHA detection module.
 *
 * Detects the attack pattern where a fake CAPTCHA overlay writes malicious
 * commands to the clipboard and instructs users to paste them into Run
 * dialogs or terminals.
 *
 * Detection relies on the COMBINATION of three signals:
 *   1. A clipboard write happened (bridge message from main_guard)
 *   2. An overlay/modal is present on the page
 *   3. Instruction text on the page matches ClickFix patterns
 *
 * Privacy: clipboard content is NEVER stored. Only metadata (length, whether
 * content looks command-like, a number to compare a command with) is tracked.
 */

import { commandPrint, looksLikeCommand } from "./command_keywords";
import { isExtensionOwnedOverlayElement } from "./extension_owned_overlay";
import { own } from "./dom_access";
import { matchProviderHostSrc, type ProviderHostEntry } from "../shared/iframe_provider";

// --- Clipboard event tracking ---

export interface ClipboardWriteEvent {
  /** Timestamp of the clipboard write (Date.now()) */
  ts: number;
  /** Length of the written content */
  contentLength: number;
  /** Whether the content looks like a shell command */
  looksLikeCommand: boolean;
  /** A command's commandPrint and its seed: tells it from another command without its text. */
  print?: number;
  seed?: number;
  /** The page has shown it, though its tab or pop-up may be closed by now. */
  shown?: boolean;
}

const CLIPBOARD_EVENT_TTL_MS = 30_000;
const MAX_CLIPBOARD_EVENTS = 5;

const recentClipboardWrites: ClipboardWriteEvent[] = [];

export function recordClipboardWrite(event: ClipboardWriteEvent): void {
  pruneClipboardEvents();
  recentClipboardWrites.push(event);
  if (recentClipboardWrites.length > MAX_CLIPBOARD_EVENTS) {
    recentClipboardWrites.splice(0, recentClipboardWrites.length - MAX_CLIPBOARD_EVENTS);
  }
}

function pruneClipboardEvents(): void {
  const cutoff = Date.now() - CLIPBOARD_EVENT_TTL_MS;
  while (recentClipboardWrites.length > 0 && recentClipboardWrites[0]!.ts < cutoff) {
    recentClipboardWrites.shift();
  }
}

export function hasRecentClipboardWrite(): boolean {
  pruneClipboardEvents();
  return recentClipboardWrites.length > 0;
}

export function hasRecentCommandClipboardWrite(): boolean {
  pruneClipboardEvents();
  return recentClipboardWrites.some((e) => e.looksLikeCommand);
}

/** Exposed for testing only. */
export function _resetClipboardEvents(): void {
  recentClipboardWrites.length = 0;
}

// Shell/command keyword matching lives in ./command_keywords, shared with the
// main-world guard (whose former copy was live but untested) and the tests.
// Re-exported here so existing test imports keep working. The bridge carries
// only the match boolean (ns-clipboard-write); the isolated world classifies
// text itself only for the copy-event read in copy_listener.ts. (#810, #1168)
export { looksLikeCommand };

// --- ClickFix instruction text pattern matching ---

/**
 * Patterns that indicate ClickFix / fake CAPTCHA instruction text.
 * These are tested against the visible text content of overlay elements.
 */
const CAPTCHA_PATTERNS: RegExp[] = [
  /verify\s+you\s+are\s+(?:a\s+)?human/i,
  /prove\s+you(?:'re|\s+are)\s+not\s+a\s+robot/i,
  /i\s*(?:am|'m)\s+not\s+a\s+robot/i,
  /human\s+verification/i,
  /security\s+verification/i,
  /captcha\s+verification/i,
  /verify\s+(?:that\s+)?you\s+are\s+(?:not\s+)?(?:a\s+)?(?:bot|robot)/i,
  /anti[\s-]?bot\s+verification/i,
  /confirm\s+you\s+are\s+(?:a\s+)?human/i,
];

/**
 * Wordings that lures and honest guides share: a blog's comment form asks "Confirm that you're
 * human" under an install command, and Microsoft writes "Windows logo key + R". What sets them
 * apart is that a guide shows the command it has people copy and a lure does not. So these, and
 * the Run-box ones below, count only on a page that does not show the copied command (showsCopiedCommand).
 */
const SHARED_CLAIM_PATTERNS: RegExp[] = [
  /(?:verify|confirm|prove)\s+(?:that\s+)?you(?:['’]re|\s+are)\s+(?:(?:a\s+)?human|not\s+a\s+(?:ro)?bot)/i,
  /i\s*(?:am|['’]m)\s+not\s+a\s+robot/i,
];

/**
 * A robot or a human check in the other languages: "confirm that you are human", "I am no robot".
 * A page about robots, or one that keeps "a human in the loop", asks nobody to prove anything: so
 * "the robot" doesn't count, and "not" or "no" only right after "I am" or "you are".
 */
const HUMAN = String.raw`(?<![a-z])(?<!\b(?:the|your|le|du|au|votre|der|den|dem|el|del|al|tu|su|il|lo|de|het|o|do|ao)\s)rob[oô](?:t(?:er|em)?)?(?![a-z])|mensch|mens\b|\bhum(?:ain|an[oa]?)\b|\b[uú]man[oa]\b|cz[łl]owiek|робот|человек|людин|真人|人[类類机機間]|[机機]器人|ロボット|로봇|사람`;
/** "You are", "I am": what a check asks about, and a sentence about robots or people rarely says. */
const BEING = String.raw`(?:\bare|['’]re|\baren['’]?t|\bbeing|\bbin|\bbist|\bsind|êtes|etes|être|\bsuis|\beres|\bes|\bser|\bsou|(?<![a-zà-ÿ])é|\bseja|\bsei|\bsono|\bessere|\bbent|\bben|\bjeste[śm]|(?<![а-яёіїє])(?:вы|ви|я|ты|ти))`;
const HUMAN_CHECK = new RegExp([
  // "Confirm that you are human", in the order of most European languages, and in the German and Dutch one.
  String.raw`(?:v[eé]rif|confirm|conferma|\bprove|best[äa]tig|beweis|pr[üu]f|prouve|compr[uo]e?b|demuestr|dimostr|bevestig|bewijs|controle|potwierd|zweryfik|udowod|подтверд|докаж|провер|підтверд|довед|перевір)[^.]{0,40}?${BEING}(?:\s+\S{1,6}){0,2}\s+(?:${HUMAN})`,
  String.raw`\b(?:sie|du|ich|u|je|ik)\s+(?:k?eine?|geen|een)\s+(?:${HUMAN})\s+(?:sind|bist|bin|bent|ben)\b`,
  // "I am not a robot", "I am human".
  String.raw`(?:\b(?:no )?(?:soy|eres)|\bn[ãa]o (?:sou|[ée]|seja)|\bnon (?:sono|sei)|\b(?:bin|sind|bist) kein|\bpas|\bben(?:t)? geen|\bnie jest(?:em|eś)|(?<![а-яёіїє])(?:вы|ви|я|ты|ти)(?: [—–-])? не)\s+(?:\S{1,6}\s+)?(?:${HUMAN})`,
  // Chinese, Japanese and Korean.
  String.raw`不是[机機]器人|人[机機][验驗][证證]|(?:[验驗认認證证][证證明]|确认|確認|検証|証明)[^.。]{0,12}?(?:您|你|是)[^.。]{0,6}?(?:真人|人[类類])|人間である[^.。]{0,25}?(?:確認|検証|証明)|ロボットでは(?:ありません|ない)|사람(?:임|인지|입니다)[^.]{0,20}?(?:확인|인증|증명)|로봇(?:이|은)?\s*아[닙님닌]`,
].join("|"), "i");
/** What a fake check says while it "runs", with no word on people. */
const CHECKING = /verifying (?:that )?you|complete (?:the|this|these) verification|checking (?:your browser|if the site)/i;
const SHELL_WORD = /terminal|powershell|терм[иі]нал|终端|終端|ターミナル|터미널/i;

/**
 * Run-dialog / FileFix instructions. Unlike generic "open a terminal" wording
 * (common on developer docs beside a copy button), these rarely accompany a
 * legitimate command copy, so they — not every instruction pattern — pair with
 * a command-like clipboard write to detect without an overlay (#1167).
 */
const RUN_DIALOG_PATTERNS: RegExp[] = [
  // Win+R, Windows+R, Windows key + R, ⊞ Win + R; Win+X is the admin-shell variant.
  /\bwin(?:dows)?(?:\s+key)?\s*\+\s*[rx]\b/i,
  /⊞\s*(?:win\s*)?\+\s*[rx]\b/i,
  /\brun\s+(?:dialog|box)\b/i,
  // FileFix: a command disguised as a path, pasted into File Explorer's address bar.
  /file\s+explorer(?:'s)?\s+address\s+bar/i,
];

/**
 * Lures follow the browser's language, so the shared wordings come in twelve more: German, French,
 * Spanish, Portuguese, Italian, Dutch, Polish, Russian, Ukrainian, Chinese, Japanese and Korean.
 * A key's letter stands alone: "press Return" is not R.
 */
const lone = (letter: string): string => `(?<![a-zà-ÿ])${letter}(?![a-zà-ÿ0-9])`;
/** "Paste" as a step, or the keys for it: "Ctrl + V", "hold Ctrl and press V". */
const PASTE_STEP = String.raw`\bpast(?:e|ing)\b|(?:\b(?:ctrl|control|strg|cmd|command|befehl|commande|comando)|⌘)[^.。]{0,30}?${lone("v")}|einf[üu]g|\bfüge[nr]?\b|\bcoll(?:ez|er?)\b|\bpeg(?:a|ue|ar)\b|\bcol(?:e|ar)\b|incoll|\bplak|wklej|встав|貼|粘贴|붙여`;
const PASTE = new RegExp(PASTE_STEP, "i");
const WINDOWS_KEY = String.raw`\bwin(?:dows)?[\s-]*(?:logo[\s-]*)?(?:key|button|tast|toets|キー|徽[标標]|[键鍵]|키)|(?:touches?|teclas?|tast[oi]|klawis\S{0,4}|клав[иі]ш\S{0,3})\s+(?:\S{1,8}\s+){0,3}?win(?:dows)?\b`;
/** The Windows key and R in looser words: "Windows logo key + R", "hold the Windows key and press R". */
const RUN_KEYS = String.raw`(?:${WINDOWS_KEY})[^.。]{0,50}?${lone("r")}|\bwin(?:dows)?["“”⊞\s\])]{0,4}(?:[+＋]|[иі]|та|[和と])\s*[\["“]?${lone("r")}|\bwin(?:dows)?\s+and\s+(?:the\s+)?r\s+keys?\b`;

/**
 * The Run box with the paste step soon after, on a page that shows no command. In a pop-up, or beside
 * a human check, the command is replaced. Elsewhere it is only warned about: a guide may keep its
 * command behind a copy button.
 */
const SHARED_RUN_PATTERNS: RegExp[] = [
  new RegExp(`(?:${RUN_KEYS})(?:(?!\\bcmd\\s*(?:[^\\s+]|and\\s+press\\s+enter)|powershell|pwsh|терм[иі]нал|terminal|终端|終端|ターミナル|터미널|command\\s+prompt)[^]){0,200}?(?:${PASTE_STEP})`, "i"),
  /file\s+explorer’s\s+address\s+bar/i,
];

/**
 * The same with a shell to type first ("type cmd, then paste"), "Windows logo key + X", or FileFix
 * in looser words. That is how guides put it, so a command beside this is warned about, not
 * replaced, and only where the page does not show it.
 */
const PASTE_STEPS_PATTERN = new RegExp(
  `(?:${RUN_KEYS}|(?:${WINDOWS_KEY})[^.。]{0,50}?${lone("x")})[^]{0,200}?(?:${PASTE_STEP})|` +
  /file\s+explorer’s\s+address\s+bar|file\s+explorer\b[^.]{0,30}\b(?:address\s+bar|ctrl\s*\+\s*l\b)[^]{0,60}\b(?:paste|ctrl\s*\+\s*v)\b/.source, "i");

/** Wording that sends the person to a shell. Developer docs use it too, beside a real command. */
const TERMINAL_PATTERNS: RegExp[] = [
  ...RUN_DIALOG_PATTERNS,
  /open\s+(?:a\s+|the\s+)?(?:run|terminal|command|cmd|powershell)(?:\s+(?:dialog|window|prompt))?/i,
  /windows\s+terminal/i,
  /paste\s+(?:it\s+)?(?:in|into)\s+(?:the\s+)?(?:run|terminal|command|address|search)/i,
  /\bwin\s+r\b/i,
  /cmd\s*\+\s*space/i,
];

/** In a pop-up these are as good as "Win + R": an installer has no reason to say them. */
const POPUP_LURE_PATTERN =
  /\bwin\s+r\b|open\s+(?:the\s+)?run\b|paste\s+(?:it\s+)?(?:in|into)\s+(?:the\s+)?run\b|press\s+enter\s+to\s+(?:verify|confirm)/i;

/** "Press [picture of the key] + R. Press Ctrl + V. Press Enter": the picture has no text. */
const POPUP_STEPS_PATTERN = /press\s+ctrl\s*\+\s*v\b[^]{0,80}\benter\b|ctrl\s*\+\s*l\b[^]{0,60}\bctrl\s*\+\s*v\b/i;

/** A human check beside a paste step, for the shell or the Run box: neither alone says much. */
const asksHumanToPaste = (text: string): boolean =>
  (SHELL_WORD.test(text) || matchesAny(text, SHARED_RUN_PATTERNS)) && HUMAN_CHECK.test(text) && PASTE.test(text);

/** "Open Terminal and paste": both steps, wherever they stand on the page. */
function sendsToShell(text: string): boolean {
  return TERMINAL_PATTERNS.some((pattern) => pattern.test(text)) && /\bpast(?:e|ing)\b|(?:ctrl|control|cmd|command|⌘)\s*\+\s*v\b/i.test(text);
}

/** The rest is ordinary beside a coupon code or a share link, so alone it says little. */
const INSTRUCTION_PATTERNS: RegExp[] = [
  ...TERMINAL_PATTERNS,
  ...SHARED_RUN_PATTERNS,
  PASTE_STEPS_PATTERN,
  /press\s+ctrl\s*\+\s*v/i,
  /ctrl\s*\+\s*l\b/i,
  /copy\s+and\s+paste/i,
  /press\s+enter\s+to\s+(?:verify|confirm|continue)/i,
  /click\s+(?:the\s+)?(?:verify|checkbox|button)(?:\s+\w+)*\s+(?:then|and)\s+(?:press|paste|open)/i,
  /right[\s-]?click\s+(?:and\s+)?paste/i,
];

/**
 * Known legitimate CAPTCHA provider hosts. An iframe counts as a real provider
 * frame only when its parsed src hostname matches one of these on a suffix
 * boundary (so "evil-google.com" / "google.com.evil.com" do NOT match) and, where
 * required, its path carries the provider sub-path. We validate the parsed URL
 * rather than a raw `src` substring: a `[src*="recaptcha"]` selector matches any
 * attacker-controlled string (e.g. `src="recaptcha"` or
 * `src="https://evil.cdn/recaptcha.png"`), which let a phishing page suppress the
 * whole ClickFix detector by adding one hidden iframe (#206).
 */
// Captcha-provider hosts only (clickfix's purpose). mutation_monitor keeps its own broader
// LEGIT_IFRAME_HOSTS table; the two intentionally differ by purpose but share the matcher
// (matchProviderHostSrc) so the host/path validation cannot drift. (#226)
const CAPTCHA_PROVIDERS: ProviderHostEntry[] = [
  { host: "google.com", pathPrefix: "/recaptcha" },
  { host: "recaptcha.net", pathPrefix: "/recaptcha" },
  { host: "gstatic.com", pathPrefix: "/recaptcha" },
  { host: "hcaptcha.com" },
  { host: "challenges.cloudflare.com" },
  { host: "funcaptcha.com" },
  { host: "arkoselabs.com" },
];

/**
 * True when the iframe is actually RENDERED (not hidden). A genuine CAPTCHA the
 * user is meant to solve is visible; a hidden/zero-size iframe pointing at a real
 * provider URL is a suppressor decoy, so it must not count as a legit CAPTCHA
 * (#206 R1). Checks the `hidden` attribute, zero width/height attributes, and the
 * inline AND computed display/visibility (computed catches class/stylesheet
 * hiding on the live page; the inline + attribute checks remain decisive in a
 * layout-less test environment).
 */
function isRenderedIframe(iframe: Element): boolean {
  const el = iframe as HTMLElement;
  // A genuine CAPTCHA the user solves is rendered; reject the hiding an attacker
  // uses to plant a suppressor frame. The `hidden` attribute and zero width/height
  // attributes are checked directly (parsed, so "0"/"00" both count).
  if (el.hasAttribute("hidden")) return false;
  const w = el.getAttribute("width");
  const h = el.getAttribute("height");
  if ((w !== null && Number(w) === 0) || (h !== null && Number(h) === 0)) return false;
  // On the live page, checkVisibility accounts for ANCESTOR display:none,
  // visibility, and opacity:0 — none of which getComputedStyle on the iframe alone
  // catches. Fall back to the iframe's own inline display/visibility where
  // checkVisibility is unavailable (older engines / layout-less test env). Residual
  // off-screen / sub-pixel hiding only suppresses the captcha-text signal (see
  // scanForClickFix), not the whole detector. (#206 R2)
  if (typeof el.checkVisibility === "function") {
    return el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
  }
  return el.style?.display !== "none" && el.style?.visibility !== "hidden";
}

/**
 * True when an iframe's src is a real http(s) URL hosted by a CAPTCHA provider
 * AND the iframe is rendered (so a hidden provider-URL decoy cannot suppress the
 * detector, #206 R1).
 */
function isProviderCaptchaIframe(iframe: Element): boolean {
  const src = iframe.getAttribute("src");
  if (!src) return false;
  // Host + segment-anchored path validation is shared with mutation_monitor so the two
  // cannot drift; this also tightens the path test from the old unanchored startsWith, so
  // a lookalike like google.com/recaptcha-evil no longer counts as a provider. (#226, #211)
  if (!matchProviderHostSrc(src, CAPTCHA_PROVIDERS)) return false;
  return isRenderedIframe(iframe);
}

/**
 * Check whether a known legitimate CAPTCHA provider is present on the page.
 * If so, ClickFix detection should be suppressed to avoid false positives.
 *
 * Detection is by validated provider HOSTNAME (see isProviderCaptchaIframe), not a
 * raw `src` substring an attacker can spoof (#206). A provider class marker
 * (.g-recaptcha, .cf-turnstile, …) without a validated provider iframe is NOT
 * trusted; and any provider iframe near such a marker is already found by this
 * root-wide scan, so a separate class-backed path would be redundant.
 */
export function hasLegitCaptcha(root: Document | Element = document): boolean {
  let iframes: ArrayLike<Element>;
  try {
    iframes = root.querySelectorAll("iframe");
  } catch {
    return false;
  }
  for (let i = 0; i < iframes.length; i++) {
    if (isProviderCaptchaIframe(iframes[i]!)) return true;
  }
  return false;
}

/**
 * Scan text content for CAPTCHA-like language patterns.
 * Returns true if the text matches common fake CAPTCHA wording.
 */
export function matchesCaptchaPattern(text: string, patterns = [...CAPTCHA_PATTERNS, ...SHARED_CLAIM_PATTERNS]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Scan text content for ClickFix instruction patterns.
 * Returns true if the text contains instructions to paste into Run dialog / terminal.
 */
export function matchesInstructionPattern(text: string): boolean {
  for (const pattern of INSTRUCTION_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

/** The document's own part, not a page element that happens to be named "body" or "head". */
function documentPart<K extends "body" | "head" | "documentElement">(doc: Document, key: K): Document[K] {
  return Reflect.get(Document.prototype, key, doc);
}

const matchesAny = (text: string, patterns: RegExp[]): boolean => patterns.some((pattern) => pattern.test(text));

const SKIPPED_TEXT_ELEMENTS = new Set(["script", "style", "noscript", "template"]);

// A form's fields hide its own properties: <input name="id"> turns form.id into the input,
// and named elements do the same to `document`. So nothing here may throw on such a value.

/** A node's shadow root, closed ones too (#1234), but never one of Heedline's own notices. */
function shadowRootOf(node: Node): ShadowRoot | null {
  if (!(node instanceof HTMLElement) || node instanceof HTMLFormElement || isExtensionOwnedOverlayElement(node)) return null;
  if (node.shadowRoot) return node.shadowRoot;
  try {
    return globalThis.chrome?.dom?.openOrClosedShadowRoot(node) ?? null;
  } catch {
    return null;
  }
}

/** A text node and where its text starts in the text that was read. */
export type TextPiece = { node: Node; start: number };

/**
 * Text of `root` up to `max` chars, skipping script/style/noscript/template
 * subtrees so non-rendered code cannot pad instruction text out of the scanned
 * window (#1167), and reading shadow roots so a lure drawn inside a web
 * component is not invisible (#1218). The walk stops once `max` chars are collected.
 * `pieces` receives the text nodes read, in order.
 */
export function scannableText(
  root: Element | null | undefined, max: number, pieces?: TextPiece[], accept?: (node: Element) => boolean,
): string {
  let text = "";
  // A worklist, not recursion: a page nesting thousands of empty shadow roots must
  // not overflow the stack and make the scan throw (fail open).
  const roots: Node[] = root ? [root] : [];
  for (let i = 0; i < roots.length && text.length < max; i++) {
    // Lazy TreeWalker: siblings are visited only while the budget remains.
    const walker = Document.prototype.createTreeWalker.call(document, roots[i]!, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        SKIPPED_TEXT_ELEMENTS.has((node as Element).localName) || (accept && node instanceof Element && !accept(node))
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let node: Node | null = walker.currentNode; node && text.length < max; node = walker.nextNode()) {
      // Space-join so adjacent blocks ("...Win + R" then "Hello") stay separate words.
      if (node.nodeType === Node.TEXT_NODE) {
        pieces?.push({ node, start: text.length });
        text += `${node.nodeValue} `;
      } else {
        const shadow = shadowRootOf(node);
        if (shadow) roots.push(shadow);
      }
    }
  }
  return text.slice(0, max);
}

/** "PowerShell" or "PowerShell (Admin)" is a program's name and no command. */
const POWERSHELL_NAME = /powershell(?!(?:\.exe)? (?:["'&/$%-]|\[[\w.]+\]::|\((?:get|new|invoke|test|start|set|resolve|select|convert\w*)-|\.?\.[\\/]|[a-z]:[\\/]|[a-z]+ ?-|irm |iex ))/gi;

/** What a lure's command does and a guide's does not: hide its window or its own words. */
const HIDING_PATTERN = /base64|\bhidden\b|-w(?:in\w*)? h|-e(?:nc?\w*|c)? [\w+/=]{20}|mshta|certutil|\bxattr\b|\[char\]|\\x[0-9a-f]{2}/i;

/** The prompt a guide draws before each command: "$ ", "PS C:\> ", "C:\>". */
const PROMPT = /^[ \t]*(?:[$#%>]|(?:PS )?[a-z]:\\[^>\n]{0,80}>)[ \t]*/gim;

/** How much is read and looked at to find the command, however a page nests or repeats its boxes. */
const MAX_SHOWN_TEXT = 5_000_000;
const MAX_SHOWN_LOOKS = 200;

/** Drawn with a size and a color to read it by, wherever on the page: people scroll. */
function isShown(el: Element): boolean {
  let box: Node | null = el;
  while (box && !(box instanceof Element && getComputedStyle(box).display !== "contents")) box = nodeAround(box);
  if (!box || !Element.prototype.checkVisibility.call(box, { checkOpacity: true, checkVisibilityCSS: true })) return false;
  const { color, fontSize } = getComputedStyle(el);
  if (parseFloat(fontSize) < 5 || /^(?:transparent$|rgba.*[, /]0(?:\.0\d*)?\)$)/.test(color)) return false;
  let { left, right, top, bottom } = Element.prototype.getBoundingClientRect.call(box);
  for (let up: Node | null = box; up && !(up instanceof HTMLBodyElement); up = nodeAround(up)) {
    if (!(up instanceof Element)) continue;
    const { overflowX, overflowY, position } = getComputedStyle(up);
    const around = Element.prototype.getBoundingClientRect.call(up);
    if (/hidden|clip/.test(overflowX)) [left, right] = [Math.max(left, around.left), Math.min(right, around.right)];
    if (/hidden|clip/.test(overflowY)) [top, bottom] = [Math.max(top, around.top), Math.min(bottom, around.bottom)];
    if (/fixed|absolute/.test(position)) break; // may escape a clip further out
  }
  return right - left > 20 && bottom - top > 6 && right + scrollX > 0 && bottom + scrollY > 0 && left + scrollX < innerWidth * 2;
}

/** The text of `el` that is drawn, without its buttons. */
function shownText(el: Element): string {
  const pieces: TextPiece[] = [];
  scannableText(el, 5000, pieces, (node) => node.localName !== "button");
  let around: Node | null = null;
  let shown = false;
  return pieces.map(({ node }) => {
    if (node.parentNode !== around) shown = (around = node.parentNode) instanceof Element && isShown(around);
    return shown ? node.nodeValue : "";
  }).join("");
}

/**
 * Whether the page shows the command it had the person copy, as a guide does: in its text or in a
 * copy field. 2: that very command. 1: one of about its length, as where the copy fills in a name;
 * the steps around a shorter one don't count towards it.
 * 0: none, or only one that isn't on show or that hides something.
 */
function showsCopiedCommand(body: Element | null): number {
  const copied = recentClipboardWrites.filter((e) => e.looksLikeCommand).at(-1);
  if (!copied) return 0;
  const { contentLength: length, print, seed = 1 } = copied;
  let found = 0;
  let looks = MAX_SHOWN_LOOKS;
  const same = (text: string): boolean =>
    print !== undefined && [text, text.replace(PROMPT, "")].some((shown) => commandPrint(shown, seed) === print);
  /** `drawn` is asked only for a text that fits: it costs layout. */
  const look = (text: string, drawn: () => string): boolean => {
    if (text.length < length * 0.9 - 3 || HIDING_PATTERN.test(text) || !looksLikeCommand(text.replace(/\s+/g, " ").replace(POWERSHELL_NAME, ""))) return false;
    const exact = same(text);
    if (!exact && (found || text.trim().length > length + 14 || PASTE.test(text))) return false;
    if (looks-- <= 0) return false;
    const seen = drawn();
    if (exact && same(seen)) found = 2;
    else if (seen.trim().length >= length * 0.9 - 3) found ||= 1;
    return found === 2;
  };
  try {
    for (const field of Array.from(Document.prototype.querySelectorAll.call(document, "input:not([type=hidden]),textarea"))) {
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) continue;
      if (look(field.value, () => (isShown(field) ? field.value : ""))) return 2;
    }
    const pieces: TextPiece[] = [];
    scannableText(body, MAX_LURE_TEXT, pieces);
    const seen = new Set<Node>();
    let budget = MAX_SHOWN_TEXT;
    for (const { node } of pieces) {
      const around = node.parentNode;
      if (around instanceof Element && node.nodeValue!.split("\n").some((line) => look(line, () => (isShown(around) ? line : "")))) return 2;
      for (let el = around; el instanceof Element && !seen.has(el) && budget > 0 && looks > 0; el = own(el, "parentNode")) {
        const box = el;
        seen.add(box);
        const text = own(box, "textContent") ?? "";
        budget -= text.length;
        if (text.length > length * 2 + 200) break;
        if (look(text, () => shownText(box))) return 2;
        // A "Copy" button may stand right in the command's box.
        const buttons = Array.from(Element.prototype.querySelectorAll.call(box, "button"));
        if (buttons.length && look(buttons.reduce((rest, button) => rest.replace(button.textContent ?? "", ""), text), () => shownText(box))) return 2;
      }
    }
  } catch {
    // Not shown, as far as can be told.
  }
  return found;
}

/** A blog's comment form asks for a human too. One with the steps or the command in it is none. */
function isCommentForm(el: Element): boolean {
  if (!(el instanceof HTMLFormElement)) return false;
  const box = Element.prototype.querySelector.call(el, "textarea");
  const text = scannableText(el, 5000);
  return !!box && isShown(box) && !looksLikeCommand(text) && !SHELL_WORD.test(text) &&
    !matchesAny(text, [...RUN_DIALOG_PATTERNS, ...SHARED_RUN_PATTERNS]) && !PASTE.test(text);
}

/**
 * The node a node is drawn in: a component's slot for the text it was given, the host for a
 * shadow root. Read past a form field named "parentNode".
 */
function nodeAround(node: Node): Node | null {
  if (node instanceof ShadowRoot) return node.host;
  const parent: Node | null = Reflect.get(Node.prototype, "parentNode", node);
  const slots = parent && shadowRootOf(parent)?.querySelectorAll("slot");
  return (slots && Array.from(slots).find((slot) => slot instanceof HTMLSlotElement && slot.assignedNodes().includes(node as Element))) ?? parent;
}

/** Whether characters `from` to `to` of a text node are drawn inside the window. */
function isOnScreen(node: Node, from: number, to: number): boolean {
  const range = new Range();
  range.setStart(node, from);
  range.setEnd(node, to);
  let { top, bottom, left, right } = range.getBoundingClientRect();
  if (!(right > left && bottom > top && bottom > 0 && right > 0 && top < innerHeight && left < innerWidth)) return false;
  let styled = false;
  let boxed = false;
  for (let el = nodeAround(node); el; el = nodeAround(el)) {
    if (!(el instanceof Element)) continue;
    const { display, visibility, overflowX, overflowY, position } = getComputedStyle(el);
    // The text has the visibility of the element right around it, whatever that one sits in.
    if (!styled && visibility !== "visible") return false;
    styled = true;
    if (display === "contents") continue; // no box of its own
    // On the nearest box only: this looks at everything around it too.
    if (!boxed && !Element.prototype.checkVisibility.call(el, { checkOpacity: true })) return false;
    boxed = true;
    if (el instanceof HTMLBodyElement) break; // it scrolls with the window
    // "clip" can be told to show what lies outside, and these boxes do not clip at all.
    if (!/^(?:inline$|table-(?!cell|caption))/.test(display)) {
      const box = Element.prototype.getBoundingClientRect.call(el);
      if (/hidden|auto|scroll/.test(overflowX)) [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (/hidden|auto|scroll/.test(overflowY)) [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
      // One pixel is what screen-reader-only text is squeezed into.
      if (right - left <= 1 || bottom - top <= 1) return false;
    }
    if (position === "fixed" || position === "absolute") break; // may escape a clip further out
  }
  return true;
}

/** Whether the words at `index` of the text that was read are drawn inside the window. */
export function isPlaceOnScreen(pieces: TextPiece[], index: number): boolean {
  const piece = pieces.filter(({ start }) => start <= index).pop();
  try {
    return !!piece && isOnScreen(piece.node, index - piece.start, index - piece.start + 1);
  } catch {
    return false;
  }
}

/** How far a long page is read, and how many places with lure wording are looked up. */
const MAX_LURE_TEXT = 1_000_000;
const MAX_LURE_PLACES = 5_000;

/**
 * Whether wording that matches `patterns` is drawn inside the window. The words are found
 * first and placed second, so no amount of filler before them, hidden or not, uses up the
 * scan (#1234), and the same words elsewhere on a long page stay quiet.
 */
function isLureOnScreen(text: string, pieces: TextPiece[], patterns: RegExp[]): boolean {
  let places = MAX_LURE_PLACES;
  for (const pattern of patterns) {
    let i = 0;
    for (const match of text.matchAll(new RegExp(pattern, "gi"))) {
      if (places-- <= 0) return false;
      while (i + 1 < pieces.length && pieces[i + 1]!.start <= match.index) i++;
      const { node, start } = pieces[i]!;
      const from = match.index - start;
      try {
        if (isOnScreen(node, from, Math.min(from + match[0].length, node.nodeValue!.length))) return true;
      } catch {
        // One odd place must not end the search.
      }
    }
  }
  return false;
}

// --- Overlay detection ---

/**
 * Detect if there is a prominent overlay/modal on the page.
 * Returns the overlay element if found, or null.
 *
 * An overlay is defined as a fixed/absolute/sticky positioned element covering
 * at least 25% of the viewport, with a z-index above 100. Also checks for
 * open <dialog> elements.
 */
export function findClickFixOverlay(
  root: Document = document,
  accept?: (element: Element) => boolean,
): Element | null {
  const vw = Math.max(window.innerWidth, 1);
  const vh = Math.max(window.innerHeight, 1);
  const viewportArea = vw * vh;
  const minCoverage = 0.25;
  const minZIndex = 100;

  // Check open <dialog> elements first (native modals)
  try {
    const dialogs = root.querySelectorAll("dialog[open]");
    for (let i = 0; i < dialogs.length; i++) {
      const dialog = dialogs[i]!;
      const rect = dialog.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        const coverage = (rect.width * rect.height) / viewportArea;
        if (coverage >= minCoverage && (!accept || accept(dialog))) return dialog;
      }
    }
  } catch {
    // dialog selector may not be supported
  }

  // Keep the initial scan bounded even on pathological documents. Candidates
  // are ordered from the most recently appended/frontmost-looking nodes first.
  // Direct documentElement children cover malformed/ad-tech documents that put
  // a full-frame iframe beside <head>/<body> (the structure observed in AI-29),
  // while body children plus one wrapper level preserve the ordinary SPA path.
  const maxCandidates = 128;
  const seen = new Set<Element>();
  const candidates: Element[] = [];
  const addCandidate = (candidate: Element): void => {
    if (candidates.length >= maxCandidates || seen.has(candidate)) return;
    seen.add(candidate);
    candidates.push(candidate);
  };

  const documentElement = documentPart(root, "documentElement");
  const body = documentPart(root, "body");
  if (documentElement) {
    for (let i = documentElement.children.length - 1; i >= 0; i--) {
      const child = documentElement.children[i]!;
      if (child === documentPart(root, "head") || child === body) continue;
      addCandidate(child);
    }
  }

  if (body) {
    for (let i = body.children.length - 1; i >= 0 && candidates.length < maxCandidates; i--) {
      const child = body.children[i]!;
      addCandidate(child);
      // Also check one level of children for framework wrappers.
      const inner = own(child, "children");
      for (let j = inner.length - 1; j >= 0 && candidates.length < maxCandidates; j--) {
        addCandidate(inner[j]!);
      }
    }
  }

  for (const el of candidates) {
    const cs = window.getComputedStyle(el);
    const pos = cs.position;
    if (pos !== "fixed" && pos !== "absolute" && pos !== "sticky") continue;
    if (cs.display === "none" || cs.visibility === "hidden") continue;

    const z = cs.zIndex === "auto" ? 0 : Number.parseInt(cs.zIndex, 10);
    if (!Number.isFinite(z) || z < minZIndex) continue;

    // A form field named "getBoundingClientRect" would stand in the way of the form's own.
    const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : Element.prototype.getBoundingClientRect.call(el);
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    const coverage = (rect.width * rect.height) / viewportArea;
    if (coverage < minCoverage) continue;
    // Toast libraries keep a click-through box over the whole window, empty or saying "Copied!".
    if (!accept && cs.pointerEvents === "none") {
      const text = scannableText(el, 2000).trim();
      if (text.length <= 40 && !matchesCaptchaPattern(text) && !matchesInstructionPattern(text)) continue;
    }

    if (!accept || accept(el)) return el;
  }
  return null;
}

// --- Combined ClickFix detection ---

/**
 * Toast lead-in for a detection. The overlay-free lure branch never involves a
 * dialog, so it must not claim one (#1167).
 */
export function clickFixToastPrefix(reasons: readonly string[]): string {
  if (reasons.includes("clipboard_command_shown_with_steps")) {
    return "Heedline saw this page copy a command for you to run on your computer. Run it only if you know this site and what the command does";
  }
  return reasons.includes("clipboard_command_with_lure_text")
    ? "Heedline saw this page copy a command next to fake verification or Run-box steps. Do NOT paste it into Run, Terminal or File Explorer"
    : "Heedline detected a fake verification dialog with clipboard hijack. Do NOT paste into Run or Terminal";
}

export interface ClickFixScanResult {
  /** Whether a ClickFix attack pattern was detected */
  detected: boolean;
  /** Reason codes describing which signals fired */
  reasons: string[];
  /** Suggested score contribution */
  score: number;
}

/**
 * Perform a full ClickFix scan on the current page.
 * Checks for the combination of:
 *   - Recent clipboard write from main world
 *   - Overlay/modal present on the page
 *   - CAPTCHA-like or instruction text in the overlay or page body
 *
 * Returns a scan result with detection status, reasons, and score.
 *
 * Performance: designed to complete in < 5ms on typical pages (bounded
 * candidate scan, sliced text). It runs only after a clipboard write lands
 * (see handleClickFixScan), so benign pages without clipboard activity pay
 * nothing. (#810: an earlier docstring claimed an early exit that never existed.)
 */
export function scanForClickFix(root: Document = document): ClickFixScanResult {
  const reasons: string[] = [];
  let score = 0;

  // A legitimate, rendered CAPTCHA provider legitimately shows "verify you are
  // human"-style text, so we suppress the captcha-TEXT signal to avoid false
  // positives on real captcha pages. We do NOT suppress the whole scan: a real
  // CAPTCHA never writes a shell command to the clipboard or instructs the user to
  // paste into Win+R, so the clipboard-command and paste-instruction signals must
  // keep scoring even when a (possibly attacker-planted) provider iframe is present
  // (#206 R2). A hidden-iframe bypass of the visibility gate can therefore at most
  // suppress the captcha-text signal, never the whole detector.
  const legitCaptcha = hasLegitCaptcha(root);
  if (legitCaptcha) reasons.push("legit_captcha_present");

  // Signal 1: clipboard write
  const hadClipboardWrite = hasRecentClipboardWrite();
  const hadCommandWrite = hasRecentCommandClipboardWrite();

  // Signal 2: overlay present
  const overlay = findClickFixOverlay(root);

  // Signal 3: text pattern matching
  // Scan both overlay text and body text — instruction text may be outside the overlay
  const rawOverlayText = scannableText(overlay, 2000);
  const overlayText = rawOverlayText.normalize("NFKC");
  const body = documentPart(root, "body");
  const rawBodyText = scannableText(body, 5000);
  // Full-width letters and split accents read like ordinary ones.
  const bodyText = rawBodyText.normalize("NFKC");
  // No pattern runs across the mark in between.
  const join = (a: string, b: string): string => `${a}${". ".repeat(120)}${b}`;
  const bothTexts = join(overlayText, bodyText);

  // The page is read for the command only once some wording is there.
  let shown: number | undefined;
  const showsIt = (): number => (shown ??= showsCopiedCommand(body));
  // The shared wordings say little beside a copy that is no known command either.
  const lacksCommand = (): boolean => {
    if (!hadCommandWrite) return false;
    const copied = recentClipboardWrites.filter((e) => e.looksLikeCommand).at(-1)!;
    return !(copied.shown ||= !!showsIt());
  };
  // What the page says outside its comment forms.
  let page: string | undefined;
  const claimsHuman = (patterns: RegExp[]): boolean =>
    matchesAny(overlayText, patterns) ||
    matchesAny((page ??= scannableText(body, MAX_LURE_TEXT, undefined, (el) => !isCommentForm(el)).normalize("NFKC")), patterns);

  // Without an overlay a copied command needs lure wording beside it, so a longer page is
  // also searched for wording drawn where the person is looking.
  let captchaOnScreen = false;
  let runDialogOnScreen = false;
  let stepsOnScreen = false;
  if (hadCommandWrite && !overlay && rawBodyText.length >= 5000) {
    try {
      const pieces: TextPiece[] = [];
      const text = scannableText(body, MAX_LURE_TEXT, pieces);
      runDialogOnScreen = isLureOnScreen(text, pieces, RUN_DIALOG_PATTERNS);
      stepsOnScreen = isLureOnScreen(text, pieces, SHARED_RUN_PATTERNS);
      captchaOnScreen = isLureOnScreen(text, pieces, CAPTCHA_PATTERNS) ||
        (isLureOnScreen(text, pieces, SHARED_CLAIM_PATTERNS) && matchesInstructionPattern(text) && lacksCommand() && claimsHuman(SHARED_CLAIM_PATTERNS));
    } catch {
      // The signals read above still count.
    }
  }

  // Captcha-text is the only ClickFix signal a legitimate CAPTCHA legitimately
  // trips, so it is the one (and only) signal suppressed when a real provider
  // CAPTCHA is present (#206 R2).
  const captchaText = captchaOnScreen || matchesAny(bothTexts, CAPTCHA_PATTERNS) ||
    (matchesAny(bothTexts, SHARED_CLAIM_PATTERNS) && matchesInstructionPattern(bothTexts) && lacksCommand() && claimsHuman(SHARED_CLAIM_PATTERNS));
  const hasCaptchaText = !legitCaptcha && captchaText;
  // A page with a real check on it says such things too.
  const humanPaste = !legitCaptcha && asksHumanToPaste(bothTexts) && lacksCommand() && claimsHuman([HUMAN_CHECK]);
  const hasInstructionText = humanPaste || stepsOnScreen || runDialogOnScreen || matchesInstructionPattern(overlayText) || matchesInstructionPattern(bodyText);

  // Build score from combination of signals.
  //
  // Clipboard write + overlay alone is NOT sufficient (would false-positive
  // on any "Copy" button visible alongside a cookie banner or modal).
  // Either the clipboard content must look command-like, or the page text
  // must contain CAPTCHA / paste-instruction patterns.

  // Fake-verification or Run-box/FileFix wording beside a copied command reaches the threshold
  // on its own, so full-page lures need no overlay. Generic terminal wording does not: a docs
  // page's copy button stays quiet (#1167). For a copy that is not a known command, an overlay
  // must itself send the person to a shell, or the page around it must do so and say "paste";
  // "copy and paste" alone is what coupons and links say.
  const hasLureText =
    hasCaptchaText || runDialogOnScreen || matchesAny(join(rawOverlayText, rawBodyText), RUN_DIALOG_PATTERNS) || POPUP_LURE_PATTERN.test(overlayText) ||
    ((matchesAny(overlayText, SHARED_RUN_PATTERNS) || POPUP_STEPS_PATTERN.test(overlayText) || matchesAny(bothTexts, RUN_DIALOG_PATTERNS)) && lacksCommand()) || humanPaste;
  // A guide shows the command it has people copy, and lures don't. There it is warned about and not
  // replaced, unless the page asks for a human anywhere but in its comment form.
  const guide = (): boolean => !overlay && showsIt() === 2 && !claimsHuman([...CAPTCHA_PATTERNS, ...SHARED_CLAIM_PATTERNS, HUMAN_CHECK, CHECKING]);
  if (hadCommandWrite && hasLureText && !guide()) {
    score += overlay ? 35 : 25;
    reasons.push("clipboard_command_with_lure_text");
  } else if (hadCommandWrite && hasLureText) {
    score += 25;
    reasons.push("clipboard_command_shown_with_steps");
  } else if (hadCommandWrite && overlay) {
    score += 35;
    reasons.push("clipboard_command_with_overlay");
  } else if (hadCommandWrite && (stepsOnScreen || PASTE_STEPS_PATTERN.test(bodyText)) && lacksCommand()) {
    score += 25;
    reasons.push("clipboard_command_with_paste_steps");
  } else if (hadClipboardWrite && overlay &&
    (hasLureText || POPUP_STEPS_PATTERN.test(overlayText) || matchesAny(overlayText, TERMINAL_PATTERNS) || sendsToShell(bodyText))) {
    score += 35;
    reasons.push("clipboard_write_with_overlay");
  }

  if (hasCaptchaText && hasInstructionText && !reasons.includes("clipboard_command_shown_with_steps")) {
    score += 25;
    reasons.push("clickfix_instruction_pattern");
  } else if (hasInstructionText && overlay) {
    score += 15;
    // A lure can show a real provider's frame too: the wording still counts as one.
    reasons.push(captchaText ? "clickfix_instruction_pattern" : "clickfix_paste_instruction");
  } else if (hasCaptchaText && overlay) {
    score += 10;
    reasons.push("clickfix_captcha_text_with_overlay");
  }

  // Detection requires at least two independent signals AND sufficient score
  const signalCount = [
    hadClipboardWrite,
    !!overlay,
    hasCaptchaText || hasInstructionText,
  ].filter(Boolean).length;

  const detected = signalCount >= 2 && score >= 25;

  return { detected, reasons, score };
}
