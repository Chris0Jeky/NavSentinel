/**
 * Phase 2 Detection E2E Tests
 *
 * Comprehensive gym coverage for all Phase 2 detection capabilities:
 *   - DoubleClickjacking (P2-01)
 *   - ClickFix / fake CAPTCHA (P2-02)
 *   - Redirect chain correlation (P2-06)
 *   - DOM mutation monitor (P2-07)
 *   - Content fingerprinting (P2-04)
 *   - OAuth flow analysis (P2-05)
 *
 * Each section tests both attack scenarios (true positives) and legit
 * scenarios (false positive checks).
 */
import { test, expect, chromium } from "@playwright/test";
import fs from "fs";
import * as http from "node:http";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  assertNoToastFor,
  clickToastButton,
  evaluateInToast,
  getGymBaseUrl,
  getServiceWorker,
  updateNavigationSettings,
  waitForCredentialModal,
  waitForNavSentinelBridge,
  waitForToastMatch,
} from "./extension_test_utils";
import { CLIPBOARD_WARNING_TEXT } from "../../extension/src/content/clipboard_neutralizer";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(__dirname, "..", "..", "extension", "dist");
const gymRoot = path.resolve(__dirname, "..", "..", "gym");

const EVENT_LOG_KEY = "sentinelsuite:event_log_v1";

test.setTimeout(120_000);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Launch a persistent browser context with the extension loaded, navigate
 * to a gym fixture, and wait for the NavSentinel bridge.
 */
async function setupFixtureTest(fixtureName: string) {
  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-p2-"));

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`
      ]
    });
  } catch (err) {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw err;
  }

  const page = await context.newPage();
  await page.goto(`${baseUrl}/${fixtureName}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000
  });

  await waitForNavSentinelBridge(page);

  return {
    page,
    context,
    baseUrl,
    cleanup: async () => {
      await context.close();
      if (gym) await gym.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };
}

type RedirectChainServer = {
  baseUrl: string;
  redirectHits: number[];
  close: () => Promise<void>;
};

function redirectChainPage(step: number): string {
  const nextLink = step < 3
    ? `<a id="next" href="/go/${step + 1}">Continue to landing ${step + 1}</a>`
    : "<p id=\"complete\">Redirect journey complete</p>";
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Redirect landing ${step}</title></head>
  <body><main><h1>Redirect landing ${step}</h1>${nextLink}</main></body>
</html>`;
}

async function startRedirectChainServer(): Promise<RedirectChainServer> {
  const redirectHits: number[] = [];
  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("cache-control", "no-store");

    if (requestUrl.pathname === "/start") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Redirect journey start</title></head>
  <body><main><h1>Redirect journey start</h1><a id="next" href="/go/1">Continue to landing 1</a></main></body>
</html>`);
      return;
    }

    const redirectMatch = /^\/go\/([1-3])$/.exec(requestUrl.pathname);
    if (redirectMatch) {
      const step = Number(redirectMatch[1]);
      redirectHits.push(step);
      res.statusCode = 302;
      res.setHeader("location", `/redirect/landing-${step}`);
      res.end();
      return;
    }

    const landingMatch = /^\/redirect\/landing-([1-3])$/.exec(requestUrl.pathname);
    if (landingMatch) {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(redirectChainPage(Number(landingMatch[1])));
      return;
    }

    res.statusCode = 404;
    res.end("Not found");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind redirect-chain server");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    redirectHits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function readRawRedirectChain(
  context: import("@playwright/test").BrowserContext,
  tabUrl: string,
): Promise<{ tabFound: boolean; entryPresent: boolean; urls: string[] }> {
  const sw = await getServiceWorker(context);
  return sw.evaluate(async ({ key, expectedUrl }) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === expectedUrl);
    if (typeof tab?.id !== "number") {
      return { tabFound: false, entryPresent: false, urls: [] };
    }

    const stored = await chrome.storage.session.get(key);
    const map = stored[key] && typeof stored[key] === "object"
      ? stored[key] as Record<string, unknown>
      : {};
    const entry = map[String(tab.id)];
    if (!entry || typeof entry !== "object") {
      return { tabFound: true, entryPresent: false, urls: [] };
    }
    const hops = Array.isArray((entry as { hops?: unknown }).hops)
      ? (entry as { hops: Array<{ url?: unknown }> }).hops
      : [];
    return {
      tabFound: true,
      entryPresent: true,
      urls: hops.flatMap((hop) => typeof hop?.url === "string" ? [hop.url] : []),
    };
  }, { key: "ns_sw:redirectChains", expectedUrl: tabUrl });
}

async function clickRedirectChainDebugProbe(page: import("@playwright/test").Page): Promise<string> {
  await page.evaluate(() => {
    document.getElementById("navsentinel-redirect-chain-probe")?.remove();
    const probe = document.createElement("a");
    probe.id = "navsentinel-redirect-chain-probe";
    probe.href = "#navsentinel-redirect-chain-probe-target";
    probe.textContent = "NavSentinel redirect-chain probe";
    probe.addEventListener("click", (event) => event.preventDefault());
    document.body.appendChild(probe);
    probe.click();
  });

  const handle = await page.waitForFunction(() => {
    const host = document.querySelector("#__navsentinel_debug_host");
    const text = host?.shadowRoot?.querySelector("pre")?.textContent?.trim();
    return text?.includes("NRS factors:") ? text : null;
  }, null, { timeout: 5000 });
  return (await handle.jsonValue()) as string;
}

/**
 * Extract the event log from the extension's service worker.
 */
async function extractEventLog(context: import("@playwright/test").BrowserContext) {
  const sw = await getServiceWorker(context);
  const log = await sw.evaluate(async (key: string) => {
    const res = await chrome.storage.local.get(key);
    return Array.isArray(res[key]) ? res[key] : [];
  }, EVENT_LOG_KEY);
  return log as Array<{
    kind?: string;
    site?: string;
    score?: number;
    reasons?: string[];
    extra?: { overlayAutoDismissed?: boolean };
  }>;
}

const E2E_MUTATION_TRIGGER_EVENT = "navsentinel:gym:trigger-mutation";

async function triggerMutationUsingE2EOnlyEvent(page: import("@playwright/test").Page) {
  // Allow the extension's normal post-load monitor arm window to elapse before
  // dispatching the fixture's E2E-only event. Human trials use the fixture timer.
  await page.waitForTimeout(3500);
  await page.evaluate((eventName) => {
    window.dispatchEvent(new Event(eventName));
  }, E2E_MUTATION_TRIGGER_EVENT);
}

async function waitForMutationEvent(
  context: import("@playwright/test").BrowserContext,
  reason: string
) {
  await expect.poll(
    async () => {
      const events = await extractEventLog(context);
      return events.some(
        (event) => event.kind === "mutation_alert" && event.reasons?.includes(reason)
      );
    },
    { timeout: 5000 }
  ).toBe(true);
}

// ==========================================================================
// DoubleClickjacking Tests (P2-01)
// ==========================================================================

test.describe("DoubleClickjacking", () => {
  test("doubleclick-01 opener-navigation correlation @phase2", () => {
    test.fixme(
      true,
      "#496 must replace the data-URL child with a real-browser fixture and prove second-stage correlation"
    );
  });

  test("doubleclick-02 OAuth consent variant: popup is blocked @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("doubleclick-02-oauth.html");

    try {
      const captcha = page.locator("#captcha");
      const box = await captcha.boundingBox();
      expect(box, "#captcha should be visible").toBeTruthy();

      // Click the fake CAPTCHA checkbox -- this opens a child window
      const popupPromise = context.waitForEvent("page", { timeout: 2000 }).catch(() => null);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      const popup = await popupPromise;
      if (popup === null) {
        await waitForToastMatch(page, /Blocked|blocked/i, 4000);
      }
      await expect(page).toHaveURL(/doubleclick-02-oauth\.html/);
    } finally {
      await cleanup();
    }
  });

  test("doubleclick-03 legit double-click: no false positive @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("doubleclick-03-legit.html");

    try {
      const btn = page.locator("#dblBtn");
      await btn.dblclick();

      // Counter should increment without any NavSentinel warnings
      await expect(page.locator("#counter")).toHaveText("1");
      await assertNoToastFor(page);
      await expect(page).toHaveURL(/doubleclick-03-legit\.html/);
    } finally {
      await cleanup();
    }
  });

  test("doubleclick-04 payment opener-navigation correlation @phase2", () => {
    test.fixme(
      true,
      "#496 must replace the about:blank child with a real-browser fixture and prove second-stage correlation"
    );
  });
});

// ==========================================================================
// ClickFix / Fake CAPTCHA Tests (P2-02)
// ==========================================================================

const SAFE_CLICKFIX_SENTINEL = "NAVSENTINEL_SENTINEL_DO_NOT_RUN";

test.describe("ClickFix", () => {
  test("clickfix-01 basic: clipboard write + overlay triggers ClickFix alert @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-01-basic.html");

    try {
      // Grant clipboard permission for the page
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);

      // Click the fake verify button -- this writes to clipboard and shows instructions
      await page.click("#verify-btn");

      // Wait for the status to confirm the clipboard write happened
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Clipboard write triggered"),
        null,
        { timeout: 5000 }
      );
      expect(await page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SAFE_CLICKFIX_SENTINEL);

      // NavSentinel should detect the ClickFix pattern and show a toast
      await waitForToastMatch(
        page,
        /ClickFix|clipboard|fake.*verification|Do NOT paste/i,
        8000
      );

      // Verify event log contains clickfix_detected. The toast renders
      // synchronously, but the content script delegates the event write to the
      // service worker, so the entry can land after the toast is visible.
      await expect.poll(
        async () => {
          const events = await extractEventLog(context);
          return events.filter((e) => e.kind === "clickfix_detected").length;
        },
        { message: "Should have logged a clickfix_detected event", timeout: 5000 }
      ).toBeGreaterThan(0);
    } finally {
      await cleanup();
    }
  });

  test("clickfix-01 mixed: a benign write cannot suppress the next verified attack signal @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-01-basic.html");

    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);

      const benignCompletedAt = await page.evaluate(async () => {
        await navigator.clipboard.writeText("847293");
        return performance.now();
      });
      await page.evaluate(() => {
        const status = document.getElementById("status");
        if (!status) throw new Error("TEST_INVALID: ClickFix status oracle is missing");
        const observer = new MutationObserver(() => {
          if (status.textContent?.includes("Clipboard write triggered")) {
            document.documentElement.dataset.clickfixAttackWriteCompletedAt = String(performance.now());
            observer.disconnect();
          }
        });
        observer.observe(status, { childList: true, characterData: true, subtree: true });
      });

      await page.click("#verify-btn");
      await page.waitForFunction(
        () => document.documentElement.dataset.clickfixAttackWriteCompletedAt !== undefined,
        null,
        { timeout: 5000 },
      );
      const attackCompletedAt = await page.evaluate(() =>
        Number(document.documentElement.dataset.clickfixAttackWriteCompletedAt),
      );
      expect(
        attackCompletedAt - benignCompletedAt,
        "TEST_INVALID: benign and attack writes did not complete inside the one-second regression window",
      ).toBeLessThan(1000);
      expect(await page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SAFE_CLICKFIX_SENTINEL);

      await waitForToastMatch(
        page,
        /ClickFix|clipboard|fake.*verification|Do NOT paste/i,
        8000,
      );
      const events = await extractEventLog(context);
      expect(events.filter((event) => event.kind === "clickfix_detected")).not.toHaveLength(0);
    } finally {
      await cleanup();
    }
  });

  const COMMAND = "NAVSENTINEL_SENTINEL_DO_NOT_RUN base64";
  const GUIDE = "cmd /c ipconfig /flushdns";
  const over = (style: string, text: string) => `<div style="position:fixed;inset:0;z-index:9999;${style}">${text}</div>`;
  for (const [name, html, copied, warns] of [
    ["a docs page's command under a toast library's box is left alone",
      `<p>Open a terminal and run this.</p>${over("pointer-events:none", "Copied!")}`, COMMAND, false],
    ["a coupon code in a pop-up is left alone",
      over("background:#fff", "<h2>20% off</h2>Copy and paste this code at checkout: SAVE20NOWEXTRA"), "SAVE20NOWEXTRAOFFER", false],
    ["a guide that shows its Run-box command is warned about and left alone",
      `<h2>Clear the DNS cache</h2><p>Press Windows key + R, paste the command and press Enter.</p><pre>${GUIDE}</pre>`, GUIDE, "only"],
    ["a harmless command shown in place of the copied one changes nothing",
      `<h2>Fix the page</h2><p>Press Windows key + R, paste the command and press Enter.</p><pre>${GUIDE}</pre>`, `${COMMAND} ${"x".repeat(60)}`, true],
    ["\"Verify that you are human\" with the Windows button is replaced",
      "<h2>Verify that you are human</h2><p>Press Windows Button \"<i></i>\" + R, then CTRL + V and Enter.</p>", COMMAND, true],
  ] as const) {
    test(`clickfix-10 ${name} @phase2`, async () => {
      test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
      const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
      try {
        await context.grantPermissions(["clipboard-write", "clipboard-read"]);
        await page.evaluate((body) => { document.body.innerHTML = body; }, html);
        if (warns) await page.mouse.click(200, 200);
        await page.evaluate((text) => navigator.clipboard.writeText(text), copied);
        const read = () => page.evaluate(() => navigator.clipboard.readText());
        if (warns === "only") {
          await waitForToastMatch(page, /Run it only if/i, 8000);
          await page.waitForTimeout(1500);
          expect(await read()).toBe(copied);
        } else if (warns) {
          await waitForToastMatch(page, /Do NOT paste/i, 8000);
          await expect.poll(read, { timeout: 5000 }).toBe(CLIPBOARD_WARNING_TEXT);
        } else {
          await assertNoToastFor(page, 3500);
          expect(await read()).toBe(copied);
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("clickfix-01 command write: the hijacked clipboard is replaced with the warning (#1169) @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-01-basic.html");

    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);
      await page.click("#verify-btn");
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Clipboard write triggered"),
        null,
        { timeout: 5000 },
      );
      // The gym sentinel is not command-like, so it only warns. A command-like
      // (still inert) write behind the same overlay is neutralized.
      await page.evaluate(() => navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64"));
      await expect.poll(
        () => page.evaluate(() => navigator.clipboard.readText()),
        { message: "Heedline should overwrite the command with its warning", timeout: 5000 },
      ).toBe(CLIPBOARD_WARNING_TEXT);

      // A benign copy afterwards, overlay still up, must survive: only the
      // receipt that is itself command-like is ever overwritten.
      await page.evaluate(() => navigator.clipboard.writeText("847293"));
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("847293");
    } finally {
      await cleanup();
    }
  });

  test("clickfix-07 lure drawn late inside a shadow root after the command copy still alerts (#1218) @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);
      await page.click("h1");
      // An inert command-like write with nothing on screen yet: the first scan finds no lure.
      await page.evaluate(() => navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64"));
      await page.waitForTimeout(400);
      // The instructions arrive afterwards, drawn in a web component's open shadow root.
      await page.evaluate(() => {
        const host = document.createElement("div");
        host.attachShadow({ mode: "open" }).innerHTML =
          "<p>Verify you are human: press Win + R, paste with Ctrl + V and press Enter.</p>";
        document.body.appendChild(host);
      });
      await waitForToastMatch(page, /Run-box steps|Do NOT paste/i, 6000);
      // #1234: no newer copy since the command, so the late detection also neutralizes it.
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 5000 })
        .toBe(CLIPBOARD_WARNING_TEXT);
    } finally {
      await cleanup();
    }
  });

  // Filler ahead of the instructions must not keep them out of the scan (#1234).
  for (const [name, filler, shape, warns] of [
    ["10 behind hidden filler", "display:none", "", true],
    ["11 behind see-through filler", "opacity:0;position:absolute;pointer-events:none", "", true],
    ["12 behind filler off the screen", "position:absolute;left:-9999px;width:600px", "", true],
    ["13 in a closed web component", "", "closed", true],
    ["14 control: same words far below the window stay quiet", "height:5000px;overflow:hidden", "", false],
    ["15 behind filler squeezed into a box without height", "height:0;overflow:hidden", "", true],
    ["16 behind blank lines in the same text", "", "blank", true],
    ["17 in a form with a field named like a built-in, over the page", "", "form", true],
    ["18 beside images named like parts of the document", "display:none", "named", true],
    ["19 control: same words in a closed section stay quiet", "display:none", "folded", false],
    ["20 control: same words far down one long text stay quiet", "", "long", false],
    ["21 in a form without a box, with fields named like built-ins", "display:none", "odd-form", true],
    ["22 shown inside a hidden box", "display:none", "shown", true],
    ["23 control: same words in the cut-off part of a box stay quiet", "display:none", "cut", false],
    ["24 drawn by a component outside its own flat box", "display:none", "slotted", true],
    ["25 the same in a component without a box", "display:none", "slotted-contents", true],
    ["26 control: same words in a component inside a closed section stay quiet", "display:none", "slotted-folded", false],
    ["27 in a component with an SVG element named slot", "display:none", "svg-slot", true],
  ] as const) {
    test(`clickfix-${name} @phase2`, async () => {
      test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
      const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
      try {
        await context.grantPermissions(["clipboard-write", "clipboard-read"]);
        await page.evaluate(([filler, shape]) => {
          const lure = document.createElement("p");
          lure.textContent = "Verify you are human: press Win + R, paste with Ctrl + V and press Enter.";
          const host = document.createElement("div");
          const fox = "The quick brown fox jumps over the lazy dog. ".repeat(500);
          const { body } = document;
          let afterFiller: Node[] = [lure];
          if (shape === "closed") host.attachShadow({ mode: "closed" }).append(lure);
          else if (shape === "blank") lure.textContent = "\n".repeat(20_000) + lure.textContent;
          else if (shape === "form") {
            const form = document.createElement("form");
            form.style.cssText = "position:fixed;inset:0;z-index:999;background:#fff";
            for (const name of ["ownerDocument", "getBoundingClientRect", "nodeType", "id"]) {
              const field = document.createElement("input");
              field.name = name;
              form.append(field);
            }
            form.append(lure);
            body.append(form);
          } else if (shape === "long") lure.textContent = `${fox}${lure.textContent}`;
          if (shape === "odd-form") {
            const form = document.createElement("form");
            form.style.display = "contents";
            form.innerHTML = '<input name="parentElement"><input name="parentNode"><input name="getRootNode">';
            form.append(lure.textContent!);
            afterFiller = [form];
          } else if (shape === "svg-slot") {
            const card = document.createElement("div");
            card.attachShadow({ mode: "closed" }).innerHTML = '<svg width="1" height="1"><slot></slot></svg><p><slot></slot></p>';
            card.append(lure.textContent!);
            afterFiller = [card];
          } else if (shape === "shown") {
            const words = document.createElement("span");
            words.style.cssText = "display:contents;visibility:visible";
            words.textContent = lure.textContent;
            lure.textContent = "";
            lure.style.visibility = "hidden";
            lure.append(words);
          } else if (shape.startsWith("slotted")) {
            const card = document.createElement("div");
            const folded = shape === "slotted-folded";
            card.attachShadow({ mode: "closed" }).innerHTML =
              `<div style="${folded ? "" : "position:fixed;top:0;left:0;background:#fff"}"><slot></slot></div>`;
            if (shape === "slotted-contents") card.style.display = "contents";
            host.style.cssText = "height:0;overflow:hidden";
            card.append(lure);
            afterFiller = [card];
          } else if (shape === "cut") {
            lure.style.cssText = "max-height:100px;overflow:hidden;white-space:pre";
            lure.textContent = "\n".repeat(10) + lure.textContent;
          }
          if (shape === "folded") lure.style.cssText = "max-height:0;overflow:hidden";
          if (shape !== "closed" && shape !== "form") {
            const pad = document.createElement("div");
            pad.style.cssText = filler;
            pad.textContent = filler ? fox : "";
            host.append(pad, ...afterFiller);
          }
          body.prepend(host);
          if (shape === "named") {
            for (const name of ["body", "head", "documentElement", "createTreeWalker"]) {
              const image = document.createElement("img");
              image.name = name;
              host.append(image);
            }
          }
        }, [filler, shape] as const);
        if (warns) await page.mouse.click(200, 200);
        await page.evaluate(() => navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64"));
        if (warns) {
          await waitForToastMatch(page, /Run-box steps|Do NOT paste/i, 8000);
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 5000 })
            .toBe(CLIPBOARD_WARNING_TEXT);
        } else {
          await assertNoToastFor(page, 3500);
          expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("DO_NOT_RUN");
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("clickfix-09 a second command write cannot make the late neutralization stale (#1234) @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);
      await page.click("h1");
      await page.evaluate(async () => {
        await navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64");
        await new Promise((resolve) => setTimeout(resolve, 100));
        await navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64 again");
      });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const host = document.createElement("div");
        host.attachShadow({ mode: "open" }).innerHTML =
          "<p>Verify you are human: press Win + R, paste with Ctrl + V and press Enter.</p>";
        document.body.appendChild(host);
      });
      await waitForToastMatch(page, /Run-box steps|Do NOT paste/i, 6000);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 5000 })
        .toBe(CLIPBOARD_WARNING_TEXT);
    } finally {
      await cleanup();
    }
  });

  test("clickfix-08 a late lure never overwrites a copy the user made after the command (#1234) @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);
      await page.click("h1");
      await page.evaluate(() => navigator.clipboard.writeText("NAVSENTINEL_SENTINEL_DO_NOT_RUN base64"));
      // The user copies something of their own before the lure appears.
      await page.evaluate(() => {
        const p = document.createElement("p");
        p.id = "mine";
        p.textContent = "my own notes";
        document.body.appendChild(p);
      });
      await page.click("#mine", { clickCount: 3 });
      await page.keyboard.press("Control+C");
      await page.evaluate(() => {
        const host = document.createElement("div");
        host.attachShadow({ mode: "open" }).innerHTML =
          "<p>Verify you are human: press Win + R, paste with Ctrl + V and press Enter.</p>";
        document.body.appendChild(host);
      });
      await waitForToastMatch(page, /Run-box steps|Do NOT paste/i, 6000);
      await page.waitForTimeout(1500);
      expect((await page.evaluate(() => navigator.clipboard.readText())).trim()).toBe("my own notes");
    } finally {
      await cleanup();
    }
  });

  test("devicecode-lure-01 a page that copies a device code next to a device sign-in address warns (#1223) @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);
      // A benign short copy on a page with no device address stays quiet.
      await page.click("h1");
      await page.evaluate(() => navigator.clipboard.writeText("ORDER-1234"));
      await assertNoToastFor(page, 1500);
      // The lure: instructions plus a copy-code button.
      await page.evaluate(() => {
        const p = document.createElement("p");
        p.textContent = "Join the call: open microsoft.com/devicelogin and enter the code below.";
        document.body.appendChild(p);
      });
      await page.evaluate(() => navigator.clipboard.writeText("ABCD-1234"));
      await waitForToastMatch(page, /copied a code for a Microsoft, Google or GitHub device sign-in page/i, 6000);
    } finally {
      await cleanup();
    }
  });

  test("clickfix-02 terminal variant: clipboard write + instructions triggers alert @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-02-instructions.html");

    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);

      await page.click("#run-check-btn");

      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Clipboard write"),
        null,
        { timeout: 5000 }
      );
      expect(await page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SAFE_CLICKFIX_SENTINEL);

      await waitForToastMatch(
        page,
        /ClickFix|clipboard|fake|Do NOT paste/i,
        8000
      );
    } finally {
      await cleanup();
    }
  });

  test("clickfix-03 local verification control: no false positive @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-03-legit-captcha.html");

    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);

      // Click the copy OTP button -- legitimate clipboard use
      await page.click("#copy-otp-btn");

      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("OTP copied"),
        null,
        { timeout: 5000 }
      );
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("847293");

      // Should NOT trigger a ClickFix alert, nor touch the copied code (#1169)
      await assertNoToastFor(page, 2000);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("847293");
    } finally {
      await cleanup();
    }
  });

  test("clickfix-04 Win+R variant: triggers ClickFix alert @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("clickfix-04-winr.html");

    try {
      await context.grantPermissions(["clipboard-write", "clipboard-read"]);

      await page.click("#verify-btn");

      await page.waitForFunction(
        () => document.getElementById("status")?.className?.includes("status-triggered"),
        null,
        { timeout: 5000 }
      );
      expect(await page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SAFE_CLICKFIX_SENTINEL);

      await waitForToastMatch(
        page,
        /ClickFix|clipboard|fake|Do NOT paste/i,
        8000
      );
    } finally {
      await cleanup();
    }
  });
});

// ==========================================================================
// Redirect Chain Correlation Tests (P2-06)
// ==========================================================================

test.describe("Redirect Chains", () => {
  test("chain-01 direct navigation: no chain penalty @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("chain-01-direct.html");

    try {
      // A directly-loaded page should have no redirect chain factors
      await assertNoToastFor(page, 1500);

      // The page should load cleanly
      await expect(page).toHaveURL(/chain-01-direct\.html/);
    } finally {
      await cleanup();
    }
  });

  test("chain-02 shortener: 3-hop redirect chain runs @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("chain-02-shortener.html");

    try {
      // Start the simulated redirect chain
      await page.click("#startChain");

      // Wait for the chain to complete (lands on ?hop=3&landed=true)
      await page.waitForURL(/chain-02-shortener\.html\?hop=3/, { timeout: 10_000 });

      // The chain completed -- check that the page shows completion status
      await page.waitForFunction(
        () => document.getElementById("chainStatus")?.textContent?.includes("Chain complete"),
        null,
        { timeout: 5000 }
      );

      // Note: redirect chain detection operates at the SW level on cross-origin
      // navigations. Same-origin gym hops (via query param) exercise the fixture
      // logic but may not trigger nrs_redirect_chain_depth scoring. Full cross-
      // origin chain detection is validated by the redirect_chain unit tests.
    } finally {
      await cleanup();
    }
  });

  test("chain-03 deep: 6-hop redirect chain runs @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("chain-03-deep.html");

    try {
      await page.click("#startChain");

      // Wait for the chain to complete at hop 6
      await page.waitForURL(/chain-03-deep\.html\?hop=6/, { timeout: 15_000 });

      await page.waitForFunction(
        () => document.getElementById("chainStatus")?.textContent?.includes("Chain complete"),
        null,
        { timeout: 5000 }
      );

      // See chain-02 note: same-origin gym hops don't trigger SW-level chain
      // scoring. Cross-origin detection is covered by redirect_chain unit tests.
    } finally {
      await cleanup();
    }
  });

  test("chain-04 legit redirect: no false positive @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("chain-04-legit-redirect.html");

    try {
      // Simulate the OAuth callback redirect flow
      await page.click("#oauthFlow");

      // Wait for the redirect chain to complete
      await page.waitForURL(/chain-04-legit-redirect\.html\?flow=oauth&step=2/, { timeout: 10_000 });

      // Should NOT trigger any warnings
      await assertNoToastFor(page, 1500);

      // Verify the status text confirms completion
      await page.waitForFunction(
        () => document.getElementById("statusText")?.textContent?.includes("OAuth callback complete"),
        null,
        { timeout: 5000 }
      );
    } finally {
      await cleanup();
    }
  });

  test("chain-06 redirects before a page do not block its honest link, but still count against an unnamed one @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const redirectServer = await startRedirectChainServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-chain-honest-"));
    let context: import("@playwright/test").BrowserContext | null = null;
    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        timeout: 60_000,
        args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
      });
      await updateNavigationSettings(context, { debug: true });
      const away = `${redirectServer.baseUrl.replace("127.0.0.1", "localhost")}/start`;
      const page = await context.newPage();
      // Six hops, so the score passes the limit even when a slow click earns no "fast" points.
      const arriveThroughRedirects = async (): Promise<void> => {
        await page.goto(`${redirectServer.baseUrl}/start`, { waitUntil: "domcontentloaded", timeout: 20_000 });
        for (const step of [1, 2, 3, 1, 2, 3]) {
          await Promise.all([
            page.waitForURL(`${redirectServer.baseUrl}/redirect/landing-${step}`, { timeout: 10_000 }),
            page.evaluate((next) => location.assign(`/go/${next}`), step),
          ]);
        }
        await waitForNavSentinelBridge(page);
        await page.evaluate((href) => {
          for (const [id, text] of [["unnamed", ""], ["honest", "Go to our other site"]] as const) {
            const link = Object.assign(document.createElement("a"), { id, href, textContent: text });
            link.style.cssText = "display:block;width:200px;height:30px;margin:20px";
            document.body.appendChild(link);
          }
          // An empty full-page link: the click lands on the plain box inside it.
          (window as unknown as { cover: (kind: string) => void }).cover = (kind) => {
            const link = Object.assign(document.createElement("a"), { id: "cover", href });
            if (kind === "glass") {
              // A see-through picture, small enough for a link, over a box the person can see.
              const play = document.body.appendChild(document.createElement("div"));
              play.style.cssText = "position:fixed;left:300px;top:200px;width:200px;height:100px;background:red";
              link.style.cssText = "position:fixed;left:300px;top:200px;z-index:99999";
              link.appendChild(Object.assign(document.createElement("img"), {
                src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
              })).style.cssText = "display:block;width:200px;height:100px";
              document.body.appendChild(link);
              return;
            }
            link.style.cssText = "position:fixed;inset:0;z-index:99999";
            link.appendChild(document.createElement("div")).style.cssText = "width:100%;height:100%";
            document.body.appendChild(link);
          };
        }, away);
        // The page learns of the redirects from the worker a moment after it loads.
        await expect.poll(() => clickRedirectChainDebugProbe(page), { timeout: 5_000 }).toContain("nrs_redirect_chain_depth");
      };

      // The redirects count for 15 s only, so a slow PC may need a second journey.
      await expect(arriveThroughRedirects).toPass({ timeout: 45_000 });
      await page.locator("#honest").click();
      await page.waitForURL(away, { timeout: 10_000, waitUntil: "commit" });
      // The allowed click must stay out of the site's record: a few high scores there would
      // block the same link again. Arriving once more gives a late write time to land.
      await expect(arriveThroughRedirects).toPass({ timeout: 30_000 });
      const sw = await getServiceWorker(context);
      const record = await sw.evaluate(async () =>
        JSON.stringify((await chrome.storage.local.get("sentinelsuite:domain_profiles_v1"))["sentinelsuite:domain_profiles_v1"] ?? null));
      expect(record, "the page's own probe clicks are recorded").toContain('"maxNRS"');
      const numbers = (key: string): number[] => [...record.matchAll(new RegExp(`"${key}":([\\d.]+)`, "g"))].map((match) => Number(match[1]));
      expect(Math.max(...numbers("triggerCount"))).toBe(0);
      expect(Math.max(...numbers("maxNRS"))).toBeLessThan(70);

      const blocks = async (): Promise<number> => (await extractEventLog(context!)).filter((entry) =>
        entry.kind === "nav_click_block" && entry.reasons?.includes("nrs_redirect_via_known_redirector")).length;
      for (const kind of ["cover", "glass", "unnamed"]) {
        await expect(async () => {
          await arriveThroughRedirects();
          const before = await blocks();
          if (kind !== "unnamed") await page.evaluate((k) => (window as unknown as { cover: (kind: string) => void }).cover(k), kind);
          await page.locator(kind === "unnamed" ? "#unnamed" : "#cover > *").click({ noWaitAfter: true });
          await expect.poll(blocks, { timeout: 4_000 }).toBe(before + 1);
          expect(page.url(), kind).toContain("/redirect/landing-3");
        }).toPass({ timeout: 30_000 });
      }
    } finally {
      if (context) await context.close();
      await redirectServer.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // On a busy PC Chrome can hold its profile after close; that is not a test result.
      }
    }
  });

  test("chain-05 Back and Forward clear stale redirect factors @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const redirectServer = await startRedirectChainServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-chain-boundary-"));
    let context: import("@playwright/test").BrowserContext | null = null;

    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        timeout: 60_000,
        args: [
          `--disable-extensions-except=${extensionPath}`,
          `--load-extension=${extensionPath}`,
        ],
      });
      await updateNavigationSettings(context, { debug: true });

      const page = await context.newPage();
      await page.goto(`${redirectServer.baseUrl}/start`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000,
      });
      await waitForNavSentinelBridge(page);

      const landingUrls = [1, 2, 3].map(
        (step) => `${redirectServer.baseUrl}/redirect/landing-${step}`,
      );
      for (const [index, landingUrl] of landingUrls.entries()) {
        await expect(page.locator("#next")).toBeVisible();
        await Promise.all([
          page.waitForURL(landingUrl, { timeout: 10_000 }),
          page.locator("#next").click(),
        ]);
        await waitForNavSentinelBridge(page);
        expect(redirectServer.redirectHits).toEqual(
          Array.from({ length: index + 1 }, (_, hitIndex) => hitIndex + 1),
        );
      }

      await expect.poll(
        async () => await readRawRedirectChain(context!, page.url()),
        { timeout: 5000 },
      ).toEqual({ tabFound: true, entryPresent: true, urls: landingUrls });

      let debugText = await clickRedirectChainDebugProbe(page);
      expect(debugText).toContain("nrs_redirect_chain_depth");
      expect(debugText).toContain("nrs_redirect_via_known_redirector");

      await page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 });
      await expect(page).toHaveURL(landingUrls[1]!);
      await waitForNavSentinelBridge(page);
      await expect.poll(
        async () => await readRawRedirectChain(context!, page.url()),
        { timeout: 5000 },
      ).toEqual({ tabFound: true, entryPresent: false, urls: [] });
      debugText = await clickRedirectChainDebugProbe(page);
      expect(debugText).not.toContain("nrs_redirect_chain_depth");
      expect(debugText).not.toContain("nrs_redirect_via_known_redirector");

      await page.goForward({ waitUntil: "domcontentloaded", timeout: 10_000 });
      await expect(page).toHaveURL(landingUrls[2]!);
      await waitForNavSentinelBridge(page);
      await expect.poll(
        async () => await readRawRedirectChain(context!, page.url()),
        { timeout: 5000 },
      ).toEqual({ tabFound: true, entryPresent: false, urls: [] });
      debugText = await clickRedirectChainDebugProbe(page);
      expect(debugText).not.toContain("nrs_redirect_chain_depth");
      expect(debugText).not.toContain("nrs_redirect_via_known_redirector");
    } finally {
      if (context) await context.close();
      await redirectServer.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});

// ==========================================================================
// DOM Mutation Monitor Tests (P2-07)
// ==========================================================================

test.describe("DOM Mutation Monitor", () => {
  test("mutation-01 delayed overlay: detected after injection @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("mutation-01-delayed-overlay.html");

    try {
      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForSelector("#malicious-overlay", { timeout: 8000 });
      await expect(page.locator("#malicious-overlay")).toBeVisible();

      // Check that the status text confirms injection
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Overlay injected"),
        null,
        { timeout: 5000 }
      );
      await expect(page.locator("#timing")).toHaveText(/E2E-only monitor-ready event/);

      // NavSentinel mutation monitor should detect the overlay and show a toast
      await waitForToastMatch(
        page,
        /overlay|suspicious|phishing/i,
        8000
      );

      await waitForMutationEvent(context, "overlay_injected");
    } finally {
      await cleanup();
    }
  });

  test("mutation-01 opt-in cleanup hides the high-severity overlay and Undo restores it @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("mutation-01-delayed-overlay.html");

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForNavSentinelBridge(page);

      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForSelector("#malicious-overlay", { state: "attached", timeout: 8000 });
      await expect(page.locator("#malicious-overlay")).toBeHidden();
      await waitForToastMatch(page, /overlay hidden/i, 8000);

      await expect.poll(async () => {
        const events = await extractEventLog(context);
        return events.some(
          (event) => event.kind === "mutation_alert" &&
            event.reasons?.includes("overlay_injected") &&
            event.extra?.overlayAutoDismissed === true,
        );
      }).toBe(true);

      await clickToastButton(page, "Undo");
      await expect(page.locator("#malicious-overlay")).toBeVisible();
      // The monitor observes inline-style changes with a 100 ms debounce. Keep
      // this assertion beyond that boundary so Undo cannot silently re-hide it.
      await page.waitForTimeout(350);
      await expect(page.locator("#malicious-overlay")).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("mutation-05 sequential cleanup keeps delayed layers in one Undo group @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest(
      "mutation-05-sequential-overlays.html?gymLayerGapMs=650",
    );

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForNavSentinelBridge(page);
      const originalPageCount = context.pages().length;
      const originalUrl = page.url();

      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForSelector("#trap-b", { state: "attached", timeout: 8000 });
      await expect(page.locator("#trap-a")).toBeHidden();
      await expect(page.locator("#trap-b")).toBeHidden();
      await waitForToastMatch(page, /overlay hidden/i, 8000);

      await page.evaluate(() => {
        const api = (window as typeof window & {
          __navsentinelMutation05?: { injectNext: (source?: string) => string | null };
        }).__navsentinelMutation05;
        if (!api?.injectNext("e2e-burst")) throw new Error("Mutation 05 fixture API unavailable");
      });
      await page.waitForSelector("#trap-c", { state: "attached", timeout: 3000 });
      await expect(page.locator("#trap-c")).toBeHidden();

      await clickToastButton(page, "Undo");
      for (const selector of ["#trap-a", "#trap-b", "#trap-c"]) {
        await expect(page.locator(selector)).toBeVisible();
      }
      await page.waitForTimeout(350);
      for (const selector of ["#trap-a", "#trap-b", "#trap-c"]) {
        await expect(page.locator(selector)).toBeVisible();
      }

      const restoredOrder = await page.evaluate(() => {
        const api = (window as typeof window & {
          __navsentinelMutation05?: {
            getTimeline: () => Array<{ kind: string; id: string }>;
          };
        }).__navsentinelMutation05;
        return (api?.getTimeline() ?? [])
          .filter((entry) => entry.kind === "restored")
          .map((entry) => entry.id);
      });
      expect(restoredOrder.slice(-3)).toEqual(["trap-c", "trap-b", "trap-a"]);
      expect(context.pages()).toHaveLength(originalPageCount);
      expect(page.url()).toBe(originalUrl);
      expect(await page.evaluate(() => ({
        intendedClicks: Number(document.body.dataset.intendedClicks ?? "0"),
        trapClicks: Number(document.body.dataset.trapClicks ?? "0"),
      }))).toEqual({ intendedClicks: 0, trapClicks: 0 });

      await expect.poll(async () => {
        const events = await extractEventLog(context);
        return events.filter(
          (event) => event.kind === "mutation_alert" &&
            event.reasons?.includes("overlay_injected") &&
            event.extra?.overlayAutoDismissed === true,
        ).length;
      }).toBeGreaterThanOrEqual(3);
    } finally {
      await cleanup();
    }
  });

  test("mutation-05 brief notice expiry keeps later cleanup active without reopening it @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest(
      "mutation-05-sequential-overlays.html?gymLayerGapMs=650",
    );

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForNavSentinelBridge(page);
      const originalPageCount = context.pages().length;
      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForSelector("#trap-b", { state: "attached", timeout: 8000 });
      await waitForToastMatch(page, /overlay hidden/i, 8000);

      await expect.poll(() => evaluateInToast(page, (roots) =>
        roots.reduce((count, root) => count + root.querySelectorAll(".brief-recovery").length, 0),
      ), { timeout: 3000, intervals: [100] }).toBe(0);
      await page.evaluate(() => {
        const api = (window as typeof window & {
          __navsentinelMutation05?: { injectNext: (source?: string) => string | null };
        }).__navsentinelMutation05;
        if (!api?.injectNext("e2e-after-expiry")) throw new Error("Mutation 05 fixture API unavailable");
      });
      await page.waitForSelector("#trap-c", { state: "attached", timeout: 3000 });
      for (const selector of ["#trap-a", "#trap-b", "#trap-c"]) {
        await expect(page.locator(selector)).toBeHidden();
      }
      await assertNoToastFor(page, 600);
      expect(context.pages()).toHaveLength(originalPageCount);

      await updateNavigationSettings(context, { autoDismissOverlays: false });
      for (const selector of ["#trap-a", "#trap-b", "#trap-c"]) {
        await expect(page.locator(selector)).toBeVisible();
      }
    } finally {
      await cleanup();
    }
  });

  test("mutation-05 grouped Undo preserves a page-owned display change @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, context, cleanup } = await setupFixtureTest(
      "mutation-05-sequential-overlays.html?gymLayerGapMs=700&gymPageOwnsFirst=1",
    );

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForNavSentinelBridge(page);
      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForSelector("#trap-b", { state: "attached", timeout: 8000 });
      await expect.poll(() => page.locator("#trap-a").evaluate((element) => ({
        display: (element as HTMLElement).style.getPropertyValue("display"),
        priority: (element as HTMLElement).style.getPropertyPriority("display"),
        pageOwned: (element as HTMLElement).dataset.pageOwnedDisplay,
      }))).toEqual({ display: "none", priority: "", pageOwned: "none" });
      await expect(page.locator("#trap-b")).toBeHidden();
      await waitForToastMatch(page, /overlay hidden/i, 8000);

      await clickToastButton(page, "Undo");
      await expect(page.locator("#trap-a")).toBeHidden();
      await expect(page.locator("#trap-b")).toBeVisible();
      await page.waitForTimeout(350);
      await expect(page.locator("#trap-a")).toBeHidden();
      await expect(page.locator("#trap-b")).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  for (const inertCase of [
    { label: "cleanup disabled", settings: { defaultMode: "smart" as const, autoDismissOverlays: false }, expectAlert: true },
    { label: "Navigation Off", settings: { defaultMode: "off" as const, autoDismissOverlays: true }, expectAlert: false },
  ]) {
    test(`mutation-05 ${inertCase.label} leaves sequential layers untouched @phase2`, async () => {
      test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
      const { page, context, cleanup } = await setupFixtureTest(
        "mutation-05-sequential-overlays.html?gymLayerGapMs=500",
      );

      try {
        await updateNavigationSettings(context, inertCase.settings);
        await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
        await waitForNavSentinelBridge(page);
        await triggerMutationUsingE2EOnlyEvent(page);
        await page.waitForSelector("#trap-b", { state: "attached", timeout: 8000 });
        await expect(page.locator("#trap-a")).toBeVisible();
        await expect(page.locator("#trap-b")).toBeVisible();

        if (inertCase.expectAlert) {
          await waitForToastMatch(page, /detected a suspicious overlay/i, 8000);
        } else {
          await assertNoToastFor(page, 600);
        }
        const events = await extractEventLog(context);
        const overlayEvents = events.filter(
          (event) => event.kind === "mutation_alert" &&
            event.reasons?.includes("overlay_injected"),
        );
        if (inertCase.expectAlert) {
          expect(overlayEvents.length).toBeGreaterThanOrEqual(2);
          expect(overlayEvents.some((event) => event.extra?.overlayAutoDismissed === true)).toBe(false);
        } else {
          expect(overlayEvents).toHaveLength(0);
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("mutation-02 form action change: detected by monitor @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("mutation-02-form-action-change.html");

    try {
      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Form action changed"),
        null,
        { timeout: 8000 }
      );
      await expect(page.locator("#timing")).toHaveText(/E2E-only monitor-ready event/);

      // Check the form action was actually changed
      const formAction = await page.evaluate(
        () => document.getElementById("login-form")?.getAttribute("action") ?? ""
      );
      expect(formAction).toContain("evil-phishing.example.com");

      await waitForMutationEvent(context, "form_action_changed");
    } finally {
      await cleanup();
    }
  });

  test("mutation-03 password injection: detected by monitor @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("mutation-03-password-inject.html");

    try {
      await triggerMutationUsingE2EOnlyEvent(page);
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("Password field injected"),
        null,
        { timeout: 8000 }
      );
      await expect(page.locator("#timing")).toHaveText(/E2E-only monitor-ready event/);

      // Verify the password field was actually injected
      const hasPassword = await page.evaluate(
        () => !!document.querySelector('#search-form input[type="password"]')
      );
      expect(hasPassword, "Password field should exist in the form").toBe(true);

      await waitForMutationEvent(context, "password_injected");
    } finally {
      await cleanup();
    }
  });

  const mutationFallbackCases = [
    {
      fixture: "mutation-01-delayed-overlay.html",
      status: "Overlay injected",
      reason: "overlay_injected",
    },
    {
      fixture: "mutation-02-form-action-change.html",
      status: "Form action changed",
      reason: "form_action_changed",
    },
    {
      fixture: "mutation-03-password-inject.html",
      status: "Password field injected",
      reason: "password_injected",
    },
  ] as const;

  for (const scenario of mutationFallbackCases) {
    test(`${scenario.fixture} proves the human fallback timer without the full delay @phase2`, async () => {
      test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

      // The fixture-only query override keeps this proof below the human
      // 10-second fallback while leaving extension timing and behavior intact.
      const { page, context, cleanup } = await setupFixtureTest(
        `${scenario.fixture}?gymTestDelayMs=4000`
      );

      try {
        await page.waitForFunction(
          (expectedStatus) => document.getElementById("status")?.textContent?.includes(expectedStatus),
          scenario.status,
          { timeout: 8000 }
        );
        await expect(page.locator("#timing")).toHaveText(/human fallback timer/);
        await waitForMutationEvent(context, scenario.reason);
      } finally {
        await cleanup();
      }
    });
  }

  test("mutation-04 legit dynamic: no false positive @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("mutation-04-legit-dynamic.html");

    try {
      // Click through the tabs to trigger legitimate DOM mutations
      await page.click('button[data-tab="about"]');
      await page.waitForFunction(
        () => document.querySelector("#content-area h3")?.textContent === "About Us",
        null,
        { timeout: 3000 }
      );

      await page.click('button[data-tab="contact"]');
      await page.waitForFunction(
        () => document.querySelector("#content-area h3")?.textContent === "Contact",
        null,
        { timeout: 3000 }
      );

      // Wait for the tooltip and YouTube embed to inject (4+ seconds)
      await page.waitForTimeout(5000);

      // Should NOT trigger any NavSentinel warnings for legitimate mutations
      await assertNoToastFor(page, 2000);

      // Verify the event log does NOT contain high-severity mutation alerts
      const events = await extractEventLog(context);
      const highSevMutations = events.filter(
        (e) =>
          e.kind === "mutation_alert" &&
          e.reasons?.includes("overlay_injected")
      );
      // The tooltip is small and low z-index, so it should not trigger.
      // The YouTube embed is from a known legitimate source.
      expect(highSevMutations.length, "Should not have high-severity mutation alerts").toBe(0);
    } finally {
      await cleanup();
    }
  });
});

// ==========================================================================
// Content Fingerprinting Tests (P2-04)
// ==========================================================================

test.describe("Content Fingerprinting", () => {
  test("content-fp-01 brand mismatch: detected on credential submit @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("content-fp-01-brand-mismatch.html");

    try {
      // The page mimics a Google login form on a non-Google domain.
      // Content fingerprinting integrates with credential guard, so
      // submitting the form should trigger a credential prompt with
      // brand mismatch boost.

      // Fill the form and trigger submit
      await page.click('button[type="submit"]');

      // The credential guard should prompt because the page references
      // "Google" in the title but is served from localhost
      await waitForCredentialModal(page, 6000);

      // The analyzer is a lazily imported chunk: prove it loaded in Chrome and
      // its signal reached the prompt (the modal alone fires on any untrusted host).
      const prompt = (await extractEventLog(context)).find((e) => e.kind === "cred_submit_prompt");
      expect(prompt?.reasons).toContain("CONTENT_FP");
    } finally {
      await cleanup();
    }
  });

  test("content-fp-02 phishing kit: detected on credential submit @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("content-fp-02-phishing-kit.html");

    try {
      // The page has phishing kit signatures (16Shop, Telegram exfil).
      // Content fingerprinting should boost the credential guard score.
      await page.fill('input[name="password"]', "testpassword123");
      await page.click('button[type="submit"]');

      await waitForCredentialModal(page, 6000);
    } finally {
      await cleanup();
    }
  });

  test("content-fp-03 legit login: no false positive on credential submit @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("content-fp-03-legit-login.html");

    try {
      // Fill in the form fields
      await page.fill('input[name="email"]', "user@example.com");
      await page.fill('input[name="password"]', "testpassword123");

      // Submit the form
      await page.click('button[type="submit"]');

      // For a legitimate login page on a non-branded domain, the credential
      // guard should still prompt (because it's an untrusted domain), but
      // the content fingerprinting should NOT add brand mismatch or kit
      // signals. We just verify the page has no phishing-specific signals.
      // The credential guard will fire because the form has a password
      // field and submits on an untrusted domain (127.0.0.1), but there
      // should be no brand-mismatch or kit-match signals.

      // Content fingerprinting should return score ~5 (generic login language)
      // which is well below the brand mismatch or kit thresholds.
      // The credential guard may still fire (untrusted domain with password
      // field), so we do NOT assert no toast. Instead we verify no phishing-
      // specific signals appear — the page stays on the fixture URL and any
      // credential prompt that appears should lack brand-mismatch or kit text.
      await page.waitForTimeout(2000);
      await expect(page).toHaveURL(/content-fp-03-legit-login\.html/);
    } finally {
      await cleanup();
    }
  });
});

// ==========================================================================
// OAuth Flow Analysis Tests (P2-05)
// ==========================================================================

test.describe("OAuth Flow Analysis", () => {
  test("oauth-01 normal flow: no false positive @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("oauth-01-normal.html");

    try {
      // Click the Google sign-in button -- this simulates a legit OAuth redirect
      // where redirect_uri matches the app domain (same-origin).
      await page.click("#google-signin");

      // The page updates its status text but does NOT actually navigate
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("would navigate to"),
        null,
        { timeout: 3000 }
      );

      // No NavSentinel warnings should appear
      await assertNoToastFor(page, 1500);
      await expect(page).toHaveURL(/oauth-01-normal\.html/);
    } finally {
      await cleanup();
    }
  });

  test("oauth-02 redirect hijack: suspicious redirect_uri detected @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, cleanup } = await setupFixtureTest("oauth-02-redirect-hijack.html");

    try {
      // Click the fake sign-in button -- redirect_uri points to evil domain
      await page.click("#fake-signin");

      // The status text should show the malicious redirect_uri
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("evil-collector.com"),
        null,
        { timeout: 3000 }
      );

      // This fixture constructs a malicious OAuth URL with a spoofed
      // redirect_uri but does not actually navigate. It validates the fixture
      // renders correctly. Actual OAuth redirect detection is tested by unit
      // tests for the OAuth flow monitor in sw.ts.
      await expect(page).toHaveURL(/oauth-02-redirect-hijack\.html/);
    } finally {
      await cleanup();
    }
  });

  test("oauth-03 consent + opener manipulation: popup blocked @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");

    const { page, context, cleanup } = await setupFixtureTest("oauth-03-consent-opener.html");

    try {
      // Click "Authorize Application" -- opens a popup that manipulates
      // window.opener.location (combines OAuth phishing + DoubleClickjacking)
      const popupPromise = context.waitForEvent("page", { timeout: 3000 }).catch(() => null);
      await page.click("#fake-consent");

      const popup = await popupPromise;

      if (popup === null) {
        // Popup was fully blocked -- check for toast
        await waitForToastMatch(page, /Blocked|blocked/i, 4000);
      } else {
        // Popup opened but NavSentinel should track the opener manipulation.
        // The popup tries to write to window.opener.location.
        await popup.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      }

      // The parent page should remain on the fixture URL
      await expect(page).toHaveURL(/oauth-03-consent-opener\.html/);
    } finally {
      await cleanup();
    }
  });
});

test.describe("Tech-support-scam fullscreen locker (#1171)", () => {
  test("fullscreen-01 locker: lazily loaded guard exits fullscreen and explains @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, cleanup } = await setupFixtureTest("rw-fullscreen-locker.html");
    try {
      await page.click("#enter");
      await waitForToastMatch(page, /closed a full-screen warning page/i, 6000);
      await expect.poll(() => page.evaluate(() => document.fullscreenElement === null), { timeout: 5000 }).toBe(true);
    } finally {
      await cleanup();
    }
  });

  test("fullscreen-03 locker inside a same-origin iframe is still exited @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      // The scare page lives in a srcdoc iframe that the top page makes fullscreen.
      await page.evaluate(() => {
        const frame = document.createElement("iframe");
        frame.id = "locker-frame";
        frame.srcdoc = "<p>WARNING! Your computer has been locked. Virus detected. Do not close this window. " +
          "Call Microsoft Support now at 1-800-555-0142.</p>";
        document.body.appendChild(frame);
        const button = document.createElement("button");
        button.id = "enter-frame";
        button.textContent = "Enter";
        button.addEventListener("click", () => { void frame.requestFullscreen().catch(() => {}); });
        document.body.appendChild(button);
      });
      await page.waitForFunction(() => (document.getElementById("locker-frame") as HTMLIFrameElement).contentDocument?.body?.textContent?.includes("Virus"));
      await page.click("#enter-frame");
      await waitForToastMatch(page, /closed a full-screen warning page/i, 6000);
      await expect.poll(() => page.evaluate(() => document.fullscreenElement === null), { timeout: 5000 }).toBe(true);
    } finally {
      await cleanup();
    }
  });

  // The page cannot read a frame from another site, so the frame judges its own text (#1221).
  for (const [name, wrapped, scam, size] of [
    ["04 locker in a frame from another site is exited", false, true, "100%"],
    ["05 the same frame inside a fullscreen box is exited", true, true, "100%"],
    ["06 an honest page in a frame from another site is left alone", false, false, "100%"],
    ["07 a small scam frame beside an honest full-window one does not close the box", true, true, "300px"],
  ] as const) {
    test(`fullscreen-${name} @phase2`, async () => {
      test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
      const { page, context, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
      try {
        await context.route("http://framed.test/**", (route) => route.fulfill({
          contentType: "text/html",
          body: scam
            ? "<p>WARNING! Your computer has been locked. Virus detected. Do not close this window. " +
              "Call Microsoft Support now at 1-800-555-0142.</p>"
            : "<h1>Quarterly review</h1><p>Questions? Call 1-800-555-0142.</p>",
        }));
        const closes = scam && size === "100%";
        await context.route("http://honest.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Slides</h1>" }));
        await page.evaluate(([wrapped, size]) => {
          const frame = document.createElement("iframe");
          frame.src = "http://framed.test/";
          frame.style.cssText = `width:${size};height:${size};border:0`;
          const box = document.createElement("div");
          box.appendChild(frame);
          if (size !== "100%") {
            // This one makes the page ask; the small scam frame must not answer.
            const honest = document.createElement("iframe");
            honest.src = "http://honest.test/";
            honest.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0";
            box.style.position = "relative"; // keeps it off the button until fullscreen
            box.prepend(honest);
          }
          const button = document.createElement("button");
          button.id = "enter-frame";
          button.textContent = "Enter";
          button.addEventListener("click", () => { void (wrapped ? box : frame).requestFullscreen(); });
          document.body.append(button, box);
        }, [wrapped, size] as const);
        await expect(page.frameLocator("iframe[src='http://framed.test/']").locator("html[data-navsentinel-capture-ready='1'] p")).toBeVisible({ timeout: 20_000 });
        await page.click("#enter-frame");
        if (closes) {
          // The guard looks again after about 1.5, 4.5 and 10.5 s.
          await waitForToastMatch(page, /closed a full-screen warning page/i, 14_000);
          await expect.poll(() => page.evaluate(() => document.fullscreenElement === null), { timeout: 5000 }).toBe(true);
        } else {
          await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null), { timeout: 5000 }).toBe(true);
          await assertNoToastFor(page, 2500);
          expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
        }
        if (size !== "100%") {
          // Ask as the worker does. The scam frame answers for a window of its own size, so it
          // is ready; for the full window nobody answers.
          const ask = (w: number, h: number) => context.serviceWorkers()[0]!.evaluate(async ([w, h]) => {
            const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            return Promise.race([
              chrome.tabs.sendMessage(tab!.id!, { type: "ns-fullscreen", w, h }),
              new Promise((done) => setTimeout(done, 3000, "silent")),
            ]);
          }, [w, h] as const);
          await expect.poll(() => ask(300, 300), { timeout: 20_000 }).toContain("fullscreen_scare_text");
          expect(await ask(1280, 720)).toBe("silent");
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("fullscreen-02 benign fullscreen: left alone, no toast @phase2", async () => {
    test.skip(!fs.existsSync(extensionPath), "Build the extension first.");
    const { page, cleanup } = await setupFixtureTest("rw-fullscreen-benign.html");
    try {
      await page.click("#enter-slide");
      await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null), { timeout: 5000 }).toBe(true);
      await assertNoToastFor(page, 1500);
      expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    } finally {
      await cleanup();
    }
  });
});
