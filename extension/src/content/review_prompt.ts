import { REVIEW_PAGE, REVIEW_PORT, type ReviewDetails } from "../shared/review_protocol";
import { showCredentialModal } from "./credential_modal";

let prompts = 0;

/**
 * Ask in the page, answer in Heedline's own window (#601). The page shares its
 * document with this prompt, so the prompt can only cancel or open the window;
 * every answer that lowers protection comes back over a port from that window.
 * The window closes itself when the port does: the page left, or the prompt went.
 */
export async function askInReviewWindow(details: ReviewDetails): Promise<string> {
  const cancel = details.actions[0]!;
  // A window opened for an earlier prompt of this page must not answer this one.
  const name = `${REVIEW_PORT}:${++prompts}`;
  let note = (_text: string): void => {};
  let port: chrome.runtime.Port | null = null;
  let answer!: (id: string) => void;
  const until = new Promise<string>((resolve) => { answer = resolve; });

  const onConnect = (next: chrome.runtime.Port): void => {
    if (next.name !== name || next.sender?.id !== chrome.runtime.id ||
        next.sender.url?.split("#")[0] !== chrome.runtime.getURL(REVIEW_PAGE)) return;
    // One window at a time: pressing Review again replaces the last one.
    port?.disconnect();
    port = next;
    next.onDisconnect.addListener(() => {
      if (port !== next) return;
      port = null;
      note("The Heedline window closed. Press Review to decide");
    });
    next.onMessage.addListener((id: unknown) => {
      if (port === next && details.actions.some((action) => action.id === id)) answer(id as string);
    });
    next.postMessage(details);
  };
  chrome.runtime.onConnect.addListener(onConnect);

  try {
    return await showCredentialModal({
      ...details,
      actions: [
        cancel,
        {
          id: "review",
          label: "Review",
          kind: "primary",
          onPress: async (say) => {
            note = say;
            const opened: unknown = await chrome.runtime.sendMessage({ type: REVIEW_PORT, name }).catch(() => false);
            return opened === true
              ? "Decide in the Heedline window"
              : "Heedline could not open its window, press Review again";
          }
        }
      ],
      outsideAction: cancel.id,
      until
    });
  } finally {
    chrome.runtime.onConnect.removeListener(onConnect);
    (port as chrome.runtime.Port | null)?.disconnect();
  }
}
