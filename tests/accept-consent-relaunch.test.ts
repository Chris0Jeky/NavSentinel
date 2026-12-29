import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchUntilWorkerStarts } from "../scripts/accept-consent.mjs";

const WORKER = { url: () => "chrome-extension://abc/service-worker-loader.js" };
const OTHER = { url: () => "chrome-extension://xyz/background.js" };

/** A browser whose Heedline worker is there at once, comes later, or never comes. */
function browser(kind: "now" | "later" | "never" | "crashes") {
  const context = {
    waits: [] as number[],
    closed: 0,
    serviceWorkers: () => (kind === "now" ? [OTHER, WORKER] : [OTHER]),
    waitForEvent: async (_event: string, { predicate, timeout }: { predicate: (w: typeof WORKER) => boolean; timeout: number }) => {
      context.waits.push(timeout);
      if (kind === "crashes") throw new Error("Target page, context or browser has been closed");
      if (kind === "never") throw Object.assign(new Error(`Timeout ${timeout}ms exceeded`), { name: "TimeoutError" });
      return [OTHER, WORKER].find(predicate);
    },
    close: async () => { context.closed += 1; },
  };
  return context;
}

describe("launching a test browser until Heedline's worker starts", () => {
  let profile: string;
  let warn: ReturnType<typeof vi.spyOn>;

  /** Each launch leaves a file behind, as Chromium does. Returns what every launch found in the profile. */
  const launcher = (...browsers: ReturnType<typeof browser>[]) => {
    const found: string[][] = [];
    const launch = async () => {
      found.push(fs.readdirSync(profile).sort());
      fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
      fs.writeFileSync(path.join(profile, "Default", `launch-${found.length}`), "");
      return browsers[found.length - 1] as unknown as BrowserContext;
    };
    return { found, launch };
  };

  beforeEach(() => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-relaunch-"));
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  it.each(["now", "later"] as const)("launches once when the worker comes (%s)", async (kind) => {
    const only = browser(kind);
    const { found, launch } = launcher(only);
    const result = await launchUntilWorkerStarts(launch, profile);
    expect(result).toEqual({ context: only, worker: WORKER });
    expect(found).toHaveLength(1);
    expect(only.closed).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("closes a browser without a worker, empties its profile, and launches once more, saying so", async () => {
    const [first, second] = [browser("never"), browser("later")];
    const { found, launch } = launcher(first, second);
    const result = await launchUntilWorkerStarts(launch, profile, 50);
    expect(result).toEqual({ context: second, worker: WORKER });
    expect([first.closed, second.closed]).toEqual([1, 0]);
    expect(found, "the second launch starts from an empty profile too").toEqual([[], []]);
    expect(first.waits).toEqual([50]);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/did not start within 50 ms.*launching once more/);
  });

  it("gives up after the second launch and leaves no browser open", async () => {
    const [first, second] = [browser("never"), browser("never")];
    const { found, launch } = launcher(first, second);
    await expect(launchUntilWorkerStarts(launch, profile, 50)).rejects.toThrow(/Timeout 30000ms/);
    expect(found).toHaveLength(2);
    expect([first.closed, second.closed]).toEqual([1, 1]);
  });

  it("never relaunches or empties a profile that already held data", async () => {
    fs.writeFileSync(path.join(profile, "kept"), "a restart test's profile");
    const only = browser("never");
    const { found, launch } = launcher(only);
    await expect(launchUntilWorkerStarts(launch, profile, 50)).rejects.toThrow(/Timeout 30000ms/);
    expect(found).toHaveLength(1);
    expect(only.closed).toBe(1);
    expect(fs.readFileSync(path.join(profile, "kept"), "utf8")).toBe("a restart test's profile");
  });

  it("does not hide a browser that crashed", async () => {
    const only = browser("crashes");
    const { found, launch } = launcher(only);
    await expect(launchUntilWorkerStarts(launch, profile, 50)).rejects.toThrow(/has been closed/);
    expect(found).toHaveLength(1);
    expect(only.closed).toBe(1);
  });
});
