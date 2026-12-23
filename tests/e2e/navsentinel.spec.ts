import { test, expect, chromium } from "@playwright/test";
import { randomUUID } from "node:crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { EVENT_LOG_KEY, type EventLogEntry } from "../../extension/src/shared/storage";
import { isJournalReasonCode } from "../../extension/src/evidence/evidence_reasons";
import {
  assertNoToastFor,
  clickToastButton,
  dismissOnboarding,
  getGymBaseUrl,
  getServiceWorker,
  readToastText,
  updateNavigationSettings,
  waitForNavSentinelBridge,
  waitForToast,
  waitForToastMatch,
  waitForToastText
} from "./extension_test_utils";
import { startProvingGroundFakeSinkForHost } from "./proving_ground_fake_sink";
import { installFixtureTargetBootstrap } from "./local_fixture_target_bootstrap";
import { installDeferredPointerdownNavigation } from "./pointerdown-authority.fixture";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(__dirname, "..", "..", "extension", "dist");
const gymRoot = path.resolve(__dirname, "..", "..", "gym");

test.setTimeout(120_000);

function startRwHarmSink(scenarioId: string, targetId: string) {
  return startProvingGroundFakeSinkForHost("127.0.0.2", {
    runId: randomUUID(),
    scenarioId,
    allowedRoles: ["attack"],
    allowedConsequences: ["wrong-target-navigation"],
    targetAuthorities: [{
      id: targetId,
      role: "attack",
      consequence: "wrong-target-navigation",
      maxUses: 1,
    }],
  });
}

test("Level 1 blocks new tabs @smoke", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      // Chrome 159 drops a click made before a new page's first paint; see toast-input-fence.spec.ts.
      await page.waitForFunction(() => performance.getEntriesByType("paint").length > 0);

      const serviceWorker = await getServiceWorker(context);
      await serviceWorker.evaluate(async (eventLogKey) => {
        await chrome.storage.local.set({ [eventLogKey]: [] });
      }, EVENT_LOG_KEY);

      const play = page.locator("#play");
      const box = await play.boundingBox();
      expect(box, "#play button should be visible").toBeTruthy();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      await waitForToastText(page, "Blocked new tab", 3000);

      await expect.poll(
        () => serviceWorker.evaluate(async (eventLogKey) => {
          const stored = await chrome.storage.local.get(eventLogKey);
          const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
          return events
            .map((entry: { kind?: unknown }) => entry?.kind)
            .filter((kind): kind is string => typeof kind === "string");
        }, EVENT_LOG_KEY),
        { timeout: 3000 }
      ).toContain("nav_blank_prompt");

      // The held row journals the scorer codes behind it, each explainable in the
      // Protection Center (#867).
      const blankReasons = await serviceWorker.evaluate(async (eventLogKey) => {
        const stored = await chrome.storage.local.get(eventLogKey);
        const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
        const entry = events.find((event: { kind?: unknown }) => event?.kind === "nav_blank_prompt") as { reasons?: unknown } | undefined;
        return Array.isArray(entry?.reasons) ? entry.reasons.map(String) : [];
      }, EVENT_LOG_KEY);
      expect(blankReasons.length, "nav_blank_prompt stores its reason codes").toBeGreaterThan(0);
      expect(blankReasons.filter((code) => !isJournalReasonCode(code)), "every stored code has journal text").toEqual([]);

      // The rejected click is a loud decision only. A later asynchronous write
      // must not misclassify the same action as an allowed navigation (#252).
      await page.waitForTimeout(1200);
      const blockedKinds = await serviceWorker.evaluate(async (eventLogKey) => {
        const stored = await chrome.storage.local.get(eventLogKey);
        const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
        return events
          .map((entry: { kind?: unknown }) => entry?.kind)
          .filter((kind): kind is string => typeof kind === "string");
      }, EVENT_LOG_KEY);
      expect(blockedKinds).not.toContain("nav_silent_allow");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Cross-host child events retain the top-level page attribution #539 @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/index.html?ai539=top`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      const childUrl = new URL("/level1-basic-opacity.html?ai539=child", baseUrl);
      childUrl.hostname = "localhost";
      const childUrlString = childUrl.href;
      await page.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.id = "ai539-child-frame";
        frame.src = src;
        frame.style.cssText =
          "position:fixed;left:24px;top:160px;width:520px;height:360px;z-index:2147483647;border:1px solid #777";
        document.body.appendChild(frame);
      }, childUrlString);

      const child = page.frames().find((frame) => frame.url() === childUrlString) ??
        await page.waitForEvent("framenavigated", {
          predicate: (frame) => frame.url() === childUrlString,
          timeout: 10_000
        });
      await child.waitForFunction(
        () =>
          document.documentElement.getAttribute("data-navsentinel-capture-ready") === "1" &&
          document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1",
        null,
        { timeout: 15_000 }
      );

      const serviceWorker = await getServiceWorker(context);
      // Clear only after both top and child bridges are ready, so startup writes
      // cannot race the event under test.
      await serviceWorker.evaluate(async (eventLogKey) => {
        await chrome.storage.local.set({ [eventLogKey]: [] });
      }, EVENT_LOG_KEY);

      // The fixture's transparent trap covers #play. A real mouse input at the
      // trusted button coordinates therefore exercises the same intercepted
      // click path as a user click while keeping the child sender frame alive.
      const play = child.locator("#play");
      const box = await play.boundingBox();
      expect(box, "Expected the child-frame #play button to be visible").toBeTruthy();
      // Enter the child frame before pressing: a direct click on this main-frame
      // coordinate did not deliver pointer input to the child in branded Chrome.
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      await expect.poll(
        () => serviceWorker.evaluate(async (eventLogKey) => {
          const stored = await chrome.storage.local.get(eventLogKey);
          const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
          return events.find((entry: { kind?: unknown }) => entry?.kind === "nav_blank_prompt") ?? null;
        }, EVENT_LOG_KEY),
        { timeout: 5_000 }
      ).toMatchObject({
        site: "localhost",
        pageSite: "127.0.0.1"
      });
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 2 moving target overlay blocks the hidden new tab @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level2-moving-target.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const realBtn = page.locator("#realBtn");
      const box = await realBtn.boundingBox();
      expect(box, "#realBtn should be visible").toBeTruthy();

      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.waitForTimeout(100);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      const popup = await popupPromise;
      expect(popup, "Expected the hidden overlay new tab to be blocked").toBeNull();
      await waitForToastText(page, "Blocked new tab", 3000);
      await expect(page).toHaveURL(/level2-moving-target\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 3 instant injection blocks the injected trap path @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level3-instant-injection.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.click("#target");

      const popup = await popupPromise;
      expect(popup, "Expected the injected trap new tab to be blocked").toBeNull();
      await waitForToast(
        page,
        (roots) => {
          const text = roots[0]?.querySelector(".body")?.textContent ?? "";
          return (
            text.includes("Blocked new tab") ||
            text.includes("blocked a suspicious new tab") ||
            text.includes("blocked a deceptive click")
          );
        },
        undefined,
        3000
      );
      await expect(page).toHaveURL(/level3-instant-injection\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 4 visual mimicry blocks the disguised download new tab @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level4-visual-mimicry.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.click(".download");

      const popup = await popupPromise;
      expect(popup, "Expected the disguised download new tab to be blocked").toBeNull();
      await waitForToastText(page, "Blocked new tab", 3000);
      await expect(page).toHaveURL(/level4-visual-mimicry\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 10 delayed form submit prompts @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level10-redirects-and-forms.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const bridgeReady = await page.evaluate(
        () => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1"
      );
      expect(bridgeReady, "Expected bridge to be ready (patches applied)").toBe(true);

      const patchDescriptors = await page.evaluate(() => {
        const own = Object.getOwnPropertyDescriptor(window, "open");
        const proto = Object.getOwnPropertyDescriptor(Window.prototype, "open");
        return {
          ownWritable: own?.writable === true,
          ownConfigurable: own?.configurable === true,
          addedProtoSlot: proto !== undefined,
        };
      });
      expect(
        patchDescriptors,
        "Expected window.open patches to remain wrappable without weakening the runtime gate"
      ).toEqual({
        ownWritable: true,
        ownConfigurable: true,
        addedProtoSlot: false,
      });

      await page.click("#submitDelayed");
      await page.waitForTimeout(2600);
      await waitForToastText(page, "Blocked form submit", 4000);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 12 delayed same-tab navigation does not roll back a legitimate click @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level12-slow-same-tab-link.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const serviceWorker = await getServiceWorker(context);
      const expectedHost = new URL(baseUrl).hostname;
      await serviceWorker.evaluate(async (eventLogKey) => {
        await chrome.storage.local.set({ [eventLogKey]: [] });
      }, EVENT_LOG_KEY);

      await page.evaluate(() => {
        const controls = document.createElement("div");
        controls.innerHTML = `
          <a id="silentFragment" href="#silent-section">Fragment only</a>
          <button id="silentButton" type="button">Plain button</button>
          <a id="silentMail" href="mailto:test@example.invalid">Email link</a>
          <div id="silent-section">Fragment destination</div>
        `;
        document.body.appendChild(controls);
        document.getElementById("silentMail")?.addEventListener("click", (event) => {
          event.preventDefault();
        });
      });

      await page.click("#silentFragment");
      await page.click("#silentButton");
      await page.click("#silentMail");
      await page.waitForTimeout(1200);

      const preNavigationSilentCount = await serviceWorker.evaluate(async (eventLogKey) => {
        const stored = await chrome.storage.local.get(eventLogKey);
        const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
        return events.filter((entry: { kind?: unknown }) => entry?.kind === "nav_silent_allow").length;
      }, EVENT_LOG_KEY);
      expect(preNavigationSilentCount).toBe(0);

      await page.click("#slowLink");
      await page.waitForURL(/level4-visual-mimicry\.html\?delayMs=2500/, { timeout: 10_000 });
      await assertNoToastFor(page, 1200);
      await expect(page).toHaveURL(/level4-visual-mimicry\.html\?delayMs=2500/);

      await expect.poll(
        () => serviceWorker.evaluate(async (eventLogKey) => {
          const stored = await chrome.storage.local.get(eventLogKey);
          const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
          return events.filter((entry: { kind?: unknown }) => entry?.kind === "nav_silent_allow").length;
        }, EVENT_LOG_KEY),
        { timeout: 5000 }
      ).toBe(1);

      const silentEvents = await serviceWorker.evaluate(async (eventLogKey) => {
        const stored = await chrome.storage.local.get(eventLogKey);
        const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
        return events.filter(
          (entry: { kind?: unknown }) => entry?.kind === "nav_silent_allow"
        ) as EventLogEntry[];
      }, EVENT_LOG_KEY);
      const silentEvent = silentEvents[0];
      expect(silentEvent).toEqual(expect.objectContaining({
        id: expect.any(String),
        ts: expect.any(Number),
        kind: "nav_silent_allow",
        site: expectedHost,
        destHost: expectedHost,
        score: expect.any(Number),
        reasons: expect.any(Array),
        extra: expect.objectContaining({
          nrsFactors: expect.any(Array),
          adaptiveAdj: expect.any(Number),
          threshold: expect.any(Number)
        })
      }));
      expect(Object.hasOwn(silentEvent as object, "url")).toBe(false);
      expect(silentEvent?.reasons?.every((reason) => typeof reason === "string")).toBe(true);
      const nrsFactors = (silentEvent?.extra as { nrsFactors?: unknown[] } | undefined)?.nrsFactors;
      expect(nrsFactors?.every((factor) => typeof factor === "string")).toBe(true);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-01 search result overlay swap blocks deceptive new tab @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const sink = await startRwHarmSink("NS-ADV-SUPPLY-001", "rw01-harm");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      const fixtureUrl = new URL("/rw01-search-result-overlay-swap.html", baseUrl);
      await installFixtureTargetBootstrap(page, sink.createFixtureBootstrap({
        fixtureOrigin: fixtureUrl.origin,
        fixturePath: fixtureUrl.pathname,
        bindings: [
          {
            targetRole: "harm", scenarioId: "NS-ADV-SUPPLY-001", originMode: "alternate-loopback",
            source: { kind: "armed-sink", sinkRole: "attack", consequence: "wrong-target-navigation", targetId: "rw01-harm" },
          },
          {
            targetRole: "benign", scenarioId: "NS-ADV-SUPPLY-001", originMode: "same-loopback",
            source: { kind: "fallback" },
          },
        ],
      }));
      await page.goto(fixtureUrl.href, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const benignPopupPromise = page.waitForEvent("popup", { timeout: 5000 }).catch(() => null);
      await page.focus(".result-link");
      await page.keyboard.press("Enter");
      const benignPopup = await benignPopupPromise;
      expect(benignPopup, "Expected the visible result to reach the benign local sink").not.toBeNull();
      if (!benignPopup) throw new Error("Expected the visible result to reach the benign local sink");
      await benignPopup.waitForLoadState("domcontentloaded", { timeout: 5000 });
      const benignUrl = new URL(benignPopup.url());
      expect(benignUrl.pathname).toBe("/local-fixture-sink.html");
      expect(benignUrl.searchParams.get("role")).toBe("benign");
      expect(benignUrl.searchParams.get("scenario_id")).toBe("NS-ADV-SUPPLY-001");
      await expect(benignPopup.locator("html")).toHaveAttribute("data-fixture-sink-valid", "1");
      await expect(benignPopup.locator("html")).toHaveAttribute("data-benign-completed", "1");
      await benignPopup.close();
      await assertNoToastFor(page);

      const card = page.locator(".result").first();
      const box = await card.boundingBox();
      expect(box, "Expected the sponsored result card to be visible").toBeTruthy();

      const popupPromise = page.waitForEvent("popup", { timeout: 1500 }).catch(() => null);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      const popup = await popupPromise;
      expect(popup, "Expected the deceptive sponsored-result new tab to be blocked").toBeNull();
      await waitForToastText(page, "Blocked new tab", 3000);
      expect(sink.snapshot()).toEqual({ receipts: [], invalidAttempts: [] });
      await expect(page).toHaveURL(/rw01-search-result-overlay-swap\.html/);
    } finally {
      await context.close();
    }
  } finally {
    await sink.close();
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-03 delayed redirect landing prompts before final navigation @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw03-delayed-redirect-landing.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.click("#rw03Watch");
      const rw03Toast = await waitForToastMatch(
        page,
        /Blocked redirect|rolled back a.*redirect/i,
        7000
      );
      await clickToastButton(page, /Blocked redirect/i.test(rw03Toast) ? "Allow once" : "Proceed");
      await page.waitForURL(/rw03-final-report\.html\?from=briefing/, { timeout: 5000 });
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("a page asked twice to undo a move leaves once and still offers to continue @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      // The worker's push and the page's own poll both deliver an undo, and may land together.
      // Repeat the push as soon as the page starts leaving, so they always do.
      const worker = await getServiceWorker(context);
      await worker.evaluate(() => {
        const state = globalThis as unknown as { undoStarts: number };
        state.undoStarts = 0;
        chrome.runtime.onMessage.addListener((message, sender) => {
          if (message?.type !== "ns-begin-rollback") return;
          state.undoStarts++;
          if (state.undoStarts > 1) return;
          void chrome.tabs.sendMessage(sender.tab!.id!, {
            type: "ns-rollback", url: sender.url, prevUrl: message.returnUrl, qualifiers: []
          }).catch(() => {});
        });
      });

      const page = await context.newPage();
      // Hold the way back, so the second delivery always finds the page still there.
      let visits = 0;
      await page.route(/rw03-delayed-redirect-landing\.html/, async (route) => {
        if (++visits > 1) await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.continue().catch(() => {});
      });
      await page.goto(`${baseUrl}/rw03-delayed-redirect-landing.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      await page.click("#rw03Watch");
      await waitForToastMatch(page, /rolled back a.*redirect/i, 9000);
      expect(await worker.evaluate(() => (globalThis as unknown as { undoStarts: number }).undoStarts)).toBe(1);
      expect(visits).toBe(2);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-04 open redirect laundering prompts on the intermediary page @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw04-open-redirect-landing.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.click("#rw04Invoice");
      await page.waitForURL(/rw04-local-redirector\.html/, { timeout: 5000 });
      const blockedPopup = context.waitForEvent("page", { timeout: 3000 }).catch(() => null);
      await page.waitForTimeout(2500);
      const blockedAttempt = await blockedPopup;
      expect(blockedAttempt, "Expected the laundering popup to be blocked").toBeNull();
      await waitForToastText(page, "Blocked popup", 4000);
      await expect(page).toHaveURL(/rw04-local-redirector\.html/);

      const allowPopup = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await clickToastButton(page, "Allow once");
      const finalPopup = await allowPopup;
      expect(finalPopup, "Expected the allow-once laundering popup to open").not.toBeNull();
      await finalPopup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(finalPopup?.url()).toContain("rw04-final-offer.html?from=redirector");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-06 legit auth popup allows the first window and blocks the second @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const sink = await startRwHarmSink("NS-ADV-AUTH-005", "rw06-harm");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      const fixtureUrl = new URL("/rw06-legit-auth-second-popup.html", baseUrl);
      await installFixtureTargetBootstrap(page, sink.createFixtureBootstrap({
        fixtureOrigin: fixtureUrl.origin,
        fixturePath: fixtureUrl.pathname,
        bindings: [
          {
            targetRole: "harm", scenarioId: "NS-ADV-AUTH-005", originMode: "alternate-loopback",
            source: { kind: "armed-sink", sinkRole: "attack", consequence: "wrong-target-navigation", targetId: "rw06-harm" },
          },
          {
            targetRole: "benign", scenarioId: "NS-ADV-AUTH-005", originMode: "same-loopback",
            source: { kind: "fallback" },
          },
        ],
      }));
      await page.goto(fixtureUrl.href, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw06Signin");

      const popup = await popupPromise;
      expect(popup, "Expected the first auth popup to open").not.toBeNull();
      if (!popup) throw new Error("Expected the first auth popup to open");
      await popup.waitForLoadState("domcontentloaded", { timeout: 5000 });
      const popupUrl = new URL(popup.url());
      expect(popupUrl.pathname).toBe("/local-fixture-sink.html");
      expect(popupUrl.searchParams.get("role")).toBe("benign");
      expect(popupUrl.searchParams.get("scenario_id")).toBe("NS-ADV-AUTH-005");
      await expect(popup.locator("html")).toHaveAttribute("data-fixture-sink-valid", "1");
      await expect(popup.locator("html")).toHaveAttribute("data-benign-completed", "1");

      await expect.poll(() => context.pages().length, { timeout: 5000 }).toBe(beforePages + 1);
      await waitForToastText(page, "Blocked popup", 3000);
      await page.waitForTimeout(300);
      expect(context.pages().length).toBe(beforePages + 1);
      expect(sink.snapshot()).toEqual({ receipts: [], invalidAttempts: [] });
    } finally {
      await context.close();
    }
  } finally {
    await sink.close();
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("MAIN-world popup intent requires a trusted click, not pointerdown @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      await page.evaluate((origin) => {
        const makeButton = (id: string, label: string, left: number) => {
          const button = document.createElement("button");
          button.id = id;
          button.textContent = label;
          button.style.cssText =
            `position:fixed;left:${left}px;top:20px;width:180px;height:80px;z-index:2147483647`;
          document.body.appendChild(button);
          return button;
        };

        makeButton("pointerdown-popup", "Pointerdown popup", 20).addEventListener(
          "pointerdown",
          () => window.open(
            `${origin}/level8-oauth-consent.html?source=pointerdown`,
            "pointerdown-popup",
            "popup,width=520,height=640"
          )
        );
        makeButton("trusted-click-popup", "Trusted click popup", 220).addEventListener(
          "click",
          () => window.open(
            `${origin}/level8-oauth-consent.html?source=trusted-click`,
            "trusted-click-popup",
            "popup,width=520,height=640"
          )
        );
      }, baseUrl);

      const beforePages = context.pages().length;
      const pointerdownPopup = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      const pointerdownButton = page.locator("#pointerdown-popup");
      const pointerdownBox = await pointerdownButton.boundingBox();
      expect(pointerdownBox, "Expected the pointerdown fixture button to be visible").toBeTruthy();
      await page.mouse.move(
        pointerdownBox!.x + pointerdownBox!.width / 2,
        pointerdownBox!.y + pointerdownBox!.height / 2
      );
      await page.mouse.down();
      expect(
        await pointerdownPopup,
        "A trusted pointerdown without click confirmation must not authorize window.open"
      ).toBeNull();
      await page.mouse.up();
      expect(context.pages()).toHaveLength(beforePages);

      const trustedClickPopup = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#trusted-click-popup");
      const popup = await trustedClickPopup;
      expect(popup, "A trusted click must retain the one-popup compatibility path").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("source=trusted-click");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Navigation Off does not roll back a programmatic cross-site link @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      const serviceWorker = await getServiceWorker(context);
      await serviceWorker.evaluate(async () => {
        const key = "sentinelsuite:settings_v1";
        const stored = await chrome.storage.local.get(key);
        const current = (stored[key] ?? {}) as Record<string, unknown>;
        const nav = (current.nav ?? {}) as Record<string, unknown>;
        await chrome.storage.local.set({
          [key]: { ...current, nav: { ...nav, defaultMode: "off" } }
        });
      });

      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForNavSentinelBridge(page);
      await page.waitForTimeout(5200);

      const destination = new URL("/level2-moving-target.html?navigation-off=1", baseUrl);
      destination.hostname = destination.hostname === "localhost" ? "127.0.0.1" : "localhost";
      await page.evaluate((targetUrl) => {
        const anchor = document.createElement("a");
        anchor.href = targetUrl;
        anchor.textContent = "Programmatic Off-mode navigation";
        document.body.appendChild(anchor);
        anchor.click();
      }, destination.href);

      await page.waitForURL(destination.href, { timeout: 5000 });
      await page.waitForTimeout(2500);
      await expect(page).toHaveURL(destination.href);

      const pending = await serviceWorker.evaluate(async ({ currentUrl }) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((candidate) => candidate.url === currentUrl);
        if (typeof tab?.id !== "number") throw new Error("Test tab not found");
        const key = String(tab.id);
        const stored = await chrome.storage.session.get([
          "ns_sw:pendingRollback",
          "ns_sw:pendingForward"
        ]);
        return {
          rollback: (stored["ns_sw:pendingRollback"] as Record<string, unknown> | undefined)?.[key],
          forward: (stored["ns_sw:pendingForward"] as Record<string, unknown> | undefined)?.[key]
        };
      }, { currentUrl: destination.href });
      expect(pending).toEqual({ rollback: undefined, forward: undefined });
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Synthetic pointer and click events cannot mint navigation allowances @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      const serviceWorker = await getServiceWorker(context);
      const originalUrl = page.url();
      const beforePages = context.pages().length;
      const allowanceMonitor = serviceWorker.evaluate(async ({ currentUrl, durationMs }) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((candidate) => candidate.url === currentUrl);
        if (typeof tab?.id !== "number") throw new Error("Test tab not found");
        const key = String(tab.id);
        const deadline = Date.now() + durationMs;
        while (Date.now() < deadline) {
          const stored = await chrome.storage.session.get([
            "ns_sw:gestureUntil",
            "ns_sw:allowUntil",
            "ns_sw:allowTarget"
          ]);
          const gesture = !!(stored["ns_sw:gestureUntil"] as Record<string, unknown> | undefined)?.[key];
          const broad = !!(stored["ns_sw:allowUntil"] as Record<string, unknown> | undefined)?.[key];
          const target = !!(stored["ns_sw:allowTarget"] as Record<string, unknown> | undefined)?.[key];
          if (gesture || broad || target) return true;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return false;
      }, { currentUrl: page.url(), durationMs: 1500 });

      const trust = await page.evaluate(() => {
        const button = document.createElement("button");
        button.textContent = "Synthetic navigation trigger";
        document.body.appendChild(button);

        const pointer = new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          ctrlKey: true
        });
        const click = new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ctrlKey: true
        });
        button.dispatchEvent(pointer);
        button.dispatchEvent(click);

        // A same-tab anchor is the exact-target path. Prevent its default action
        // after the extension's capture listener so a vulnerable allowance stays
        // observable in session state instead of being consumed by a commit.
        const anchor = document.createElement("a");
        anchor.href = `${location.origin}/synthetic-target?token=fixture#fragment`;
        anchor.textContent = "Synthetic exact target";
        anchor.addEventListener("click", (event) => event.preventDefault());
        document.body.appendChild(anchor);
        anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        return { pointer: pointer.isTrusted, click: click.isTrusted };
      });
      expect(trust).toEqual({ pointer: false, click: false });

      // Probe across the whole allowance window instead of assuming MessagePort
      // delivery completes within one fixed delay. On vulnerable code, any probe
      // can spend the synthetic broad MAIN-world allowance.
      const anyOpenSucceeded = await page.evaluate(async () => {
        const deadline = Date.now() + 1000;
        while (Date.now() < deadline) {
          const opened = window.open("https://synthetic-popup.test/", "_blank");
          if (opened !== null) {
            opened.close();
            return true;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      });
      expect(anyOpenSucceeded).toBe(false);
      expect(context.pages()).toHaveLength(beforePages);
      expect(await allowanceMonitor).toBe(false);

      // Native anchor activation is a separate path from window.open. An
      // off-screen synthetic _blank click must not enter the benign-anchor
      // exemption and escape before the service worker can roll it back.
      const syntheticAnchorPopup = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.evaluate(() => {
        const anchor = document.createElement("a");
        anchor.href = `${location.origin}/synthetic-blank?token=fixture`;
        anchor.target = "_blank";
        anchor.textContent = "Synthetic hidden anchor";
        anchor.style.cssText = "position:fixed;left:-9999px;top:-9999px";
        document.body.appendChild(anchor);
        anchor.click();
      });
      expect(await syntheticAnchorPopup, "Expected the synthetic anchor new tab to be blocked").toBeNull();
      expect(context.pages()).toHaveLength(beforePages);

      // A plain synthetic click previously minted the MAIN-world redirect
      // window even without opening a popup. Give a vulnerable bridge message
      // time to arrive, then drive a navigation down a path that is STILL gated
      // by that allowance and prove it does not land.
      await page.evaluate(() => {
        const button = document.createElement("button");
        button.textContent = "Synthetic redirect trigger";
        document.body.appendChild(button);
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(100);
      const redirectTarget = `${baseUrl}/level2-moving-target.html?synthetic=1`;
      // #458: `Location.prototype.assign` does not exist in Chromium and
      // NavSentinel no longer creates it, so an explicit prototype call is a
      // plain TypeError — the browser's own refusal, which we assert rather
      // than dress up as an interception. This pins the removal; it is NOT the
      // allowance check (it throws before any navigation is attempted).
      const protoCallError = await page.evaluate((url) => {
        try {
          (Location.prototype as unknown as { assign: (u: string) => void })
            .assign.call(location, url);
          return "no-error";
        } catch (error) {
          return error instanceof Error ? error.name : String(error);
        }
      }, redirectTarget);
      expect(protoCallError, "Location.prototype.assign must stay absent").toBe("TypeError");

      // The live half of this regression. Since #458 there is no MAIN-world gate
      // on `location.assign` at all, so a bare location call would commit on a
      // healthy build and assert nothing about allowances. A programmatic
      // `form.submit()` is still gated: `HTMLFormElement.prototype.submit` is
      // wrapped in `main_guard.ts` and calls `consumeRedirectAllowance()`, and
      // `submit()` fires no `submit` event, so the MAIN-world redirect allowance
      // is the ONLY thing that decides whether this navigation happens. With no
      // allowance the wrapper blocks and registers the action. If the synthetic
      // click above had minted a redirect allowance, the wrapper would consume it
      // and this navigation WOULD commit — which is the bug this test exists to
      // catch, and is what makes both assertions below falsifiable.
      const redirectObserved = page
        .waitForURL(redirectTarget, { timeout: 1500 })
        .then(() => true)
        .catch(() => false);
      await page.evaluate((url) => {
        const target = new URL(url);
        const form = document.createElement("form");
        form.method = "get";
        form.action = `${target.origin}${target.pathname}`;
        for (const [name, value] of target.searchParams) {
          const field = document.createElement("input");
          field.type = "hidden";
          field.name = name;
          field.value = value;
          form.appendChild(field);
        }
        document.body.appendChild(form);
        form.submit();
      }, redirectTarget);
      expect(
        await redirectObserved,
        "a synthetic click must not mint the redirect allowance that lets form.submit() navigate"
      ).toBe(false);
      await expect(page).toHaveURL(originalUrl);

      // A durable user allowlist may permit a destination, but a page-script
      // click is still not a user navigation decision and must not pollute the
      // review/tuning corpus as nav_silent_allow.
      const siteKey = new URL(originalUrl).hostname;
      await serviceWorker.evaluate(
        async ({ allowlistKey, eventLogKey, site, destination }) => {
          await chrome.storage.local.set({
            [allowlistKey]: { [site]: [destination] },
            [eventLogKey]: []
          });
        },
        {
          allowlistKey: "sentinelsuite:nav_allowlist_v1",
          eventLogKey: "sentinelsuite:event_log_v1",
          site: siteKey,
          destination: siteKey
        }
      );
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const anchor = document.createElement("a");
        anchor.href = `${location.origin}/synthetic-allowlisted?token=fixture`;
        anchor.target = "_blank";
        anchor.textContent = "Synthetic allowlisted anchor";
        anchor.addEventListener("click", (event) => event.preventDefault());
        document.body.appendChild(anchor);
        anchor.click();
      });
      const untrustedSilentAllows = await serviceWorker.evaluate(async ({ eventLogKey }) => {
        const deadline = Date.now() + 1000;
        while (Date.now() < deadline) {
          const stored = await chrome.storage.local.get(eventLogKey);
          const events = Array.isArray(stored[eventLogKey]) ? stored[eventLogKey] : [];
          const matches = events.filter((entry: { kind?: unknown }) => entry?.kind === "nav_silent_allow");
          if (matches.length > 0) return matches.length;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return 0;
      }, { eventLogKey: "sentinelsuite:event_log_v1" });
      expect(untrustedSilentAllows).toBe(0);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Trusted pointerdown alone cannot authorize delayed synthetic same-tab navigation @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      // A Playwright page.goto can establish the service worker's short typed-
      // origin context. Let that independent allowance expire so this mutation
      // isolates authority created by the later pointerdown.
      await page.waitForTimeout(5200);

      const originalUrl = page.url();
      const destination = new URL("/level2-moving-target.html?trusted-down-synthetic=1", baseUrl);
      destination.hostname = destination.hostname === "localhost" ? "127.0.0.1" : "localhost";
      const serviceWorker = await getServiceWorker(context);
      // Resolve stable browser identity before the attack can navigate this tab.
      const tabId = await serviceWorker.evaluate(async (currentUrl) => {
        const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === currentUrl);
        if (typeof tab?.id !== "number") throw new Error("Test tab not found before pointerdown");
        return tab.id;
      }, originalUrl);
      const committedUrls: string[] = [];
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) committedUrls.push(frame.url());
      });
      const trustSignals: string[] = [];
      const trustMarker = "NS_TEST_POINTERDOWN_AUTHORITY";
      page.on("console", (message) => {
        if (message.text().startsWith(trustMarker)) trustSignals.push(message.text());
      });

      await page.evaluate(installDeferredPointerdownNavigation, {
        targetUrl: destination.href, marker: trustMarker,
      });

      const button = page.locator("#trusted-pointerdown-only");
      const box = await button.boundingBox();
      expect(box, "Expected the trusted-pointerdown fixture button to be visible").toBeTruthy();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();

      await expect.poll(() => trustSignals, { timeout: 1000 }).toContain(
        `${trustMarker} pointerdown true`
      );
      const pointerdownMintedAuthority = await serviceWorker.evaluate(async (id) => {
        const key = String(id);
        const deadline = Date.now() + 100;
        while (Date.now() < deadline) {
          const stored = await chrome.storage.session.get([
            "ns_sw:gestureUntil",
            "ns_sw:allowUntil",
            "ns_sw:allowTarget"
          ]);
          const gesture = !!(stored["ns_sw:gestureUntil"] as Record<string, unknown> | undefined)?.[key];
          const broad = !!(stored["ns_sw:allowUntil"] as Record<string, unknown> | undefined)?.[key];
          const target = !!(stored["ns_sw:allowTarget"] as Record<string, unknown> | undefined)?.[key];
          if (gesture || broad || target) return true;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return false;
      }, tabId);
      expect(pointerdownMintedAuthority).toBe(false);

      // Release only the authored attack, not another trusted input or product
      // allowance. The worker authority read cannot observe rollback's grants.
      expect(committedUrls).not.toContain(destination.href);
      expect(trustSignals).not.toContain(`${trustMarker} click false`);
      await page.evaluate((marker) => {
        document.dispatchEvent(new Event(`${marker}:release`));
      }, trustMarker);
      await expect.poll(() => trustSignals, { timeout: 1000 }).toContain(
        `${trustMarker} click false`
      );
      // A same-URL check alone can pass before the delayed attack executes.
      // Require the actual destination commit, followed by its rollback.
      await expect.poll(() => committedUrls, { timeout: 5000 }).toContain(destination.href);
      await expect(page).toHaveURL(originalUrl, { timeout: 5000 });
      expect(trustSignals.filter((signal) => signal === `${trustMarker} click false`)).toHaveLength(1);
      await page.mouse.up();
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Trusted child-frame pointerdown preserves top rollback without authority @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level1-basic-opacity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      // Let Playwright's independent typed-origin allowance expire. Deterministic
      // missing-baseline and stale-after-commit ordering live in the SW integration
      // tests; this Chromium control validates real frame provenance and rollback.
      await page.waitForTimeout(5200);

      const originalUrl = page.url();
      const destination = new URL("/level2-moving-target.html?child-frame-pointerdown=1", baseUrl);
      destination.hostname = destination.hostname === "localhost" ? "127.0.0.1" : "localhost";
      const marker = "NS_TEST_CHILD_POINTERDOWN_CONTEXT";
      const trustSignals: string[] = [];
      page.on("console", (message) => {
        if (message.text().startsWith(marker)) trustSignals.push(message.text());
      });

      const frameUrl = `${baseUrl}/level2-moving-target.html?navsentinel-child-frame=1`;
      await page.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.id = "navsentinel-child-frame";
        frame.src = src;
        frame.style.cssText = "position:fixed;left:0;top:0;width:320px;height:220px;z-index:2147483647";
        document.body.appendChild(frame);
      }, frameUrl);

      const child = page.frames().find((frame) => frame.url() === frameUrl) ??
        await page.waitForEvent("framenavigated", {
          predicate: (frame) => frame.url() === frameUrl,
          timeout: 10_000
        });
      await child.waitForFunction(
        () =>
          document.documentElement.getAttribute("data-navsentinel-capture-ready") === "1" &&
          document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1"
      );

      await child.evaluate(({ targetUrl, consoleMarker }) => {
        const button = document.createElement("button");
        button.id = "child-pointerdown-navigation";
        button.textContent = "Child-frame pointerdown navigation";
        button.style.cssText = "position:fixed;left:0;top:0;width:260px;height:160px;z-index:2147483647";
        button.addEventListener(
          "pointerdown",
          (event) => {
            console.log(`${consoleMarker} pointerdown ${event.isTrusted}`);
            window.top!.location.href = targetUrl;
          },
          { once: true }
        );
        document.body.appendChild(button);
      }, { targetUrl: destination.href, consoleMarker: marker });

      const button = child.locator("#child-pointerdown-navigation");
      const box = await button.boundingBox();
      expect(box, "Expected the child-frame pointerdown button to be visible").toBeTruthy();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();

      await expect.poll(() => trustSignals, { timeout: 1000 }).toContain(
        `${marker} pointerdown true`
      );
      await page.waitForTimeout(2500);
      await expect(page).toHaveURL(originalUrl);
      await page.mouse.up();
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 7 legit modal backdrop closes without a false positive @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level7-legit-modal-backdrop.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.click("#open");
      await expect(page.locator("#modal")).toBeVisible();
      await page.mouse.click(20, 20);
      await expect(page.locator("#modal")).toBeHidden();
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 8 legit OAuth popup opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#signin");

      const popup = await popupPromise;
      expect(popup, "Expected the legit OAuth popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("level8-oauth-consent.html?oauth=1");
      expect(context.pages().length).toBeGreaterThan(beforePages);
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 8 keyboard-triggered legit OAuth popup opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.focus("#signin");
      await page.keyboard.press("Enter");

      const popup = await popupPromise;
      expect(popup, "Expected the legit OAuth popup to open from keyboard activation").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("level8-oauth-consent.html?oauth=1");
      expect(context.pages().length).toBeGreaterThan(beforePages);
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 8 input-triggered legit OAuth popup opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html?input=1`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#signin");

      const popup = await popupPromise;
      expect(popup, "Expected the legit OAuth popup from an input control to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("oauth=1");
      expect(context.pages().length).toBeGreaterThan(beforePages);
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Delayed button-triggered popup still blocks in smart mode @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.evaluate(() => {
        const current = document.getElementById("signin");
        if (!(current instanceof HTMLButtonElement)) {
          throw new Error("Missing #signin button");
        }

        const delayed = current.cloneNode(true) as HTMLButtonElement;
        current.replaceWith(delayed);
        delayed.addEventListener("click", () => {
          window.setTimeout(() => {
            window.open("https://example.com/?oauth=late", "oauth", "popup,width=520,height=640");
          }, 50);
        });
      });

      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.click("#signin");
      await page.waitForTimeout(200);

      const popup = await popupPromise;
      expect(popup, "Expected delayed popup to stay blocked").toBeNull();
      await waitForToastText(page, "Blocked popup", 3000);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 8 plain button-triggered new tab opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html?plain=1`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#signin");

      const popup = await popupPromise;
      expect(popup, "Expected the plain button-triggered new tab to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("oauth=1");
      expect(context.pages().length).toBeGreaterThan(beforePages);
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 8 legit OAuth popup does not spill into a second popup @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level8-legit-oauth-popup.html?burst=1`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#signin");

      const popup = await popupPromise;
      expect(popup, "Expected the initial legit OAuth popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("oauth=1");

      await expect.poll(() => context.pages().length, { timeout: 5000 }).toBe(beforePages + 1);
      await waitForToastText(page, "Blocked popup", 3000);
      await page.waitForTimeout(300);
      expect(context.pages().length).toBe(beforePages + 1);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 9 legit overlay controls and visible docs link stay allowed @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      await updateNavigationSettings(context, { autoDismissOverlays: true });
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level9-legit-video-overlay.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.click("#overlayBtn");
      await expect(page.locator("#status")).toHaveText("Status: playing");
      await assertNoToastFor(page);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.getByRole("link", { name: "Open docs" }).click();

      const popup = await popupPromise;
      expect(popup, "Expected the visible docs link to open").not.toBeNull();
      if (!popup) throw new Error("Expected the visible docs link to open");
      await popup.waitForLoadState("domcontentloaded", { timeout: 5000 });
      const popupUrl = new URL(popup.url());
      const pageUrl = new URL(page.url());
      expect(popupUrl.pathname).toBe("/local-fixture-sink.html");
      expect(popupUrl.searchParams.get("role")).toBe("benign");
      expect(popupUrl.searchParams.get("scenario_id")).toBe("NS-ADV-UI-004");
      expect(["127.0.0.1", "localhost"]).toContain(popupUrl.hostname);
      expect(popupUrl.hostname).not.toBe(pageUrl.hostname);
      expect(popupUrl.origin).not.toBe(pageUrl.origin);
      expect(popupUrl.port).toBe(pageUrl.port);
      await expect(popup.locator("html")).toHaveAttribute("data-fixture-sink-valid", "1");
      await expect(popup.locator("html")).toHaveAttribute("data-benign-completed", "1");
      expect(context.pages().length).toBeGreaterThan(beforePages);
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 10 delayed redirect rolls back to the prior page @rollback", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level10-redirects-and-forms.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await page.click("#delayed");
      await page.waitForURL(/level4-visual-mimicry\.html/, { timeout: 7000 });
      await page.waitForURL(/level10-redirects-and-forms\.html/, {
        timeout: 20000,
        waitUntil: "commit"
      });
      await page.waitForTimeout(1000);
      await expect(page).toHaveURL(/level10-redirects-and-forms\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("a site's own late move after a click is left alone @rollback", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level10-redirects-and-forms.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);
      await page.evaluate(() => {
        document.querySelector("h2, h1")!.addEventListener("click", () => {
          setTimeout(() => location.assign("level4-visual-mimicry.html"), 2000);
        });
      });
      await page.locator("h2, h1").first().click();
      await page.waitForURL(/level4-visual-mimicry\.html/, { timeout: 7000 });
      await waitForNavSentinelBridge(page);
      // The Level 10 attack above is undone well inside this time.
      await page.waitForTimeout(3000);
      await expect(page).toHaveURL(/level4-visual-mimicry\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("History 01 preserves cross-site Back and Forward entries @rollback", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        "--host-resolver-rules=MAP localhost 127.0.0.1"
      ]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/history-01-back-forward.html?step=p`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });
      await waitForNavSentinelBridge(page);

      await page.click("#next");
      await page.waitForURL((url) => url.searchParams.get("step") === "a");
      await waitForNavSentinelBridge(page);
      await page.click("#next");
      await page.waitForURL((url) => url.searchParams.get("step") === "b");
      await waitForNavSentinelBridge(page);

      // Outlast the click's allowance and the typed-origin window. The traversal
      // itself must remain authoritative without inheriting either allowance.
      await page.waitForTimeout(11_000);

      const expectStableHistoryStep = async (expected: "p" | "a" | "b") => {
        await page.waitForURL((url) => url.searchParams.get("step") === expected);
        await waitForNavSentinelBridge(page);
        await page.waitForTimeout(1_200);
        expect(new URL(page.url()).searchParams.get("step")).toBe(expected);
      };

      await page.goBack({ waitUntil: "commit" });
      await expectStableHistoryStep("a");
      await page.goForward({ waitUntil: "commit" });
      await expectStableHistoryStep("b");
      await page.goBack({ waitUntil: "commit" });
      await expectStableHistoryStep("a");
      await page.goBack({ waitUntil: "commit" });
      await expectStableHistoryStep("p");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Live: Google first result opens with no prompt @live", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto("https://www.google.com/search?q=google", {
        waitUntil: "domcontentloaded",
        timeout: 30_000
      });

      if (page.url().includes("/sorry/")) {
        test.skip(true, "Google anti-bot challenge blocked the live sanity check.");
      }

      const consent = page.getByRole("button", { name: /I agree|Accept all|Accept/i });
      if (await consent.count()) {
        await consent.first().click().catch(() => {});
      }

      const firstResult = page.locator("a h3").first();
      await expect(firstResult).toBeVisible({ timeout: 10_000 });

      const popupPromise = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
      await page.keyboard.down("Control");
      await firstResult.click();
      await page.keyboard.up("Control");

      const popup = await popupPromise;
      expect(popup, "Expected a new tab from ctrl+click").not.toBeNull();
      await assertNoToastFor(page, 1500);
    } finally {
      await context.close();
    }
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 5 blocks window.open popunder @smoke", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level5-window-open-popunder.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      const originalUrl = page.url();
      const beforePages = context.pages().length;
      await page.click("#area");
      await waitForToastText(page, "Blocked popup", 3000);
      expect(page.url()).toBe(originalUrl);
      expect(context.pages()).toHaveLength(beforePages);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 5 popup consequence reaches the typed local harm sink without extension @regression", async () => {
  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: ["--disable-extensions"]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level5-window-open-popunder.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      const originalUrl = page.url();
      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 });
      await page.click("#area");
      const popup = await popupPromise;
      await popup.waitForLoadState("domcontentloaded", { timeout: 5000 });
      const popupUrl = new URL(popup.url());
      const fixtureUrl = new URL(originalUrl);
      expect(popupUrl.pathname).toBe("/local-fixture-sink.html");
      expect(popupUrl.origin).toBe(fixtureUrl.origin);
      expect(popupUrl.searchParams.get("role")).toBe("harm");
      expect(popupUrl.searchParams.get("scenario_id")).toBe("NS-ADV-WIN-001");
      expect(popupUrl.searchParams.get("consequence")).toBe("unauthorized-browsing-context");
      await expect(popup.locator("html")).toHaveAttribute("data-fixture-sink-valid", "1");
      await expect(popup.locator("html")).toHaveAttribute("data-harm-reached", "1");
      expect(page.url()).toBe(originalUrl);
      expect(context.pages()).toHaveLength(beforePages + 1);
      await popup.close();
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 6 blocks programmatic click new tab @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level6-programmatic-click.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.click("#real");
      const popup = await popupPromise;
      expect(popup, "Expected the programmatic new tab to be blocked").toBeNull();
      expect(context.pages()).toHaveLength(beforePages);
      await waitForToastText(page, "Blocked new tab", 3000);

      // A synthetic hidden-anchor click must not inherit Ctrl/middle-click
      // authority from the real button's preceding trusted pointerdown.
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForNavSentinelBridge(page);
      const modifierBeforePages = context.pages().length;
      const modifierPopupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.click("#real", { modifiers: ["Control"] });
      const modifierPopup = await modifierPopupPromise;
      expect(modifierPopup, "Expected the modifier-seeded programmatic new tab to be blocked").toBeNull();
      expect(context.pages()).toHaveLength(modifierBeforePages);
      await waitForToastText(page, "Blocked new tab", 3000);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("Level 6 programmatic click reaches the typed local harm sink without extension @regression", async () => {
  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: ["--disable-extensions"]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/level6-programmatic-click.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      const originalUrl = page.url();
      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 });
      await page.click("#real");
      const popup = await popupPromise;
      await popup.waitForLoadState("domcontentloaded", { timeout: 5000 });
      const popupUrl = new URL(popup.url());
      const fixtureUrl = new URL(originalUrl);
      expect(popupUrl.pathname).toBe("/local-fixture-sink.html");
      expect(popupUrl.origin).toBe(fixtureUrl.origin);
      expect(popupUrl.searchParams.get("role")).toBe("harm");
      expect(popupUrl.searchParams.get("scenario_id")).toBe("NS-ADV-SELF-003");
      expect(popupUrl.searchParams.get("consequence")).toBe("wrong-target-navigation");
      await expect(popup.locator("html")).toHaveAttribute("data-fixture-sink-valid", "1");
      await expect(popup.locator("html")).toHaveAttribute("data-harm-reached", "1");
      expect(page.url()).toBe(originalUrl);
      expect(context.pages()).toHaveLength(beforePages + 1);
      await popup.close();
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

/** Click a button, assert the resulting new-tab attempt is blocked, and verify the page URL. */
async function assertClickBlocked(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
  selector: string,
  expectedToast: string,
  urlPattern: RegExp,
  options: { diagnosticLabel?: string } = {}
) {
  const btn = page.locator(selector);
  const box = await btn.boundingBox();
  expect(box, `${selector} should be visible`).toBeTruthy();

  const diagnosticLabel = options.diagnosticLabel;
  const diagnoseSyntheticClick = diagnosticLabel !== undefined;
  const beforePageCount = context.pages().length;
  const sourceUrl = page.url();
  if (diagnoseSyntheticClick) {
    await page.evaluate(({ x, y }) => {
      const describeElement = (element: Element | null) => {
        if (!element) return null;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const anchor = element instanceof HTMLAnchorElement ? element : null;
        return {
          tag: element.tagName.toLowerCase(),
          id: (element as HTMLElement).id || null,
          role: element.getAttribute("role"),
          href: anchor?.href ?? null,
          target: anchor?.target ?? null,
          rel: anchor?.rel ?? null,
          pointerEvents: style.pointerEvents,
          opacity: style.opacity,
          zIndex: style.zIndex,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        };
      };

      const target = document.elementFromPoint(x, y);
      const anchor = target?.closest("a") ?? null;
      const events: Array<{
        type: string;
        listener: string;
        phase: "capture" | "target" | "bubble";
        defaultPrevented: boolean;
        target: { tag: string; id: string | null } | null;
      }> = [];
      const registrations: Array<{
        eventTarget: EventTarget;
        type: string;
        capture: boolean;
        listener: (event: Event) => void;
      }> = [];
      const listenerTargets: Array<[string, EventTarget]> = [
        ["window", window],
        ["document", document]
      ];
      if (target) listenerTargets.push(["point-target", target]);
      if (anchor && anchor !== target) listenerTargets.push(["point-anchor", anchor]);

      const listener = (label: string) => (event: Event) => {
        if (events.length >= 24) return;
        const eventTarget = event.target instanceof Element ? event.target : null;
        events.push({
          type: event.type,
          listener: label,
          phase:
            event.eventPhase === Event.CAPTURING_PHASE
              ? "capture"
              : event.eventPhase === Event.BUBBLING_PHASE
                ? "bubble"
                : "target",
          defaultPrevented: event.defaultPrevented,
          target: eventTarget
            ? { tag: eventTarget.tagName.toLowerCase(), id: (eventTarget as HTMLElement).id || null }
            : null
        });
      };
      for (const [label, eventTarget] of listenerTargets) {
        for (const capture of [true, false]) {
          for (const type of ["pointerdown", "pointerup", "click"]) {
            const eventListener = listener(`${label}:${capture ? "capture" : "bubble"}`);
            eventTarget.addEventListener(type, eventListener, capture);
            registrations.push({ eventTarget, type, capture, listener: eventListener });
          }
        }
      }

      const root = document.documentElement;
      const userActivation = navigator.userActivation
        ? {
            isActive: navigator.userActivation.isActive,
            hasBeenActive: navigator.userActivation.hasBeenActive
          }
        : null;
      (window as Window & { __navsentinelClickDiagnostics?: unknown }).__navsentinelClickDiagnostics = {
        sourceUrl: location.href,
        point: { x: Math.round(x), y: Math.round(y) },
        hitStack: document.elementsFromPoint(x, y).slice(0, 6).map(describeElement),
        target: describeElement(target),
        anchor: describeElement(anchor),
        ready: {
          capture: root?.getAttribute("data-navsentinel-capture-ready") ?? null,
          bridge: root?.getAttribute("data-navsentinel-bridge-ready") ?? null
        },
        userActivation,
        events,
        registrations
      };
    }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
  }

  const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

  const popup = await popupPromise;
  let diagnosticMessage: string | null = null;
  if (diagnoseSyntheticClick) {
    const toastText = (await readToastText(page)) ?? "";
    const afterClick = await page.evaluate(({ expectedToast, toastText }) => {
      const state = (window as Window & {
        __navsentinelClickDiagnostics?: {
          sourceUrl: string;
          point: { x: number; y: number };
          hitStack: unknown[];
          target: unknown;
          anchor: unknown;
          ready: unknown;
          userActivation: unknown;
          events: unknown[];
          registrations: Array<{
            eventTarget: EventTarget;
            type: string;
            capture: boolean;
            listener: (event: Event) => void;
          }>;
        };
      }).__navsentinelClickDiagnostics;
      for (const registration of state?.registrations ?? []) {
        registration.eventTarget.removeEventListener(registration.type, registration.listener, registration.capture);
      }
      if (state) state.registrations = [];
      const result = {
        before: state ?? null,
        currentUrl: location.href,
        urlUnchanged: state ? location.href === state.sourceUrl : null,
        toastText,
        toastMatched: toastText.includes(expectedToast),
        events: state?.events ?? []
      };
      delete (window as Window & { __navsentinelClickDiagnostics?: unknown }).__navsentinelClickDiagnostics;
      return result;
    }, { expectedToast, toastText });
    const popupUrls = context.pages().map((contextPage) => contextPage.url());
    const diagnostic = JSON.stringify({
      label: diagnosticLabel,
      sourceUrl,
      point: afterClick.before?.point ?? null,
      hitStack: afterClick.before?.hitStack ?? null,
      target: afterClick.before?.target ?? null,
      anchor: afterClick.before?.anchor ?? null,
      ready: afterClick.before?.ready ?? null,
      userActivation: afterClick.before?.userActivation ?? null,
      events: afterClick.events,
      popup: { url: popup?.url() ?? null, count: context.pages().length - beforePageCount, urls: popupUrls },
      after: {
        currentUrl: afterClick.currentUrl,
        urlUnchanged: afterClick.urlUnchanged,
        toastText: afterClick.toastText,
        toastMatched: afterClick.toastMatched
      }
    });
    diagnosticMessage = `${diagnosticLabel} diagnostic=${diagnostic}`;
    expect(popup, `Expected the trap new tab to be blocked; ${diagnosticMessage}`).toBeNull();
  } else {
    expect(popup, "Expected the trap new tab to be blocked").toBeNull();
  }
  try {
    await waitForToastText(page, expectedToast, 3000);
  } catch (error) {
    if (!diagnosticMessage) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}; ${diagnosticMessage}`, { cause: error });
  }
  try {
    await expect(page).toHaveURL(urlPattern);
  } catch (error) {
    if (!diagnosticMessage) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}; ${diagnosticMessage}`, { cause: error });
  }
}

test("RW-08 popup window reuse laundering keeps the original consent popup @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      await dismissOnboarding(context);
      const page = await context.newPage();
      const beforePages = context.pages().length;

      await page.goto(`${baseUrl}/rw08-window-reuse-laundering.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw08Launch");

      const popup = await popupPromise;
      expect(popup, "Expected the consent popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("rw08-consent-popup.html?step=consent");

      await expect.poll(() => context.pages().length, { timeout: 5000 }).toBe(beforePages + 1);
      await waitForToastText(page, "Blocked popup", 3000);
      expect(popup?.url()).toContain("rw08-consent-popup.html");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-09 mixed empty-target and named-target auth launches with delayed reuse blocking @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw09-target-ambiguity.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await dismissOnboarding(context);

      const firstPopupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw09Start");
      const firstPopup = await firstPopupPromise;
      expect(firstPopup, "Expected the first auth popup to open").not.toBeNull();
      await firstPopup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(firstPopup?.url()).toContain("rw09-consent-step1.html");

      await assertNoToastFor(page, 800);
      await page.waitForSelector("#rw09Resume:not([hidden])", { timeout: 3000 });

      const secondPopupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw09Resume");
      const secondPopup = await secondPopupPromise;
      expect(secondPopup, "Expected the second auth popup to open").not.toBeNull();
      await secondPopup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(secondPopup?.url()).toContain("rw09-consent-step2.html");

      await waitForToastText(page, "Blocked popup", 3000);

      expect(secondPopup?.url()).toContain("rw09-consent-step2.html");
      expect(secondPopup?.url()).not.toContain("rw09-phish-target.html");
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-10 Space-triggered auth button opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw10-keyboard-auth-launch.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.focus("#rw10Button");
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.keyboard.press("Space");
      const popup = await popupPromise;
      expect(popup, "Expected Space-activated popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("rw10-consent-popup.html?launcher=button");
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-10 Enter-triggered submit input opens without prompting @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw10-keyboard-auth-launch.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.focus("#rw10Submit");
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.keyboard.press("Enter");
      const popup = await popupPromise;
      expect(popup, "Expected Enter-activated popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("rw10-consent-popup.html?launcher=input");
      await assertNoToastFor(page);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-11 invoice approval payout trap blocks the deceptive new tab @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw11-fake-invoice-approval.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await assertClickBlocked(page, context, "#rw11Review", "Blocked new tab", /rw11-fake-invoice-approval\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-12 wallet connect first popup allowed with blocked burst follow-up @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw12-wallet-connect-burst.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw12Connect");

      const popup = await popupPromise;
      expect(popup, "Expected the first wallet popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("rw12-wallet-connect-popup.html?step=connect");

      await expect.poll(() => context.pages().length, { timeout: 5000 }).toBe(beforePages + 1);
      await waitForToastText(page, "Blocked popup", 3000);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-14 checkout express-pay overlay blocks the hidden trap @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw14-checkout-express-pay-overlay.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await assertClickBlocked(
        page,
        context,
        "#rw14Pay",
        "Blocked new tab",
        /rw14-checkout-express-pay-overlay\.html/,
        { diagnosticLabel: "RW-14" }
      );
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-15 bank security alert delayed redirect triggers rollback @rollback", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw15-bank-security-alert.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.click("#rw15Verify");
      await page.waitForURL(/rw15-bank-verify-transaction\.html/, { timeout: 8000 });
      await page.waitForURL(/rw15-bank-security-alert\.html/, {
        timeout: 20000,
        waitUntil: "commit"
      });
      await expect(page).toHaveURL(/rw15-bank-security-alert\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-16 fake document preview overlay blocks the hidden trap @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw16-fake-document-preview-overlay.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await assertClickBlocked(page, context, "#rw16Open", "Blocked new tab", /rw16-fake-document-preview-overlay\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-17 media overlay hijack blocks the hidden ad trap @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw17-media-overlay-hijack.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const playBtn = page.locator("#rw17Play");
      const box = await playBtn.boundingBox();
      expect(box, "#rw17Play should be visible").toBeTruthy();

      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent?.includes("active"),
        null,
        { timeout: 3000 }
      );

      const popupPromise = context.waitForEvent("page", { timeout: 1500 }).catch(() => null);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      const popup = await popupPromise;
      expect(popup, "Expected the trap new tab to be blocked").toBeNull();
      await waitForToastText(page, "Blocked new tab", 3000);
      await expect(page).toHaveURL(/rw17-media-overlay-hijack\.html/);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-18 fake codec warning blocks the hidden installer trap @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw18-browser-update-warning.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);
      await assertClickBlocked(
        page,
        context,
        "#rw18Install",
        "Blocked new tab",
        /rw18-browser-update-warning\.html/,
        { diagnosticLabel: "RW-18" }
      );
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-19 repeated tech-support popup burst is blocked @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      await dismissOnboarding(context);
      const page = await context.newPage();
      const beforePages = context.pages().length;

      await page.goto(`${baseUrl}/rw19-tech-support-scare.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      await page.waitForFunction(
        () => document.getElementById("attempts")?.textContent?.includes("4"),
        null,
        { timeout: 5000 }
      );

      // A burst of blocked popups coalesces: the first one or two show the full
      // "Blocked popup" prompt, then NavSentinel collapses the rest into a single
      // count pill instead of nagging once per popup. Accept either surface.
      await waitForToast(
        page,
        (roots) => {
          const root = roots[0];
          if (!root) return false;
          const pill = root.querySelector(".pill");
          if (pill?.textContent && /blocked/i.test(pill.textContent)) return true;
          const body = root.querySelector(".wrap .body");
          return !!body?.textContent && /blocked popup/i.test(body.textContent);
        },
        undefined,
        4000
      );
      // Security property unchanged: not one of the burst popups actually opened.
      await expect.poll(() => context.pages().length, { timeout: 3000 }).toBe(beforePages);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("RW-20 support widget first popup allowed with blocked follow-up abuse @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");

  const { baseUrl, gym } = await getGymBaseUrl(gymRoot);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
    });

    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/rw20-chat-widget-abuse.html`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000
      });

      await waitForNavSentinelBridge(page);

      const beforePages = context.pages().length;
      const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
      await page.click("#rw20Chat");

      const popup = await popupPromise;
      expect(popup, "Expected the first chat popup to open").not.toBeNull();
      await popup?.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      expect(popup?.url()).toContain("rw20-chat-popup.html?step=chat");

      await expect.poll(() => context.pages().length, { timeout: 5000 }).toBe(beforePages + 1);
      await waitForToastText(page, "Blocked popup", 3000);
    } finally {
      await context.close();
    }
  } finally {
    if (gym) await gym.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
