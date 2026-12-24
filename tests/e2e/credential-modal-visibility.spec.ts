import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DBLCLICK_WINDOW_MS } from "../../extension/src/shared/doubleclick_timing";
import { evaluateInToast, focusToastButton, toastButtonPoint, waitForNavSentinelBridge, waitForToastText, readToastText } from "./extension_test_utils";

for (const activation of ["pointer", "Enter", "Space"] as const) {
test(`built toast fence refuses immediate approval and permits armed ${activation} (#1139) @regression`, async () => {
  test.setTimeout(60_000);
  const extensionPath = path.resolve("extension/dist");
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/toast-visible-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await context.route("http://toast.test/**", (route) => route.fulfill({
      contentType: "text/html", body: "<p>Local toast approval fixture</p>",
    }));
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("http://toast.test/start");
    await waitForNavSentinelBridge(page);
    const started = await page.evaluate(() => {
      const started = performance.now();
      window.open("http://toast.test/approved", "_blank");
      return started;
    });
    await waitForToastText(page, "Blocked popup");
    // The toast root is closed (#1142): resolve the button through CDP, then
    // drive real pointer or keyboard input at it.
    const activate = async () => {
      if (activation === "pointer") {
        const point = await toastButtonPoint(page, "Allow once");
        await page.mouse.click(point.x, point.y);
      } else {
        await focusToastButton(page, "Allow once");
        await page.keyboard.press(activation);
      }
    };
    await activate();
    expect(await page.evaluate(() => performance.now()) - started, "first trusted input must precede arming").toBeLessThan(DBLCLICK_WINDOW_MS);
    expect(context.pages().filter((candidate) => candidate !== page && candidate.url() !== "about:blank" && !candidate.url().startsWith("chrome-extension:"))).toHaveLength(0);
    expect(await toastButtonPoint(page, "Allow once", 1000), "refused approval keeps the original action pending").toBeTruthy();

    await page.waitForTimeout(DBLCLICK_WINDOW_MS + 700);
    // The extension's own onboarding tab can open late in a fresh profile; it is not the popup.
    const popups = () => context!.pages().filter((p) => p !== page && !/^(chrome-extension|about):/.test(p.url()));
    // On a busy machine Chrome can stall every extension's worker for seconds, so a press
    // can still be refused here. It must then say so and stay open for the next one.
    for (let press = 0; press < 6 && !popups().length; press += 1) {
      await activate();
      await page.waitForTimeout(300);
      const text = await readToastText(page);
      if (text === null) { // Accepted: the notice closes at once, the popup can take longer.
        await expect.poll(() => popups().length, { timeout: 5000 }).toBe(1);
        break;
      }
      expect(text, "a refused press is explained").toContain("Not ready yet, press again");
      console.log(`armed ${activation} press ${press + 1} refused and explained`);
      await page.waitForTimeout(DBLCLICK_WINDOW_MS + 700);
    }
    const popup = popups()[0]!;
    expect(popup, "six armed presses were refused").toBeTruthy();
    await expect(popup).toHaveURL("http://toast.test/approved");
    await expect.poll(() => evaluateInToast(page, (roots) => roots
      .flatMap((root) => Array.from(root.querySelectorAll("button")))
      .filter((button) => button.textContent?.trim() === "Allow once").length)).toBe(0);
    expect(context.pages().filter((candidate) => candidate !== page && candidate.url() !== "about:blank" && !candidate.url().startsWith("chrome-extension:"))).toEqual([popup]);
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
}
