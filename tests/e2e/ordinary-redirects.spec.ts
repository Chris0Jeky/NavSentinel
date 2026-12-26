import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getServiceWorker, waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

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
  const pages: Record<string, string> = {
    "http://mail.test/": `<a href="${APP}" target="_blank">Open the document</a>`,
    [APP]: `App<script>setTimeout(() => { location.href = "${LOGIN}"; }, 800)</script>`,
    [LOGIN]: "Sign in",
    [SHOP]: `<a href="${BANK}">Pay</a>`,
    // Approved on a phone: no click here before the return.
    [BANK]: `Approve this payment on your phone<script>setTimeout(() => { location.href = "${SHOP}thanks"; }, ${LATE_MS})</script>`,
    [`${SHOP}thanks`]: "Thank you",
    "http://scam.test/": "You won",
    // Moves the tab once it was asked to, and at once on every load after that.
    "http://news.test/": `News<script>
      const leave = () => { sessionStorage.setItem("left", "1"); location.href = "http://scam.test/"; };
      if (sessionStorage.getItem("left")) setTimeout(leave, 100);
    </script>`,
    // Opens a real sign-in page, then swaps it while the person reads it.
    "http://trap.test/": `<button onclick="const w = window.open('${LOGIN}'); setTimeout(() => { w.location = 'http://scam.test/'; }, 3000)">Sign in</button>`,
  };
  // A real server: Playwright's request interception doesn't see where a redirect goes.
  const server = http.createServer((request, response) => {
    const url = `http://${request.headers.host}${request.url}`;
    const body = pages[url];
    if (url === "http://corp.test/") response.writeHead(302, { location: APP });
    else response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html" });
    response.end(body && `<!doctype html><title>Page</title><body>${body}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        `--host-resolver-rules=MAP *.test 127.0.0.1:${(server.address() as AddressInfo).port}`,
      ],
    });
    await getServiceWorker(context);
    await run(context);
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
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

test("a page that moves the tab again right after an undo is left there, with a warning @regression", async () => {
  test.setTimeout(90_000);
  await withPages(async (context) => {
    const page = await context.newPage();
    await page.goto("http://news.test/");
    await waitForNavSentinelBridge(page);
    await page.waitForTimeout(LATE_MS);
    const visits: string[] = [];
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) visits.push(new URL(frame.url()).hostname); });
    await page.evaluate("setTimeout(leave, 0)");
    await expect.poll(() => visits, { timeout: 15_000 }).toEqual(["scam.test", "news.test", "scam.test"]);
    await waitForToastText(page, "news.test moved this tab here again right after Heedline took you back", 10_000);
    await expectStays(page, "http://scam.test/");
  });
});

test("a page may not swap the sign-in page it opened in a new tab @regression", async () => {
  await withPages(async (context) => {
    const trap = await context.newPage();
    await trap.goto("http://trap.test/");
    await waitForNavSentinelBridge(trap);
    const opened = context.waitForEvent("page");
    await trap.click("button");
    const page = await opened;
    await expect(page).toHaveURL(LOGIN);
    await page.waitForURL("http://scam.test/", { waitUntil: "commit", timeout: 15_000 });
    await page.waitForURL(LOGIN, { timeout: 15_000 });
  });
});
