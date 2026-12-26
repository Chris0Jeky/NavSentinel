import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, test } from "@playwright/test";
import { getServiceWorker } from "./extension_test_utils";

const NAMES = ["querySelectorAll", "querySelector", "createElement", "createTreeWalker", "body", "documentElement", "title", "baseURI", "readyState", "getElementById", "addEventListener", "hasFocus"];

test("probe @smoke", async () => {
  test.setTimeout(120_000);
  const dist = path.resolve("extension/dist");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    const inline = NAMES.map((name) => `<img name="${name}" alt="">`).join("") + `<img id="hrefProbe" name="hrefProbe"><form id="f"><input name="action"></form>`;
    res.end(`<!doctype html><title>probe</title><body>${inline}<script>
      const m = document.createElementNS ? Document.prototype.createElementNS.call(document, "http://www.w3.org/2000/svg", "meta") : null;
      m.setAttribute("http-equiv", "x"); Document.prototype.querySelector.call(document, "body").append(m);
      Document.prototype.querySelector.call(document, "html").dataset.main = ${JSON.stringify(NAMES)}.map((n) => n + "=" + Object.prototype.toString.call(document[n])).join(" ");
    </script></body>`);
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const context = await chromium.launchPersistentContext(profile, { headless: false, args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] });
  try {
    const worker = await getServiceWorker(context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await page.waitForTimeout(500);
    const out = await worker.evaluate(async (names) => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => t.url?.startsWith("http://127.0.0.1"));
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab!.id! }, world: "ISOLATED", args: [names],
        func: (list: string[]) => {
          const show = (v: unknown) => Object.prototype.toString.call(v);
          const metas = Array.from(Document.prototype.querySelectorAll.call(document, "meta[http-equiv]")) as HTMLMetaElement[];
          return {
            main: (Document.prototype.querySelector.call(document, "html") as HTMLElement).dataset.main,
            isolated: list.map((n) => `${n}=${show((document as unknown as Record<string, unknown>)[n])}`).join(" "),
            windowNamed: show((window as unknown as Record<string, unknown>).hrefProbe),
            formNamed: show((Document.prototype.querySelector.call(document, "form") as HTMLFormElement).action),
            metas: metas.map((m) => `${m.namespaceURI} httpEquiv=${String(m.httpEquiv)}`),
          };
        },
      });
      return { version: navigator.userAgent, result: r!.result };
    }, NAMES);
    console.log("PROBE " + JSON.stringify(out, null, 1));
  } finally {
    await context.close();
    server.close();
  }
});
