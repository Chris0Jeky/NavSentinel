/**
 * #943: a link whose click the page cancels and replaces with
 * its own window.open() (YouTube's embedded "Watch on YouTube"). A trusted
 * click on such a link lets the page open that link's own origin and path once,
 * in the top frame and in a cross-site child frame. Everything else stays gated:
 * another destination, a `_top` target from a child frame, an open after the
 * short lifetime, an untrusted click, and a trusted click on something other
 * than the link. One click never yields two tabs: the page's open replaces the
 * link's own navigation, an open after that navigation is refused, a passive
 * listener (where preventDefault is ignored) and a replay of the saved event
 * cannot add a second tab, an own-property href getter cannot redirect the
 * intent, and a page rewrite of the link between the isolated decision and MAIN
 * yields at most one tab.
 *
 * Fixture: gym/anchor-open-intent.html (the same file serves the top page on
 * 127.0.0.1 and the child frame on localhost).
 */
import { chromium, expect, test, type BrowserContext, type Frame, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getGymBaseUrl, waitForNavSentinelBridge } from "./extension_test_utils";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(__dirname, "..", "..", "extension", "dist");
const gymRoot = path.resolve(__dirname, "..", "..", "gym");
const FIXTURE = "anchor-open-intent.html";

test.setTimeout(180_000);

async function withExtension(run: (context: BrowserContext, baseUrl: string) => Promise<void>): Promise<void> {
  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-anchor-open-"));
  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    try {
      await run(context, baseUrl);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // On a busy PC Chrome can hold its profile after close; that is not a test result.
    }
  }
}

async function openFixture(context: BrowserContext, baseUrl: string, query = ""): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/${FIXTURE}${query}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await waitForNavSentinelBridge(page);
  return page;
}

async function childFrame(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((frame) => frame.url().includes(`${FIXTURE}?frame=1`)), { timeout: 10_000 }).toBe(true);
  const frame = page.frames().find((candidate) => candidate.url().includes(`${FIXTURE}?frame=1`))!;
  await frame.waitForFunction(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1", null, { timeout: 15_000 });
  return frame;
}

async function clickLink(page: Page, scope: Page | Frame, mode: string): Promise<void> {
  const box = await scope.locator(`#link-${mode}`).boundingBox();
  if (!box) throw new Error(`#link-${mode} is not rendered`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function handlerRan(scope: Page | Frame): Promise<string | null> {
  return scope.evaluate(() => document.documentElement.dataset.fixtureHandler ?? null);
}

async function expectOpened(context: BrowserContext, action: () => Promise<void>, landing: RegExp): Promise<void> {
  const popup = context.waitForEvent("page", { timeout: 6_000 });
  await action();
  const tab = await popup;
  await tab.waitForLoadState("domcontentloaded").catch(() => undefined);
  expect(tab.url()).toMatch(landing);
  await tab.close();
}

/** URLs of every tab the action opens within the window, closing them after. */
async function tabsOpenedDuring(context: BrowserContext, action: () => Promise<void>, waitMs = 3_000): Promise<string[]> {
  const opened: Page[] = [];
  const onPage = (tab: Page): void => { opened.push(tab); };
  context.on("page", onPage);
  try {
    await action();
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  } finally {
    context.off("page", onPage);
  }
  const urls: string[] = [];
  for (const tab of opened) {
    await tab.waitForLoadState("domcontentloaded").catch(() => undefined);
    urls.push(tab.url());
    await tab.close().catch(() => undefined);
  }
  return urls;
}

async function expectNotOpened(context: BrowserContext, action: () => Promise<void>, waitMs = 3_000): Promise<void> {
  const before = context.pages().length;
  const popup = context.waitForEvent("page", { timeout: waitMs }).then((tab) => tab.url()).catch(() => null);
  await action();
  expect(await popup, "no tab may open").toBeNull();
  expect(context.pages().length).toBe(before);
}

test("a page-opened declared new-tab link opens its own destination once; other opens stay gated (#943) @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  await withExtension(async (context, baseUrl) => {
    await test.step("top frame: the link's own destination opens", async () => {
      const page = await openFixture(context, baseUrl);
      await expectOpened(context, () => clickLink(page, page, "same"), /anchor-open-landing\.html\?case=same&where=top$/);
      expect(await handlerRan(page)).toBe("same:true");
      await page.close();
    });

    await test.step("top frame: another destination stays blocked", async () => {
      const page = await openFixture(context, baseUrl);
      await expectNotOpened(context, () => clickLink(page, page, "other-path"));
      expect(await handlerRan(page)).toBe("other-path:true");
      await page.close();
    });

    await test.step("top frame: an open after the intent lifetime stays blocked", async () => {
      const page = await openFixture(context, baseUrl);
      await expectNotOpened(context, () => clickLink(page, page, "late"), 4_000);
      expect(await handlerRan(page)).toBe("late:true");
      await page.close();
    });

    await test.step("top frame: an untrusted click opens nothing", async () => {
      const page = await openFixture(context, baseUrl);
      await expectNotOpened(context, () => page.evaluate(() => (document.getElementById("link-untrusted") as HTMLAnchorElement).click()));
      // The isolated world usually stops a synthetic new-tab link click before
      // the page handler runs; if the handler does run, the click is untrusted.
      expect([null, "untrusted:false"]).toContain(await handlerRan(page));
      await page.close();
    });

    await test.step("top frame: a trusted click elsewhere cannot open the link's destination", async () => {
      const page = await openFixture(context, baseUrl);
      const box = await page.locator("#elsewhere").boundingBox();
      await expectNotOpened(context, () => page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2));
      expect(await handlerRan(page)).toBe("elsewhere:true");
      await page.close();
    });

    await test.step("one tab per click: a handler that keeps the native navigation and also opens the link gets one tab", async () => {
      const page = await openFixture(context, baseUrl);
      const urls = await tabsOpenedDuring(context, () => clickLink(page, page, "no-prevent-double"));
      expect(urls).toHaveLength(1);
      expect(urls[0]).toMatch(/anchor-open-landing\.html\?case=no-prevent-double&where=top$/);
      await page.close();
    });

    await test.step("one tab per click: an open after the native navigation is refused", async () => {
      const page = await openFixture(context, baseUrl);
      const urls = await tabsOpenedDuring(context, () => clickLink(page, page, "async-no-prevent"));
      expect(urls, "only the link's own native tab").toHaveLength(1);
      expect(urls[0]).toMatch(/anchor-open-landing\.html\?case=async-no-prevent&where=top$/);
      await page.close();
    });

    for (const mode of ["passive-no-prevent", "redispatch"]) {
      await test.step(`one tab per click: ${mode} cannot add a second tab to the link's own navigation`, async () => {
        const page = await openFixture(context, baseUrl);
        const urls = await tabsOpenedDuring(context, () => clickLink(page, page, mode));
        expect(urls, `only the link's own native tab: ${JSON.stringify(urls)}`).toHaveLength(1);
        expect(urls[0]).toContain(`anchor-open-landing.html?case=${mode}&where=top`);
        await page.close();
      });
    }

    await test.step("a new-tab link to a file still opens", async () => {
      const page = await openFixture(context, baseUrl);
      await expectOpened(context, () => clickLink(page, page, "download"), /anchor-open-landing\.html\?case=download&where=top$/);
      await page.close();
    });

    await test.step("a plain link: the page may open its own destination in a new tab, and nothing else", async () => {
      const page = await openFixture(context, baseUrl, "?plain=1");
      const before = page.url();
      await expectOpened(context, () => clickLink(page, page, "same"), /anchor-open-landing\.html\?case=same&where=top$/);
      await expectNotOpened(context, () => clickLink(page, page, "other-path"));
      expect(await handlerRan(page)).toBe("other-path:true");
      await expectOpened(context, () => clickLink(page, page, "query"), /anchor-open-intent\.html\?page=2$/);
      expect(await tabsOpenedDuring(context, () => clickLink(page, page, "twice")), "one tab, however often it asks").toHaveLength(1);
      // The page never cancelled this one: the new tab takes the place of the link's own move.
      expect(await tabsOpenedDuring(context, () => clickLink(page, page, "no-prevent-double"))).toHaveLength(1);
      expect(page.url(), "one move per click").toBe(before);
      const frame = await childFrame(page);
      await expectOpened(context, () => clickLink(page, frame, "same"), /anchor-open-landing\.html\?case=same&where=child$/);
      await page.close();
    });

    for (const mode of ["hash", "other-query", "download", "frame", "base-frame"]) {
      await test.step(`a plain link: ${mode} does not open a tab`, async () => {
        const page = await openFixture(context, baseUrl, mode === "base-frame" ? "?plain=1&base=1" : "?plain=1");
        await expectNotOpened(context, () => clickLink(page, page, mode));
        expect(await handlerRan(page)).toBe(`${mode}:true`);
        await page.close();
      });
    }

    for (const mode of ["async-no-prevent", "passive-no-prevent", "late-prevent"]) {
      await test.step(`a plain link: ${mode} follows the link and adds no tab`, async () => {
        const page = await openFixture(context, baseUrl, "?plain=1");
        const said: string[] = [];
        page.on("console", (message) => said.push(message.text()));
        expect(await tabsOpenedDuring(context, () => clickLink(page, page, mode))).toEqual([]);
        expect(page.url()).toContain(`anchor-open-landing.html?case=${mode}`);
        if (mode === "late-prevent") expect(said, "the late attempt was made").toContain("late-prevent ran");
        await page.close();
      });
    }

    await test.step("an own-property href getter cannot redirect the intent", async () => {
      const page = await openFixture(context, baseUrl);
      await expectNotOpened(context, () => clickLink(page, page, "getter-spoof"));
      expect(await handlerRan(page)).toBe("getter-spoof:true");
      await page.close();
    });

    await test.step("a page window-capture rewrite of the link yields at most one tab, never an extra ad tab", async () => {
      const page = await openFixture(context, baseUrl);
      const urls = await tabsOpenedDuring(context, () => clickLink(page, page, "rewrite-restore"));
      expect(urls.length, `tabs opened: ${JSON.stringify(urls)}`).toBeLessThanOrEqual(1);
      await page.close();
    });

    await test.step("cross-site child frame: the link's own destination opens, including with a different query", async () => {
      const page = await openFixture(context, baseUrl);
      const frame = await childFrame(page);
      await expectOpened(context, () => clickLink(page, frame, "same"), /anchor-open-landing\.html\?case=same&where=child$/);
      await expectOpened(context, () => clickLink(page, frame, "same-path-query"), /anchor-open-landing\.html\?case=same-path-query&where=child&extra=1$/);
      await page.close();
    });

    for (const mode of ["other-path", "top-target"]) {
      await test.step(`cross-site child frame: ${mode} stays blocked`, async () => {
        // A fresh page each time: the previous block's notice can cover the next link.
        const page = await openFixture(context, baseUrl);
        const frame = await childFrame(page);
        const topUrl = page.url();
        await expectNotOpened(context, () => clickLink(page, frame, mode));
        expect(await handlerRan(frame)).toBe(`${mode}:true`);
        expect(page.url(), "the child frame must not navigate the top frame").toBe(topUrl);
        await page.close();
      });
    }
  });
});
