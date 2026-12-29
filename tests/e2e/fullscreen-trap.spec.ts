/**
 * Full-screen scams of autumn 2026: the first click anywhere fills the screen, Escape is locked and
 * the number arrives late. The wording is what public write-ups quote; the numbers are reserved.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { dismissOnboarding, getServiceWorker, waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const NOTICE = "Heedline closed a full-screen warning page";

const TEXT: Record<string, string> = {
  december: "<h1>Windows Security</h1><p>Windows blocked unauthorized scripts. A certified Microsoft technician must verify the system.</p>" +
    "<p>Trojan:Win32/Hive.ZY</p><p>Identity theft attempt (Yahoo, Microsoft, Banking)</p><p>Microsoft Support <b id='late'></b></p>",
  french: "<h1>Alerte Windows</h1><p>Votre PC est bloqué. Cheval de Troie détecté.</p><p>Appelez l'assistance Microsoft : 01 55 50 01 33</p>",
  exam: "<h1>Exam mode</h1><p>This computer is locked until you submit. Do not close the browser.</p><p>Error code 14: test centre office (312) 555-0173</p>",
};
const page = (name: string): string => `<!doctype html><meta charset="utf-8"><title>Shop</title>
  <body style="min-height:100vh"><h1>ShopEase</h1><script>
    addEventListener("click", async () => {
      if (document.fullscreenElement) return;
      document.body.innerHTML = ${JSON.stringify(TEXT[name])};
      await document.documentElement.requestFullscreen();
      await navigator.keyboard.lock(["Escape"]);
      document.title = "locked";
      setTimeout(() => { const late = document.getElementById("late"); if (late) late.textContent = "+1 (888) 555-0109"; }, 800);
    });
  </script>`;

test("a full-screen scam is closed by its real wording, or once Escape doesn't get the person out @regression", async () => {
  test.setTimeout(150_000);
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/fullscreen-trap-profile-"));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(page(request.url!.slice(1)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let context: BrowserContext | undefined;
  const isFull = (tab: Page): Promise<boolean> => tab.evaluate(() => !!document.fullscreenElement);
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    await getServiceWorker(context);
    await dismissOnboarding(context);
    const open = async (name: string): Promise<Page> => {
      const tab = await context!.newPage();
      await tab.goto(`${base}/${name}`);
      await waitForNavSentinelBridge(tab);
      await tab.mouse.click(300, 300);
      await expect(tab).toHaveTitle("locked", { timeout: 10_000 });
      return tab;
    };
    await test.step("December's page is closed as soon as its number is there", async () => {
      const tab = await open("december");
      await waitForToastText(tab, NOTICE, 15_000);
      expect(await isFull(tab)).toBe(false);
      await tab.close();
    });
    await test.step("a page in French stays until the person presses Escape", async () => {
      const tab = await open("french");
      await tab.waitForTimeout(3_000);
      expect(await isFull(tab)).toBe(true);
      await tab.keyboard.press("Escape");
      await waitForToastText(tab, NOTICE, 10_000);
      expect(await isFull(tab)).toBe(false);
      await test.step("and is closed at once when it comes back", async () => {
        await tab.evaluate(() => {
          document.title = "";
          document.addEventListener("fullscreenchange", () => { document.title += document.fullscreenElement ? "in " : "out "; });
        });
        await tab.mouse.click(300, 300);
        await expect.poll(() => tab.title(), { timeout: 10_000 }).toMatch(/(in|locked).*out/); // The page names itself "locked" once it is in.
        expect(await isFull(tab)).toBe(false);
      });
      await tab.close();
    });
    await test.step("an exam that locks Escape is left alone", async () => {
      const tab = await open("exam");
      await tab.keyboard.press("Escape");
      await tab.waitForTimeout(4_000);
      expect(await isFull(tab)).toBe(true);
    });
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
