import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { getServiceWorker, waitForNavSentinelBridge } from "./extension_test_utils";

/** Company sign-in and payment pages move the tab by themselves. None of that may be undone. */
const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const APP = "http://app.test/doc";
const LOGIN = "http://login.test/authorize";
const SHOP = "http://shop.test/";
const BANK = "http://bank.test/approve";
/** Longer than a click or a typed address allows (5 s), and than a move between pages in a row (10 s). */
const LATE_MS = 11_000;

async function withPages(run: (context: BrowserContext) => Promise<void>): Promise<void> {
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/ordinary-redirects-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await getServiceWorker(context);
    const pages: Record<string, string> = {
      "http://mail.test/": `<a href="${APP}" target="_blank">Open the document</a>`,
      [APP]: `App<script>setTimeout(() => { location.href = "${LOGIN}"; }, 800)</script>`,
      [LOGIN]: "Sign in",
      [SHOP]: `<a href="${BANK}">Pay</a>`,
      // Approved on a phone: no click here before the return.
      [BANK]: `Approve this payment on your phone<script>setTimeout(() => { location.href = "${SHOP}thanks"; }, ${LATE_MS})</script>`,
      [`${SHOP}thanks`]: "Thank you",
      "http://scam.test/": "You won",
    };
    await context.route(/\.test\//, (route) => {
      const url = route.request().url();
      if (url === "http://corp.test/") return route.fulfill({ status: 302, headers: { location: APP } });
      const body = pages[url];
      return body === undefined
        ? route.fulfill({ status: 404, body: "" })
        : route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Page</title><body>${body}` });
    });
    await run(context);
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function expectStays(page: Page, url: string, timeout = 15_000): Promise<void> {
  await expect.poll(() => page.url(), { timeout }).toBe(url);
  // An undo starts as soon as the new page is ready.
  await page.waitForTimeout(2_500);
  expect(page.url()).toBe(url);
}

test("a typed address that the server redirects may go on to its sign-in page @regression", async () => {
  await withPages(async (context) => {
    const page = await context.newPage();
    await page.goto("http://corp.test/");
    await expectStays(page, LOGIN);
  });
});

test("an app opened in a new tab from a link may go on to its sign-in page @regression", async () => {
  await withPages(async (context) => {
    const mail = await context.newPage();
    await mail.goto("http://mail.test/");
    await waitForNavSentinelBridge(mail);
    const opened = context.waitForEvent("page");
    await mail.click("a");
    await expectStays(await opened, LOGIN);
  });
});

test("a bank may return the tab to the shop long after the last click, and a stranger may not take it @regression", async () => {
  test.setTimeout(120_000);
  await withPages(async (context) => {
    const page = await context.newPage();
    await page.goto(SHOP);
    await waitForNavSentinelBridge(page);
    await page.click("a");
    await expect(page).toHaveURL(BANK);
    await expectStays(page, `${SHOP}thanks`, LATE_MS + 15_000);
    await waitForNavSentinelBridge(page);
    await page.waitForTimeout(LATE_MS);
    await page.evaluate(() => { setTimeout(() => { location.href = "http://scam.test/"; }, 0); });
    await page.waitForURL("http://scam.test/", { waitUntil: "commit" });
    await page.waitForURL(`${SHOP}thanks`, { timeout: 15_000 });
  });
});
