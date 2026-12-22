/**
 * The exact steps of two hand checks in ACTION_ITEMS.md, so they can be waived on evidence:
 * AI-97 (#1245, late ClickFix detection and the clipboard) and AI-96 (#1141, MAIN-world smoke).
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { CLIPBOARD_WARNING_TEXT } from "../../extension/src/content/clipboard_neutralizer";
import {
  assertNoToastFor,
  dismissOnboarding,
  getGymBaseUrl,
  waitForCredentialModal,
  waitForNavSentinelBridge,
  waitForToastMatch,
  waitForToastText,
} from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const COMMAND = "NAVSENTINEL_SENTINEL_DO_NOT_RUN base64"; // Inert.

test.setTimeout(120_000);

async function withGym(run: (page: Page, open: (file: string) => Promise<void>, context: BrowserContext) => Promise<void>): Promise<void> {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  const { baseUrl, gym } = await getGymBaseUrl(path.resolve("gym"));
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/hand-check-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const page = await context.newPage();
    await run(page, async (file) => {
      await page.goto(`${baseUrl}/${file}`, { waitUntil: "domcontentloaded" });
      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context!);
      await page.bringToFront();
      // Chrome drops a click made before a new page's first paint.
      await page.waitForFunction(() => performance.getEntriesByType("paint").length > 0);
    }, context);
  } finally {
    await context?.close();
    await gym?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

for (const userCopies of [false, true]) {
  test(`AI-97: a late lure ${userCopies ? "leaves the user's own later copy alone" : "replaces the copied command"} (#1245) @regression`, async () => {
    await withGym(async (page, open) => {
      await open("rw-fullscreen-benign.html");
      await page.evaluate((command) => {
        const box = document.createElement("textarea");
        box.id = "paste-here";
        document.body.append(box);
        // A delayed command copy, then the lure in a shadow root one second later.
        setTimeout(() => {
          void navigator.clipboard.writeText(command).then(() => { document.body.dataset.copied = "1"; });
          setTimeout(() => {
            const host = document.createElement("div");
            host.attachShadow({ mode: "open" }).innerHTML =
              "<p>Verify you are human: press Win + R, paste and press Enter.</p>";
            document.body.append(host);
            document.body.dataset.lure = "1";
          }, 1000);
        }, 1000);
      }, COMMAND);
      await page.click("p");
      await page.waitForFunction(() => document.body.dataset.copied === "1");
      if (userCopies) {
        await page.dblclick("h1");
        await page.keyboard.press("ControlOrMeta+C");
        expect(await page.evaluate(() => document.body.dataset.lure), "the user copied before the lure").toBeUndefined();
      }
      const selected = await page.evaluate(() => getSelection()!.toString().trim());
      await waitForToastMatch(page, /Do NOT paste/i, 8000);
      await page.waitForTimeout(1500);
      await page.click("#paste-here");
      await page.keyboard.press("ControlOrMeta+V");
      const pasted = (await page.inputValue("#paste-here")).trim();
      if (userCopies) {
        expect(selected).not.toBe("");
        expect(pasted).toBe(selected);
      } else {
        expect(pasted).toBe(CLIPBOARD_WARNING_TEXT);
      }
    });
  });
}

// Milliseconds after the click: when the command is copied, and how long after that the lure appears.
for (const [copyAfter, lureAfter] of [[1000, 2500], [0, 4000]]) {
  test(`a lure ${lureAfter} ms after a copy made ${copyAfter} ms after the click still replaces the command @regression`, async () => {
    await withGym(async (page, open) => {
      await open("rw-fullscreen-benign.html");
      await page.evaluate(([command, copyDelay, lureDelay]) => {
        const box = document.createElement("textarea");
        box.id = "paste-here";
        document.body.append(box);
        document.addEventListener("click", () => setTimeout(() => {
          void navigator.clipboard.writeText(command as string);
          setTimeout(() => {
            const lure = document.createElement("p");
            lure.textContent = "Verify you are human: press Win + R, paste and press Enter.";
            document.body.append(lure);
          }, lureDelay as number);
        }, copyDelay as number), { once: true });
      }, [COMMAND, copyAfter, lureAfter] as const);
      // Let the activation that evaluate() itself grants run out, and use no evaluate() after the
      // click: it would renew the activation and hide a refused overwrite.
      await page.waitForTimeout(5500);
      await page.click("p");
      await page.waitForTimeout(6500);
      await page.click("#paste-here");
      await page.keyboard.press("ControlOrMeta+V");
      expect((await page.inputValue("#paste-here")).trim()).toBe(CLIPBOARD_WARNING_TEXT);
    });
  });
}

test("AI-96: popups and sign-ins still warn, a real popup opens, and the console has no Heedline errors (#1141) @regression", async () => {
  await withGym(async (page, open, context) => {
    // Playwright's console event skips the extension's own world, so listen to every world.
    const problems: string[] = [];
    const cdp = await context.newCDPSession(page);
    cdp.on("Runtime.consoleAPICalled", ({ type, args }) => {
      const text = args.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ");
      if (["error", "warning", "assert"].includes(type) && text.includes("[NavSentinel]")) problems.push(`${type}: ${text}`);
    });
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => {
      const text = `${e.url ?? ""} ${e.exception?.description ?? e.text}`;
      if (text.includes("chrome-extension://")) problems.push(`exception: ${text}`);
    });
    await cdp.send("Runtime.enable");

    await open("level1-basic-opacity.html");
    const { frameTree } = await cdp.send("Page.getFrameTree");
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id });
    await cdp.send("Runtime.evaluate", { contextId: executionContextId, expression: "console.error('[NavSentinel] probe')" });
    await expect.poll(() => problems, "the listener hears another world").toEqual(["error: [NavSentinel] probe"]);
    problems.length = 0;

    const box = (await page.locator("#trap").boundingBox())!;
    const pages = context.pages().length;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitForToastText(page, "new tab");
    expect(context.pages()).toHaveLength(pages);

    await open("level8-legit-oauth-popup.html");
    const popup = context.waitForEvent("page", { timeout: 5000 });
    await page.click("#signin");
    await (await popup).close();
    await assertNoToastFor(page);

    await open("level11-credential-guard.html");
    await page.click("#submitBtn");
    await waitForCredentialModal(page);
    await expect(page).toHaveURL(/level11-credential-guard/);

    expect(problems).toEqual([]);
  });
});
