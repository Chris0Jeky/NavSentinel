import { showToast } from "./ui_toast";

/**
 * Notification lure (NS-ADV-PERM-001): a page says "Click Allow to prove you are not a robot"
 * while Chrome asks whether it may send notifications. Who presses Allow gets scam ads and
 * false virus alarms on the desktop, also with the page closed. No real check needs that button.
 * Loaded only on a small page that may still ask; warns, never blocks.
 */
// Chrome's own button, written as on the button, but no cookie banner's: en, de, fr, es/pt, it, nl, pl, ru, ja, zh.
const ALLOW_BUTTON = /(?:Allow|ALLOW|Zulassen|Autoriser|Permitir|PERMITIR|Consenti|Toestaan|Zezwól|Разрешить|許可|允[许許])(?![a-zà-ÿа-я]| all| cookie| select)/g;
const ROBOT = /\brob[oô]|\bnot a bot\b|(?:are|you['’]re) (?:a )?human|робот|ロボット|机器人|機器人/i;
/** Prompts that a page may well explain beside a real check, and sign-ins approved in an app. */
const OTHER_PROMPT = /camera|microphone|location|pop-?up|screen|clipboard|phone|\bapp\b|robots\.txt/i;

let warned = false;

// `readText` is the ClickFix detector's, passed in so that it stays in the capture chunk.
// One look now and one 4 s later, for a page that draws its lure late.
export function checkNotificationLure(readText: (root: Element | null, max: number) => string, again = true): void {
  if (warned || Notification.permission !== "default") return;
  const text = readText(document.body, 5000).normalize("NFKC").replace(/\s+/g, " ");
  for (const { index } of text.matchAll(ALLOW_BUTTON)) {
    const near = text.slice(Math.max(0, index - 80), index + 90);
    if (!ROBOT.test(near) || OTHER_PROMPT.test(near)) continue;
    warned = true;
    showToast({
      message: `If Chrome asks whether ${location.hostname} may send notifications, press Block. No real check needs that. Pages that say so often send scam ads and false virus alarms later.`,
      timeoutMs: 0,
    });
    return;
  }
  if (again) setTimeout(() => checkNotificationLure(readText, false), 4000);
}

/** Test-only. */
export function _resetNotificationLure(): void {
  warned = false;
}
