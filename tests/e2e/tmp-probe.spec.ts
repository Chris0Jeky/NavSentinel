import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { dismissOnboarding, getServiceWorker, waitForNavSentinelBridge, readToastText } from "./extension_test_utils";
const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const form = (method: string) => `<form method="${method}" action="http://bank.test/pay"><input type="hidden" name="PaReq" value="x"><button>Go</button></form>`;
const auto = (how: string, ms: number, method = "post") => `<!doctype html><title>Redirecting</title><p>You are being redirected to the payment page.</p>${form(method)}<script>setTimeout(() => { ${how} }, ${ms});</script>`;
const PAGES: Record<string, string> = {
  "/submit-7s": auto("document.forms[0].submit()", 9000),
  "/button-7s": auto("document.querySelector('button').click()", 9000),
  "/request-7s": auto("document.forms[0].requestSubmit()", 9000),
  "/button-get-7s": auto("document.querySelector('button').click()", 9000, "get"),
  "/redirecting": auto("document.forms[0].submit()", 1500),
  "/redirecting-now": auto("document.forms[0].submit()", 0),
  "/redirecting-button": auto("document.querySelector('button').click()", 1500),
};
test("probe @regression", async () => {
  test.setTimeout(300_000);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/probe-"));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(PAGES[request.url!] ??
      `<body>${Object.keys(PAGES).map((p) => `<p><a href="${p}">${p}</a></p>`).join("")}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context: BrowserContext | undefined;
  const out: string[] = [];
  try {
    context = await chromium.launchPersistentContext(profile, { headless: false, args: [
      `--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`,
      `--host-resolver-rules=MAP *.test:80 127.0.0.1:${(server.address() as AddressInfo).port}`] });
    await getServiceWorker(context);
    await dismissOnboarding(context);
    for (const p of Object.keys(PAGES)) {
      const page = await context.newPage();
      await page.goto("http://shop.test/");
      await waitForNavSentinelBridge(page);
      await page.waitForTimeout(6000);
      await page.click(`a[href="${p}"]`, { noWaitAfter: true });
      let toast = "";
      for (let i = 0; i < 28; i++) { await page.waitForTimeout(500); toast ||= (await readToastText(page).catch(() => "")) ?? ""; }
      out.push(`PROBE ${p} -> ${page.url()} | ${toast.replace(/\s+/g, " ").slice(0, 160)}`);
      await page.close();
    }
  } finally { await context?.close(); server.close(); }
  console.log(out.join("\n"));
  expect(out).toHaveLength(Object.keys(PAGES).length);
});
