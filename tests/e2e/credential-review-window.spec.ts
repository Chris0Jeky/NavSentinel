import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SUITE_SETTINGS_KEY, TRUSTED_DOMAINS_KEY } from "../../extension/src/shared/storage";
import { DBLCLICK_WINDOW_MS } from "../../extension/src/shared/doubleclick_timing";
import {
  clickModalButton, decideInReviewWindow, getServiceWorker, readCredentialModal, reviewWindows, skipWithoutWindows,
  waitForCredentialModal, waitForReviewWindow,
} from "./extension_test_utils";

// #601: a sign-in is approved in Heedline's own window, never in the page.
// All fixture requests are intercepted locally; credentials are dummy data.
const LOGIN = `
  <form method="post" action="http://collector.test/collect">
    <input name="user" value="synthetic@example.invalid">
    <input name="password" type="password" value="dummy-601">
    <button id="go">Sign in</button>
  </form>`;
const PIP = `<video id="v" muted playsinline width="160" height="90"></video><button id="pip">Watch</button><script>
  const c = document.createElement("canvas"); c.width = 160; c.height = 90;
  c.getContext("2d").fillRect(0, 0, 160, 90);
  v.srcObject = c.captureStream(); v.play(); pip.onclick = () => v.requestPictureInPicture();</script>`;

/** What the fixture received, form by form. */
const bodies: string[] = [];

async function withPrompt(
  run: (page: Page, posts: () => number, context: BrowserContext) => Promise<void>, body = LOGIN,
): Promise<void> {
  const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ns-review-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = await getServiceWorker(context);
    await worker.evaluate(async (key) => {
      await chrome.storage.local.set({ [key]: {
        credential: { mode: "smart", promptOnUntrustedDomain: true, blockHttpPasswordSubmit: false },
        nav: { defaultMode: "smart", debug: false },
      } });
    }, SUITE_SETTINGS_KEY);
    let posts = 0;
    bodies.length = 0;
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body }));
    await context.route("http://player.test/**", (route) => route.fulfill({ contentType: "text/html", body: PIP }));
    await context.route("http://collector.test/**", async (route) => {
      if (route.request().method() === "POST") {
        posts++;
        bodies.push(route.request().postData() ?? "");
      }
      await route.fulfill({ contentType: "text/html", body: "<p>Fixture received</p>" });
    });
    const page = await context.newPage();
    await page.goto("http://victim.test/login");
    await page.waitForTimeout(300);
    await page.click("#go", { noWaitAfter: true });
    await waitForCredentialModal(page);
    await run(page, () => posts, context);
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

test("the page offers only Cancel and Review; the window approves once and closes (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts, context) => {
    expect((await readCredentialModal(page))!.buttons).toEqual(["Cancel", "Review"]);
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    await expect(review.locator("dd").nth(0)).toHaveText("victim.test");
    await expect(review.locator("dd").nth(1)).toHaveText("collector.test");
    await expect(review.getByRole("button")).toHaveText(
      ["Cancel", "Proceed once", "Trust victim.test", "Trust destination collector.test"]);

    // A synthetic press, and a real one before the wait is over, approve nothing.
    await review.evaluate(() => { document.querySelectorAll("button").forEach((b) => b.click()); });
    await review.evaluate(() => window.dispatchEvent(new Event("resize"))); // restarts the wait
    await review.getByRole("button", { name: "Proceed once" }).click();
    await expect(review.locator("#status")).toHaveText("Not ready yet, press again");
    expect(posts()).toBe(0);
    expect((await readCredentialModal(page))!.buttons, "the page's prompt is still waiting").toEqual(["Cancel", "Review"]);

    await decideInReviewWindow(page, "Proceed once");
    await expect.poll(posts).toBe(1);
    await expect.poll(() => reviewWindows(context)).toBe(0);
    await page.waitForTimeout(500);
    expect(posts()).toBe(1);
  });
});

test("closing the window decides nothing, and Review opens it again (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts, context) => {
    await clickModalButton(page, "Review");
    await (await waitForReviewWindow(page)).close();
    await page.waitForTimeout(500);
    expect(posts()).toBe(0);
    expect(await readCredentialModal(page), "the prompt still waits").not.toBeNull();

    // A second press replaces the first window; only one can answer.
    await clickModalButton(page, "Review");
    const first = await waitForReviewWindow(page);
    await clickModalButton(page, "Review");
    await expect.poll(() => first.isClosed()).toBe(true);
    await expect.poll(() => reviewWindows(context)).toBe(1);

    await clickModalButton(page, "Cancel");
    await expect.poll(() => reviewWindows(context), { message: "Cancel in the page closes the window" }).toBe(0);
    expect(await readCredentialModal(page)).toBeNull();
    expect(posts()).toBe(0);
  });
});

test("Cancel in the window stops the sign-in; a page that leaves closes the window (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts, context) => {
    await clickModalButton(page, "Review");
    await decideInReviewWindow(page, "Cancel");
    await expect.poll(() => readCredentialModal(page)).toBeNull();
    await expect.poll(() => reviewWindows(context)).toBe(0);

    await page.click("#go", { noWaitAfter: true });
    await waitForCredentialModal(page);
    await clickModalButton(page, "Review");
    await waitForReviewWindow(page);
    await page.goto("http://victim.test/elsewhere");
    await expect.poll(() => reviewWindows(context)).toBe(0);
    expect(posts()).toBe(0);
  });
});

test("Trust in the window saves the site and sends the sign-in (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts, context) => {
    await clickModalButton(page, "Trust victim.test");
    await expect.poll(posts).toBe(1);
    const worker = await getServiceWorker(context);
    expect(JSON.stringify(await worker.evaluate((key) => chrome.storage.local.get(key), TRUSTED_DOMAINS_KEY))).toContain("victim.test");
  });
});

for (const key of ["Enter", "Space"]) {
  test(`Review and approval work from the keyboard with ${key} (#601) @regression`, async () => {
    test.setTimeout(90_000);
    await withPrompt(async (page, posts) => {
      await expect.poll(async () => (await readCredentialModal(page))?.focused).toBe("Cancel");
      await page.keyboard.press("Tab");
      await page.keyboard.press(key);
      const review = await waitForReviewWindow(page);
      // Nothing is focused at first, so a key still held from the page presses nothing here.
      expect(await review.evaluate(() => document.activeElement?.id)).toBe("card");
      await review.waitForTimeout(DBLCLICK_WINDOW_MS + 300);
      await review.keyboard.press("Tab");
      await review.keyboard.press("Tab");
      await expect(review.getByRole("button", { name: "Proceed once" })).toBeFocused();
      await review.keyboard.press(key).catch((error: unknown) => { if (!review.isClosed()) throw error; });
      await expect.poll(posts).toBe(1);
    });
  });
}

test("a press that only brings the window back to the front approves nothing (#601) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withPrompt(async (page, posts, context) => {
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    // Playwright emulates focus for every page; this test needs real window focus.
    const cdp = await context.newCDPSession(review);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await page.bringToFront();
    await expect.poll(() => review.evaluate(() => document.hasFocus())).toBe(false);
    await review.waitForTimeout(DBLCLICK_WINDOW_MS + 300);
    await review.bringToFront();
    await expect.poll(() => review.evaluate(() => document.hasFocus())).toBe(true);
    await review.getByRole("button", { name: "Proceed once" }).click();
    await expect(review.locator("#status")).toHaveText("Not ready yet, press again");
    expect(posts()).toBe(0);
    await decideInReviewWindow(page, "Proceed once");
    await expect.poll(posts).toBe(1);
  });
});

test("a Picture-in-Picture window from the page blocks approval in the window (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts) => {
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    // The prompt covers the page's own button, so press it from the page with a real gesture.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Runtime.evaluate", { expression: "v.requestPictureInPicture()", userGesture: true });
    await expect.poll(() => page.evaluate(() => !!document.pictureInPictureElement)).toBe(true);
    await review.waitForTimeout(DBLCLICK_WINDOW_MS + 300);
    await review.getByRole("button", { name: "Proceed once" }).click();
    await expect(review.locator("#status")).toHaveText("Close Picture-in-Picture to continue");
    expect(posts()).toBe(0);
    await page.evaluate(() => document.exitPictureInPicture());
    await review.waitForTimeout(500);
    await decideInReviewWindow(page, "Proceed once");
    await expect.poll(posts).toBe(1);
  }, LOGIN + PIP);
});

test("a page that checks the form and sends it by script is not held again after a slow approval @regression", async () => {
  test.setTimeout(90_000);
  // Usual on pages with a captcha: the submit handler stops the form, checks, and calls form.submit().
  await withPrompt(async (page, posts) => {
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    await review.waitForTimeout(7_000); // Longer than any click in the page counts.
    await decideInReviewWindow(page, "Proceed once");
    await expect.poll(posts, { timeout: 10_000 }).toBe(1);
    await expect(page).toHaveURL("http://collector.test/collect");
  }, `${LOGIN}<script>
    const form = document.forms[0];
    form.addEventListener("submit", (e) => { e.preventDefault(); setTimeout(() => form.submit(), 800); });</script>`);
});

test("a sign-in keeps the value of a button that switches itself off after the click @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts) => {
    await expect(page.locator("#go")).toBeDisabled();
    await clickModalButton(page, "Proceed once");
    await expect.poll(posts, { timeout: 10_000 }).toBe(1);
    expect(bodies[0]).toContain("op=signin");
  }, LOGIN.replace('id="go"', 'id="go" name="op" value="signin" onclick="setTimeout(() => { this.disabled = true; })"'));
});

test("a sign-in that opens a new tab is still sent after a slow approval (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts) => {
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    // Chrome blocks a new tab 5 s after the page's own click. The press in our window reaches the
    // page with the answer and counts as one. Playwright's evaluate() counts too, so the wait is
    // longer than that and touches neither page.
    const box = (await review.getByRole("button", { name: "Proceed once" }).boundingBox())!;
    await new Promise((resolve) => setTimeout(resolve, 12_000));
    await review.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(posts(), "sent once").toBe(1);
  }, LOGIN.replace("<form", '<form target="_blank"'));
});

test("Picture-in-Picture in a frame from another site blocks approval in the window (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, posts) => {
    await clickModalButton(page, "Review");
    const review = await waitForReviewWindow(page);
    const player = page.frames().find((frame) => frame.url().startsWith("http://player.test"))!;
    const cdp = await page.context().newCDPSession(player);
    await cdp.send("Runtime.evaluate", { expression: "v.requestPictureInPicture()", userGesture: true });
    await expect.poll(() => player.evaluate(() => !!document.pictureInPictureElement)).toBe(true);
    await review.waitForTimeout(DBLCLICK_WINDOW_MS + 300);
    await review.getByRole("button", { name: "Proceed once" }).click();
    await expect(review.locator("#status")).toHaveText("Close Picture-in-Picture to continue");
    expect(posts()).toBe(0);
    // Removing the frame closes its window; approvals must come back.
    await page.evaluate(() => document.querySelector("iframe")!.remove());
    await review.waitForTimeout(500);
    await decideInReviewWindow(page, "Proceed once");
    await expect.poll(posts).toBe(1);
  }, `${LOGIN}<iframe src="http://player.test/" allow="picture-in-picture" width="300" height="200"></iframe>`);
});

test("a web page can neither frame nor open the review window (#601) @regression", async () => {
  test.setTimeout(90_000);
  await withPrompt(async (page, _posts, context) => {
    await clickModalButton(page, "Review");
    const url = (await waitForReviewWindow(page)).url();
    await clickModalButton(page, "Cancel");
    await expect.poll(() => reviewWindows(context)).toBe(0);
    await page.evaluate((src) => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      frame.name = "stolen";
      frame.src = src;
    }, url);
    await page.waitForTimeout(1000);
    const framed = page.frames().find((f) => f.name() === "stolen");
    expect(await framed?.locator("#card").count().catch(() => 0) ?? 0).toBe(0);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Runtime.evaluate", { expression: `window.open(${JSON.stringify(url)})`, userGesture: true });
    await page.waitForTimeout(1000);
    for (const other of context.pages()) expect(await other.locator("#card").count().catch(() => 0)).toBe(0);
  });
});
