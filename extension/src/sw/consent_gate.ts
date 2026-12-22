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
const RETRY_MS = 500;

/** Whether open pages may hold running scripts, which a withdrawal then has to stop. */
let pagesRun = false;
/** From a no until it is carried out. A yes stored meanwhile came from a page, not the person. */
let withdrawing = false;
const startWork: Array<() => void> = [];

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
      void syncConsent().then((on) => sendResponse({ on }), () => sendResponse({}));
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

/**
 * Whether content scripts may use storage.local. It is the hard stop for pages that stay open.
 * Older Chrome may offer this for session storage only. It refuses both calls then, so
 * pages never lose access: that must not keep protection off, nor fail a withdrawal.
 */
async function allowPagesStorage(allowed: boolean): Promise<void> {
  const area = chrome.storage.local as unknown as {
    setAccessLevel(options: { accessLevel: string }): Promise<void>;
  };
  try {
    await area.setAccessLevel({ accessLevel: allowed ? "TRUSTED_AND_UNTRUSTED_CONTEXTS" : "TRUSTED_CONTEXTS" });
  } catch (err) {
    console.warn("[NavSentinel] page storage access could not be changed:", err);
  }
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
  const allowed = isConsentGranted(await readConsent()) && !withdrawing;
  if (allowed) {
    swState.resume();
    granted = true;
    // Before any page event is let in.
    for (const work of startWork.splice(0)) work();
    resolveKnown();
    await allowPagesStorage(true);
    await registerPageScripts();
    pagesRun = true;
    await showPaused(false).catch(() => {});
    return true;
  }
  granted = false;
  resolveKnown();
  // One failed step must not skip the others.
  const failed: unknown[] = [];
  const step = (work: () => Promise<unknown>): Promise<unknown> => work().catch((err: unknown) => failed.push(err));
  await step(async () => {
    if (!(await chrome.scripting.getRegisteredContentScripts()).length) return;
    pagesRun = true;
    await chrome.scripting.unregisterContentScripts();
  });
  await swState.hydrate();
  await step(() => swState.forgetAll());
  await showPaused(true).catch(() => {});
  if (pagesRun) await new Promise((resolve) => setTimeout(resolve, WITHDRAWAL_NOTICE_MS));
  await allowPagesStorage(false);
  // Page scripts could write until now. A yes that appeared meanwhile was not the
  // person's: the consent page is still waiting for this answer.
  if ((pagesRun || withdrawing) && isConsentGranted(await readConsent())) await writeConsent(false);
  if (failed.length) throw failed[0];
  pagesRun = withdrawing = false;
  return false;
}

// One at a time: a quick accept-then-withdraw must end on the stored answer.
let chain: Promise<unknown> = Promise.resolve();

/** Make the browser match the stored answer. Resolves to whether protection is on. */
export function syncConsent(): Promise<boolean> {
  const next = chain.then(applyConsent).catch(async (err: unknown) => {
    console.warn("[NavSentinel] consent sync failed; trying once more:", err);
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    return applyConsent();
  });
  chain = next.catch(async (err: unknown) => {
    // No scripts, or an unreadable answer: say so, and take nothing in.
    granted = withdrawing = false;
    resolveKnown();
    await showPaused(true).catch(() => {});
    console.warn("[NavSentinel] consent sync failed; will retry on worker restart:", err);
  });
  return next;
}

/** Run worker start-up work that touches browsing data as soon as there is consent, even much later. */
export function onceConsented(work: () => void): void {
  if (granted) work();
  else startWork.push(work);
}

/** Open the consent page on install, and once for people who had Heedline before it asked. */
export async function askOnInstall(reason: string): Promise<void> {
  await known;
  if (granted) return;
  const record = await readConsent() as { granted?: boolean } | undefined;
  if (isConsentGranted(record)) return;
  // granted: false means they were asked, or withdrew. Only a yes to an older disclosure is asked again.
  if (reason !== "install" && (reason !== "update" || record?.granted === false)) return;
  await writeConsent(false);
  await chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding/onboarding.html") });
}

export function startConsentGate(): void {
  void syncConsent().catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[CONSENT_KEY]) return;
    // A no counts from this moment, whatever happens to the steps that follow.
    if (granted && !isConsentGranted(changes[CONSENT_KEY].newValue)) {
      granted = false;
      withdrawing = true;
    }
    void syncConsent().catch(() => {});
  });
}
