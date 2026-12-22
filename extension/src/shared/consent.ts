/**
 * The person's answer to "may Heedline read the pages you visit?" (#455).
 *
 * The record is the only source of truth: the service worker registers or
 * removes the page scripts to match it (sw/consent_gate.ts), and nothing on a
 * page runs before it says yes. It is not part of the settings export, so an
 * import can never answer for someone.
 */
export const CONSENT_KEY = "sentinelsuite:consent_v1";
/** Raise this when the disclosure gains a new category or use: everyone is asked again. */
export const CONSENT_VERSION = 1;

export type ConsentRecord = { granted: boolean; version: number; at: number };

export function isConsentGranted(raw: unknown): boolean {
  const record = raw as Partial<ConsentRecord> | null | undefined;
  return record?.granted === true && record.version === CONSENT_VERSION;
}

export async function readConsent(): Promise<unknown> {
  return (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
}

export function writeConsent(granted: boolean): Promise<void> {
  const record: ConsentRecord = { granted, version: CONSENT_VERSION, at: Date.now() };
  return chrome.storage.local.set({ [CONSENT_KEY]: record });
}

/**
 * Popup only (it sits at its size cap): run it with consent, otherwise show the
 * question. It must not look at the current tab before that.
 */
export async function ifConsented(start: () => void): Promise<void> {
  if (isConsentGranted(await readConsent().catch(() => null))) start();
  else location.replace("../onboarding/onboarding.html?popup");
}
