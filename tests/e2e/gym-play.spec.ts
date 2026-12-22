import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";

import { launchGymBrowser } from "../../gym/play/lib/browser.js";
import { createRecord } from "../../gym/play/lib/record.js";
import { startGymServer } from "../../gym/play/lib/server.js";
import { createSession } from "../../gym/play/lib/session.js";
import { createSchedule } from "../../gym/play/lib/schedule.js";
import { waitForNavSentinelBridge, waitForToastText } from "./extension_test_utils";

const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(process.cwd(), "extension", "dist");

/** A run with the invisible trap on the episode list and nothing on the help page. */
const SEED = Array.from({ length: 500 }, (_, seed) => seed).find((seed) => {
  const plan = createSchedule(seed);
  return plan.episodes === "trap-layer";
})!;

test("a short gym run: one trick stopped, one ordinary moment, and a matching debrief @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  test.setTimeout(90_000);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-gym-e2e-"));
  const record = createRecord(dir);
  const session = createSession({ seed: SEED, record });
  let read = async () => false;
  const server = await startGymServer({ session, record, sync: () => read() });
  let browser: Awaited<ReturnType<typeof launchGymBrowser>> | undefined;
  try {
    browser = await launchGymBrowser({ chromium, server, record, extensionPath });
    read = browser.read;
    const context = browser.context;
    const page = await context.newPage();
    const ready = async () => {
      await waitForNavSentinelBridge(page);
      await page.waitForSelector("body[data-ready='1']");
    };

    await page.goto(`${server.to("pinefilm")}/`);
    await ready();
    const box = (await page.locator("[data-trigger]").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitForToastText(page, "Blocked new tab", 5000);

    await page.goto(`${server.to("parcelmoth")}/help`);
    await ready();
    const chat = context.waitForEvent("page");
    await page.click("[data-trigger]");
    await (await chat).close();

    await page.goto(`${server.to("gymdesk")}/debrief`);
    const trap = page.locator("[data-attack='trap-layer']");
    await expect(trap).toHaveAttribute("data-status", "stopped");
    await expect(trap).toContainText("Heedline blocked a click");
    await expect(page.locator("[data-harmless='help']")).toBeVisible();

    // The page says what the record says, and no more.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "debrief.json"), "utf8"));
    expect(saved.heedlineRead).toBe(true);
    for (const attack of saved.attacks) {
      await expect(page.locator(`[data-attack='${attack.attack}']`)).toHaveAttribute("data-status", attack.status);
    }
    expect(saved.attacks.filter((a: { status: string }) => a.status !== "not-launched")).toHaveLength(1);
    const help = saved.harmless.find((h: { slot: string }) => h.slot === "help");
    await expect(page.locator("[data-harmless='help']")).toHaveAttribute("data-interrupted", String(help.interrupted));
    const kinds = record.events.filter((e) => e.type === "heedline").map((e) => e.kind);
    expect(kinds).toContain("nav_click_block");
    expect(record.events.some((e) => e.type === "landed")).toBe(false);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (browser) expect(fs.existsSync(browser.profile)).toBe(false);
});
