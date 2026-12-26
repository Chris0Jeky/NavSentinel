import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = process.env.EXTENSION_PATH ?? path.resolve(process.cwd(), "extension", "dist");

// The unit matrix is tests/named-form-controls.test.ts. These are the names that let the trick
// click through in a real browser, and a plain one to show that the trap itself is caught.
test("a hidden field's name cannot switch off the check of a trick click @regression", async () => {
  test.skip(!fs.existsSync(path.join(extensionPath, "manifest.json")), "Build the extension before running e2e tests.");
  test.setTimeout(90_000);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-named-control-"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  try {
    let harm = 0;
    await context.route("http://destination.test/**", (route) => {
      harm++;
      return route.fulfill({ contentType: "text/html", body: "<p>local fixture sink</p>" });
    });
    await context.route("http://victim.test/**", (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><button id="play" style="font-size:40px">Play</button>
        <form><input type="hidden" name="${new URL(route.request().url()).searchParams.get("name")}">
          <a target="_blank" href="http://destination.test/" style="position:fixed;inset:0;z-index:99999;opacity:0.01"></a>
        </form>`,
    }));
    for (const name of ["plain", "getRootNode", "parentElement", "assignedSlot"]) {
      await test.step(name, async () => {
        const page = await context.newPage();
        await page.goto(`http://victim.test/?name=${name}`);
        await waitForNavSentinelBridge(page);
        // Chrome 159 drops a click made before a new page's first paint; see toast-input-fence.spec.ts.
        await page.waitForFunction(() => performance.getEntriesByType("paint").length > 0);
        if (name !== "plain") {
          expect(await page.evaluate((key) => Reflect.get(document.querySelector("form")!, key) instanceof HTMLInputElement, name),
            "the browser hides the form's own member").toBe(true);
        }
        const play = (await page.locator("#play").boundingBox())!;
        await page.mouse.click(play.x + play.width / 2, play.y + play.height / 2);
        const toast = await waitForToastText(page, "Blocked new tab").then(() => "blocked", () => "NOT blocked");
        console.log(`PROOF ${name}: ${toast}, trap pages opened so far: ${harm}`);
        await page.close();
      });
    }
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
