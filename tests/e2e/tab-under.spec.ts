/**
 * Tab-under: a click opens what the person wanted in a new tab, and the page then
 * sends the old tab to an ad. One click pays for one move, so the old tab comes back.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getServiceWorker, waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
// Outlasts the typed-address window (5 s).
const SETTLE_MS = 7_000;

const FILM = "http://shop.test/film";
const move = (after: number) => `setTimeout(() => { location.href = "http://ad.test/"; }, ${after})`;
const button = (script: string) => `<button id="go">Watch now</button><script>go.onclick = () => { ${script} }</script>`;
const link = (attributes: string, script: string, event = "click") =>
  `<a id="go" href="${FILM}" ${attributes}>Watch film</a><script>go.addEventListener("${event}", () => { ${script} })</script>`;
const form = (method: string, to = "http://ad.test/") =>
  `const f = document.createElement("form"); f.method = "${method}"; f.action = "${to}"; document.body.append(f); f.submit();`;

const PAGES: Record<string, string> = {
  "link-now": link('target="_blank"', move(0)),
  "link-late": link('target="_blank"', move(3_000)),
  "script-now": button(`window.open("${FILM}"); location.href = "http://ad.test/";`),
  "script-soon": button(`window.open("${FILM}"); ${move(700)}`),
  "same-ad": button(`window.open("http://ad.test/"); location.href = "http://ad.test/";`),
  "ctrl": link("", move(300)),
  "own-link": link("", `event.preventDefault(); window.open("${FILM}"); ${move(300)}`),
  "middle": link("", move(300), "auxclick"),
  "form": button(`window.open("${FILM}"); ${form("get")}`),
  "form-late": button(`window.open("${FILM}"); setTimeout(() => { ${form("post")} }, 1000);`),
  // Ordinary pages that must keep working.
  "plain": button(move(0)),
  "second-click": button(`if (window.opened) location.href = "http://ad.test/"; else { window.opened = 1; window.open("${FILM}"); }`),
  "own-form": button(`window.open("${FILM}"); ${form("post", "http://shop.test/thanks")}`),
  "named-form": button(`window.open("", "pay"); const f = document.createElement("form"); f.target = "pay";
    f.method = "post"; f.action = "http://bank.test/"; document.body.append(f); f.submit();`),
  "pay": `${button(move(3_000))}<a id="terms" href="${FILM}">Terms</a>`,
  "own-site": button(`window.open("${FILM}"); location.href = "http://shop.test/thanks";`),
};

test("a click that opened a tab cannot also send the old tab to an ad @regression", async () => {
  test.setTimeout(420_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/tab-under-profile-"));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    response.writeHead(200, { "content-type": "text/html" })
      .end(`<!doctype html><title>${url.host}</title><body>${PAGES[url.searchParams.get("page") ?? ""] ?? "Hello"}`);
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
    const open = async (name: string): Promise<Page> => {
      const page = await context!.newPage();
      await page.goto(`http://shop.test/?page=${name}`);
      await waitForNavSentinelBridge(page);
      return page;
    };
    /** Click, and return the tab the click opened. */
    const click = async (page: Page, options: Parameters<Page["click"]>[1] = {}): Promise<Page> => {
      const opened = context!.waitForEvent("page", { timeout: 10_000 });
      await page.click("#go", { noWaitAfter: true, ...options });
      return opened;
    };

    for (const name of ["link-now", "link-late", "script-now", "script-soon", "same-ad", "ctrl", "middle", "own-link", "form", "form-late"]) {
      await test.step(`${name}: the old tab comes back`, async () => {
        const page = await open(name);
        const toAd = page.waitForURL(/^http:\/\/ad\.test\//, { waitUntil: "commit", timeout: 15_000 });
        toAd.catch(() => {});
        const tab = await click(page, name === "ctrl" ? { modifiers: ["Control"] } : name === "middle" ? { button: "middle" } : {});
        await toAd;
        await page.waitForURL(`http://shop.test/?page=${name}`, { timeout: 15_000 });
        await page.bringToFront();
        await waitForToastText(page, "rolled back a suspicious redirect to ad.test", 10_000);
        expect(tab.isClosed(), "the wanted tab stays").toBe(false);
        await tab.close();
        await page.close();
      });
    }

    await test.step("a plain move, a second click and the site's own pages still work", async () => {
      const pages = [await open("plain"), await open("second-click"), await open("own-site")] as const;
      await pages[0].waitForTimeout(SETTLE_MS);
      await pages[0].bringToFront();
      await pages[0].click("#go");
      await pages[1].bringToFront();
      await click(pages[1]);
      await pages[1].bringToFront();
      await pages[1].click("#go");
      await pages[2].bringToFront();
      await click(pages[2]);
      const ownForm = await open("own-form");
      await click(ownForm);
      const pay = await open("pay");
      await pay.waitForTimeout(SETTLE_MS);
      await pay.click("#go");
      await pay.click("#terms", { button: "middle" });
      const bank = await click(await open("named-form"));
      // An undo starts within a second or two; a busy PC needs more.
      await pages[2].waitForTimeout(8_000);
      expect.soft(pages[0].url(), "plain").toBe("http://ad.test/");
      expect.soft(pages[1].url(), "second click").toBe("http://ad.test/");
      expect.soft(pages[2].url(), "own site").toBe("http://shop.test/thanks");
      expect.soft(ownForm.url(), "own form").toBe("http://shop.test/thanks");
      expect.soft(pay.url(), "pay, then a middle click").toBe("http://ad.test/");
      expect.soft(bank.url(), "form into the new window").toBe("http://bank.test/");
    });
  } finally {
    await context?.close();
    server.close();
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // On a busy PC Chrome can hold its profile after close; that is not a test result.
    }
  }
});
