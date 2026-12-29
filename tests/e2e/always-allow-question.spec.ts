/**
 * After the third "Allow once" for the same pair of sites, Heedline asks whether to allow it always.
 * The question lives in a file of its own that the page script loads only then.
 */
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  clickToastButton, dismissOnboarding, getServiceWorker, waitForNavSentinelBridge, waitForToastText,
} from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");

const PAGE = `<!doctype html><title>Shop</title><body>
  <p><button id="open" onclick="setTimeout(() => window.open('http://tickets.test/'), 2000)">Tickets</button></p>`;

test("the third Allow once asks whether to always allow, and a yes is kept @regression", async () => {
  test.setTimeout(120_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/always-allow-profile-"));
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`,
        `--host-resolver-rules=MAP *.test:80 127.0.0.1:${(server.address() as AddressInfo).port}`,
      ],
    });
    await getServiceWorker(context);
    await dismissOnboarding(context);
    const page = await context.newPage();
    await page.goto("http://shop.test/");
    await waitForNavSentinelBridge(page);
    for (let round = 1; round <= 3; round++) {
      await test.step(`Allow once, time ${round}`, async () => {
        // A third block within 8 seconds of the last one shows as a count, not as a card.
        if (round === 3) await page.waitForTimeout(9_000);
        await page.click("#open");
        await waitForToastText(page, "tickets.test", 10_000);
        const opened = context!.waitForEvent("page", { timeout: 10_000 });
        await clickToastButton(page, "Allow once");
        const tickets = await opened;
        await tickets.waitForURL("http://tickets.test/", { timeout: 10_000 });
        await tickets.close();
        await page.bringToFront();
      });
    }
    await waitForToastText(page, "allowed navigations to tickets.test 3 times. Always allow?", 10_000);
    await clickToastButton(page, "Always Allow");
    await test.step("the next one opens without a question, in this page", async () => {
      await page.waitForTimeout(1_000);
      const opened = context!.waitForEvent("page", { timeout: 15_000 });
      await page.click("#open");
      await (await opened).waitForURL("http://tickets.test/", { timeout: 10_000 });
    });
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
