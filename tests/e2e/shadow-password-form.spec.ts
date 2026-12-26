/**
 * #1228: a sign-in form inside a web component. Its submit event never leaves the
 * shadow root, so the guard's listener on the window does not hear it. A form that
 * loads in the same tab was still caught when it navigated; the others were not.
 * Every request is answered in-process; nothing leaves this fixture.
 */
import { chromium, expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { SUITE_SETTINGS_KEY } from "../../extension/src/shared/storage";
import {
  clickModalButton, getServiceWorker, readCredentialModal, waitForCredentialModal, waitForNavSentinelBridge,
} from "./extension_test_utils";

const extensionPath = path.resolve(process.env.EXTENSION_PATH ?? "extension/dist");
const ELSEWHERE = "https://destination.test/sink";
const OWN = "https://victim.test/session";

type Shape = { mode?: "open" | "closed"; nested?: boolean; attributes?: string; action?: string; script?: string; password?: string };

/** `inner` is the root that holds the form, also when the page keeps it closed. */
const page = ({ mode = "closed", nested, attributes = "", action = ELSEWHERE, script = "", password = "" }: Shape): string => `<!doctype html>
  <title>Sign in</title><sign-in></sign-in><script>
    const outer = document.querySelector("sign-in").attachShadow({ mode: "${mode}" });
    window.inner = ${nested ? `outer.appendChild(document.createElement("div")).attachShadow({ mode: "${mode}" })` : "outer"};
    window.submits = 0;
    inner.innerHTML = \`<form method="post" action="${action}" ${attributes}>
      <input name="user" value="someone"><input id="pw" name="pw" type="password" value="${password}"><button id="go">Sign in</button></form>\`;
    inner.querySelector("form").addEventListener("submit", () => { window.submits++; });
    ${script}
  </script>`;

async function withForm(shape: Shape, run: (page: Page, posts: string[]) => Promise<void>): Promise<void> {
  expect(fs.existsSync(path.join(extensionPath, "manifest.json")), "build required").toBe(true);
  fs.mkdirSync("test-results", { recursive: true });
  const profile = fs.mkdtempSync(path.resolve("test-results/shadow-password-form-"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  try {
    const worker = await getServiceWorker(context);
    // Only a password that goes to another site is asked about, so that the cases below differ.
    await worker.evaluate(async (key) => {
      await chrome.storage.local.set({ [key]: { nav: { defaultMode: "smart" }, credential: {
        mode: "smart", promptOnUntrustedDomain: false, promptOnMediumRisk: false, blockHttpPasswordSubmit: false,
      } } });
    }, SUITE_SETTINGS_KEY);
    const posts: string[] = [];
    await context.route(/^https?:\/\//, async (route) => {
      const request = route.request();
      if (request.method() === "POST") posts.push(request.url());
      await route.fulfill({ contentType: "text/html", body: request.url().endsWith("/login") ? page(shape) : "<p>Sink</p>" });
    });
    const tab = await context.newPage();
    await tab.goto("https://victim.test/login");
    await waitForNavSentinelBridge(tab);
    await tab.waitForTimeout(300);
    await run(tab, posts);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** A real click: Playwright's selectors do not reach into a closed root. */
async function press(tab: Page, selector: string): Promise<void> {
  const at = await tab.evaluate((s) => {
    const rect = (window as unknown as { inner: ShadowRoot }).inner.querySelector(s)!.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, selector);
  await tab.mouse.click(at.x, at.y);
}
const signIn = async (tab: Page): Promise<void> => {
  await press(tab, "#pw");
  await tab.keyboard.type("dummy-canary");
  await press(tab, "#go");
};

const warned: Record<string, Shape & { act?: (tab: Page) => Promise<void> }> = {
  "in an open root": { mode: "open" },
  "in a closed root": {},
  "in a root inside another": { nested: true },
  "that opens a new tab": { attributes: 'target="_blank"' },
  "whose box turns into text as it is sent": {
    script: `inner.getElementById("go").addEventListener("click", () => { inner.getElementById("pw").type = "text"; });`,
  },
  "that the page points at a new tab as it is sent": {
    script: `inner.querySelector("form").addEventListener("submit", (e) => { e.target.target = "_blank"; });`,
  },
  "that the browser filled in": { password: "dummy-canary", act: (tab) => press(tab, "#go") },
  "sent with Enter": {
    act: async (tab) => {
      await press(tab, "#pw");
      await tab.keyboard.type("dummy-canary");
      await tab.keyboard.press("Enter");
    },
  },
};

for (const [name, { act = signIn, ...shape }] of Object.entries(warned)) {
  test(`a password form ${name} is held for the sign-in prompt (#1228) @regression`, async () => {
    test.setTimeout(60_000);
    await withForm(shape, async (tab, posts) => {
      await act(tab);
      await waitForCredentialModal(tab);
      await tab.waitForTimeout(500);
      expect(posts, "nothing is sent before the person decides").toEqual([]);
      await clickModalButton(tab, "Cancel");
      await tab.waitForTimeout(500);
      expect(posts, "nothing is sent after Cancel").toEqual([]);
    });
  });
}

test("a password form in a closed root that stays on its site is sent once, without a prompt (#1228) @regression", async () => {
  // A new tab keeps the page, so what its own listener saw can be read afterwards.
  await withForm({ action: OWN, attributes: 'target="_blank"' }, async (tab, posts) => {
    await signIn(tab);
    await expect.poll(() => posts.length, { timeout: 10_000 }).toBe(1);
    await tab.waitForTimeout(500);
    expect(posts).toEqual([OWN]);
    expect(await tab.evaluate(() => (window as unknown as { submits: number }).submits), "the page hears one submit").toBe(1);
    expect(await readCredentialModal(tab)).toBeNull();
  });
});

test("a page's own password form shown inside a component is sent once (#1228) @regression", async () => {
  // Its submit passes through the component's root as well as the window.
  await withForm({
    script: `document.body.innerHTML = '<my-card><form method="post" action="${OWN}" target="_blank">' +
        '<input id="pw" name="pw" type="password"><button id="go">Sign in</button></form></my-card>';
      document.querySelector("my-card").attachShadow({ mode: "closed" }).innerHTML =
        '<div id="edge" style="padding: 40px"><slot></slot></div>';
      window.inner = document;
      document.querySelector("form").addEventListener("submit", () => { window.submits++; });`,
  }, async (tab, posts) => {
    // A click on the component's own edge is what lets the guard into its root.
    const edge = await tab.evaluate(() => {
      const rect = document.querySelector("form")!.getBoundingClientRect();
      return { x: rect.x + 10, y: rect.y - 20 };
    });
    await tab.mouse.click(edge.x, edge.y);
    await signIn(tab);
    await expect.poll(() => posts.length, { timeout: 10_000 }).toBe(1);
    await tab.waitForTimeout(500);
    expect(posts).toEqual([OWN]);
    expect(await tab.evaluate(() => (window as unknown as { submits: number }).submits)).toBe(1);
    expect(await readCredentialModal(tab)).toBeNull();
  });
});

test("a sign-in component that sends the password itself still does so once (#1228) @regression", async () => {
  await withForm({
    mode: "open", action: OWN,
    script: `inner.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); fetch("/session", { method: "POST" }); });`,
  }, async (tab, posts) => {
    await signIn(tab);
    await expect.poll(() => posts.length, { timeout: 10_000 }).toBe(1);
    await tab.waitForTimeout(500);
    expect(posts).toEqual([OWN]);
    expect(await readCredentialModal(tab)).toBeNull();
  });
});
