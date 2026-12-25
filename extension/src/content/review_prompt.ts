import { REVIEW_PAGE, REVIEW_PORT, type ReviewDetails } from "../shared/review_protocol";
import { showCredentialModal } from "./credential_modal";
import { showToast } from "./ui_toast";

let prompts = 0;

type ReviewWindow = {
  /** Ask the worker for a window; false when it could not open one. */
  open(): Promise<boolean>;
  /** Stop accepting answers and close the window. */
  stop(): void;
};

/**
 * One question's link to Heedline's own window (#601). The page shares its document
 * with everything drawn there, so an answer that lowers protection only ever arrives
 * over a port from that window. The window closes itself when the port does.
 */
function reviewWindow(details: ReviewDetails, answer: (id: string) => void, closed: () => void): ReviewWindow {
  // A window opened for an earlier prompt of this page must not answer this one.
  const name = `${REVIEW_PORT}:${++prompts}`;
  let port: chrome.runtime.Port | null = null;

  const onConnect = (next: chrome.runtime.Port): void => {
    if (next.name !== name || next.sender?.id !== chrome.runtime.id ||
        next.sender.url?.split("#")[0] !== chrome.runtime.getURL(REVIEW_PAGE)) return;
    // One window at a time: pressing Review again replaces the last one.
    port?.disconnect();
    port = next;
    next.onDisconnect.addListener(() => {
      if (port !== next) return;
      port = null;
      closed();
    });
    next.onMessage.addListener((id: unknown) => {
      if (port === next && details.actions.some((action) => action.id === id)) answer(id as string);
    });
    next.postMessage(details);
  };
  chrome.runtime.onConnect.addListener(onConnect);

  return {
    open: async () => await chrome.runtime.sendMessage({ type: REVIEW_PORT, name }).catch(() => false) === true,
    stop() {
      chrome.runtime.onConnect.removeListener(onConnect);
      const last = port;
      port = null;
      last?.disconnect();
    },
  };
}

/** Ask in the page, answer in Heedline's own window: the prompt can only cancel or open it. */
export async function askInReviewWindow(details: ReviewDetails): Promise<string> {
  const cancel = details.actions[0]!;
  let note = (_text: string): void => {};
  let answer!: (id: string) => void;
  const until = new Promise<string>((resolve) => { answer = resolve; });
  const review = reviewWindow(details, answer, () => note("The Heedline window closed. Press Review to decide"));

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
            return await review.open()
              ? "Decide in the Heedline window"
              : "Heedline could not open its window, press Review again";
          }
        }
      ],
      outsideAction: cancel.id,
      until
    });
  } finally {
    review.stop();
  }
}

let replaceLast = (): void => {};

/**
 * A notice that stops nothing further, with **Review** as its only choice (#601).
 * `approve` runs for an answer given in Heedline's window, never for the first action,
 * which refuses. Closing the window refuses too: there is no prompt left to wait.
 */
export function noticeWithReview(
  message: string, timeoutMs: number, details: ReviewDetails, approve: (id: string) => void,
): void {
  // A newer notice replaces the last one, so its window must not answer any more.
  replaceLast();
  let review: ReviewWindow | null = null;
  let over = false;
  const stop = (): void => {
    over = true;
    review?.stop();
    // Let go of what `approve` holds, a stopped sign-in code included.
    if (replaceLast === stop) replaceLast = () => {};
  };
  replaceLast = stop;

  const show = (text: string): void => showToast({
    message: text,
    timeoutMs,
    actions: [{
      label: "Review",
      onClick: async () => {
        review ??= reviewWindow(details, (id) => {
          stop();
          if (id !== details.actions[0]!.id) approve(id);
        }, stop);
        if (!await review.open() && !over) show(`Heedline could not open its window, press Review again. ${message}`);
      }
    }],
    onDismiss: stop,
  });
  show(message);
}
