import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { extname } from "node:path";
import { chromium } from "playwright";

const site = new URL("../../site/", import.meta.url);
const home = "http://heedline.test/NavSentinel/";
const types = { ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const files = new Map();
let browser;

before(async () => {
  // Preload only shipped page assets. Every request, including fonts and SVG
  // references, is fulfilled in memory; there is no web server or extension.
  for (const dir of ["", "assets/", "fonts/"]) {
    for (const name of await readdir(new URL(dir, site))) {
      const type = types[extname(name)];
      if (!type) continue;
      files.set(home + dir + name, { contentType: type, body: await readFile(new URL(dir + name, site)) });
    }
  }
  files.set(home, files.get(home + "index.html"));
  browser = await chromium.launch({ chromiumSandbox: true, ...(process.env.HEEDLINE_SITE_CHROMIUM
    ? { executablePath: process.env.HEEDLINE_SITE_CHROMIUM } : {}) });
});
after(async () => { await browser?.close(); });

async function offlinePage(t, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  t.after(() => context.close());
  const unserved = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    url.hash = "";
    const asset = files.get(url.href);
    if (asset) return route.fulfill(asset);
    unserved.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(home);
  t.after(() => assert.deepEqual(unserved, [], "no external or missing resource or destination"));
  return page;
}

for (const width of [320, 390, 1440]) {
  test(`no-install visitor and developer have distinct paths at ${width}px`, async t => {
    const page = await offlinePage(t, width);
    const hero = page.locator(".cover .actions");
    const demo = hero.getByRole("link", { name: /try the demo/i });
    assert.equal(await demo.count(), 1, "hero has a named demo link");
    assert.equal(await hero.getByRole("link").first().getAttribute("href"), "#demo");
    await demo.focus();
    await page.keyboard.press("Enter");
    assert.equal(new URL(page.url()).hash, "#demo");
    await page.keyboard.press("Tab");
    assert.equal(await page.getByRole("radio", { name: "Open my ticket" }).evaluate(el => el === document.activeElement), true);
    await page.goto(home);
    await hero.getByRole("link", { name: "Developer setup (Chrome)" }).click();
    assert.equal(new URL(page.url()).hash, "#install");
    const setup = await page.locator("#install").innerText();
    for (const detail of ["Chrome 119", "Git", "Node.js", "npm ci", "npm run build", "extension/dist", "Load unpacked", "Heedline card", "Remove"])
      assert.ok(setup.includes(detail), `developer setup identifies ${detail}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

for (const width of [320, 1440]) {
  test(`privacy chapters are reachable by keyboard and shareable at ${width}px`, async t => {
    const page = await offlinePage(t, width);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Privacy" }).click();
    const contents = page.getByRole("navigation", { name: "On this page" });
    assert.equal(await contents.count(), 1, "privacy notice has local contents navigation");
    const links = contents.getByRole("link");
    const ids = await page.locator("article.prose > h2").evaluateAll(headings => headings.map(h => h.id));
    assert.ok(ids.length > 0);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(await links.evaluateAll(items => items.map(a => a.hash.slice(1))), ids);
    for (const [i, id] of ids.entries()) {
      assert.ok(id, "a chapter has an address");
      await links.nth(i).focus();
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => document.activeElement.id), id);
      assert.equal(new URL(page.url()).hash, `#${id}`);
    }
    await page.reload();
    assert.equal(await page.locator(":target").evaluate(el => el.id), ids.at(-1));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

for (const target of ["landing", "privacy"]) {
  test(`Pause motion also stops navigation motion on the ${target} page`, async t => {
    const page = await offlinePage(t, 390);
    if (target === "privacy") await page.goto(home + "privacy.html");
    const toggle = page.getByRole("checkbox", { name: "Pause motion" });
    const scrollMode = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    // The system preference already wins without making a visitor opt in.
    assert.equal(await scrollMode(), "auto");
    assert.equal(await toggle.count(), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(await scrollMode(), "smooth");
    await toggle.focus();
    await page.keyboard.press("Space");
    assert.ok(await toggle.isChecked());
    assert.equal(await scrollMode(), "auto", "manual pause stops smooth scrolling too");
    const motion = page.locator(".grains use").first();
    assert.equal(await motion.evaluate(el => getComputedStyle(el).animationPlayState), "paused");
    if (target === "landing") {
      assert.equal(await page.locator(".desk .front").evaluate(el => getComputedStyle(el).transitionDuration), "0s");
    }
    const jump = target === "landing"
      ? page.locator(".cover").getByRole("link", { name: "Developer setup (Chrome)" })
      : page.getByRole("navigation", { name: "On this page" }).getByRole("link", { name: "How to clear or export data" });
    await jump.focus();
    await page.keyboard.press("Enter");
    const at = await page.locator(":target").boundingBox();
    assert.ok(at && at.y >= 0 && at.y < 80, "destination is in view immediately after keyboard navigation");
    await toggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await scrollMode(), "smooth");
    assert.equal(await motion.evaluate(el => getComputedStyle(el).animationPlayState), "running");
  });
}
