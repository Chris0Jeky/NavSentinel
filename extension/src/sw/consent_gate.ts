/**
 * Keeps Heedline off every page until the person accepts, and takes it off
 * again when they withdraw (#455).
 *
 * The built manifest declares no content scripts. The build writes their final
 * file names to page-scripts.json and this module registers them once the
 * stored consent record says yes. Browser events that arrive before then are
 * dropped unread.
 */
import { CONSENT_KEY, isConsentGranted, readConsent, writeConsent } from "../shared/consent";
import { swState } from "../shared/session_state";
import { setAllTabsGray } from "./icon_manager";

/** Undefined until the first read finishes; events wait for that read. */
let granted: boolean | undefined;
let resolveKnown!: () => void;
const known = new Promise<void>((resolve) => { resolveKnown = resolve; });

/** Time for open pages to hear the withdrawal before they lose storage access. */
const WITHDRAWAL_NOTICE_MS = 500;

/** Wrap a browser-event listener so it only ever sees events covered by consent. */
export function whenConsented<A extends unknown[]>(listener: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    if (granted) listener(...args);
    else if (granted === undefined) void known.then(() => { if (granted) listener(...args); });
  };
}

type MessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];

/**
 * The same gate for messages. Heedline's own pages (popup, Options, onboarding)
 * are always heard, because the person is acting there; web pages only with consent.
 */
export function whenConsentedMessage(listener: MessageListener): MessageListener {
  return (message, sender, sendResponse) => {
    if (sender.url?.startsWith(chrome.runtime.getURL(""))) {
      if (message?.type !== "ns-consent") return listener(message, sender, sendResponse);
      void syncConsent().then((on) => sendResponse({ on }), () => sendResponse({ on: false }));
      return true;
    }
    if (granted) return listener(message, sender, sendResponse);
    if (granted === false) return;
    void known.then(() => {
      if (!granted || (listener(message, sender, sendResponse) as unknown) !== true) sendResponse();
    });
    return true;
  };
}

async function registerPageScripts(): Promise<void> {
  const wanted = await (await fetch(chrome.runtime.getURL("page-scripts.json"))).json() as
    chrome.scripting.RegisteredContentScript[];
  const names = (scripts: chrome.scripting.RegisteredContentScript[]) =>
    scripts.map(({ id, js }) => `${id}=${js}`).sort().join();
  const present = await chrome.scripting.getRegisteredContentScripts();
  // An update changes the hashed file names, so compare them and not just the ids.
  if (names(present) === names(wanted)) return;
  if (present.length) await chrome.scripting.unregisterContentScripts();
  await chrome.scripting.registerContentScripts(wanted);
}

/** Whether content scripts may use storage.local. It is the hard stop for pages that stay open. */
function allowPagesStorage(allowed: boolean): Promise<void> {
  const area = chrome.storage.local as unknown as {
    setAccessLevel(options: { accessLevel: string }): Promise<void>;
  };
  return area.setAccessLevel({ accessLevel: allowed ? "TRUSTED_AND_UNTRUSTED_CONTEXTS" : "TRUSTED_CONTEXTS" });
}

async function showPaused(paused: boolean): Promise<void> {
  if (paused) {
    await setAllTabsGray();
    await chrome.action.setBadgeBackgroundColor({ color: "#D04531" });
    // A tab's own badge, even an empty one, hides the global one. null removes it.
    const clear = { text: null } as unknown as chrome.action.BadgeTextDetails;
    await Promise.all((await chrome.tabs.query({})).map((tab) =>
      tab.id === undefined ? undefined : chrome.action.setBadgeText({ ...clear, tabId: tab.id }).catch(() => {})));
  }
  await chrome.action.setBadgeText({ text: paused ? "!" : "" });
  await chrome.action.setTitle({ title: paused ? "Heedline is paused. Click to turn it on." : "Heedline" });
}

async function applyConsent(): Promise<boolean> {
  const before = granted;
  granted = isConsentGranted(await readConsent());
  resolveKnown();
  if (granted) {
    await allowPagesStorage(true);
    await registerPageScripts();
    await showPaused(false).catch(() => {});
    return true;
  }
  if ((await chrome.scripting.getRegisteredContentScripts()).length) {
    await chrome.scripting.unregisterContentScripts();
  }
  await swState.hydrate();
  swState.forgetAll();
  await showPaused(true).catch(() => {});
  if (before) await new Promise((resolve) => setTimeout(resolve, WITHDRAWAL_NOTICE_MS));
  await allowPagesStorage(false);
  return false;
}

// One at a time: a quick accept-then-withdraw must end on the stored answer.
let chain: Promise<unknown> = Promise.resolve();

/** Make the browser match the stored answer. Resolves to whether protection is on. */
export function syncConsent(): Promise<boolean> {
  const next = chain.then(applyConsent);
  chain = next.catch((err: unknown) => {
    // An unreadable answer is not a yes: stay passive until a later sync succeeds.
    granted ??= false;
    resolveKnown();
    console.warn("[NavSentinel] consent sync failed; will retry on worker restart:", err);
  });
  return next;
}

/** Run worker start-up work that touches browsing data, only with consent. */
export function onceConsented(work: () => void): void {
  void known.then(() => { if (granted) work(); });
}

/** Open the consent page on install, and once for people who had Heedline before it asked. */
export async function askOnInstall(reason: string): Promise<void> {
  await known;
  if (granted) return;
  const record = await readConsent() as { granted?: boolean } | undefined;
  // granted: false means they were asked, or withdrew. Only a yes to an older disclosure is asked again.
  if (reason !== "install" && (reason !== "update" || record?.granted === false)) return;
  await writeConsent(false);
  await chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding/onboarding.html") });
}

export function startConsentGate(): void {
  void syncConsent().catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[CONSENT_KEY]) void syncConsent().catch(() => {});
  });
}
