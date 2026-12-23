/**
 * A slow but honest hop, such as shop to payment page, is undone once. After "Proceed"
 * both directions between those two sites are left alone, and other sites are not.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { clickToastButton, getServiceWorker, waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const SHOP = "http://shop.test/";
const PAY = "http://pay.test/";
const OTHER = "http://elsewhere.test/";
// Outlasts the typed-address window (5 s), and the pause after an undo and the allowance
// "Proceed" itself gives (6 s and less), so only the remembered pair can let a move through.
const SETTLE_MS = 7_000;
// Longer than the 1.5 s in which a click explains a move.
const SLOW_SERVER_MS = 2_500;

test("Proceed on an undone move is remembered for that pair of sites @regression", async () => {
  test.setTimeout(180_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/proceed-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await getServiceWorker(context);
    const link = (id: string, to: string) =>
      `<button id="${id}" onclick="setTimeout(() => location.assign('${to}'), ${SLOW_SERVER_MS})">Go to ${id}</button>`;
    for (const site of [SHOP, PAY, OTHER]) {
      await context.route(`${site}**`, (route) => route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body>${link("shop", SHOP)}${link("pay", PAY)}${link("other", OTHER)}`,
      }));
    }
    const page = await context.newPage();
    const hop = async (id: string, to: string) => {
      await waitForNavSentinelBridge(page);
      await page.waitForTimeout(SETTLE_MS);
      const landed = page.waitForURL(to, { waitUntil: "commit", timeout: 15_000 });
      await page.click(`#${id}`);
      await landed;
    };
    const undone = async (from: string, to: string) => {
      await page.waitForURL(from, { timeout: 15_000 });
      await waitForToastText(page, `rolled back a suspicious redirect to ${new URL(to).hostname}`, 10_000);
    };
    const stays = async (on: Page, url: string) => {
      await on.waitForTimeout(2_500);
      expect(on.url()).toBe(url);
    };

    await page.goto(SHOP);
    await hop("pay", PAY);
    await undone(SHOP, PAY);
    await waitForToastText(page, "moves between shop.test and pay.test will be allowed from now on");
    await clickToastButton(page, "Proceed");
    await page.waitForURL(PAY, { timeout: 15_000 });

    await hop("shop", SHOP);
    await stays(page, SHOP);
    await hop("pay", PAY);
    await stays(page, PAY);

    await hop("other", OTHER);
    await undone(PAY, OTHER);
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
