import type { BrowserContext, BrowserType, Page } from "@playwright/test";
import type { GymRecord } from "./record.js";
import type { GymServer } from "./server.js";

export function assertExtensionBuild(extensionPath: string): void;
export function assertProtected(page: Page, timeout?: number): Promise<void>;
export function launchGymBrowser(options: {
  chromium: BrowserType;
  server: GymServer;
  record: GymRecord;
  extensionPath: string;
  headless?: boolean;
}): Promise<{ context: BrowserContext; profile: string; read: () => Promise<boolean>; close: () => Promise<void> }>;
