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

type Case = { child: string; act?: (frame: Frame, page: Page) => Promise<void>; top?: string; to?: string };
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

/** Script for the page: `body` runs in a frame made at that moment, so nothing of ours but the guard is there yet. */
const inNewFrame = (body: string, after = "") => `setTimeout(() => {
  const frame = document.body.appendChild(document.createElement("iframe")), d = frame.contentDocument;
  const f = d.createElement("form"), b = d.createElement("button");
  f.action = "${LANDING}"; f.method = "post"; f.target = "_top"; f.append(b);
  ${body}
  ${after}
}, 0)`;
const fromNewFrame = (body: string, after?: string): Case => ({
  child: "", act: (_frame, page) => page.evaluate(inNewFrame(body, after)),
});
/** A document that posts to the whole tab from its first script. `?click` presses its button instead. */
const LOADING = "http://child.test/loading";
const addFrame = (src: string, sandbox = "") => `(() => {
  const frame = document.createElement("iframe");
  ${sandbox && `frame.sandbox = "${sandbox}";`}
  frame.src = "${src}";
  document.body.append(frame);
})()`;
// Chrome lets a frame of another site move the tab only after a click in it, or with this.
const ALLOWED = "allow-scripts allow-forms allow-same-origin allow-top-navigation";

/** #1134: the frame posts before Heedline's own scripts in it have loaded, so before it knows the mode. */
const undoneWhileLoading: Record<string, Case> = {
  "submit() in a new frame": fromNewFrame("d.body.append(f); f.submit();"),
  "a frame of the page's own site that posts as it loads": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => ${addFrame(`${PARENT}loading`)}, 0)`),
  },
  "a new frame that the page writes": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => {
      const d = document.body.appendChild(document.createElement("iframe")).contentDocument;
      d.open();
      d.write(${JSON.stringify(form('method="post" target="_top"', "f.submit();")).replaceAll("</script>", "<\\/script>")});
      d.close();
    }, 0)`),
  },
  "submit() in a new frame, answered late": fromNewFrame(`f.action += "?slow"; d.body.append(f); f.submit();`),
  "submit() in a frame removed at once": fromNewFrame("d.body.append(f); f.submit();", "frame.remove();"),
  "requestSubmit() in a new frame": fromNewFrame("d.body.append(f); f.requestSubmit(b);"),
  "a scripted click in a new frame": fromNewFrame("d.body.append(f); b.click();"),
  "a scripted click inside a closed shadow tree": fromNewFrame(
    `d.body.attachShadow({ mode: "closed" }).append(f); b.click();`),
  "a frame of the page's own site that borrows submit() from a new frame": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => ${addFrame(`${PARENT}borrow`)}, 0)`),
  },
};

const keptWhileLoading: Record<string, Case> = {
  // A bank's result page: nobody clicks or types when the person approves on a phone.
  "a frame of another site that posts as it loads": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => ${addFrame(LOADING, ALLOWED)}, 0)`),
  },
  "a frame of another site that clicks its button as it loads": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => ${addFrame(`${LOADING}?click`, ALLOWED)}, 0)`),
  },
  "the shop's own page in a frame that came back from a bank": {
    child: "", act: (_frame, page) => page.evaluate(`setTimeout(() => ${addFrame("http://child.test/bank")}, 0)`),
  },
  "a page of the shop in a frame that answers a click slowly": {
    child: "",
    top: `<iframe src="${PARENT}pay"></iframe>`,
    act: async (_frame, page) => {
      const pay = page.frames().find((f) => f.url().endsWith("/pay"))!;
      await pay.waitForFunction(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1");
      await pay.click("#p", { noWaitAfter: true });
    },
  },
  "a page of the shop in a frame whose form answers at the same address": {
    child: "",
    top: `<iframe src="${PARENT}postback"></iframe>`,
    act: async (_frame, page) => {
      const own = page.frames().find((f) => f.url().endsWith("/postback"))!;
      await own.evaluate(() => { setTimeout(() => document.querySelector("form")!.submit(), 0); });
    },
  },
  "a bank's frame after a new frame of the page has sent its hidden device check": {
    child: "",
    act: async (_frame, page) => {
      await page.evaluate(inNewFrame(`f.target = ""; d.body.append(f); f.submit();`));
      await page.waitForTimeout(6_500);
      await page.evaluate(`setTimeout(() => ${addFrame(`${LOADING}?slow`, ALLOWED)}, 0)`);
    },
  },
  "a page of the shop in a frame that sends a code after its last digit": {
    child: "",
    top: `<iframe src="${PARENT}code"></iframe>`,
    act: async (_frame, page) => {
      const code = page.frames().find((f) => f.url().endsWith("/code"))!;
      await code.waitForFunction(() => document.documentElement.getAttribute("data-navsentinel-bridge-ready") === "1");
      await code.focus("#c");
      await page.keyboard.type("1");
    },
  },
  "a frame that returns the tab to its own site": {
    ...fromNewFrame(`f.action = "${PARENT}back"; d.body.append(f); f.submit();`), to: `${PARENT}back`,
  },
  "a page that loads its payment frame right after a click": {
    child: "",
    top: `<button id="pay" type="button" onclick='${addFrame(`${PARENT}loading`)}'>Pay</button>`,
    act: (_frame, page) => page.click("#pay", { noWaitAfter: true }),
  },
  "a payment frame that moves on to a page that posts, right after a click in it": {
    child: `<button id="p" type="button" onclick="location = '${LOADING}'">Pay</button>`,
    act: (frame) => frame.click("#p", { noWaitAfter: true }),
  },
  "a payment frame that moves on to a page that posts, after another frame has sent its own form": {
    child: `<button id="p" type="button" onclick="location = '${LOADING}'">Pay</button>`,
    act: async (frame, page) => {
      // As a bank's hidden device check does, long before the person clicks.
      await page.evaluate(`setTimeout(() => ${addFrame(`${PARENT}device`)}, 0)`);
      await expect.poll(() => page.frames()[2]?.url(), { timeout: 15_000 }).toBe(LANDING);
      await frame.click("#p", { noWaitAfter: true });
    },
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
    // A slow answer leaves time for every report to arrive.
    const loading = (query: string) => html(form('method="post" target="_top"', `
      ${query.includes("slow") ? 'f.action += "?slow";' : ""} ${query.includes("click") ? "b.click();" : "f.submit();"}`));
    await context.route("http://parent.test/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/back") return route.fulfill(html("Back"));
      if (pathname === "/loading") return route.fulfill(loading(""));
      if (pathname === "/pay") return route.fulfill(html(`<button id="p" type="button" onclick="location = '/slow'">Pay</button>`));
      if (pathname === "/code") return route.fulfill(html(`<input id="c" oninput="setTimeout(() => location = '/loading', 1000)">`));
      if (pathname === "/slow") {
        await new Promise((done) => setTimeout(done, 6_500));
        return route.fulfill(loading("")).catch(() => {});
      }
      if (pathname === "/borrow") {
        return route.fulfill(html(form('method="post" target="_top"', `setTimeout(() => {
          const inner = document.body.appendChild(document.createElement("iframe")).contentWindow;
          inner.HTMLFormElement.prototype.submit.call(f);
        }, 1_000);`)));
      }
      // Answers its own address: a page with a form first, then one that takes the tab.
      if (pathname === "/postback") {
        return route.fulfill(route.request().method() === "POST" ? loading("slow") : html('<form method="post"></form>'));
      }
      if (pathname === "/device") return route.fulfill(html(form('method="post"', "f.submit();")));
      const name = decodeURIComponent(new URL(route.request().url()).search.slice(1));
      return route.fulfill(html(`${cases[name]!.top ?? ""}
        <iframe src="http://child.test/?${encodeURIComponent(name)}" style="width:900px;height:600px"></iframe>`));
    });
    await context.route("http://child.test/**", (route) =>
      route.fulfill(html(cases[decodeURIComponent(new URL(route.request().url()).search.slice(1))]!.child)));
    await context.route("http://child.test/bank", (route) => route.fulfill(html(`<script>location = "${PARENT}loading";</script>`)));
    await context.route(`${LOADING}*`, (route) => route.fulfill(loading(new URL(route.request().url()).search)));
    await context.route("http://elsewhere.test/**", async (route) => {
      if (route.request().url().includes("slow")) await new Promise((done) => setTimeout(done, 2_500));
      await route.fulfill(html("Landed")).catch(() => {});
    });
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

async function expectUndone(cases: Record<string, Case>): Promise<void> {
  await withTabs(cases, async (name, page, frame) => {
    const landed = page.waitForURL((url) => url.href.startsWith(LANDING), { waitUntil: "commit", timeout: 30_000 });
    // If the action below fails, report that and not this wait.
    landed.catch(() => {});
    await (cases[name]!.act ?? run)(frame, page);
    await landed;
    await page.waitForURL((url) => url.href.startsWith(PARENT), { timeout: 15_000 });
    await waitForToastText(page, ROLLED_BACK, 10_000);
  });
}

test("a frame's form that takes the tab late is undone (#898) @regression", async () => {
  test.setTimeout(240_000);
  await expectUndone(undone);
});

for (const [name, entry] of Object.entries(undoneWhileLoading)) {
  test(`a form that takes the tab while its frame loads is undone: ${name} (#1134) @regression`, async () => {
    test.setTimeout(120_000);
    await expectUndone({ [name]: entry });
  });
}

for (const [name, entry] of Object.entries(keptWhileLoading)) {
  test(`a form that a loading frame may send is left alone: ${name} (#1134) @regression`, async () => {
    test.setTimeout(120_000);
    const { act, to = LANDING } = entry;
    await withTabs({ [name]: entry }, async (_name, page, frame) => {
      await act!(frame, page);
      await expect.poll(() => page.url(), { timeout: 20_000 }).toContain(to);
      // An undo starts as soon as the new page is ready.
      await page.waitForTimeout(2_500);
      expect(page.url()).toContain(to);
    });
  });
}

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
