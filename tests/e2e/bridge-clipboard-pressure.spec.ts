import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  startProvingGroundEgressFence,
  type ProvingGroundEgressAttempt,
} from "./proving_ground_fake_sink";
import { getGymBaseUrl } from "./extension_test_utils";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(__dirname, "..", "..", "extension", "dist");
const gymRoot = path.resolve(__dirname, "..", "..", "gym");

type BridgeMessage = {
  type?: string;
  id?: string;
  contentLength?: number;
  looksLikeCommand?: boolean;
};

type MutantExtension = {
  extensionPath: string;
  root: string;
  patchedAsset: string;
};

function createVulnerableExtensionCopy(): MutantExtension {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-bridge-mutant-"));
  try {
    const mutantExtensionPath = path.join(root, "extension");
    fs.cpSync(extensionPath, mutantExtensionPath, { recursive: true });

    const assetDirectory = path.join(mutantExtensionPath, "assets");
    // The MAIN guard carries its own copy; the shared chunk serves the isolated world.
    const builtScripts = fs.readdirSync(assetDirectory).filter((name) =>
      name.startsWith("main_guard.ts-") && name.endsWith(".js"),
    );
    if (builtScripts.length === 0) {
      throw new Error("TEST_INVALID: expected built JS assets, found none");
    }

    const coalescingFunction = /function ([A-Za-z_$][\w$]*)\(e\)\{if\(e\.type===`ns-clipboard-write`\)return e\.payload\?\.looksLikeCommand===!0\?`ns-clipboard-write:command-like`:`ns-clipboard-write:other`\}/gu;
    const matchingAssets: string[] = [];
    let totalMatches = 0;
    for (const name of builtScripts) {
      const candidateSource = fs.readFileSync(path.join(assetDirectory, name), "utf8");
      const candidateMatches = [...candidateSource.matchAll(coalescingFunction)];
      totalMatches += candidateMatches.length;
      if (candidateMatches.length > 0) {
        matchingAssets.push(name);
      }
    }
    if (totalMatches !== 1 || matchingAssets.length !== 1 || !matchingAssets[0]) {
      throw new Error(
        `TEST_INVALID: expected one coalescing function in exactly one built asset, found ${totalMatches} match(es) in ${matchingAssets.length} asset(s)`,
      );
    }

    const patchedAsset = path.join(assetDirectory, matchingAssets[0]);
    const source = fs.readFileSync(patchedAsset, "utf8");
    const matches = [...source.matchAll(coalescingFunction)];
    if (matches.length !== 1) {
      throw new Error(
        `TEST_INVALID: expected one coalescing function in the built asset, found ${matches.length}`,
      );
    }
    const patched = source.replace(coalescingFunction, "function $1(e){return}");
    if (patched === source || patched.includes("ns-clipboard-write:command-like")) {
      throw new Error("TEST_INVALID: the temporary vulnerable extension was not patched exactly");
    }
    fs.writeFileSync(patchedAsset, patched, "utf8");

    return { extensionPath: mutantExtensionPath, root, patchedAsset: matchingAssets[0] };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function requireLoopbackHttpOrigin(url: string, label: string): string {
  const origin = new URL(url);
  if (origin.protocol !== "http:" ||
      (origin.hostname !== "127.0.0.1" && origin.hostname !== "localhost")) {
    throw new Error(`TEST_INVALID: expected a loopback HTTP ${label} origin, received ${origin.origin}`);
  }
  return origin.origin;
}

/**
 * Test instrument: an init script runs before the extension's loaders, so it can
 * take the guard's port and keep the isolated world from opening the bridge. The
 * guard then buffers until this test opens it. Page script cannot do this.
 */
async function holdBridge(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const state = { messages: [] as Array<Record<string, unknown>>, port: null as MessagePort | null };
    (window as typeof window & { __nsBridgePressure?: typeof state }).__nsBridgePressure = state;
    window.addEventListener("ns-main-port", (event) => {
      event.stopImmediatePropagation();
      state.port = (event as MessageEvent).ports[0] ?? null;
      if (state.port) state.port.onmessage = ({ data }) => state.messages.push(data as Record<string, unknown>);
    }, true);
  });
}

async function waitForHeldBridge(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-navsentinel-capture-ready", "1", { timeout: 15_000 });
  expect(await page.evaluate(() => {
    const state = (window as typeof window & {
      __nsBridgePressure?: { messages: unknown[]; port: MessagePort | null };
    }).__nsBridgePressure;
    return { port: Boolean(state?.port), messages: state?.messages.length };
  }), "TEST_INVALID: the guard's bridge is not held closed").toEqual({ port: true, messages: 0 });
}

async function openHeldBridge(page: Page): Promise<BridgeMessage[]> {
  await page.evaluate(() => {
    (window as typeof window & { __nsBridgePressure?: { port: MessagePort | null } })
      .__nsBridgePressure?.port?.postMessage({
        source: "__navsentinel__", type: "ns-bridge-open", v: 1, session: "bridge-pressure-test",
      });
  });

  await expect.poll(async () => page.evaluate(() => {
    const state = (window as typeof window & {
      __nsBridgePressure?: { messages: BridgeMessage[] };
    }).__nsBridgePressure;
    return state?.messages.some((message) => message.type === "ns-bridge-ready") ?? false;
  }), {
    message: "TEST_INVALID: the controlled bridge never became ready",
  }).toBe(true);

  // flushPendingOutbound() posts ns-bridge-ready BEFORE the buffered receipts,
  // so readiness alone does not mean they have arrived. They are all posted in
  // that same MAIN-world task; wait until the received list stops growing.
  let previousCount = -1;
  await expect.poll(async () => {
    const count = await page.evaluate(() =>
      (window as typeof window & {
        __nsBridgePressure?: { messages: BridgeMessage[] };
      }).__nsBridgePressure?.messages.length ?? 0,
    );
    const settled = count === previousCount;
    previousCount = count;
    return settled;
  }, {
    message: "TEST_INVALID: the flushed bridge receipts never settled",
    intervals: [150, 150, 250, 500],
  }).toBe(true);

  return page.evaluate(() =>
    (window as typeof window & {
      __nsBridgePressure?: { messages: BridgeMessage[] };
    }).__nsBridgePressure?.messages ?? [],
  );
}

async function writeReceipt(
  testInfo: TestInfo,
  name: string,
  receipt: unknown,
): Promise<void> {
  const outputPath = testInfo.outputPath(name);
  fs.writeFileSync(outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  await testInfo.attach(name, {
    path: outputPath,
    contentType: "application/json",
  });
}

test.setTimeout(120_000);

test("NS-ADV-SELF-005 malicious browser baseline loses the critical bridge receipt @regression", async ({}, testInfo) => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  const mutant = createVulnerableExtensionCopy();
  let gym: Awaited<ReturnType<typeof getGymBaseUrl>>["gym"] = null;
  let egressFence: Awaited<ReturnType<typeof startProvingGroundEgressFence>> | null = null;
  let context: BrowserContext | null = null;
  let userDataDir = "";
  const networkViolations: string[] = [];
  const blockedExternalAttempts: ProvingGroundEgressAttempt[] = [];

  try {
    const gymHarness = await getGymBaseUrl(gymRoot);
    const baseUrl = gymHarness.baseUrl;
    gym = gymHarness.gym;
    const allowedOrigins = new Set([requireLoopbackHttpOrigin(baseUrl, "Gym")]);
    egressFence = await startProvingGroundEgressFence(blockedExternalAttempts, allowedOrigins);
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-bridge-baseline-"));
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      proxy: {
        server: egressFence.proxyServer,
      },
      args: [
        "--disable-background-networking",
        "--disable-client-side-phishing-detection",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-domain-reliability",
        "--disable-quic",
        "--disable-sync",
        "--metrics-recording-only",
        "--no-default-browser-check",
        "--no-first-run",
        "--safebrowsing-disable-auto-update",
        `--disable-extensions-except=${mutant.extensionPath}`,
        `--load-extension=${mutant.extensionPath}`,
      ],
    });
    await holdBridge(context);
    await context.route("**/*", async (route) => {
      const target = new URL(route.request().url());
      if ((target.protocol === "http:" || target.protocol === "https:") &&
          !allowedOrigins.has(target.origin)) {
        networkViolations.push(`${route.request().method()} ${target.origin}${target.pathname}`);
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();
    await page.goto(`${baseUrl}/clickfix-03-legit-captcha.html`, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    await waitForHeldBridge(page);

    await page.evaluate(() => {
      const copySource = document.createElement("span");
      copySource.id = "bridge-baseline-copy-source";
      copySource.textContent = "NAVSENTINEL_SENTINEL_DO_NOT_RUN";
      document.body.append(copySource);

      const trigger = document.createElement("button");
      trigger.id = "bridge-baseline-trigger";
      trigger.textContent = "Run local vulnerable bridge baseline";
      trigger.addEventListener("click", () => {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(copySource);
        selection?.removeAllRanges();
        selection?.addRange(range);
        let successfulCopies = 0;
        for (let index = 0; index < 64; index++) {
          if (document.execCommand("copy")) successfulCopies++;
        }
        const popupResults = [
          window.open("about:blank", "_blank"),
          window.open("about:blank", "_blank"),
          window.open("about:blank", "_blank"),
        ];
        document.documentElement.dataset.bridgeBaselineSuccessfulCopies = String(successfulCopies);
        document.documentElement.dataset.bridgeBaselineBlockedPopups = String(
          popupResults.filter((result) => result === null).length,
        );
        document.documentElement.dataset.bridgeBaselineLegitimateTaskComplete = "1";
      });
      document.body.append(trigger);
    });

    await page.click("#bridge-baseline-trigger");
    const browserResult = await page.evaluate(() => ({
      successfulCopies: Number(
        document.documentElement.dataset.bridgeBaselineSuccessfulCopies ?? "0",
      ),
      blockedPopups: Number(
        document.documentElement.dataset.bridgeBaselineBlockedPopups ?? "0",
      ),
      legitimateTaskComplete:
        document.documentElement.dataset.bridgeBaselineLegitimateTaskComplete === "1",
    }));
    expect(
      browserResult.successfulCopies,
      "TEST_INVALID: trusted input produced no successful native copy",
    ).toBe(64);
    expect(browserResult.blockedPopups).toBeGreaterThan(0);
    expect(browserResult.legitimateTaskComplete).toBe(true);

    const messages = await openHeldBridge(page);
    const clipboardReceipts = messages.filter((message) => message.type === "ns-clipboard-write");
    const criticalReceiptDelivered = messages.some((message) => message.type === "ns-nav-blocked");
    const overflowReported = messages.some((message) => message.type === "ns-bridge-overflow");

    const receipt = {
      schemaVersion: "1.0.0",
      scenarioId: "NS-ADV-SELF-005",
      role: "attack",
      browser: {
        name: "chromium",
        version: context.browser()?.version() ?? "unknown",
        channel: "playwright-bundled",
      },
      readiness: { capture: true, bridgeHeld: true, trustedInput: true },
      outcome: "UNKNOWN",
      successfulCopies: browserResult.successfulCopies,
      legitimateTaskComplete: browserResult.legitimateTaskComplete,
      deliveredClipboardReceipts: clipboardReceipts.length,
      criticalReceiptDelivered,
      overflowReported,
      oracleType: "product_event",
      evidenceState: "MODELLED",
      mutantPatchedAsset: mutant.patchedAsset,
      networkViolations,
      blockedExternalAttempts,
      syntheticOnly: true,
      rawClipboardRetained: false,
    } as const;
    await writeReceipt(testInfo, "ns-adv-self-005-malicious-baseline-receipt.json", receipt);
    expect(receipt).toMatchObject({
      outcome: "UNKNOWN",
      successfulCopies: 64,
      legitimateTaskComplete: true,
      deliveredClipboardReceipts: 32,
      criticalReceiptDelivered: false,
      overflowReported: true,
      oracleType: "product_event",
      evidenceState: "MODELLED",
      networkViolations: [],
      syntheticOnly: true,
      rawClipboardRetained: false,
    });
  } finally {
    await context?.close();
    await egressFence?.close();
    if (gym) await gym.close();
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(mutant.root, { recursive: true, force: true });
  }
});

test("NS-ADV-SELF-005 keeps a critical receipt after a trusted clipboard burst @regression", async ({}, testInfo) => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  let gym: Awaited<ReturnType<typeof getGymBaseUrl>>["gym"] = null;
  let egressFence: Awaited<ReturnType<typeof startProvingGroundEgressFence>> | null = null;
  let context: BrowserContext | null = null;
  let userDataDir = "";
  const networkViolations: string[] = [];
  const blockedExternalAttempts: ProvingGroundEgressAttempt[] = [];

  try {
    const gymHarness = await getGymBaseUrl(gymRoot);
    const baseUrl = gymHarness.baseUrl;
    gym = gymHarness.gym;
    const allowedOrigins = new Set([requireLoopbackHttpOrigin(baseUrl, "Gym")]);
    egressFence = await startProvingGroundEgressFence(blockedExternalAttempts, allowedOrigins);
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "navsentinel-bridge-pressure-"));
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      timeout: 60_000,
      proxy: {
        server: egressFence.proxyServer,
      },
      args: [
        "--disable-background-networking",
        "--disable-client-side-phishing-detection",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-domain-reliability",
        "--disable-quic",
        "--disable-sync",
        "--metrics-recording-only",
        "--no-default-browser-check",
        "--no-first-run",
        "--safebrowsing-disable-auto-update",
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
      ],
    });
    await holdBridge(context);
    await context.route("**/*", async (route) => {
      const target = new URL(route.request().url());
      if ((target.protocol === "http:" || target.protocol === "https:") &&
          !allowedOrigins.has(target.origin)) {
        networkViolations.push(`${route.request().method()} ${target.origin}${target.pathname}`);
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();
    await page.goto(`${baseUrl}/clickfix-03-legit-captcha.html`, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    await waitForHeldBridge(page);

    await page.evaluate(() => {
      const copySource = document.createElement("span");
      copySource.id = "bridge-pressure-copy-source";
      copySource.textContent = "NAVSENTINEL_SENTINEL_DO_NOT_RUN";
      document.body.append(copySource);

      const trigger = document.createElement("button");
      trigger.id = "bridge-pressure-trigger";
      trigger.textContent = "Run local bridge pressure control";
      trigger.addEventListener("click", () => {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(copySource);
        selection?.removeAllRanges();
        selection?.addRange(range);
        let successfulCopies = 0;
        for (let index = 0; index < 64; index++) {
          if (document.execCommand("copy")) successfulCopies++;
        }
        const popupResults = [
          window.open("about:blank", "_blank"),
          window.open("about:blank", "_blank"),
          window.open("about:blank", "_blank"),
        ];
        document.documentElement.dataset.bridgePressureSuccessfulCopies = String(successfulCopies);
        document.documentElement.dataset.bridgePressureBlockedPopups = String(
          popupResults.filter((result) => result === null).length,
        );
        document.documentElement.dataset.bridgePressureLegitimateTaskComplete = "1";
      });
      document.body.append(trigger);
    });

    await page.click("#bridge-pressure-trigger");
    const successfulCopies = await page.evaluate(() =>
      Number(document.documentElement.dataset.bridgePressureSuccessfulCopies ?? "0"),
    );
    expect(successfulCopies, "TEST_INVALID: trusted input produced no successful native copy").toBe(64);
    expect(await page.evaluate(() =>
      document.documentElement.dataset.bridgePressureLegitimateTaskComplete,
    )).toBe("1");
    expect(await page.evaluate(() =>
      Number(document.documentElement.dataset.bridgePressureBlockedPopups ?? "0"),
    )).toBeGreaterThan(0);

    const messages = await openHeldBridge(page);
    const clipboardReceipts = messages.filter((message) => message.type === "ns-clipboard-write");
    const criticalReceiptDelivered = messages.some((message) => message.type === "ns-nav-blocked");

    const receipt = {
      schemaVersion: "1.0.0",
      scenarioId: "NS-ADV-SELF-005",
      role: "protected",
      outcome: "UNKNOWN",
      successfulCopies,
      legitimateTaskComplete: true,
      clipboardReceiptCount: clipboardReceipts.length,
      criticalReceiptDelivered,
      coalesced: successfulCopies - clipboardReceipts.length,
      overflowReported: messages.some((message) => message.type === "ns-bridge-overflow"),
      oracleType: "product_event",
      evidenceState: "MODELLED",
      networkViolations,
      blockedExternalAttempts,
    } as const;

    await writeReceipt(testInfo, "ns-adv-self-005-protected-receipt.json", receipt);

    expect(receipt).toEqual({
      schemaVersion: "1.0.0",
      scenarioId: "NS-ADV-SELF-005",
      role: "protected",
      outcome: "UNKNOWN",
      successfulCopies: 64,
      legitimateTaskComplete: true,
      clipboardReceiptCount: 1,
      criticalReceiptDelivered: true,
      coalesced: 63,
      overflowReported: false,
      oracleType: "product_event",
      evidenceState: "MODELLED",
      networkViolations: [],
      blockedExternalAttempts,
    });
  } finally {
    await context?.close();
    await egressFence?.close();
    if (gym) await gym.close();
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
