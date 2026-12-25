import { DBLCLICK_WINDOW_MS } from "../shared/doubleclick_timing";
import type { ReviewDetails } from "../shared/review_protocol";

// #601: the page being judged cannot reach this document. It can still put its own
// windows over it, so an approval needs this window focused and shown for a while:
// a press that only brings it back to the front, or the second half of a double
// click, approves nothing.
const byId = (id: string) => document.getElementById(id)!;
const status = byId("status");
const [tabPart = "", documentId = "", name = ""] = location.hash.slice(1).split("/");
const tabId = Number(tabPart);

let shownSince = Infinity;
let pip = false;

const shown = () => document.visibilityState === "visible" && document.hasFocus();
function restart(): void {
  shownSince = shown() ? performance.now() : Infinity;
}
for (const type of ["focus", "blur", "resize"]) window.addEventListener(type, restart);
document.addEventListener("visibilitychange", restart);

/** A Picture-in-Picture window stays above this one without taking its focus (#1236). */
async function askPip(): Promise<void> {
  const open = await chrome.tabs.sendMessage(tabId, { type: "ns-pip", any: true }).catch(() => null);
  // No answer means no frame sees one; a query that failed is not known, so wait.
  if (open === true || open === null || pip) restart();
  pip = open === true;
}

function ready(): boolean {
  if (!shown()) restart();
  else if (shownSince === Infinity) restart();
  return !pip && performance.now() - shownSince >= DBLCLICK_WINDOW_MS;
}

function render(details: ReviewDetails, answer: (id: string) => void): void {
  byId("title").textContent = details.title;
  byId("subtitle").textContent = details.subtitle ?? "";
  const facts = byId("facts");
  for (const row of details.kv ?? []) {
    facts.appendChild(document.createElement("dt")).textContent = row.k;
    facts.appendChild(document.createElement("dd")).textContent = row.v;
  }
  for (const reason of details.reasons ?? []) {
    byId("reasons").appendChild(document.createElement("li")).textContent = reason;
  }
  byId("signals").hidden = !details.reasons?.length;
  details.actions.forEach((action, index) => {
    const button = byId("actions").appendChild(document.createElement("button"));
    button.type = "button";
    button.textContent = action.label;
    if (action.kind) button.className = action.kind;
    button.addEventListener("click", async (event) => {
      if (!event.isTrusted) return;
      // The first action always refuses, so it needs no wait.
      if (index > 0) {
        const wasReady = ready();
        await askPip();
        if (!wasReady || !ready()) {
          status.textContent = pip ? "Close Picture-in-Picture to continue" : "Not ready yet, press again";
          return;
        }
      }
      answer(action.id);
    });
  });
  restart();
  // Not a button: an Enter still held from the page must not press anything here.
  byId("card").focus();
}

window.addEventListener("keydown", (event) => {
  if (event.isTrusted && event.key === "Escape") window.close();
});

const port = chrome.tabs.connect(tabId, { name, documentId });
// A page whose prompt has gone may keep the port open and never answer it.
const unanswered = setTimeout(() => window.close(), 5000);
port.onMessage.addListener((details: ReviewDetails) => {
  clearTimeout(unanswered);
  render(details, (id) => port.postMessage(id));
});
// The page left, or its prompt was answered there or here.
port.onDisconnect.addListener(() => window.close());
void askPip();
setInterval(() => void askPip(), 250);
