/**
 * Found on triplinkintl.com in the 200-site count of 2026-12-23: a link holds a white and
 * a coloured logo and fades between them, so the click lands on the invisible one.
 */
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { getServiceWorker, readToastText, waitForNavSentinelBridge } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const SITE = "http://logo.test/";
const picture = (colour: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 30"><rect width="120" height="30" fill="${colour}"/></svg>`)}`;
const STACKED = "position:absolute;inset:0;width:120px;height:30px;";
const page = (shownOpacity: number, href: string) => `<!doctype html><title>Logo</title><body>
  <a id="logo" href="${href}" aria-label="Example home" style="position:relative;display:block;width:120px;height:30px">
    <img alt="" src="${picture("teal")}" style="${STACKED}opacity:${shownOpacity}">
    <img alt="" src="${picture("white")}" style="${STACKED}opacity:0">
  </a>`;

test("a click on a logo that fades between two pictures goes through @regression", async () => {
  test.setTimeout(120_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/logo-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await getServiceWorker(context);
    await context.route(`${SITE}**`, (route) => route.fulfill({
      contentType: "text/html",
      // The blocked link leaves the site, so its score does not hang on a fast click.
      body: route.request().url().endsWith("/hidden") ? page(0, "http://elsewhere.test/") : page(1, "/home"),
    }));
    const tab = await context.newPage();

    await tab.goto(`${SITE}visible`);
    await waitForNavSentinelBridge(tab);
    await tab.mouse.click(60, 20);
    await tab.waitForURL(`${SITE}home`, { timeout: 15_000 });

    // With both pictures invisible there is nothing to click on, and it stays blocked.
    await tab.goto(`${SITE}hidden`);
    await waitForNavSentinelBridge(tab);
    await tab.mouse.click(60, 20);
    await expect.poll(() => readToastText(tab), { timeout: 15_000 }).toContain("Heedline blocked a deceptive click");
    expect(tab.url()).toBe(`${SITE}hidden`);
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
