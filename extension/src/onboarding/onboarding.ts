import { CONSENT_KEY, isConsentGranted, readConsent, writeConsent } from "../shared/consent";
import { logoSentinel } from "../shared/icons";

document.getElementById("logoSlot")!.innerHTML = logoSentinel(56, true);

const getStartedBtn = document.getElementById("getStarted") as HTMLButtonElement | null;
const openOptionsLink = document.getElementById("openOptions") as HTMLAnchorElement | null;

if (getStartedBtn) {
  getStartedBtn.addEventListener("click", () => {
    chrome.tabs.getCurrent().then((tab) => {
      if (tab?.id) chrome.tabs.remove(tab.id);
    }).catch(() => {
      window.close();
    });
  });
}

if (openOptionsLink) {
  openOptionsLink.addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
}

// --- Consent (#455) ---
// The popup sends people here with ?popup while protection is off. That view
// shows only the question, and returns to the popup once the answer is yes.
const inPopup = new URLSearchParams(location.search).has("popup");
document.body.classList.toggle("in-popup", inPopup);

const consentText = (id: string, text: string): void => { document.getElementById(id)!.textContent = text; };
const acceptBtn = document.getElementById("consentAccept") as HTMLButtonElement;
const withdrawBtn = document.getElementById("consentWithdraw") as HTMLButtonElement;
const reloadBtn = document.getElementById("consentReload") as HTMLButtonElement;

function renderConsent(on: boolean): void {
  consentText("consentKicker", on ? "Protection is on" : "Protection is off");
  consentText("consentTitle", on ? "Heedline is on" : "Turn on Heedline?");
  acceptBtn.hidden = on;
  withdrawBtn.hidden = !on;
}

async function answerConsent(granted: boolean): Promise<void> {
  acceptBtn.disabled = withdrawBtn.disabled = true;
  reloadBtn.hidden = true;
  consentText("consentNote", "");
  try {
    await writeConsent(granted);
    // The worker replies once the browser has really started or stopped running
    // the page scripts, so this page never claims more than what happened.
    const reply = await chrome.runtime.sendMessage({ type: "ns-consent" }) as { on?: boolean } | undefined;
    if (reply?.on !== granted) throw new Error("the browser did not apply the answer");
    renderConsent(granted);
    if (granted && inPopup) { location.replace("../popup/popup.html"); return; }
    consentText("consentNote", granted
      ? "Protection is on. Pages that were already open are covered once you reload them."
      : "Protection is off and Heedline will not run on pages you open. In pages that are open now it has stopped checking, and it is gone once you reload them. Your settings and history are kept; you can clear the history in Options.");
    reloadBtn.hidden = false;
  } catch (err) {
    console.warn("[NavSentinel] consent change failed:", err);
    // Never leave a yes on record that the browser did not act on.
    if (granted) await writeConsent(false).catch(() => {});
    renderConsent(!granted);
    consentText("consentNote", granted
      ? "Protection could not be turned on. Please try again, or restart the browser."
      : "Turning off did not finish. Please try again, or restart the browser.");
  } finally {
    acceptBtn.disabled = withdrawBtn.disabled = false;
  }
}

acceptBtn.addEventListener("click", () => { void answerConsent(true); });
withdrawBtn.addEventListener("click", () => { void answerConsent(false); });
// Only on request: a reload loses text typed into a page but not sent.
reloadBtn.addEventListener("click", () => {
  reloadBtn.hidden = true;
  void chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then((tabs) =>
    Promise.all(tabs.map((tab) => chrome.tabs.reload(tab.id!)))).then(() =>
    consentText("consentNote", "Open pages were reloaded."), () => {
    consentText("consentNote", "Some pages could not be reloaded.");
    reloadBtn.hidden = false;
  });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CONSENT_KEY] && !acceptBtn.disabled) renderConsent(isConsentGranted(changes[CONSENT_KEY].newValue));
});
void readConsent().then((record) => renderConsent(isConsentGranted(record)), () => {});
