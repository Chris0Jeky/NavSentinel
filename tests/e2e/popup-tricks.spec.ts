/**
 * Popup tricks that got past Heedline on Chrome 159 (December 2026 diagnosis),
 * with the ordinary page behaviour each fix must leave alone.
 *
 * - early-native: inline script kept the browser's window.open before the guard
 *   had loaded (#1219). The guard is now one synchronous document_start script.
 * - before-ready: the guard stayed off until the isolated world reported the
 *   mode, so a quick popup on a busy PC got through.
 * - form-blank: any click let form.submit() open a window (regression from #864).
 * - detached-*: a click on a link outside the document reaches no listener.
 *   The hidden-ctrl and middle-click variants cover the same hole.
 * - attached-*: the isolated world judges only plain clicks on `_blank` links.
 * - submitter-blank, fake-window-name: a form popup passed off as a frame or
 *   as this window.
 * - button-*: a scripted click on a submit button skipped the form rule.
 * - play-other-site: a click on a visible Play button paid for any one popup;
 *   component-play is the same button inside a web component.
 *
 * Fixture: gym/popup-tricks.html.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clickToastButton, getGymBaseUrl, readCredentialModal, readToastText, waitForNavSentinelBridge } from "./extension_test_utils";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(here, "..", "..", "extension", "dist");

test.setTimeout(180_000);

async function withExtension(run: (context: BrowserContext, baseUrl: string) => Promise<void>): Promise<void> {
  const { baseUrl, gym } = await getGymBaseUrl(path.resolve(here, "..", "..", "gym"));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-popup-tricks-"));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    try {
      await run(context, baseUrl);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

async function popupsAfter(context: BrowserContext, page: Page, act: () => Promise<void>): Promise<number> {
  const opened: Page[] = [];
  const onPage = (candidate: Page) => opened.push(candidate);
  context.on("page", onPage);
  try {
    await act();
    await page.waitForTimeout(1_200);
    return opened.length;
  } finally {
    context.off("page", onPage);
    for (const tab of opened) await tab.close().catch(() => undefined);
  }
}

test("popup tricks are held and ordinary new tabs still open @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  await withExtension(async (context, baseUrl) => {
    const cases: Array<[mode: string, selector: string, popups: number]> = [
      ["early-native", "#text", 0],
      ["form-blank", "#text", 0],
      ["detached-ctrl-click", "#text", 0],
      ["detached-blank-click", "#text", 0],
      ["detached-hidden-ctrl", "#text", 0],
      ["detached-middle-click", "#text", 0],
      ["attached-middle-click", "#text", 0],
      ["attached-late-ctrl", "#text", 0],
      ["attached-named", "#text", 0],
      ["submitter-blank", "#text", 0],
      ["button-click", "#text", 0],
      ["button-dispatch", "#text", 0],
      ["button-label", "#text", 0],
      ["button-own-target", "#text", 0],
      ["button-component", "#text", 0],
      ["fake-window-name", "#text", 0],
      ["play-other-site", "#play", 0],
      ["component-play", "#component-play", 0],
      ["play-own-site", "#play", 1],
      ["report-other-site", "#report", 1],
      ["report-detached", "#report", 1],
      ["report-attached", "#report", 1],
      ["report-form", "#report", 1],
      ["report-button", "#report", 1],
      ["report-button-handler", "#report", 1],
    ];
    for (const [mode, selector, popups] of cases) {
      await test.step(`${mode}: ${popups ? "opens" : "held"}`, async () => {
        const page = await context.newPage();
        await page.goto(`${baseUrl}/popup-tricks.html?mode=${mode}`);
        await waitForNavSentinelBridge(page);
        expect(await popupsAfter(context, page, () => page.click(selector)), mode).toBe(popups);
        expect(await page.evaluate(() => document.documentElement.dataset.fixtureHandler), "the trick ran").toBe(mode);
        await page.close();
      });
    }

    for (const mode of ["detached-same-tab", "button-same-tab"]) {
      await test.step(`${mode}: still navigates`, async () => {
        const page = await context.newPage();
        await page.goto(`${baseUrl}/popup-tricks.html?mode=${mode}`);
        await waitForNavSentinelBridge(page);
        await page.click("#text");
        await page.waitForURL(/form-submit-landing\.html/, { timeout: 5_000 });
        await page.close();
      });
    }

    await test.step("a held button click opens its tab once after approval", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=button-dispatch`);
      await waitForNavSentinelBridge(page);
      expect(await popupsAfter(context, page, () => page.click("#text")), "held").toBe(0);
      await page.bringToFront();
      expect(await popupsAfter(context, page, () => clickToastButton(page, "Allow once")), "approved").toBe(1);
      expect(await page.evaluate(() => {
        const button = document.createElement("button");
        document.body.append(button);
        const send = () => button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        const before = send();
        button.addEventListener("click", (event) => event.preventDefault());
        return [before, send()];
      }), "dispatchEvent still says whether a handler cancelled").toEqual([true, false]);
      await page.close();
    });

    await test.step("a held sign-in form asks about the popup only", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=button-click`);
      await waitForNavSentinelBridge(page);
      await page.evaluate(() => {
        document.getElementById("framed-form")!.insertAdjacentHTML("beforeend", '<input name="p" type="password" value="not-a-secret">');
      });
      expect(await popupsAfter(context, page, () => page.click("#text"))).toBe(0);
      expect(await readCredentialModal(page)).toBeNull();
      expect(await readToastText(page)).toContain("Blocked form submit");
      await page.close();
    });

    // An early version of the guard looped forever here and froze the page.
    await test.step("a scripted click on a label around a dropdown returns", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=look`);
      await waitForNavSentinelBridge(page);
      expect(await page.evaluate(() => {
        document.body.insertAdjacentHTML("beforeend", '<label id="l">Pick <select><option>1</select></label>');
        document.getElementById("l")!.click();
        return "alive";
      })).toBe("alive");
      await page.close();
    });

    await test.step("a scripted click still closes a dialog whose form names a new window", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=look`);
      await waitForNavSentinelBridge(page);
      expect(await page.evaluate(() => {
        document.body.insertAdjacentHTML("beforeend",
          '<dialog open id="d"><form method="dialog" target="_blank"><button id="ok">OK</button></form></dialog>');
        document.getElementById("ok")!.click();
        return (document.getElementById("d") as HTMLDialogElement).open;
      })).toBe(false);
      await page.close();
    });

    await test.step("a popup tried before the mode is known is held", async () => {
      const page = await context.newPage();
      const opened = await popupsAfter(context, page, async () => {
        await page.goto(`${baseUrl}/popup-tricks.html?mode=before-ready`, { waitUntil: "commit" });
        await page.waitForSelector("#text");
        await page.mouse.click(60, 100);
      });
      expect(opened).toBe(0);
      expect(await page.evaluate(() => document.documentElement.dataset.fixtureHandler)).toBe("before-ready");
      await page.close();
    });

    await test.step("a page that rewrites its own document stays covered", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=look`);
      await waitForNavSentinelBridge(page);
      await page.evaluate(() => {
        const other = `http://${location.hostname === "localhost" ? "127.0.0.1" : "localhost"}:${location.port}`;
        const ad = `${other}/form-submit-landing.html?popup=rewritten`;
        document.open();
        document.write('<button id="play">Play video</button><button id="report">Open report</button>');
        document.close();
        document.addEventListener("click", () => {
          document.body.dataset.ran = "1";
          window.open(ad);
        });
      });
      expect(await popupsAfter(context, page, () => page.click("#play")), "Play opens nothing").toBe(0);
      expect(await page.evaluate(() => document.body.dataset.ran), "the trick ran").toBe("1");
      expect(await popupsAfter(context, page, () => page.click("#report")), "an ordinary button still opens").toBe(1);
      expect(await popupsAfter(context, page, () => page.click("#report")), "and opens again").toBe(1);
      await page.close();
    });

    await test.step("wrapped functions read as native and no extension name is on the window", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/popup-tricks.html?mode=look`);
      await waitForNavSentinelBridge(page);
      expect(await page.evaluate(() => (window as unknown as { nativeLook: boolean[] }).nativeLook)).not.toContain(false);
      expect(await page.evaluate(() =>
        Object.getOwnPropertyNames(window).filter((name) => /navsentinel|heedline/i.test(name)))).toEqual([]);
      const stack = await page.evaluate(() => {
        let seen = "";
        window.open({ toString() { seen = String(new Error("probe").stack); return "about:blank"; } } as unknown as string);
        return seen;
      });
      expect(stack).not.toContain("chrome-extension:");
      await page.close();
    });
  });
});
