import { recordClipboardWrite } from "./clickfix_detector";
import { takeRewrittenCopy } from "./copy_listener";

export interface ClipboardBridgeMetadata {
  /** Untrusted producer timestamp retained only as bridge metadata. */
  ts?: unknown;
  contentLength?: unknown;
  looksLikeCommand?: unknown;
  print?: unknown;
  seed?: unknown;
}

/**
 * Admit MAIN-world clipboard metadata using isolated-world receipt time.
 * The producer timestamp is deliberately ignored for freshness authority.
 */
export function recordClipboardBridgeWrite(
  data: ClipboardBridgeMetadata,
  receivedAtMs = Date.now(),
): void {
  const receiptTs = Number.isFinite(receivedAtMs) ? receivedAtMs : Date.now();
  recordClipboardWrite({
    ts: receiptTs,
    contentLength: typeof data.contentLength === "number" ? data.contentLength : -1,
    looksLikeCommand: data.looksLikeCommand === true,
    // What the page's own "copy" listener put in place of the selection, no receipt from out there knows.
    ...(!takeRewrittenCopy() && typeof data.print === "number" && typeof data.seed === "number" ? { print: data.print, seed: data.seed } : {}),
  });
}
