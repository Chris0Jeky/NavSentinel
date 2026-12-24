/**
 * A click counts for 5 seconds on slow sites (owner decision, 2026-12-23), and a
 * navigation that began in time may finish late, also through a server redirect.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getServiceWorker, updateNavigationSettings, waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
// Outlasts the typed-address window (5 s) and the pause after an undo (6 s).
const SETTLE_MS = 7_000;

const INVISIBLE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="30"/>')}`;
/** The shop's ways to its payment page: where a click leads, and how slowly. */
const PAGE = `<!doctype html><title>Shop</title><body>
  <p><a id="slow-link" href="/redirect?after=7000&to=http://one.test/">Slow link</a></p>
  <p><button id="script" onclick="setTimeout(() => location.assign('http://two.test/'), 3000)">Pay</button></p>
  <p><button id="post" onclick="setTimeout(() => document.forms[0].submit(), 3000)">Post</button></p>
  <form action="http://four.test/"></form>
  <p><button id="late" onclick="setTimeout(() => location.assign('http://three.test/'), 9000)">Wait</button></p>
  <p><button id="harmless">Hello</button></p>
  <a id="trap" href="http://trap.test/" aria-label="Next" style="position:relative;display:block;width:120px;height:30px"
    onpointerdown="setTimeout(() => location.assign('http://five.test/'), 1000)"><img alt="" src="${INVISIBLE}"
    style="position:absolute;inset:0;width:120px;height:30px;opacity:0"></a>`;

test("slow sites get five seconds after a click, and slow servers as long as they need @regression", async () => {
  test.setTimeout(360_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/slow-profile-"));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (url.pathname === "/redirect") {
      setTimeout(() => response.writeHead(302, { location: url.searchParams.get("to")! }).end(), Number(url.searchParams.get("after")));
      return;
    }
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
    const shop = async (id: string, to: string, first?: string): Promise<Page> => {
      const page = await context!.newPage();
      await page.goto("http://shop.test/");
      await waitForNavSentinelBridge(page);
      await page.waitForTimeout(SETTLE_MS);
      const landed = page.waitForURL(to, { waitUntil: "commit", timeout: 20_000 });
      landed.catch(() => {});
      if (first) await page.click(`#${first}`);
      await page.click(`#${id}`, { noWaitAfter: true });
      await landed;
      return page;
    };
    const undone = async (page: Page, host: string) => {
      await page.waitForURL("http://shop.test/", { timeout: 15_000 });
      await waitForToastText(page, `rolled back a suspicious redirect to ${host}`, 10_000);
    };
    for (const [id, to] of [["slow-link", "http://one.test/"], ["script", "http://two.test/"], ["post", "http://four.test/?"]] as const) {
      await test.step(id, async () => {
        const page = await shop(id, to);
        // An undo starts within a second or two; a busy PC needs more.
        await page.waitForTimeout(8_000);
        expect.soft(page.url(), id).toBe(to);
      });
    }
    await test.step("late", async () => {
      await undone(await shop("late", "http://three.test/"), "three.test");
    });
    await test.step("a blocked click ends the time an earlier click gave", async () => {
      await undone(await shop("trap", "http://five.test/", "harmless"), "five.test");
    });
    await test.step("Strict keeps 1.5 seconds", async () => {
      await updateNavigationSettings(context!, { defaultMode: "strict" });
      const page = await shop("script", "http://two.test/");
      await undone(page, "two.test");
      await page.click("#post", { noWaitAfter: true });
      await waitForToastText(page, "Blocked form submit", 15_000);
    });
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
