/* global setInterval, clearInterval */
/** The throwaway Chrome, and the copy of Heedline's event log taken from it. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeHeedlineEntry } from "./record.js";

const EVENT_LOG_KEY = "sentinelsuite:event_log_v1";

export function assertExtensionBuild(extensionPath) {
  if (!fs.existsSync(path.join(extensionPath, "manifest.json"))) {
    throw new Error(`No Heedline build at ${extensionPath}. Run: npm run build`);
  }
}

/**
 * Throws unless Heedline's page scripts are running on this gym page. Stored
 * consent is not proof: the marks below are set by the scripts themselves.
 */
export async function assertProtected(page, timeout = 15_000) {
  try {
    await page.waitForFunction(
      () => ["capture-ready", "bridge-ready"].every(
        (mark) => document.documentElement.getAttribute(`data-navsentinel-${mark}`) === "1",
      ),
      undefined,
      { timeout },
    );
  } catch (error) {
    throw new Error(
      "Heedline is not protecting pages in the gym Chrome, so the session was not started. "
        + "Run npm run build and try again.",
      { cause: error },
    );
  }
}

/** Copies new log entries into the record. Returns false if the log could not be read. */
export function createLogReader(context, record) {
  const seen = new Set();
  const sync = async () => {
    const worker = context.serviceWorkers().find((w) => w.url().startsWith("chrome-extension://"));
    if (!worker) return false;
    try {
      const entries = await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key] ?? [],
        EVENT_LOG_KEY,
      );
      for (const entry of entries) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        record.event("heedline", sanitizeHeedlineEntry(entry));
      }
      return true;
    } catch {
      return false;
    }
  };
  // One read at a time, or the same entry could be recorded twice.
  // True once any read worked: the log cannot be read after the window closes.
  let everRead = false;
  let queue = Promise.resolve();
  return () => (queue = queue.then(sync).then((ok) => (everRead ||= ok)));
}

export async function launchGymBrowser({ chromium, server, record, extensionPath, headless = false }) {
  assertExtensionBuild(extensionPath);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-gym-"));
  const remove = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless,
      viewport: null,
      // Ctrl+C is handled by the runner, which also deletes the profile.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      ignoreDefaultArgs: ["--enable-automation"],
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        `--proxy-server=${server.proxy}`,
        // Loopback goes through the proxy too, so no page can reach a local service.
        "--proxy-bypass-list=<-loopback>",
        `--ignore-certificate-errors-spki-list=${server.spkiHash}`,
      ],
    });
  } catch (error) {
    remove();
    throw error;
  }
  const read = createLogReader(context, record);
  const timer = setInterval(() => void read(), 1000);
  let closed = false;
  return {
    context,
    profile,
    read,
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await read();
      await context.close().catch(() => undefined);
      remove();
    },
  };
}
