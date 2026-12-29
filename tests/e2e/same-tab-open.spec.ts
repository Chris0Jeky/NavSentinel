/**
 * `window.open(address, "_self")` opens no window: it moves the tab, as `location.href` does.
 * And "Allow once" must still work from the count pill, which outlives the first card.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  clickToastButton, dismissOnboarding, evaluateInToast, getServiceWorker, waitForNavSentinelBridge, waitForToast, waitForToastText,
} from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");

const PAGE = `<!doctype html><title>Shop</title><body>
  <p><button id="self" onclick="window.open('http://pay.test/self', '_self')">Continue to payment</button></p>
  <p><button id="top" onclick="window.open('/top', '_top')">Next step</button></p>
  <p><button id="noopener" onclick="window.open('http://pay.test/noopener', '_self', 'noopener,noreferrer')">Pay by bank</button></p>
  <p><button id="late" onclick="setTimeout(() => window.open('http://ad.test/', '_self'), 9000)">Wait</button></p>
  <p><button id="invoices" onclick="setTimeout(() => { for (let i = 1; i < 4; i++) window.open('/invoice' + i); }, 2000)">Invoices</button></p>`;

test("a page may move its own tab with window.open, and a held window can be allowed from the count pill @regression", async () => {
  test.setTimeout(180_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/same-tab-profile-"));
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
    const shop = async (): Promise<Page> => {
      const page = await context!.newPage();
      await page.goto("http://shop.test/");
      await waitForNavSentinelBridge(page);
      return page;
    };
    for (const [id, to] of [
      ["self", "http://pay.test/self"], ["top", "http://shop.test/top"], ["noopener", "http://pay.test/noopener"],
    ] as const) {
      await test.step(id, async () => {
        const page = await shop();
        const tabs = context!.pages().length;
        await page.click(`#${id}`, { noWaitAfter: true });
        await page.waitForURL(to, { timeout: 10_000 });
        // An undo would follow within a second or two.
        await page.waitForTimeout(4_000);
        expect(page.url()).toBe(to);
        expect(context!.pages()).toHaveLength(tabs);
        await page.close();
      });
    }
    await test.step("a move that no click asked for is undone, as for location.href", async () => {
      const page = await shop();
      const landed = page.waitForURL("http://ad.test/", { waitUntil: "commit", timeout: 20_000 });
      await page.click("#late", { noWaitAfter: true });
      await landed;
      await page.waitForURL("http://shop.test/", { timeout: 15_000 });
      await waitForToastText(page, "rolled back a suspicious redirect to ad.test", 10_000);
      await page.close();
    });
    await test.step("Allow once from the count pill, 9 seconds later", async () => {
      const page = await shop();
      const tabs = context!.pages().length;
      await page.click("#invoices");
      await waitForToast(page, (roots) => !!roots[0]?.querySelector(".pill"), undefined, 10_000);
      await page.waitForTimeout(9_000);
      expect(context!.pages()).toHaveLength(tabs);
      const pill = await evaluateInToast(page, (roots) => {
        const element = roots[0]?.querySelector<HTMLElement>(".pill");
        element?.focus();
        return !!element && roots[0]?.activeElement === element;
      });
      expect(pill, "the count pill takes focus").toBe(true);
      await page.keyboard.press("Enter");
      const opened = context!.waitForEvent("page", { timeout: 10_000 });
      await clickToastButton(page, "Allow once");
      const invoice = await opened;
      await invoice.waitForURL("http://shop.test/invoice3", { timeout: 10_000 });
    });
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
