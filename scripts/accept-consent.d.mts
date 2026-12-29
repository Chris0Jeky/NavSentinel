import type { BrowserContext, Worker } from "@playwright/test";

export const KEEP_CONSENT_UNANSWERED: string;
export function launchUntilWorkerStarts(
  launch: () => Promise<BrowserContext>,
  userDataDir: string,
  firstWaitMs?: number,
): Promise<{ context: BrowserContext; worker: Worker }>;
export function answerConsentOnLaunch(): void;
