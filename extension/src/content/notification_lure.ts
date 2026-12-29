import type { TextPiece } from "./clickfix_detector";
import { isExtensionOwnedOverlayElement } from "./extension_owned_overlay";
import { showToast } from "./ui_toast";

/**
 * Notification lure (NS-ADV-PERM-001): a page says "Click Allow to prove you are not a robot"
 * while Chrome asks whether it may send notifications. Who presses Allow gets scam ads and
 * false virus alarms on the desktop, also with the page closed. No real check needs that button.
 * Loaded only on a small page that may still ask; warns, never blocks.
 */
// Chrome's own button, written as on the button, but no cookie banner's: en, de, fr, es/pt, it, nl, pl, ru, ja, zh.
const ALLOW_BUTTON = /(?:Allow|ALLOW|Zulassen|Autoriser|Permitir|PERMITIR|Consenti|Toestaan|Zezwól|Разрешить|許可|允[许許])(?![a-zà-ÿа-я]|\s+(?:all|cookie|select|pop|us\b|scripts?\b|access))/g;
/** A lure tells the person to press it. A form has a box that says "Allow us to send you news". */
const PRESS = /click|clic|cliqu|klick|klik|press|\btap|\bhit\b|dr[üu]ck|tipp|appuy|puls|presion|toqu|tocc|prem[ia]|druk|naci[śs]|нажм|押|クリック|タップ|[点點][击擊按]|按/i;
/** The whole claim: a shop with robot vacuums, or a page about theft ("robo"), says only part of it. */
const CLAIM = new RegExp([
  "(?:(?:are|['’]re|am|['’]m)\\s+not|aren['’]t)\\s+a\\s+(?:ro)?bot\\b", "you(?:['’]re|\\s+are)\\s+(?:a\\s+)?human\\b", "robot\\s+(?:check|verification)", "(?:pass|solve)\\s+(?:the\\s+)?captcha",
  "\\bkeine?\\s+robot(?:er)?\\s+(?:sind|bist|bin)", "(?:bin|sind)\\s+kein\\s+robot", "pas\\s+(?:un\\s+)?robot", "\\bno\\s+(?:es|eres|soy)\\s+(?:un\\s+)?robot",
  "n[ãa]o\\s+(?:é|sou)\\s+(?:um\\s+)?rob[oô]", "non\\s+(?:essere|sei|sono)\\s+un\\s+robot", "geen\\s+robot\\s+(?:bent|ben)|ben\\s+geen\\s+robot",
  "nie\\s+jeste\\S{1,2}\\s+robotem", "не\\s+робот", "ロボットでは(?:ない|あり)", "不是[机機]器人",
].join("|"), "i");
/** Prompts that a page may well explain beside a real check, sign-ins approved in an app, and pages about the scam. */
const OTHER_PROMPT = /camera|microphone|location|screen|clipboard|on your phone|\bapp\b|robots\.txt|scam|spam|fraud|malware|betrug|arnaque|estafa|golpe|truffa|oplicht|oszu|мошенн|詐欺|[诈詐][骗騙]/i;

let warned = false;

/** Another notice stands there, perhaps a stronger one. This one would take its place. */
function noticeIsUp(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>("#__navsentinel_toast_host")).some((host) =>
    isExtensionOwnedOverlayElement(host) && !!globalThis.chrome?.dom?.openOrClosedShadowRoot(host)?.querySelector(".wrap"));
}

// The readers are the ClickFix detector's, passed in so that they stay in the capture chunk.
export function checkNotificationLure(
  readText: (root: Element | null, max: number, pieces: TextPiece[]) => string,
  isPlaceOnScreen: (pieces: TextPiece[], index: number) => boolean,
): void {
  if (warned || noticeIsUp()) return;
  const pieces: TextPiece[] = [];
  const text = readText(document.body, 5000, pieces);
  for (const { index } of text.matchAll(ALLOW_BUTTON)) {
    const from = Math.max(0, index - 100);
    const near = text.slice(from, index + 120);
    const claim = CLAIM.exec(near);
    if (!claim || !PRESS.test(text.slice(Math.max(0, index - 40), index + 40)) || OTHER_PROMPT.test(near) || !isPlaceOnScreen(pieces, index) || !isPlaceOnScreen(pieces, from + claim.index)) continue;
    warned = true;
    showToast({
      message: `If Chrome asks whether ${location.hostname} may send notifications, press Block. No real check needs that. Pages that say so often send scam ads and false virus alarms later.`,
      timeoutMs: 0,
    });
    return;
  }
}

/** Test-only. */
export function _resetNotificationLure(): void {
  warned = false;
}
