import { CONSENT_KEY, isConsentGranted, readConsent, writeConsent } from "../shared/consent";
import { icon, logoSentinel } from "../shared/icons";

document.getElementById("logoSlot")!.innerHTML = logoSentinel(56, true);
document.getElementById("iconCursor")!.innerHTML = icon("cursor", 20, "var(--ns-cyan)");
document.getElementById("iconBolt")!.innerHTML = icon("bolt", 20, "var(--ns-cyan)");
document.getElementById("iconLock")!.innerHTML = icon("lock", 20, "var(--ns-green)");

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

function renderConsent(on: boolean): void {
  consentText("consentKicker", on ? "Protection is on" : "Protection is off");
  consentText("consentTitle", on ? "Heedline is on" : "Turn on Heedline?");
  acceptBtn.hidden = on;
  withdrawBtn.hidden = !on;
}

async function answerConsent(granted: boolean): Promise<void> {
  acceptBtn.disabled = withdrawBtn.disabled = true;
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
      ? "Protection is on. Reload pages that were already open so they are covered too."
      : "Protection is off and Heedline will not run on pages you open. Your settings and history are kept; you can clear the history in Options.");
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
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CONSENT_KEY] && !acceptBtn.disabled) renderConsent(isConsentGranted(changes[CONSENT_KEY].newValue));
});
void readConsent().then((record) => renderConsent(isConsentGranted(record)), () => {});
