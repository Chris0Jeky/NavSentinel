import { test, expect, chromium, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readToastText, waitForNavSentinelBridge, waitForToastMatch } from "./extension_test_utils";

// NS-ADV-PERM-001. Chrome lets only a secure page ask, so the pages are served under an https name.
const PAGES: Record<string, string> = {
  "/lure": "<h1>Click Allow to confirm that you are not a robot</h1>",
  "/late": "<h1>Loading</h1><script>setTimeout(() => { document.body.innerHTML = '<p>Press <b>Allow</b> to verify that you are not a robot</p>'; }, 3000);</script>",
  "/hidden": "<h1>Sign in</h1><p>Click Allow <span style='opacity:0'>to confirm that you are not a robot</span></p>",
  "/orders": "<h1>Thank you</h1><p>Get a message when your order ships. Click Allow in the next step.</p>",
};

test("a page that gives a false reason to allow notifications is named, an ordinary one is not @regression", async () => {
  test.setTimeout(90_000);
  const extensionPath = path.resolve("extension/dist");
  test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ns-notification-lure-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await context.route("https://news-video.test/**", (route) => route.fulfill({
      contentType: "text/html", body: `<!doctype html><body>${PAGES[new URL(route.request().url()).pathname]}`,
    }));
    for (const [name, warned] of [["/lure", true], ["/late", true], ["/hidden", false], ["/orders", false]] as const) {
      const page = await context.newPage();
      await page.goto(`https://news-video.test${name}`);
      expect(await page.evaluate(() => Notification.permission), "the page may still ask").toBe("default");
      await waitForNavSentinelBridge(page);
      if (warned) {
        expect(await waitForToastMatch(page, /may send notifications, press Block/, 12_000)).toContain("news-video.test");
      } else {
        await page.waitForTimeout(8_000);
        expect(await readToastText(page)).toBeNull();
      }
    }
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
