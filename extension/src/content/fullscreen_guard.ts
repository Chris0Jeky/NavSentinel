/**
 * Tech-support-scam "browser locker" guard (#1171).
 *
 * Scam pages call requestFullscreen() (often with navigator.keyboard.lock()) on
 * a page of scare text and a phone number so the browser looks frozen. On
 * `fullscreenchange`, capture_isolated lazily loads this module; it exits
 * fullscreen only when the fullscreen element carries BOTH scare wording and a
 * phone number. Exiting needs no user activation and releases keyboard lock.
 *
 * Isolated world only. Page text is read here and never stored or sent.
 */

import { appendEvent } from "../shared/storage";
import { showToast } from "./ui_toast";

const MAX_TEXT = 5000;
const MAX_NODES = 2000;
const MAX_EXITS_PER_PAGE = 20;
const NOTIFY_INTERVAL_MS = 10_000;
/** A contained video/canvas covering at least this share of the element is media. */
const MEDIA_SHARE = 0.5;

const MEDIA_TAGS = new Set(["VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT"]);
const FRAME_TAGS = new Set(["IFRAME", "EMBED", "OBJECT"]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

// Weight 2 = specific scam wording; weight 1 = common words (including "do not close", which
// exam and kiosk pages use legitimately). A match needs two distinct weight-2 phrases or a
// total of 3, so one stray phrase beside a support number never triggers.
// All gaps are bounded, so a hostile page cannot trigger catastrophic backtracking.
const SCARE: ReadonlyArray<readonly [RegExp, number]> = [
  [/\byour (?:windows )?(?:computer|pc|device|browser|system|windows)\s{1,3}(?:has been|is|was|have been)\s{1,3}(?:locked|blocked|infected|compromised|disabled)/i, 2],
  [/\b(?:virus(?:es)?|malware|spyware|trojan)s?\s{1,3}(?:detected|found|alert|warning)/i, 2],
  [/\bcall\s{1,3}(?:(?:microsoft|windows|apple|google|chrome|security|tech|technical)\s{1,3}){1,2}(?:support|helpline|center|centre|team|department)/i, 2],
  [/\bdo\s{1,3}not\s{1,3}(?:close|restart|shut\s?down|turn\s{1,3}off|ignore)/i, 1],
  [/\byour\s{1,3}(?:personal|banking|financial|private|credit\s{1,3}card)\s{1,3}(?:data|information|details)\s{1,3}(?:is|are)\s{1,3}at\s{1,3}risk/i, 2],
  [/\berror\s{1,3}code/i, 1],
  [/\bfirewall/i, 1],
  [/\b(?:trojan|spyware|pornographic)/i, 1],
];

// The phrases above are what kits said word for word, and they change. What stays is the story: your
// computer is locked or infected, and either "Microsoft" wants to be called, or your passwords are
// being stolen, or closing the page makes it worse. A company's own lock screen, an antivirus result
// and an exam tell only the first half.
const TROUBLE: readonly RegExp[] = [
  /\b(?:computer|pc|mac|laptop|device|system|windows)\b[^.!?]{0,40}\b(?:locked|blocked|infected|compromised|disabled|hacked|at\srisk)\b|\b(?:blocked|locked)\s(?:this|your)\s(?:computer|pc|mac|laptop|device)\b|\bfirewall\sbreach|\bvirus(?:es)?\son\s(?:this|your)\b|\bsuspicious\s(?:network\s)?(?:activity|connections?)/i,
  /\b(?:virus(?:es)?|malware|spyware|trojans?|riskware|threats?)\b[^.!?]{0,40}\b(?:detected|found|active|infect\w*)\b/i,
];
const RISK = String.raw`\b(?:risk|stolen|steal(?:ing)?|exposed|danger|loss|hackers?|hacked|will\sbe\s(?:deleted|lost))\b`;
const VALUABLES = String.raw`\b(?:passwords?|credit\scard|bank(?:ing)?|photos|webcam|identity|your\s(?:files|data)|personal\s(?:data|files|information|details))\b`;
const PRESSURE: readonly RegExp[] = [
  /\b(?:microsoft|windows|apple|google|norton|mcafee)\s(?:certified\s|technical\s|security\s|tech\s){0,2}(?:support|help\s?line|department|technicians?|engineers?|warning|alert)\b|\bwindows\s(?:defender\s)?security\scent(?:er|re)\b/i,
  new RegExp(`${RISK}[^.!?]{0,90}${VALUABLES}|${VALUABLES}[^.!?]{0,60}${RISK}`, "i"),
  /\bignore\sth(?:is|ese)\b|\b(?:if\syou|closing|attempts?\sto)\s(?:close\s)?th(?:is|e)\s(?:page|window|message|alert)|\bip\saddress\b[^.!?]{0,40}\bwithout\syour/i,
];
/** A training slide quotes the scam, or names it. */
const EXPLAINS = /\b(?:scam|fraud|fake|phishing|training|awareness)/i;
const QUOTED = /[“„«「"][^”»」"]{20,600}[”“»」"]/g;

function tellsTheStory(text: string): boolean {
  const own = text.replace(QUOTED, " ");
  if (EXPLAINS.test(own)) return false;
  const pressure = PRESSURE.filter((re) => re.test(own)).length;
  return pressure > 1 || (pressure > 0 && TROUBLE.some((re) => re.test(own)));
}

// US/CA toll-free, UK freephone, and generic +country-code numbers. A bare 1800123456 is an event
// number or a time as often as an Australian or Irish phone number, so those must be set apart.
const PHONE: readonly RegExp[] = [
  /(?<!\d)(?:\+?1[\s.-]?)?\(?8(?:00|33|44|55|66|77|88)\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/,
  /(?<!\d)(?:0(?:80[08]|900)|\(1[\s.-]?[38]00\)|1[\s.-]?[38]00(?=[\s.-]))[\s.-]?\d{3}[\s.-]?\d{3,4}(?!\d)/,
  /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?!\d)/,
];

/** An ordinary local number, (312) 555-0143 or 020 7946 0999: enough only beside the whole story. */
const LOCAL_PHONE = /(?<![\d-])(?:\(\d{3}\)\s?|\d{3}[-.])\d{3}[-.]\d{4}(?!\d)|(?<![\d-])\(?0\d{2,4}\)?\s\d{3,4}\s?\d{3,4}(?!\d)/;

export interface FullscreenVerdict {
  scare: boolean;
  /** Matched signal codes; only meaningful as a finding when `scare` is true. */
  reasons: string[];
}

function area(el: Element): number {
  const r = el.getBoundingClientRect();
  return r.width * r.height;
}

/**
 * True when a contained video/canvas dominates the element (player, slide with video, game).
 *
 * Known heuristic ceiling (residual risk): a locker that lays a full-size transparent
 * canvas under its text is read as media and defeats the guard. Closing that hole would
 * mean judging whether the media is actually visible, which risks exiting real players;
 * revisit if lockers are seen doing this.
 */
function mediaDominated(el: Element): boolean {
  const media = el.querySelectorAll("video,canvas");
  if (!media.length) return false;
  const total = area(el);
  // Unmeasurable layout: stay on the side of not exiting.
  if (!total) return true;
  return Array.from(media).some((m) => area(m) / total >= MEDIA_SHARE);
}

/**
 * Bounded, in-order text of the subtree (open shadow roots included), skipping script/style
 * and display:none subtrees (`hidden` included): a deck's unshown scam-training slide must not
 * count as what the user sees. Only display:none is skipped, since a visibility:hidden or
 * display:contents wrapper can still render its children.
 */
function boundedText(root: Element): string {
  let out = "";
  let nodes = 0;
  const stack: Node[] = [root];
  while (stack.length && out.length < MAX_TEXT && nodes++ < MAX_NODES) {
    const n = stack.pop()!;
    if (n.nodeType === 3) {
      out += `${n.nodeValue ?? ""} `;
      continue;
    }
    if (n.nodeType === 1) {
      const e = n as Element;
      if (SKIP_TAGS.has(e.tagName) || e.hasAttribute("hidden") || getComputedStyle(e).display === "none") continue;
      if (e.shadowRoot) stack.push(e.shadowRoot);
    }
    for (let c = n.lastChild; c; c = c.previousSibling) stack.push(c);
  }
  return out.slice(0, MAX_TEXT).replace(/\s+/g, " ");
}

/**
 * Pure classifier: is `el` (the document's fullscreen element) a scareware
 * locker? Media elements and media-dominated containers never qualify.
 */
export function isScarewareFullscreen(el: Element): FullscreenVerdict {
  const reasons: string[] = [];
  if (MEDIA_TAGS.has(el.tagName) || mediaDominated(el)) return { scare: false, reasons };
  const text = boundedText(el);
  let total = 0;
  let strong = 0;
  for (const [re, w] of SCARE) {
    if (!re.test(text)) continue;
    total += w;
    if (w === 2) strong++;
  }
  const story = tellsTheStory(text);
  if (strong >= 2 || total >= 3 || story) reasons.push("fullscreen_scare_text");
  if (PHONE.some((re) => re.test(text)) || (story && LOCAL_PHONE.test(text))) reasons.push("fullscreen_phone_number");
  return { scare: reasons.length === 2, reasons };
}

let exits = 0;
let notifiedAt = -Infinity;
let recheckTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Called on `fullscreenchange`. Exits fullscreen when the current fullscreen
 * element is scareware (at most 20 exits per page load) and reports whether the
 * caller should surface a notice (at most once per 10 s). Null = left alone.
 */
export function guardFullscreen(now = Date.now()): { reasons: string[]; notify: boolean } | null {
  const el = document.fullscreenElement;
  if (!el || exits >= MAX_EXITS_PER_PAGE) return null;
  // A same-origin (e.g. srcdoc) iframe made fullscreen is classified by its own page; a
  // cross-origin one has no readable document and is asked by onFullscreenChange (#1221).
  const shown = el.tagName === "IFRAME" ? (el as HTMLIFrameElement).contentDocument?.body : el;
  if (!shown) return null;
  const verdict = isScarewareFullscreen(shown);
  return verdict.scare ? closeLocker(verdict.reasons, now) : null;
}

function closeLocker(reasons: string[], now = Date.now()): { reasons: string[]; notify: boolean } | null {
  if (exits >= MAX_EXITS_PER_PAGE) return null;
  exits++;
  try {
    void document.exitFullscreen().catch(() => {});
  } catch {
    // exitFullscreen unavailable or threw synchronously; nothing more to do
  }
  const notify = now - notifiedAt >= NOTIFY_INTERVAL_MS;
  if (notify) notifiedAt = now;
  return { reasons, notify };
}

/**
 * capture_isolated's fullscreenchange entry point. `markRed` raises the tab icon
 * through capture_isolated's own risk state so it is never downgraded later.
 */
export function onFullscreenChange(markRed: () => void, recheckMs = 1500): void {
  const verdict = guardFullscreen();
  if (!verdict) askFrames(markRed);
  // Scare text written, or a frame loaded, after entering fullscreen: look again after about
  // 1.5, 4.5 and 10.5 s while it persists.
  if (!verdict && recheckMs <= 6000 && document.fullscreenElement) {
    clearTimeout(recheckTimer);
    recheckTimer = setTimeout(() => onFullscreenChange(markRed, recheckMs * 2), recheckMs);
  }
  if (verdict?.notify) report(verdict.reasons, markRed);
}

/** Does a visible frame inside `root` (closed shadow roots included) cover the window? */
function showsFrame(root: Element | ShadowRoot): boolean {
  return [root, ...Array.from(root.querySelectorAll("*"))].some((n) => {
    if (!(n instanceof HTMLElement)) return false;
    if (FRAME_TAGS.has(n.tagName)) {
      const r = n.getBoundingClientRect();
      return Math.min(r.right, innerWidth) - Math.max(r.left, 0) >= innerWidth * 0.9 &&
        Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= innerHeight * 0.9 &&
        // The option names Chrome 119 knows.
        n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    const shadow = chrome.dom?.openOrClosedShadowRoot(n);
    return !!shadow && showsFrame(shadow);
  });
}

/**
 * Ask the frames this page cannot read (#1221), if one of them is what it shows. A frame
 * knows only its own size, so a hidden one behind the shown one could still answer.
 */
function askFrames(markRed: () => void): void {
  const el = document.fullscreenElement;
  try {
    if (!el || !showsFrame(el)) return;
    chrome.runtime.sendMessage({ type: "ns-fullscreen", w: innerWidth, h: innerHeight }).then((reasons?: string[]) => {
      if (!reasons || document.fullscreenElement !== el) return;
      if (closeLocker(reasons)?.notify) report(reasons, markRed);
    }).catch(() => {});
  } catch {
    // Heedline was reloaded: the page's own rechecks go on
  }
}

function report(reasons: string[], markRed: () => void): void {
  markRed();
  void appendEvent({
    kind: "fullscreen_locker_exit",
    site: location.hostname.toLowerCase(),
    url: location.href,
    reasons,
  }).catch(() => {});
  showToast({
    message: "Heedline closed a full-screen warning page. Real security companies do not lock your browser or ask you to call them.",
    timeoutMs: 0,
  });
}

/** Test-only: reset per-page counters. */
export function _resetFullscreenGuard(): void {
  exits = 0;
  notifiedAt = -Infinity;
}
