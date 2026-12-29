/**
 * Tech-support-scam "browser locker" guard (#1171).
 *
 * Scam pages call requestFullscreen() (often with navigator.keyboard.lock()) on
 * a page of scare text and a phone number so the browser looks frozen. On
 * `fullscreenchange`, capture_isolated lazily loads this module; it exits
 * fullscreen only when the fullscreen element carries BOTH scare wording and a
 * phone number. Exiting needs no user activation and releases keyboard lock.
 * Less wording is enough once the page also holds the person there (see Hold).
 *
 * Isolated world only. Page text is read here and never stored or sent.
 */

import { appendEvent, getNavSettings } from "../shared/storage";
import { showToast } from "./ui_toast";
import { domAttribute, fullscreenElement, own } from "./dom_access";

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
  [/\byour (?:computer|pc|device|browser|system|windows)\s{1,3}(?:has been|is|was|have been)\s{1,3}(?:locked|blocked|infected|compromised|disabled)/i, 2],
  // Word for word what real pages have said since 2021.
  [/\baccess\s{1,3}to\s{1,3}(?:this|your)\s{1,3}(?:windows\s{1,3})?(?:computer|pc|mac|device)\s{1,3}(?:has been|is|was)\s{1,3}(?:locked|blocked)/i, 2],
  [/\bcontact\s{1,3}windows\s{1,3}support/i, 2],
  [/\b(?:microsoft|windows|apple)\s{1,3}technician\s{1,3}(?:must|has to|needs to|will)\b/i, 2],
  [/\b(?:virus(?:es)?|malware|spyware|trojan)s?\s{1,3}(?:infections?\s{1,3})?(?:detected|found|alert|warning)/i, 2],
  [/\bcall\s{1,3}(?:(?:microsoft|windows|apple|google|chrome|security|tech|technical)\s{1,3}){1,2}(?:support|helpline|center|centre|team|department)/i, 2],
  [/\bdo\s{1,3}not\s{1,3}(?:close|restart|shut\s?down|turn\s{1,3}off|ignore)/i, 1],
  [/\byour\s{1,3}(?:personal|banking|financial|private|credit\s{1,3}card)\s{1,3}(?:data|information|details)\s{1,3}(?:is|are)\s{1,3}at\s{1,3}risk/i, 2],
  [/\berror\s{1,3}code/i, 1],
  [/\bfirewall/i, 1],
  [/\b(?:trojan|spyware|pornographic)/i, 1],
];

// US/CA toll-free or with the leading 1, UK freephone, and generic +country-code numbers.
const PHONE: readonly RegExp[] = [
  /(?<![\d.-])1[\s.-]\(?[2-9]\d{2}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/,
  /(?<!\d)(?:\+?1[\s.-]?)?\(?8(?:00|33|44|55|66|77|88)\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/,
  /(?<!\d)0(?:80[08]|900)[\s.-]?\d{3}[\s.-]?\d{3,4}(?!\d)/,
  /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?!\d)/,
];

/**
 * How the page holds the person, beyond being full screen.
 * 1: it hides the pointer at once, an alarm loops, or it is back in full screen seconds after the
 *    person left. Kiosks and wallboards do that too, and people change their mind.
 * 2: it doesn't let go: Escape changed nothing (the page locked the keyboard), or it keeps coming
 *    back. Closing it is what the person asked for.
 */
type Hold = 0 | 1 | 2;

const THREAT = /\b(?:trojan|spyware|malware|ransomware|virus|hack(?:er|ed|ing)|infected|v[ií]rus|wirus|identity theft|infizier|schadsoftware|cheval de troie|logiciels? (?:espion|malveillant)|infect[éa]|troyano|infectad|cavallo di troia|infett|ge[ïi]nfecteerd|zainfekowan)|вирус|вірус|троян|заражен|ウイルス|ウィルス|トロイの木馬|マルウェア|スパイウェア|病毒|木[马馬]|[间間][谍諜]|恶意软件|바이러스|악성|트로이/i;
/** Whose help the page claims to be, or what it says is locked, in any of these languages. */
const CLAIM = /\b(?:microsoft|windows|apple|mac ?os|defender|mcafee|norton|gesperrt|blockiert|bloqu[ée]|verrouill|bloquead|bloccat|vergrendeld|geblokkeerd|zablokowan)|заблок|\b(?:computer|pc|device|system)\b[^.!?]{0,40}\b(?:locked|blocked|disabled)|マイクロソフト|ロック|锁定|鎖定|封[锁鎖]|차단|잠[겼금]/i;
/** An order or a verdict about the reader's own computer: a wallboard counts, it does not say this. */
const TOLD = /\b(?:this|your|the)\s{1,3}(?:windows\s{1,3})?(?:computer|pc|mac|device|system)\b[^.!?]{0,40}\b(?:locked|blocked|infected|compromised|disabled|hacked)|\bdo\s{1,3}not\s{1,3}(?:close|restart|shut\s?down|turn\s{1,3}off|ignore|operate)[^.!?]{0,30}\b(?:computer|pc|mac|device|window|page)/i;
/** No date, span of years or round amount: "2026-12-28", "28 12 2026", "2025-2026", "10 000 000". */
const NO_PHONE = /^\D*(?:(?:19|20)\d\d\D+(?:\d\d\D\d\d|(?:19|20)\d\d)|\d\d?\D\d\d?\D(?:19|20)\d\d|\d{1,3}(?:\s\d{3})*\s000)(?!\d)/;
/** Any number that its own country might write so: "0805 55 01 44", "(11) 5555-0188", "910 555 014". */
const ANY_PHONE = /(?<![\d.:/-])\(?\d{1,4}\)?(?:[\s-]\(?\d{2,4}\)?){1,5}(?![\d.:/-])/g;
const showsPhone = (text: string): boolean =>
  (text.match(ANY_PHONE) ?? []).some((number) => !NO_PHONE.test(number) && /^\D*\d(?:\D*\d){7,11}\D*$/.test(number));

export interface FullscreenVerdict {
  scare: boolean;
  /** Matched signal codes; only meaningful as a finding when `scare` is true. */
  reasons: string[];
}

function area(el: Element): number {
  const r = own(el, "getBoundingClientRect").call(el);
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
  const media = own(el, "querySelectorAll").call(el, "video,canvas");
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
      if (SKIP_TAGS.has(e.tagName) || domAttribute(e, "hidden") !== null || getComputedStyle(e).display === "none") continue;
      const shadow = own(e, "shadowRoot");
      if (shadow) stack.push(shadow);
    }
    for (let c = own(n, "lastChild"); c; c = own(c, "previousSibling")) stack.push(c);
  }
  return out.slice(0, MAX_TEXT).replace(/\s+/g, " ");
}

/**
 * Pure classifier: is `el` (the document's fullscreen element) a scareware
 * locker? Media elements and media-dominated containers never qualify.
 */
export function isScarewareFullscreen(el: Element, hold: Hold = 0): FullscreenVerdict {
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
  let scare = strong >= 2 || total >= 3;
  let phone = PHONE.some((re) => re.test(text));
  if (hold && !(scare && phone)) {
    scare = THREAT.test(text) && CLAIM.test(text) && (hold === 2 || TOLD.test(text));
    phone ||= hold === 2 && showsPhone(text);
    if (scare && phone) reasons.push("fullscreen_held");
  }
  if (scare) reasons.push("fullscreen_scare_text");
  if (phone) reasons.push("fullscreen_phone_number");
  return { scare: scare && phone, reasons };
}

let exits = 0;
let notifiedAt = -Infinity;
let recheckTimer: ReturnType<typeof setTimeout> | undefined;

const BACK_WITHIN_MS = 10_000;
/** Without a keyboard lock, the browser has left full screen long before this. */
const ESCAPE_MS = 500;
let escapeTimer: ReturnType<typeof setTimeout> | undefined;
let watching = false;
/** When full screen last ended, until the next one begins. */
let leftAt = -Infinity;
/** How often in a row full screen began again within seconds of its end. */
let returns = 0;
/** Heedline ended the last full screen, not the person. */
let closed = false;
let held: { el: Element; hold: Hold } | null = null;

function onLeft(): void {
  if (fullscreenElement()) return;
  leftAt = Date.now();
  held = null;
}

/**
 * Full screen begins. Back once within seconds, the person may have pressed the button again. Back
 * after Heedline closed it, or time after time, it is the page that doesn't let go.
 */
function onBegin(el: Element): void {
  if (!watching) window.addEventListener("fullscreenchange", onLeft, true);
  watching = true;
  if (leftAt === -Infinity) return;
  returns = Date.now() - leftAt < BACK_WITHIN_MS ? returns + 1 : 0;
  if (returns) held = { el, hold: closed || returns > 1 ? 2 : 1 };
  leftAt = -Infinity;
  closed = false;
}

/** The person pressed Escape in full screen: every press that changes nothing is a reason to look again. */
export function onEscape(markRed: () => void): void {
  const el = fullscreenElement();
  if (!el || escapeTimer !== undefined) return;
  escapeTimer = setTimeout(() => {
    escapeTimer = undefined;
    if (fullscreenElement() !== el) return;
    // Heedline may have been switched off since the page went full screen.
    void getNavSettings().then((settings) => {
      if (settings.defaultMode === "off" || fullscreenElement() !== el) return;
      held = { el, hold: 2 };
      onFullscreenChange(markRed);
    }).catch(() => {});
  }, ESCAPE_MS);
}

/** `entering`: within a second or two, before a slide deck puts an idle pointer away. */
function holdOn(el: Element, entering: boolean): Hold {
  if (held?.el === el) return held.hold;
  try {
    const middle = Document.prototype.elementFromPoint.call(document, innerWidth / 2, innerHeight / 2);
    const hidden = entering && [el, middle].some((e) => e && getComputedStyle(e).cursor === "none");
    return hidden || Array.from(Document.prototype.querySelectorAll.call(document, "audio")).some((a) =>
      a instanceof HTMLAudioElement && a.loop && !a.paused && !a.muted) ? 1 : 0;
  } catch {
    return 0; // the wording still counts
  }
}

function frameBody(frame: HTMLIFrameElement): Element | null {
  const inner = frame.contentDocument;
  return inner && Document.prototype.querySelector.call(inner, "body");
}

/**
 * Called on `fullscreenchange`. Exits fullscreen when the current fullscreen
 * element is scareware (at most 20 exits per page load) and reports whether the
 * caller should surface a notice (at most once per 10 s). Null = left alone.
 */
export function guardFullscreen(now = Date.now(), entering = true): { reasons: string[]; notify: boolean } | null {
  const el = fullscreenElement();
  if (!el || exits >= MAX_EXITS_PER_PAGE) return null;
  // A same-origin (e.g. srcdoc) iframe made fullscreen is classified by its own page; a
  // cross-origin one has no readable document and is asked by onFullscreenChange (#1221).
  const shown = el.tagName === "IFRAME" ? frameBody(el as HTMLIFrameElement) : el;
  if (!shown) return null;
  const verdict = isScarewareFullscreen(shown, holdOn(el, entering));
  return verdict.scare ? closeLocker(verdict.reasons, now) : null;
}

function closeLocker(reasons: string[], now = Date.now()): { reasons: string[]; notify: boolean } | null {
  if (exits >= MAX_EXITS_PER_PAGE) return null;
  exits++;
  closed = true;
  try {
    void Document.prototype.exitFullscreen.call(document).catch(() => {});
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
  const el = fullscreenElement();
  if (el) onBegin(el);
  const entering = recheckMs <= 3000;
  const verdict = guardFullscreen(Date.now(), entering);
  if (!verdict) askFrames(markRed, entering);
  // Scare text written, or a frame loaded, after entering fullscreen: look again after about
  // 1.5, 4.5 and 10.5 s while it persists.
  if (!verdict && recheckMs <= 6000 && fullscreenElement()) {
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
function askFrames(markRed: () => void, entering: boolean): void {
  const el = fullscreenElement();
  try {
    if (!el || !showsFrame(el)) return;
    const hold = holdOn(el, entering);
    chrome.runtime.sendMessage({ type: "ns-fullscreen", w: innerWidth, h: innerHeight, hold }).then((reasons?: string[]) => {
      if (!reasons || fullscreenElement() !== el) return;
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
  window.removeEventListener("fullscreenchange", onLeft, true);
  clearTimeout(escapeTimer);
  escapeTimer = undefined;
  watching = closed = false;
  leftAt = -Infinity;
  returns = 0;
  held = null;
}
