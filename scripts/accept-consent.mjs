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

const { chromium } = createRequire(import.meta.url)("playwright-core");
const proto = Object.getPrototypeOf(chromium);

function loadsConsentingBuild(args) {
  return args.some((arg) => arg.startsWith("--load-extension=") && arg.slice("--load-extension=".length).split(",")
    .some((dir) => fs.existsSync(path.join(dir, "page-scripts.json"))));
}

async function acceptConsent(context) {
  const isOurs = (worker) => worker.url().endsWith("/service-worker-loader.js");
  const worker = context.serviceWorkers().find(isOurs)
    ?? await context.waitForEvent("serviceworker", { predicate: isOurs, timeout: 30_000 });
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
    const context = await original.call(this, userDataDir, keep
      ? { ...options, args: args.filter((arg) => arg !== KEEP_CONSENT_UNANSWERED) }
      : options);
    if (keep || !loadsConsentingBuild(args)) return context;
    try {
      await acceptConsent(context);
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
    return context;
  };
  proto.launchPersistentContext.answersConsent = true;
}

answerConsentOnLaunch();
