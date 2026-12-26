/**
 * Test and measurement support, never part of the extension: answer the consent
 * question (#455) in every throwaway browser that loads a built Heedline, the
 * way a person who accepts would leave it. Importing this file is enough.
 *
 * A launch that must see the unanswered state passes KEEP_CONSENT_UNANSWERED in
 * `args`; tests/e2e/consent.spec.ts does, and drives the real button.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

export const KEEP_CONSENT_UNANSWERED = "--heedline-test-keep-consent-unanswered";
const CONSENT_KEY = "sentinelsuite:consent_v1";
const CONSENT_VERSION = 1;
/** In 120 passing CI shards the first test, launch and test body included, never took 12 s. */
const FIRST_WAIT_MS = 12_000;
const LAST_WAIT_MS = 30_000;

const { chromium } = createRequire(import.meta.url)("playwright-core");
const proto = Object.getPrototypeOf(chromium);

function loadsConsentingBuild(args) {
  return args.some((arg) => arg.startsWith("--load-extension=") && arg.slice("--load-extension=".length).split(",")
    .some((dir) => fs.existsSync(path.join(dir, "page-scripts.json"))));
}

function findWorker(context, timeout) {
  const isOurs = (worker) => worker.url().endsWith("/service-worker-loader.js");
  return context.serviceWorkers().find(isOurs)
    ?? context.waitForEvent("serviceworker", { predicate: isOurs, timeout });
}

const isEmptyFolder = (folder) => !fs.existsSync(folder) || fs.readdirSync(folder).length === 0;

/**
 * Launch, and wait for Heedline's worker. Now and then one of the first browsers on a
 * cold CI runner never starts it: 30 s was not enough, and the next browser was fine. So a launch
 * without a worker is closed and made once more, and says so in the log. This is before
 * any test step, so it cannot hide a failed check. It needs a profile that was empty: one
 * with data in it belongs to a test about restarts, and is never emptied or relaunched.
 */
export async function launchUntilWorkerStarts(launch, userDataDir, firstWaitMs = FIRST_WAIT_MS) {
  const mayRelaunch = !userDataDir || isEmptyFolder(userDataDir);
  const context = await launch();
  try {
    return { context, worker: await findWorker(context, mayRelaunch ? firstWaitMs : LAST_WAIT_MS) };
  } catch (error) {
    await context.close().catch(() => undefined);
    if (!mayRelaunch || error?.name !== "TimeoutError") throw error;
  }
  const annotation = process.env.GITHUB_ACTIONS ? "::warning title=Browser launched twice::" : "";
  console.warn(`${annotation}Heedline's worker did not start within ${firstWaitMs} ms of the browser launch; launching once more`);
  // Everything in it came from the launch above. A half-installed extension must not carry over.
  for (const name of userDataDir && fs.existsSync(userDataDir) ? fs.readdirSync(userDataDir) : []) {
    fs.rmSync(path.join(userDataDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const second = await launch();
  try {
    return { context: second, worker: await findWorker(second, LAST_WAIT_MS) };
  } catch (error) {
    await second.close().catch(() => undefined);
    throw error;
  }
}

async function acceptConsent(worker) {
  await worker.evaluate(async ({ key, version }) => {
    const until = async (ready, what) => {
      const deadline = Date.now() + 15_000;
      while (!(await ready())) {
        if (Date.now() > deadline) throw new Error(`consent setup timed out: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    // First run: the worker records "asked" as it opens the question. Answer after that.
    await until(async () => (await chrome.storage.local.get(key))[key], "the question was not asked");
    if (!(await chrome.storage.local.get(key))[key].granted) {
      await chrome.storage.local.set({ [key]: { granted: true, version, at: Date.now() } });
    }
    await until(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 3,
      "the page scripts were not registered");
  }, { key: CONSENT_KEY, version: CONSENT_VERSION });
}

/**
 * Wrap the launcher. It must be the outermost wrapper: the branded-Chrome preload
 * takes --load-extension out of the arguments, so those configs call this again
 * after loading it.
 */
export function answerConsentOnLaunch() {
  if (proto.launchPersistentContext.answersConsent) return;
  const original = proto.launchPersistentContext;
  proto.launchPersistentContext = async function launchWithConsent(userDataDir, options = {}) {
    const args = options.args ?? [];
    const keep = args.includes(KEEP_CONSENT_UNANSWERED);
    const launch = () => original.call(this, userDataDir, keep
      ? { ...options, args: args.filter((arg) => arg !== KEEP_CONSENT_UNANSWERED) }
      : options);
    if (keep || !loadsConsentingBuild(args)) return launch();
    const { context, worker } = await launchUntilWorkerStarts(launch, userDataDir);
    try {
      await acceptConsent(worker);
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
    return context;
  };
  proto.launchPersistentContext.answersConsent = true;
}

answerConsentOnLaunch();
