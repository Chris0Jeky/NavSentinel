import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { CONSENT_KEY } from "../../extension/src/shared/consent";
import { KEEP_CONSENT_UNANSWERED } from "../../scripts/accept-consent.mjs";
import { getExtensionId, getServiceWorker, waitForNavSentinelBridge } from "./extension_test_utils";

/** #455: a real browser, the real button, and a page that looks for any trace of Heedline. */
const extensionPath = process.env.EXTENSION_PATH ?? path.resolve(process.cwd(), "extension", "dist");
test.skip(!fs.existsSync(path.join(extensionPath, "manifest.json")), "Built extension missing");
// On a busy PC installed Chrome took 10 to 30 s only to exit, and the usual 30 s covers the test and its cleanup.
test.describe.configure({ timeout: 120_000 });

// Runs first in the page. A patched window.open is Heedline's earliest visible trace.
const PAGE = `<!doctype html><script>
window.earlyPatched = !/\\[native code\\]/.test(Function.prototype.toString.call(window.open)) ||
  document.documentElement.hasAttribute("data-navsentinel-ui-guard");
</script><title>plain</title><form action="https://elsewhere.example/"><input type="password"></form>`;

let server: http.Server;
let url: string;
let context: BrowserContext;
let profile: string;

// What a failure leaves behind: the last step reached and what the browser said, by time since the test began.
let log: string[] = [];
let startedAt = 0;
const note = (line: string) => { log.push(`${Date.now() - startedAt} ms ${line}`); };

const launch = async (...extra: string[]) => {
  note("launching the browser");
  const launched = await chromium.launchPersistentContext(profile, {
    headless: false,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, ...extra],
  });
  note("browser launched");
  launched.on("close", () => note("browser closed"));
  launched.on("serviceworker", (worker) => note(`worker started: ${worker.url()}`));
  launched.on("console", (message) => note(`console ${message.type()}: ${message.text()}`));
  launched.on("weberror", (error) => note(`page error: ${error.error().message}`));
  return launched;
};
const marks = (page: Page) => page.evaluate(() => ({
  early: (window as unknown as { earlyPatched: boolean }).earlyPatched,
  attributes: document.documentElement.getAttributeNames().filter((name) => name.startsWith("data-navsentinel")),
}));
const stored = async () => (await getServiceWorker(context)).evaluate(async () => ({
  local: Object.keys(await chrome.storage.local.get()),
  session: JSON.stringify(await chrome.storage.session.get()),
  badge: await chrome.action.getBadgeText({}),
}));

/** Never throws and never waits long: the test's own error is the one that has to surface. */
const attempt = async <T>(read: () => Promise<T>): Promise<T | string> => {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<string>((resolve) => { timer = setTimeout(() => resolve("no answer in 3 s"), 3000); });
  try {
    return await Promise.race([read(), limit]);
  } catch (error) {
    return `failed: ${String(error)}`;
  } finally {
    clearTimeout(timer);
  }
};

/** Kept outside test-results, which Playwright empties when the next run starts. */
async function saveEvidence(testInfo: TestInfo): Promise<void> {
  const folder = path.resolve("artifacts", "consent-failures", `${new Date().toISOString().replace(/[:.]/g, "-")}-${testInfo.workerIndex}`);
  fs.mkdirSync(folder, { recursive: true });
  const save = (rest: object) => fs.writeFileSync(path.join(folder, "evidence.json"), JSON.stringify({
    test: testInfo.title, status: testInfo.status, errors: testInfo.errors.map((error) => error.stack ?? error.message), log, ...rest,
  }, null, 2));
  save({}); // first, so a browser that hangs below cannot cost the error itself
  const worker = await attempt(async () => (await getServiceWorker(context)).evaluate(async (key) => ({
    browser: navigator.userAgent,
    scripts: await chrome.scripting.getRegisteredContentScripts(),
    badge: await chrome.action.getBadgeText({}),
    consent: (await chrome.storage.local.get(key))[key] ?? null,
    localKeys: Object.keys(await chrome.storage.local.get()),
    sessionKeys: Object.keys(await chrome.storage.session.get()),
  }), CONSENT_KEY));
  const pages = await Promise.all((context?.pages() ?? []).map(async (page, index) => ({
    url: page.url(),
    marks: await attempt(() => marks(page)),
    readyState: await attempt(() => page.evaluate(() => document.readyState)),
    screenshot: await attempt(async () => { await page.screenshot({ path: path.join(folder, `page-${index}.png`), timeout: 3000 }); return `page-${index}.png`; }),
  })));
  save({ worker, pages });
  for (const name of fs.readdirSync(folder)) await testInfo.attach(name, { path: path.join(folder, name) }); // for CI's report
  console.log(`Consent evidence saved in ${folder}`);
}

test.beforeEach(async () => {
  log = [];
  startedAt = Date.now();
  server = http.createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(PAGE); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/visited-page`;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-consent-"));
  context = await launch(KEEP_CONSENT_UNANSWERED);
});
test.afterEach(async ({}, testInfo) => {
  try {
    if (testInfo.status !== testInfo.expectedStatus) await saveEvidence(testInfo).catch((error) => console.log("Consent evidence incomplete:", error));
    await context?.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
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

  note("step: answered yes");
  // An installed extension keeps these across a browser restart.
  const persists = await (await getServiceWorker(context)).evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.persistAcrossSessions));
  expect(persists).toEqual([true, true, true]);

  note("step: scripts registered; restarting");
  await context.close();
  context = await launch(KEEP_CONSENT_UNANSWERED);
  // This launch installs the build again, as an update does, and that drops the scripts.
  // The worker must put them back from the stored yes, without asking again. A page that
  // loads before then stays uncovered until it is reloaded (PRIVACY.md).
  await expect.poll(async () => (await getServiceWorker(context)).evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).length)).toBe(3);
  note("step: scripts restored");
  expect((await stored()).badge).toBe("");
  const page = await context.newPage();
  await page.goto(url);
  expect((await marks(page)).early).toBe(true);
  note("step: page covered; waiting for the bridge");
  await waitForNavSentinelBridge(page);
});
