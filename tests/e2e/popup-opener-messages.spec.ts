import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getServiceWorker, waitForNavSentinelBridge } from "./extension_test_utils";

/**
 * A sign-in pop-up trusts a message only when its opener sent it. Heedline puts its own
 * object in place of `window.opener`, so the two must still compare as one window.
 */
const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const APP = "http://app.test/";
const PAGES: Record<string, string> = {
  [APP]: `<button onclick="popup = window.open('http://login.test/', 'login', 'width=500,height=600')">Sign in</button>
    <output>signed out</output>
    <script>
      let popup;
      addEventListener("message", (event) => {
        if (event.origin !== "http://login.test" || event.source !== popup) return;
        if (event.data === "ready") popup.postMessage("client-1", "http://login.test");
        else document.querySelector("output").textContent = event.data;
      });
    </script>`,
  "http://login.test/": `Sign in
    <script>
      addEventListener("message", (event) => {
        if (event.source !== window.opener) { document.title = "refused"; return; }
        event.source.postMessage("signed in as " + event.data, event.origin);
      });
      window.opener.postMessage("ready", "http://app.test");
    </script>`,
};

test("a sign-in pop-up recognises messages from the page that opened it @regression", async () => {
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/popup-opener-profile-"));
  const server = http.createServer((request, response) => {
    const body = PAGES[`http://${request.headers.host}${request.url}`];
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html" });
    response.end(body && `<!doctype html><title>Page</title><body>${body}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        `--host-resolver-rules=MAP *.test:80 127.0.0.1:${(server.address() as AddressInfo).port}`,
      ],
    });
    await getServiceWorker(context);
    const page = await context.newPage();
    await page.goto(APP);
    await waitForNavSentinelBridge(page);
    await page.click("button");
    await expect(page.locator("output")).toHaveText("signed in as client-1", { timeout: 15_000 });
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
