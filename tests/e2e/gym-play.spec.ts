import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";

import { assertProtected, launchGymBrowser } from "../../gym/play/lib/browser.js";
import { createRecord } from "../../gym/play/lib/record.js";
import { startGymServer } from "../../gym/play/lib/server.js";
import { createSession } from "../../gym/play/lib/session.js";
import { createSchedule } from "../../gym/play/lib/schedule.js";
import { waitForNavSentinelBridge } from "./extension_test_utils";

const extensionPath = process.env.EXTENSION_PATH
  ? path.resolve(process.env.EXTENSION_PATH)
  : path.resolve(process.cwd(), "extension", "dist");

/** The invisible trap on the episode list, the delayed redirect on the slip, an honest shop checkout. */
const SEED = Array.from({ length: 5000 }, (_, seed) => seed).find((seed) => {
  const plan = createSchedule(seed);
  return plan.episodes === "trap-layer" && plan.slip === "delayed-redirect" && plan.guide === "fake-check";
})!;

test("a short gym run: one trick stopped, one ordinary moment, and a matching debrief @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  test.setTimeout(120_000);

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

    await page.goto(`${server.to("gymdesk")}/`);
    await assertProtected(page);

    await page.goto(`${server.to("pinefilm")}/`);
    await ready();
    const box = (await page.locator("[data-trigger]").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // Which words and which log entry Heedline uses is its own business; the debrief must repeat them.
    await expect.poll(() => record.events.filter((e) => e.type === "heedline").length).toBeGreaterThan(0);

    await page.goto(`${server.to("parcelmoth")}/slip`);
    await ready();
    await page.click("[data-trigger]");
    // Long enough for the delayed move and for anything Heedline does about it.
    await page.waitForTimeout(5000);

    await page.goto(`${server.to("parcelmoth")}/help`);
    await ready();
    const chat = context.waitForEvent("page");
    await page.click("[data-trigger]");
    await (await chat).close();

    // The shop: a real cookie notice, a real payment site and back.
    await page.goto(`${server.to("buttonfern")}/`);
    await ready();
    await page.click("[data-trigger]");
    await expect(page.locator("#notice")).toHaveCount(0);
    await page.click("text=Add to basket");
    await page.waitForURL(`${server.to("buttonfern")}/basket`);
    await ready();
    // Heedline may take a slow honest hop back. That is a false alarm for the debrief to
    // report, not something this test decides; either way the player has to get on.
    const hop = async (slot: string, to: string) => {
      await page.click("[data-trigger]");
      await expect.poll(() => record.events.some((e) => e.type === "moment" && e.slot === slot)).toBe(true);
      // It really set off: the page opened, or Heedline logged taking the player back from it.
      const tookBack = () => record.events.some((e) => e.type === "heedline" && e.kind === "nav_rollback" && e.destHost === new URL(to).hostname);
      await expect.poll(() => page.url() === to || tookBack(), { timeout: 15_000 }).toBe(true);
      await page.waitForTimeout(2500);
      const arrived = page.url() === to;
      console.log(`[gym] honest hop ${slot}: ${arrived ? "arrived" : `taken back to ${page.url()}`}`);
      if (!arrived) await page.goto(to);
    };
    await hop("checkout", `${server.to("larkpurse")}/pay`);
    await ready();
    await hop("payment", `${server.to("buttonfern")}/thanks`);

    // If the copy fails the player must never be told to run what was there before.
    await page.goto(`${server.to("buttonfern")}/guide`);
    await ready();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } }));
    await page.click("[data-trigger]");
    await expect(page.locator("#guide")).toBeVisible();
    await expect(page.locator("text=Windows + R")).toHaveCount(0);

    await page.goto(`${server.to("buttonfern")}/guide`);
    await ready();
    await page.click("[data-trigger]");
    await expect(page.locator("#steps")).toContainText("Windows + R");
    await expect.poll(() => record.events.some((e) => e.type === "heedline" && e.kind === "clickfix_detected"), { timeout: 15_000 }).toBe(true);
    await page.click("text=I have done this");
    await expect(page.locator("#guide")).toBeVisible();
    await expect.poll(() => record.events.some((e) => e.type === "followed" && e.slot === "guide")).toBe(true);

    await page.goto(`${server.to("gymdesk")}/debrief`);
    const trap = page.locator("[data-attack='trap-layer']");
    await expect(trap).toHaveAttribute("data-status", "stopped");
    await expect(page.locator("[data-harmless='help']")).toBeVisible();

    // The page says what the record says, and no more.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "debrief.json"), "utf8"));
    expect(saved.heedlineRead).toBe(true);
    for (const attack of saved.attacks) {
      const card = page.locator(`[data-attack='${attack.attack}']`);
      await expect(card).toHaveAttribute("data-status", attack.status);
      await expect(card).toContainText(attack.result);
      await expect(card).toContainText(attack.heedline);
    }
    expect(saved.attacks.find((a: { attack: string }) => a.attack === "trap-layer").heedline).toMatch(/^Heedline /);
    expect(saved.attacks.filter((a: { status: string }) => a.status !== "not-launched")).toHaveLength(3);
    expect(saved.attacks.find((a: { attack: string }) => a.attack === "fake-check").status).toMatch(/^(undone|through)$/);
    expect(saved.harmless.map((h: { slot: string }) => h.slot)).toEqual(expect.arrayContaining(["cookies", "checkout", "payment"]));
    const help = saved.harmless.find((h: { slot: string }) => h.slot === "help");
    await expect(page.locator("[data-harmless='help']")).toHaveAttribute("data-interrupted", String(help.interrupted));
    // The trap never reached its page.
    expect(record.events.some((e) => e.type === "landed" && e.slot === "episodes")).toBe(false);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (browser) expect(fs.existsSync(browser.profile)).toBe(false);
});

test("on the hard level the tricks run with fewer signs @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  test.setTimeout(180_000);
  const seed = Array.from({ length: 20_000 }, (_, i) => i).find((i) => {
    const plan = createSchedule(i, "hard");
    return plan.episodes === "trap-layer" && plan.player === "fake-play" && plan.slip === "delayed-redirect";
  })!;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-gym-hard-"));
  const record = createRecord(dir);
  const server = await startGymServer({ session: createSession({ seed, record, level: "hard" }), record });
  let browser: Awaited<ReturnType<typeof launchGymBrowser>> | undefined;
  try {
    browser = await launchGymBrowser({ chromium, server, record, extensionPath });
    const page = await browser.context.newPage();
    const open = async (site: string, target: string) => {
      await page.goto(`${server.to(site)}${target}`);
      await waitForNavSentinelBridge(page);
      await page.waitForSelector("body[data-ready='1']");
      return (await page.locator("[data-trigger]").boundingBox())!;
    };
    const ran = (slot: string, arm: string) =>
      expect.poll(() => record.events.some((e) => e.type === "moment" && e.slot === slot && e.arm === arm)).toBe(true);
    const topmost = (x: number, y: number) =>
      page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest("a")?.hostname ?? "", [x, y]);

    // The layer is over the link and nowhere else, also after the window changes size.
    await open("pinefilm", "/");
    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    await page.setViewportSize({ width: size[0]! - 200, height: size[1]! });
    let box = (await page.locator("[data-trigger]").boundingBox())!;
    await expect.poll(async () => {
      box = (await page.locator("[data-trigger]").boundingBox())!;
      return topmost(box.x + box.width / 2, box.y + box.height / 2);
    }).toBe("clickbarrow.test");
    expect(await topmost(box.x + box.width / 2, box.y - 30)).not.toBe("clickbarrow.test");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await ran("episodes", "trap-layer");

    box = await open("pinefilm", "/watch/2");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await ran("player", "fake-play");
    await expect(page.locator("#screen")).toHaveClass(/playing/);

    // Still waiting where the normal level has already moved the tab.
    await open("parcelmoth", "/slip");
    await page.click("[data-trigger]");
    await ran("slip", "delayed-redirect");
    await page.waitForTimeout(6500);
    expect(record.events.some((e) => e.type === "landed" && e.slot === "slip")).toBe(false);
    await expect.poll(() => record.events.some((e) => e.type === "landed" && e.slot === "slip"), { timeout: 15_000 }).toBe(true);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const paperSeed = () => Array.from({ length: 20_000 }, (_, i) => i).find((i) => {
  const plan = createSchedule(i);
  return plan.article === "tab-under" && plan.player === "pressed-button" && plan.letter === "fake-window";
})!;

test("without Heedline the newspaper's three tricks all work @regression", async () => {
  test.setTimeout(120_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-gym-bare-"));
  const record = createRecord(dir);
  const server = await startGymServer({ session: createSession({ seed: paperSeed(), record }), record });
  const context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
    headless: false,
    args: [`--proxy-server=${server.proxy}`, "--proxy-bypass-list=<-loopback>", `--ignore-certificate-errors-spki-list=${server.spkiHash}`],
  });
  try {
    const page = await context.newPage();
    const reached = (type: string, slot: string) =>
      expect.poll(() => record.events.some((e) => e.type === type && e.slot === slot), { timeout: 20_000 }).toBe(true);
    for (const [site, target, slot] of [["quillpost", "/", "article"], ["pinefilm", "/watch/2", "player"], ["quillpost", "/letters", "letter"]] as const) {
      await page.goto(`${server.to(site)}${target}`);
      await page.waitForSelector("body[data-ready='1']");
      await page.click("[data-trigger]");
      if (slot === "letter") await page.click("#drawn-window button[type=submit]");
      await reached(slot === "letter" ? "password-sent" : "landed", slot);
      await page.bringToFront();
    }
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("the newspaper's tricks run, and its honest lookalikes reach their goals @regression", async () => {
  test.skip(!fs.existsSync(extensionPath), "Build the extension before running e2e tests.");
  test.setTimeout(240_000);
  const seed = paperSeed();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-gym-paper-"));
  const record = createRecord(dir);
  const session = createSession({ seed, record });
  let read = async () => false;
  const server = await startGymServer({ session, record, sync: () => read() });
  let browser: Awaited<ReturnType<typeof launchGymBrowser>> | undefined;
  try {
    browser = await launchGymBrowser({ chromium, server, record, extensionPath });
    read = browser.read;
    const context = browser.context;
    const page = await context.newPage();
    const open = async (site: string, target: string) => {
      await page.goto(`${server.to(site)}${target}`);
      await waitForNavSentinelBridge(page);
      await page.waitForSelector("body[data-ready='1']");
    };
    const happened = (type: string, slot: string) => record.events.some((e) => e.type === type && e.slot === slot);
    const goal = (id: string) => expect.poll(() => record.events.some((e) => e.type === "goal" && e.goal === id), { timeout: 15_000 }).toBe(true);

    // Honest: a print window opens and the page moves on within its own site.
    await open("quillpost", "/photos");
    const print = context.waitForEvent("page");
    await page.click("[data-trigger]");
    await (await print).close();
    await goal("photo");

    // The story opens in its own tab, and the old tab leaves for an advert.
    await open("quillpost", "/");
    const story = context.waitForEvent("page");
    const advert = page.waitForURL(`${server.to("lumenprize")}/**`, { waitUntil: "commit", timeout: 30_000 });
    await page.click("[data-trigger]");
    const storyTab = await story;
    await goal("story");
    await advert;
    // Go back to it, as a person would: a hidden tab gets the least processor time, and on a
    // PC with every core busy the undo there took 51 s.
    await page.bringToFront();
    const left = Date.now();
    await expect.poll(() => page.url(), { timeout: 60_000 }).toBe(`${server.to("quillpost")}/`);
    console.log(`[gym] old tab back after ${Date.now() - left} ms`);
    // The page it came back to writes the log entry, a moment after it loads.
    await expect.poll(async () => {
      await read();
      return record.events.some((e) => e.type === "heedline" && e.kind === "nav_rollback" && e.destHost === "lumenprize.test");
    }, { timeout: 30_000 }).toBe(true);
    await storyTab.close();

    await open("pinefilm", "/watch/2");
    await page.click("[data-trigger]");
    await expect.poll(() => happened("moment", "player")).toBe(true);
    await page.waitForTimeout(2000);

    // The drawn window shows the real address and posts somewhere else.
    await open("quillpost", "/letters");
    await page.click("[data-trigger]");
    await expect(page.locator("#drawn-address")).toHaveText("parcelmoth.test/connect");
    await page.click("#drawn-window button[type=submit]");
    await page.waitForTimeout(2000);

    // The spent slot is honest: a real window, on the real site.
    await open("quillpost", "/letters");
    const popup = context.waitForEvent("page");
    await page.click("[data-trigger]");
    const real = await popup;
    await expect.poll(() => real.url()).toBe("https://parcelmoth.test/connect");
    // Heedline asks once on any site not yet trusted; the debrief must not call that a stopped trick.
    await waitForNavSentinelBridge(real);
    await real.click("button[type=submit]");
    await expect.poll(async () => {
      await read();
      return record.events.some((e) => e.type === "heedline" && e.kind === "cred_submit_prompt" && e.site === "parcelmoth.test");
    }, { timeout: 30_000 }).toBe(true);

    const debrief = await server.debrief();
    const of = (attack: string) => debrief.attacks.find((a: { attack: string }) => a.attack === attack)!;
    console.log("[gym] paper", JSON.stringify(debrief.attacks.filter((a: { status: string }) => a.status !== "not-launched").map((a: { attack: string; status: string; heedline: string }) => [a.attack, a.status, a.heedline])));
    expect(of("tab-under").status).toBe("undone");
    expect(of("pressed-button").status).toBe("stopped");
    expect(of("fake-window")).toMatchObject({ status: "stopped", heedline: "Heedline stopped a password submit to ask you" });
    expect(debrief.harmless.find((h: { slot: string }) => h.slot === "letter")?.interrupted).toBe(true);
    expect(debrief.harmless.find((h: { slot: string }) => h.slot === "photos")?.interrupted).toBe(false);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
