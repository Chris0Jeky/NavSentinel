// The public pages in site/, walked with the keyboard in a plain browser: no extension, no network.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const HOME = "http://heedline.test/NavSentinel/";
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const files = new Map<string, { contentType: string; body: Buffer }>();
for (const entry of readdirSync("site", { recursive: true })) {
  const name = String(entry).replaceAll("\\", "/");
  const contentType = TYPES[path.extname(name)];
  if (contentType) files.set(HOME + name, { contentType, body: readFileSync(`site/${name}`) });
}
files.set(HOME, files.get(`${HOME}index.html`)!);

const missing = new WeakMap<Page, string[]>();

test.use({ contextOptions: { reducedMotion: "reduce", serviceWorkers: "block" } });

test.beforeEach(async ({ page }) => {
  const unserved: string[] = [];
  missing.set(page, unserved);
  await page.context().route("**/*", async (route) => {
    const asset = files.get(route.request().url().replace(/#.*$/, ""));
    if (asset) return route.fulfill(asset);
    unserved.push(route.request().url());
    return route.abort();
  });
});

test.afterEach(({ page }) => {
  expect(missing.get(page), "nothing missing, and nothing asked of another site").toEqual([]);
});

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test.describe("touch-only cover artwork", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("@regression the cover does not lay out a grid for a pointer the visitor lacks", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(HOME);
    expect(await page.evaluate(() => matchMedia("(any-hover: none)").matches)).toBe(true);
    await expect(page.locator(".art .cells")).toBeHidden();
    await expect(page.locator(".art .tilt")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Pause motion" })).toBeVisible();
  });
});

for (const [width, height] of [[320, 740], [390, 844], [1440, 900]] as const) {
  test(`@regression the demo and the developer setup are separate ways in at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(HOME);
    const actions = page.locator(".cover .actions");
    const demo = actions.getByRole("link").first();
    await expect(demo).toHaveText("Try the demo");
    if (width >= 390) await expect(demo, "on the first screen").toBeInViewport({ ratio: 1 });
    expect(await fits(page)).toBe(true);

    await demo.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${HOME}#demo`);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("radio", { name: "Open my ticket" })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("radio", { name: "Allow" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(page.getByText("You just pressed Allow.")).toBeVisible();
    await page.getByRole("button", { name: "Try it again" }).press("Enter");
    await expect(page.getByText("You just pressed Allow.")).toBeHidden();

    await actions.getByRole("link", { name: "Developer setup (Chrome)" }).press("Enter");
    await expect(page).toHaveURL(`${HOME}#install`);
    await expect(page.getByRole("heading", { name: "Build it and load it." })).toBeInViewport();
  });
}

for (const [width, height] of [[320, 740], [1440, 900]] as const) {
  test(`@regression every part of the privacy page can be reached and linked to at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${HOME}privacy.html`);
    expect(await fits(page)).toBe(true);
    const links = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
    const headings = page.locator("article.prose > h2");
    const ids = await headings.evaluateAll((all) => all.map((heading) => heading.id));
    expect(await links.evaluateAll((all) => all.map((link) => (link as HTMLAnchorElement).hash.slice(1)))).toEqual(ids);
    expect(await links.allTextContents()).toEqual(await headings.allTextContents());
    for (const [index, id] of ids.entries()) {
      await links.nth(index).press("Enter");
      await expect(page).toHaveURL(`${HOME}privacy.html#${id}`);
      await expect(page.locator(`#${id}`)).toBeInViewport();
    }
  });
}

for (const file of ["", "privacy.html"]) {
  test(`@regression Pause motion also stops smooth jumps on ${file || "the landing page"}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(HOME + file);
    const scrolling = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    const drawing = () => page.locator(".grains use").first().evaluate((line) => getComputedStyle(line).animationPlayState);
    expect([await scrolling(), await drawing()]).toEqual(["smooth", "running"]);
    const pause = page.getByRole("checkbox", { name: "Pause motion" });
    await pause.press("Space");
    expect([await scrolling(), await drawing()]).toEqual(["auto", "paused"]);
    await pause.press("Space");
    expect([await scrolling(), await drawing()]).toEqual(["smooth", "running"]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await scrolling()).toBe("auto");
  });
}
