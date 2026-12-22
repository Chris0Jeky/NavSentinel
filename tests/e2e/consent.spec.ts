import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { KEEP_CONSENT_UNANSWERED } from "../../scripts/accept-consent.mjs";
import { getExtensionId, getServiceWorker, waitForNavSentinelBridge } from "./extension_test_utils";

/** #455: a real browser, the real button, and a page that looks for any trace of Heedline. */
const extensionPath = process.env.EXTENSION_PATH ?? path.resolve(process.cwd(), "extension", "dist");
test.skip(!fs.existsSync(path.join(extensionPath, "manifest.json")), "Built extension missing");

// Runs first in the page. A patched window.open is Heedline's earliest visible trace.
const PAGE = `<!doctype html><script>
window.earlyPatched = !/\\[native code\\]/.test(Function.prototype.toString.call(window.open)) ||
  document.documentElement.hasAttribute("data-navsentinel-ui-guard");
</script><title>plain</title><form action="https://elsewhere.example/"><input type="password"></form>`;

let server: http.Server;
let url: string;
let context: BrowserContext;
let profile: string;

const launch = (...extra: string[]) => chromium.launchPersistentContext(profile, {
  headless: false,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, ...extra],
});
const marks = (page: Page) => page.evaluate(() => ({
  early: (window as unknown as { earlyPatched: boolean }).earlyPatched,
  attributes: document.documentElement.getAttributeNames().filter((name) => name.startsWith("data-navsentinel")),
}));
const stored = async () => (await getServiceWorker(context)).evaluate(async () => ({
  local: Object.keys(await chrome.storage.local.get()),
  session: JSON.stringify(await chrome.storage.session.get()),
  badge: await chrome.action.getBadgeText({}),
}));

test.beforeEach(async () => {
  server = http.createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(PAGE); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/visited-page`;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-consent-"));
  context = await launch(KEEP_CONSENT_UNANSWERED);
});
test.afterEach(async () => {
  await context.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test("@smoke nothing runs before the yes, everything does after it, and a no takes it off again", async () => {
  const worker = await getServiceWorker(context);
  await expect.poll(async () => (await stored()).badge).toBe("!");

  const page = await context.newPage();
  await page.goto(url);
  await page.waitForTimeout(1000);
  expect(await marks(page)).toEqual({ early: false, attributes: [] });
  const before = await stored();
  expect(before.session).not.toContain("visited-page");
  expect(before.local.filter((key) => !key.includes("consent"))).toEqual([]);

  const ask = context.pages().find((candidate) => candidate.url().includes("onboarding.html"));
  if (!ask) throw new Error("the question did not open on install");
  await ask.bringToFront();
  await ask.getByRole("button", { name: "Turn on protection" }).click();
  await expect(ask.getByRole("heading", { name: "Heedline is on" })).toBeVisible();
  expect((await stored()).badge).toBe("");

  await page.reload();
  expect((await marks(page)).early).toBe(true);
  await page.waitForFunction(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1");
  expect((await stored()).session).toContain("visited-page");

  // How often the page-side guard looks at the selection when the page copies.
  const selectionReads = () => page.evaluate(() => {
    let reads = 0;
    document.getSelection = () => { reads++; return null; };
    document.execCommand("copy");
    return reads;
  });
  expect(await selectionReads()).toBe(1);

  await ask.bringToFront();
  await ask.getByRole("button", { name: "Turn off and withdraw" }).click();
  await expect(ask.getByRole("heading", { name: "Turn on Heedline?" })).toBeVisible();
  expect((await stored()).session).not.toContain("visited-page");
  expect((await stored()).badge).toBe("!");
  // The page that is still open: its own guards are off, and storage refuses it.
  const open = await context.newCDPSession(page);
  const worlds: number[] = [];
  open.on("Runtime.executionContextCreated", ({ context: world }) => {
    if (world.origin.startsWith("chrome-extension://")) worlds.push(world.id);
  });
  await open.send("Runtime.enable");
  expect(worlds.length).toBeGreaterThan(0);
  const refused = await open.send("Runtime.evaluate", {
    contextId: worlds[0]!, awaitPromise: true, returnByValue: true,
    expression: "chrome.storage.local.get().then(() => 'readable', (error) => String(error))",
  });
  expect(refused.result.value).toMatch(/not allowed/i);
  const frameAnswer = () => worker.evaluate(async (target) => {
    const [tab] = await chrome.tabs.query({ url: target });
    return chrome.tabs.sendMessage(tab!.id!, { type: "ns-pip" }, { frameId: 0 });
  }, url);
  // The popup reads this 0 as "not running on this page", also after a new yes.
  expect(await frameAnswer()).toBe(0);
  expect(await selectionReads()).toBe(0);

  const later = await context.newPage();
  await later.goto(url);
  await later.waitForTimeout(500);
  expect(await marks(later)).toEqual({ early: false, attributes: [] });
  expect(await worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)).toBe(0);
  await later.close();

  await ask.bringToFront();
  await ask.getByRole("button", { name: "Turn on protection" }).click();
  await expect(ask.getByRole("heading", { name: "Heedline is on" })).toBeVisible();
  expect(await frameAnswer()).toBe(0);
  const reloaded = page.waitForEvent("load");
  await ask.getByRole("button", { name: /^Reload open pages/ }).click();
  await reloaded;
  await page.waitForFunction(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1");
  expect(await frameAnswer()).toBe(false);
});

test("@regression the popup asks while protection is off, and a yes there survives a restart", async () => {
  const id = await getExtensionId(context);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/src/popup/popup.html`);
  await popup.waitForURL(/onboarding\.html\?popup/);
  await expect(popup.getByRole("heading")).toHaveText(["Turn on Heedline?"]);
  await popup.getByRole("button", { name: "Turn on protection" }).click();
  await popup.waitForURL(/popup\.html/);
  await expect(popup.locator("#protectionStatus")).toBeVisible();

  // An installed extension keeps these across a browser restart.
  const persists = await (await getServiceWorker(context)).evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.persistAcrossSessions));
  expect(persists).toEqual([true, true, true]);

  await context.close();
  context = await launch(KEEP_CONSENT_UNANSWERED);
  // This launch installs the build again, as an update does, and that drops the scripts.
  // The worker must put them back from the stored yes, without asking again. A page that
  // loads before then stays uncovered until it is reloaded (PRIVACY.md).
  await expect.poll(async () => (await getServiceWorker(context)).evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).length)).toBe(3);
  expect((await stored()).badge).toBe("");
  const page = await context.newPage();
  await page.goto(url);
  expect((await marks(page)).early).toBe(true);
  await waitForNavSentinelBridge(page);
});
