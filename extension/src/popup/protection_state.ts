import type { SuiteSettings } from "../shared/storage";

export type ProtectionState = "on" | "partial" | "off" | "absent" | "unknown";

/**
 * The popup header's one-line answer to "is Heedline protecting me here?".
 *
 * `settings` is null when they could not be read. `running` is whether the active
 * tab's page answered: false when nothing there listens (a browser page, the Web
 * Store, a tab opened before the extension was installed or reloaded), null when
 * there was no definite answer. Neither gap may read as protection.
 */
export function deriveProtectionState(
  settings: SuiteSettings | null,
  running: boolean | null,
): { state: ProtectionState; text: string } {
  if (!settings) return { state: "unknown", text: "protection unknown" };
  const nav = settings.nav.defaultMode !== "off";
  const cred = settings.credential.mode !== "off";
  if (!nav && !cred) return { state: "off", text: "protection off" };
  if (running === false) return { state: "absent", text: "not running on this page" };
  if (running === null) return { state: "unknown", text: "protection unknown on this page" };
  if (nav && cred) return { state: "on", text: "protection on" };
  return { state: "partial", text: `partly on: ${nav ? "credential" : "navigation"} guard off` };
}

const PROBE_TIMEOUT_MS = 1000;

/**
 * Ask the tab's top frame whether Heedline runs there. The document_start loader
 * answers every `ns-pip` query with a boolean (scripts/content-loader-contract.mjs),
 * so this needs no new page code. It proves the content script is present in the
 * current document, not that every guard in it is healthy. It answers 0 once consent
 * was withdrawn: that page stays unguarded until it is reloaded (#455).
 */
export async function probePage(tabId: number | undefined): Promise<boolean | null> {
  if (tabId === undefined) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "ns-pip" }, { frameId: 0 })
        .then((answer) => (typeof answer === "boolean" ? true : answer === 0 ? false : null)),
      // A frozen or hung page may never answer.
      new Promise<null>((resolve) => { timer = setTimeout(resolve, PROBE_TIMEOUT_MS, null); }),
    ]);
  } catch (err) {
    return String(err).includes("Receiving end does not exist") ? false : null;
  } finally {
    clearTimeout(timer);
  }
}
