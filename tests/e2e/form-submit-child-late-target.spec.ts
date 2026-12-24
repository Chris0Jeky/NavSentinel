/**
 * #898: the page guard judges a frame's form before the frame's own `submit`
 * listeners run, and those can still point the form at the whole tab. The worker
 * undoes that move. (Chrome 159 has read the target before `formdata` listeners run.)
 * The second test checks that forms meant to take the tab are left alone.
 */
import { chromium, expect, test, type BrowserContext, type Frame, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DBLCLICK_WINDOW_MS } from "../../extension/src/shared/doubleclick_timing";
import { decideInReviewWindow, evaluateInCredentialModal, frameViewportOffset, getServiceWorker, waitForToastText } from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const PARENT = "http://parent.test/";
const LANDING = "http://elsewhere.test/land";
const ROLLED_BACK = "Heedline rolled back a suspicious redirect to elsewhere.test";
// A tab whose address was typed is left alone this long (TYPED_ORIGIN_TTL_MS), and
// Playwright's goto counts as typing.
const PAST_TYPED_ADDRESS_MS = 5_500;

const form = (attributes: string, script = "", field = '<input name="a" value="1">') =>
  `<form id="f" action="${LANDING}" ${attributes}>${field}<button id="b">Go</button></form><script>${script}</script>`;
const LATE = 'f.addEventListener("submit", () => { f.target = "_top"; });';

type Case = { child: string; act?: (frame: Frame, page: Page) => Promise<void>; top?: string };
const run = async (frame: Frame): Promise<void> => {
  // Let the call return before the page goes away.
  await frame.evaluate(() => { setTimeout((window as unknown as { run(): void }).run, 0); });
};

/** A frame that posts to the whole tab some time after a click in it, as a payment form does. */
const postsAfterClick = (ms: number): Case => ({
  child: '<button id="p" type="button">Pay</button>'
    + form('method="post"', `${LATE} p.onclick = () => setTimeout(() => f.requestSubmit(b), ${ms});`),
  act: (frame) => frame.click("#p"),
});

/** Submits the sign-in form and presses a button of Heedline's prompt. */
const answerPrompt = async (frame: Frame, page: Page, label: string): Promise<void> => {
  await frame.click("#b", { noWaitAfter: true });
  await expect.poll(() => evaluateInCredentialModal(frame, function (this: ShadowRoot) {
    return !!this.querySelector(".overlay");
  }), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(DBLCLICK_WINDOW_MS + 700);
  const buttons = await evaluateInCredentialModal(frame, function (this: ShadowRoot) {
    return Array.from(this.querySelectorAll("button")).map((b) => {
      const rect = b.getBoundingClientRect();
      return { label: b.textContent, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
  });
  const point = buttons!.find((b) => b.label === (label === "Cancel" ? label : "Review"))!;
  const offset = await frameViewportOffset(frame);
  await page.mouse.click(point.x + offset.x, point.y + offset.y);
  if (label !== "Cancel") await decideInReviewWindow(page, label);
};
const PASSWORD = '<input name="password" type="password" value="dummy">';

const undone: Record<string, Case> = {
  "a post right after Cancel in the sign-in prompt": {
    child: form('method="post" target="_top"', "", PASSWORD) + `<form id="g" action="${LANDING}" method="post">
      <button id="c">Next</button></form><script>
      g.addEventListener("submit", () => { g.target = "_top"; }); run = () => g.requestSubmit(c);</script>`,
    act: async (frame, page) => {
      await answerPrompt(frame, page, "Cancel");
      await run(frame);
    },
  },
  "a post more than five seconds after a click in the frame": postsAfterClick(6_500),
  "a POST form retargeted in its submit listener": {
    child: form('method="post"', `${LATE} run = () => f.requestSubmit(b);`),
  },
  "a retargeted form inside a closed shadow tree": {
    child: `<div id="h"></div><script>
      const root = h.attachShadow({ mode: "closed" });
      root.innerHTML = \`${form('method="post"').replace("<script></script>", "")}\`;
      const f = root.querySelector("form"), b = root.querySelector("button");
      ${LATE} run = () => f.requestSubmit(b);</script>`,
  },
  "a frame that freezes after submitting": {
    child: form('method="post"', `${LATE}
      run = () => { f.requestSubmit(b); const end = Date.now() + 4000; while (Date.now() < end); };`),
  },
};

const kept: Record<string, Case & { landsIn: "tab" | "frame" }> = {
  "a form that stays in its frame": {
    landsIn: "frame",
    child: form('method="post"', "run = () => f.requestSubmit(b);"),
  },
  "a click on a button that takes the tab": {
    landsIn: "tab",
    child: form('method="post" target="_top"'),
    act: (frame) => frame.click("#b", { noWaitAfter: true }),
  },
  "a post 2.5 seconds after a click in the frame": { landsIn: "tab", ...postsAfterClick(2_500) },
  "Enter in a form without a button": {
    landsIn: "tab",
    child: form('method="post" target="_top"').replace(/<button.*<\/button>/, ""),
    act: (frame) => frame.press("[name=a]", "Enter", { noWaitAfter: true }),
  },
  "a page that posts its own form after a frame did": {
    landsIn: "tab",
    top: `<form id="own" method="post" action="${LANDING}"><button id="go">Go</button></form>`,
    child: form('method="post"', "run = () => f.requestSubmit(b);"),
    act: async (frame, page) => {
      await run(frame);
      await expect.poll(() => page.frames()[1]!.url(), { timeout: 15_000 }).toBe(LANDING);
      await page.evaluate(() => { setTimeout(() => document.getElementById("go")!.click(), 0); });
    },
  },
  "a sign-in approved in the prompt": {
    landsIn: "tab",
    child: form('method="post" target="_top"', "", PASSWORD),
    act: (frame, page) => answerPrompt(frame, page, "Proceed once"),
  },
};

async function withTabs(cases: Record<string, Case>, check: (name: string, page: Page, frame: Frame) => Promise<void>) {
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/late-target-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = await getServiceWorker(context);
    await worker.evaluate(() => {
      const seen: string[] = ((globalThis as unknown as { seen: string[] }).seen = []);
      chrome.webNavigation.onCommitted.addListener((d) => {
        if (d.frameId === 0) seen.push(`${d.url} ${d.transitionType} [${d.transitionQualifiers}]`);
      });
    });
    const html = (body: string) => ({ contentType: "text/html", body: `<!doctype html><body>${body}` });
    await context.route("http://parent.test/**", (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).search.slice(1));
      return route.fulfill(html(`${cases[name]!.top ?? ""}
        <iframe src="http://child.test/?${encodeURIComponent(name)}" style="width:900px;height:600px"></iframe>`));
    });
    await context.route("http://child.test/**", (route) =>
      route.fulfill(html(cases[decodeURIComponent(new URL(route.request().url()).search.slice(1))]!.child)));
    await context.route("http://elsewhere.test/**", (route) => route.fulfill(html("Landed")));
    const pages: Array<[string, Page]> = [];
    for (const name of Object.keys(cases)) {
      const page = await context.newPage();
      await page.goto(`${PARENT}?${encodeURIComponent(name)}`);
      await page.frames()[1]!.waitForFunction(() =>
        document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1");
      pages.push([name, page]);
    }
    await pages[0]![1].waitForTimeout(PAST_TYPED_ADDRESS_MS);
    for (const [name, page] of pages) {
      await test.step(name, async () => {
        await page.bringToFront();
        await check(name, page, page.frames()[1]!).catch(async (error: unknown) => {
          const seen = await worker.evaluate(() => (globalThis as unknown as { seen: string[] }).seen);
          throw new Error(`${String(error)}\nTab moves so far:\n${seen.join("\n")}`);
        });
      });
    }
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test("a frame's form that takes the tab late is undone (#898) @regression", async () => {
  test.setTimeout(240_000);
  await withTabs(undone, async (name, page, frame) => {
    const landed = page.waitForURL((url) => url.href.startsWith(LANDING), { waitUntil: "commit", timeout: 30_000 });
    // If the action below fails, report that and not this wait.
    landed.catch(() => {});
    await (undone[name]!.act ?? run)(frame, page);
    await landed;
    await page.waitForURL((url) => url.href.startsWith(PARENT), { timeout: 15_000 });
    await waitForToastText(page, ROLLED_BACK, 10_000);
  });
});

test("forms that mean to take the tab, or stay in the frame, are left alone (#898) @regression", async () => {
  test.setTimeout(240_000);
  await withTabs(kept, async (name, page, frame) => {
    const { act = run, landsIn } = kept[name]!;
    await act(frame, page);
    const where = () => (landsIn === "tab" ? page.url() : page.frames()[1]!.url());
    await expect.poll(where, { timeout: 15_000 }).toContain(LANDING);
    // An undo starts as soon as the new page is ready.
    await page.waitForTimeout(2_500);
    expect(where()).toContain(LANDING);
    if (landsIn === "frame") expect(page.url()).toContain(PARENT);
  });
});
