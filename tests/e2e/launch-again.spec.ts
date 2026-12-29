import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { CONSENT_KEY } from "../../extension/src/shared/consent";
import { launchUntilWorkerStarts } from "../../scripts/accept-consent.mjs";

const extensionPath = process.env.EXTENSION_PATH ?? path.resolve(process.cwd(), "extension", "dist");

// A browser without the extension stands in for the cold start that never brings the worker up.
test("a browser whose worker never starts is replaced by a fresh one with protection on @regression", async () => {
  test.skip(!fs.existsSync(path.join(extensionPath, "manifest.json")), "Build the extension before running e2e tests.");
  test.setTimeout(60_000);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-launch-again-"));
  const opened: BrowserContext[] = [];
  let closed = 0;
  // Kept off the CI run's page, where the same line means a real failed start.
  const warned: string[] = [];
  const { warn } = console;
  console.warn = (line: string) => { warned.push(line); };
  try {
    const { context, worker } = await launchUntilWorkerStarts(async () => {
      const args = opened.length ? [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] : [];
      const launched = await chromium.launchPersistentContext(profile, { headless: false, args });
      launched.on("close", () => { closed += 1; });
      opened.push(launched);
      return launched;
    }, profile, 2_000);
    expect(opened).toHaveLength(2);
    expect(context).toBe(opened[1]);
    expect(closed, "the first browser is gone").toBe(1);
    expect(warned).toEqual([expect.stringContaining("launching once more")]);
    const consent = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key] as { granted?: boolean }, CONSENT_KEY);
    expect(consent.granted).toBe(true);
  } finally {
    console.warn = warn;
    await Promise.all(opened.map((context) => context.close().catch(() => undefined)));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
