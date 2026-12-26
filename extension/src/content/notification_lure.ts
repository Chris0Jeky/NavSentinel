import { showToast } from "./ui_toast";

/**
 * Notification lure (NS-ADV-PERM-001): a page says "Click Allow to prove you are not a robot"
 * while Chrome asks whether it may send notifications. Who presses Allow gets scam ads and
 * false virus alarms on the desktop, also with the page closed. Loaded only on a small page
 * that may still ask; warns, never blocks.
 */
// Chrome's own button, written as on the button: en, de, fr, es/pt, it, nl, pl, ru, ja, zh.
const ALLOW_BUTTON = /(?:Allow|ALLOW|Zulassen|Autoriser|Permitir|PERMITIR|Consenti|Toestaan|Zezwól|Zezwalaj|Разрешить|許可|允[许許])(?![a-zà-ÿа-я])/g;
/** The reasons the lures give beside the wording of fake checks, before and after the button. */
const BEFORE = /\b(?:(?:not a|no es un) (?:ro)?bot|(?:over|are) 18|18(?:\+| years)|file is ready|(?:can['’]?t|cannot|can not) (?:be )?play(?:ed)?).{0,60}$/i;
const AFTER = /^.{0,60}?\b(?:(?:not a|no es un) (?:ro)?bot|(?:over|are) 18|18(?:\+| years)|continue watching)|^\W{0,3}(?:button\W+)?(?:to|and)\s(?:(?:start|begin|access|continue)\s)?(?:the |your )?(?:watch|video|download|file)/i;
/** Prompts that a page may well explain: "Click Allow to join with your camera". */
const OTHER_PROMPT = /camera|microphone|\bmic\b|location|cookie|pop-?up|screen|clipboard|bluetooth|usb/i;

let warned = false;

// `readText` and `saysCaptcha` are the ClickFix detector's, passed in so that it stays in the
// capture chunk. One look now and one 4 s later, for a page that draws its lure late.
export function checkNotificationLure(
  readText: (root: Element | null, max: number) => string,
  saysCaptcha: (text: string) => boolean,
  again = true,
): void {
  if (warned || Notification.permission !== "default") return;
  const text = readText(document.body, 5000).normalize("NFKC").replace(/\s+/g, " ");
  if (!OTHER_PROMPT.test(text)) {
    for (const { index, 0: button } of text.matchAll(ALLOW_BUTTON)) {
      const end = index + button.length;
      const before = text.slice(Math.max(0, index - 80), index);
      const after = text.slice(end, end + 80);
      if (!saysCaptcha(before + button + after) && !BEFORE.test(before) && !AFTER.test(after)) continue;
      warned = true;
      showToast({
        message: `This page wants you to press Allow. That proves nothing: it lets ${location.hostname} send you notifications, and pages like this one use them for scam ads and false virus alarms. Press Block.`,
        timeoutMs: 0,
      });
      return;
    }
  }
  if (again) setTimeout(() => checkNotificationLure(readText, saysCaptcha, false), 4000);
}

/** Test-only. */
export function _resetNotificationLure(): void {
  warned = false;
}
