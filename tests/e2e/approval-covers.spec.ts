import { chromium, expect, test, type BrowserContext, type CDPSession, type Frame, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SUITE_SETTINGS_KEY } from "../../extension/src/shared/storage";
import { DBLCLICK_WINDOW_MS } from "../../extension/src/shared/doubleclick_timing";
import { evaluateInToast, skipWithoutWindows, frameViewportOffset, getServiceWorker, readToastText, toastButtonPoint, waitForToastText } from "./extension_test_utils";

// #1236: surfaces that cover an approval without our observers seeing them.
// All fixture requests are intercepted locally.
// They press Allow once on a held pop-up; the sign-in prompt has no approval in the page (#601).
const BODY = `<input id="user"><button id="go" type="button">Watch</button>`;
const ARMED_MS = DBLCLICK_WINDOW_MS + 700;

/** Pop-ups that Allow once released. */
const openedPages = (context: BrowserContext) => context.pages().filter((p) => p.url() === "http://victim.test/approved").length;

async function withExtension(name: string, run: (context: BrowserContext, opened: () => number) => Promise<void>) {
  const extensionPath = path.resolve("extension/dist");
  expect(fs.existsSync(extensionPath), "build required").toBe(true);
  // Under the OS temp dir: Chrome's extension-storage paths overflow Windows MAX_PATH
  // from a deep worktree with a long test name (#1257).
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `ns-${name}-`));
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
    await run(context, () => openedPages(context!));
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/**
 * Playwright emulates focus for every page; these tests need real window focus.
 * Chrome's RenderDocument feature (on for real users) gives each navigation a new
 * frame host that restores the emulation, so it is switched off again afterwards.
 */
async function gotoWithRealFocus(context: BrowserContext, page: Page, url: string, options?: Parameters<Page["goto"]>[1]): Promise<CDPSession> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await page.goto(url, options);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  return cdp;
}

/** Another browser window, offset so ours stays partly uncovered, takes focus. */
async function openCoveringWindow(context: BrowserContext, cdp: CDPSession): Promise<Page> {
  const main = await cdp.send("Browser.getWindowForTarget");
  const opened = context.waitForEvent("page");
  await cdp.send("Target.createTarget", {
    url: "about:blank", newWindow: true,
    left: (main.bounds.left ?? 0) + 40, top: (main.bounds.top ?? 0) + 40,
  });
  const popup = await opened;
  await popup.bringToFront();
  return popup;
}

/** The page opens a pop-up nobody clicked for, so Heedline holds it and asks. */
async function raisePrompt(target: Page | Frame): Promise<void> {
  await target.evaluate(() => { window.open("http://victim.test/approved", "_blank"); });
  await waitForToastText(target, "Blocked popup");
}

async function allowPoint(target: Page | Frame): Promise<{ x: number; y: number }> {
  const point = await toastButtonPoint(target, "Allow once");
  const offset = "parentFrame" in target && target.parentFrame() ? await frameViewportOffset(target) : { x: 0, y: 0 };
  return { x: point.x + offset.x, y: point.y + offset.y };
}

/** The press reached a notice that is still there, and it said no. */
async function expectRefused(target: Page | Frame, opened: () => number, why: string): Promise<void> {
  // Under Picture-in-Picture the notice says that instead, on its own line.
  await expect.poll(() => evaluateInToast(target, (roots) => roots.map((root) => root.textContent ?? "").join(" ")), why)
    .toMatch(/Not ready yet, press again|Close Picture-in-Picture to continue/);
  expect(opened(), why).toBe(0);
}

/**
 * The same notice, or a new one when the first ran out (it lasts a few seconds), approves.
 * Closing a PiP window can refocus ours a moment later, which restarts arming, and a refused
 * click restarts it too, so try a few armed clicks (~10 s). One stuck refused still fails.
 */
async function approvesSoon(target: Page | Frame, opened: () => number): Promise<void> {
  const page = "mainFrame" in target ? target : target.page();
  const log: string[] = [];
  const text = () => evaluateInToast(target, (roots) => roots.map((root) => root.textContent ?? "").join(" ")).catch(() => "gone");
  for (let attempt = 0; attempt < 4 && opened() === 0; attempt++) {
    if (!(await readToastText(target))) await raisePrompt(target);
    const gap = await target.evaluate((ms) => new Promise<number>((done) => {
      let last = performance.now(), worst = 0;
      const start = last;
      const tick = () => {
        const now = performance.now();
        worst = Math.max(worst, now - last); last = now;
        if (now - start < ms) requestAnimationFrame(tick); else done(Math.round(worst));
      };
      requestAnimationFrame(tick);
    }), ARMED_MS);
    if (!(await readToastText(target))) { log.push(`notice ran out, longest frame ${gap} ms`); continue; }
    const point = await allowPoint(target);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(500);
    log.push(`${(await text()).slice(-90)}, longest frame ${gap} ms`);
  }
  await expect.poll(opened, { timeout: 5000, message: `after each press the notice read: ${JSON.stringify(log)}` }).toBe(1);
}

/**
 * Chrome can dispatch an input event ahead of focus events queued behind a long
 * task, so a click sent at once may land before the page saw the blur (2 of 60
 * branded-Chrome repeats, 19 Dec 2026). These tests are about a click after it.
 * Residual: a click handled before such a blur is refused only when the task
 * blocked animation frames for over 100 ms (ui_action_visibility.ts).
 */
async function focusReturned(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    (window as unknown as { focusLog: string[] }).focusLog.some((entry) => entry.startsWith("focus")), undefined, { timeout: 5000 });
}

test("Allow once does not arm while a video Picture-in-Picture window is open (#1236) @regression", async () => {
  test.setTimeout(90_000);
  await withExtension("pip", async (context, opened) => {
    // The page opens PiP from the person's click, so it is up before the prompt.
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: `
      ${BODY}
      <video id="v" muted playsinline width="160" height="90"></video>
      <script>
        const v = document.getElementById("v");
        const c = document.createElement("canvas"); c.width = 160; c.height = 90;
        c.getContext("2d").fillRect(0, 0, 160, 90);
        v.srcObject = c.captureStream(); v.play();
        document.getElementById("go").addEventListener("click", () => { v.requestPictureInPicture(); });
      </script>` }));
    const page = await context.newPage();
    await gotoWithRealFocus(context, page, "http://victim.test/login");
    await page.bringToFront();
    await page.waitForFunction(() => (document.getElementById("v") as HTMLVideoElement).readyState >= 1);
    await page.click("#go", { noWaitAfter: true });
    await expect.poll(() => page.evaluate(() => !!document.pictureInPictureElement)).toBe(true);
    await raisePrompt(page);

    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);
    await page.mouse.click(point.x, point.y);
    await expectRefused(page, opened, "an approval under an open PiP window must be refused");

    await page.evaluate(() => document.exitPictureInPicture());
    await approvesSoon(page, opened);
  });
});

test("Allow once is refused right after a short blur, then approves once re-armed (#1236) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withExtension("blur", async (context, opened) => {
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: BODY }));
    const page = await context.newPage();
    const cdp = await gotoWithRealFocus(context, page, "http://victim.test/login");
    await page.bringToFront();
    await page.waitForTimeout(300);
    const popup = await openCoveringWindow(context, cdp);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await raisePrompt(page);
    await page.evaluate(() => {
      const probe = window as unknown as { focusLog: string[] };
      probe.focusLog = [];
      for (const type of ["blur", "focus"]) addEventListener(type, (e) => {
        if (e.target === window) probe.focusLog.push(`${type}@${Math.round(performance.now())}`);
      });
    });
    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);

    // The other window holds focus only while the page runs one long task, so no
    // animation frame samples hasFocus() false; only the blur event can see it.
    await page.evaluate(() => setTimeout(() => {
      const probe = window as unknown as { focusLog: string[] };
      const start = performance.now();
      while (performance.now() - start < 60);
      probe.focusLog.push(`task@${Math.round(start)}-${Math.round(performance.now())}`);
    }, 0));
    await popup.bringToFront();
    await page.bringToFront();
    await focusReturned(page);
    await page.mouse.click(point.x, point.y);
    // Both events queue behind the task and dispatch back to back, after it.
    const log = await page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog);
    // A window manager can add a later blur/focus pair; the scenario is the first three.
    expect(log.slice(0, 3).map((entry) => entry.split("@")[0]), "the blur happened during the long task").toEqual(["task", "blur", "focus"]);
    await expectRefused(page, opened, "the click right after a short blur must be refused");

    await approvesSoon(page, opened);
  });
});

test("an iframe that had focus does not arm a later prompt behind a covering window (#1236) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withExtension("frame-latch", async (context, opened) => {
    await context.route("http://parent.test/**", (route) => route.fulfill({ contentType: "text/html", body: `
      <body style="margin:0"><iframe src="http://victim.test/login"
        style="position:absolute;left:20px;top:20px;width:900px;height:640px;border:0"></iframe></body>` }));
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: BODY }));
    const page = await context.newPage();
    const cdp = await gotoWithRealFocus(context, page, "http://parent.test/");
    await page.bringToFront();
    const frame = page.frames().find((candidate) => candidate.url().startsWith("http://victim.test"))!;
    await frame.waitForSelector("#user");
    // The user types into the embedded login, so the frame has had focus.
    await frame.click("#user");
    await expect.poll(() => frame.evaluate(() => document.hasFocus())).toBe(true);

    // A covering window takes focus, then the frame raises its prompt behind it.
    const popup = await openCoveringWindow(context, cdp);
    await expect.poll(() => frame.evaluate(() => document.hasFocus())).toBe(false);
    await raisePrompt(frame);
    await popup.waitForTimeout(ARMED_MS);
    await popup.close();
    await page.bringToFront();
    const point = await allowPoint(frame);
    await page.mouse.click(point.x, point.y);
    await expectRefused(frame, opened, "the prompt armed behind the covering window must refuse");

    await approvesSoon(frame, opened);
  });
});

test("a short blur stays refused when an early page listener stops blur and focus (#1242) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withExtension("stopped-blur", async (context, opened) => {
    // The page registers window capture listeners from its first script, during the
    // content module's import gap, and hides blur/focus from every later listener.
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: `
      <head><script>
        window.focusLog = [];
        for (const type of ["blur", "focus"]) addEventListener(type, (e) => {
          if (e.target !== window) return;
          window.focusLog.push(type + "@" + Math.round(performance.now()));
          e.stopImmediatePropagation();
        }, true);
      </script></head><body>${BODY}</body>` }));
    const page = await context.newPage();
    const cdp = await gotoWithRealFocus(context, page, "http://victim.test/login");
    await page.bringToFront();
    await page.waitForTimeout(300);
    const popup = await openCoveringWindow(context, cdp);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await raisePrompt(page);
    await page.evaluate(() => { (window as unknown as { focusLog: string[] }).focusLog = []; });
    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);

    // As in the short-blur test: only the blur event can see this focus loss.
    await page.evaluate(() => setTimeout(() => {
      const probe = window as unknown as { focusLog: string[] };
      const start = performance.now();
      while (performance.now() - start < 60);
      probe.focusLog.push(`task@${Math.round(start)}-${Math.round(performance.now())}`);
    }, 0));
    await popup.bringToFront();
    await page.bringToFront();
    await focusReturned(page);
    await page.mouse.click(point.x, point.y);
    await expectRefused(page, opened, "a blur the page hid from later listeners must still refuse");
    const log = await page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog);
    // A window manager can add a later blur/focus pair; the scenario is the first three.
    expect(log.slice(0, 3).map((entry) => entry.split("@")[0]), "the blur happened during the long task").toEqual(["task", "blur", "focus"]);

    await approvesSoon(page, opened);
  });
});

test("a short blur stays refused after the page rewrites itself with document.open() (#1244) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withExtension("rewritten-blur", async (context, opened) => {
    // document.open() erases every listener the loader and the module added; only
    // the loader's MutationObserver can put the blur/focus recorder back.
    const written = `<script>window.focusLog = []; for (const type of ["blur", "focus"]) addEventListener(type,
      (e) => { if (e.target === window) window.focusLog.push(type + "@" + Math.round(performance.now())); });</script>${BODY}`;
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: `
      <body><script>addEventListener("load", () => setTimeout(() => {
        document.open(); document.write(${JSON.stringify(written).replace(/<\//g, "<\\/")}); document.close();
      }));</script></body>` }));
    const page = await context.newPage();
    // The rewrite restarts the document lifecycle, so do not wait for its load event.
    const cdp = await gotoWithRealFocus(context, page, "http://victim.test/login", { waitUntil: "commit" });
    await page.waitForSelector("#go");
    await page.bringToFront();
    await page.waitForTimeout(300);
    const popup = await openCoveringWindow(context, cdp);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await raisePrompt(page);
    await page.evaluate(() => { (window as unknown as { focusLog: string[] }).focusLog = []; });
    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);

    // As in the short-blur test: only the blur event can see this focus loss.
    await page.evaluate(() => setTimeout(() => {
      const probe = window as unknown as { focusLog: string[] };
      const start = performance.now();
      while (performance.now() - start < 60);
      probe.focusLog.push(`task@${Math.round(start)}-${Math.round(performance.now())}`);
    }, 0));
    await popup.bringToFront();
    await page.bringToFront();
    await focusReturned(page);
    await page.mouse.click(point.x, point.y);
    await expectRefused(page, opened, "a short blur after a rewrite must still refuse");
    const log = await page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog);
    expect(log.slice(0, 3).map((entry) => entry.split("@")[0]), "the blur happened during the long task").toEqual(["task", "blur", "focus"]);

    await approvesSoon(page, opened);
  });
});

// A child frame's player. `place` puts the video `v` somewhere; window.v keeps it reachable.
const player = (place: string) => `
  <button id="pip">Watch in PiP</button>
  <div id="h"></div>
  <script>
    const v = document.createElement("video");
    v.muted = true; v.width = 160; v.height = 90;
    const c = document.createElement("canvas"); c.width = 160; c.height = 90;
    c.getContext("2d").fillRect(0, 0, 160, 90);
    v.srcObject = c.captureStream(); v.play();
    ${place}
    window.v = v;
    document.getElementById("pip").addEventListener("click", () => { v.requestPictureInPicture(); });
  </script>`;
const IN_BODY = "document.body.appendChild(v);";

/**
 * Opens video PiP in a child frame, shows the top frame's held pop-up notice, and
 * checks that an armed Allow once is refused with the PiP hint.
 */
async function refusedUnderFramePip(
  name: string, playerBody: string,
  then: (page: Page, player: Frame, point: { x: number; y: number }, opened: () => number) => Promise<void>,
  frameMarkup = `<iframe name="player" src="/player" width="300" height="200"></iframe>`,
) {
  await withExtension(name, async (context, opened) => {
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html",
      body: route.request().url().endsWith("/player") ? playerBody : `${BODY}${frameMarkup}` }));
    const page = await context.newPage();
    await gotoWithRealFocus(context, page, "http://victim.test/login");
    await page.bringToFront();
    await expect.poll(() => page.frames().some((f) => f.name() === "player")).toBe(true);
    const frame = page.frames().find((f) => f.name() === "player")!;
    await frame.waitForFunction(() => ((window as unknown as { v?: HTMLVideoElement }).v?.readyState ?? 0) >= 1);
    await frame.click("#pip");
    await expect.poll(() => frame.evaluate(() => !!document.pictureInPictureElement)).toBe(true);
    expect(await page.evaluate(() => !!document.pictureInPictureElement), "PiP belongs to the child frame").toBe(false);

    await raisePrompt(page);
    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);
    await page.mouse.click(point.x, point.y);
    await expectRefused(page, opened, "an approval under another frame's PiP window must be refused");
    // A late answer from the frames is refused too, but in general words: press again for the reason.
    const hint = () => evaluateInToast(page, (roots) => roots.map((root) => root.querySelector("p[role=status]")?.textContent).find(Boolean) ?? null);
    for (let press = 0; press < 4 && !(await hint()); press++) {
      await page.waitForTimeout(500);
      const again = await allowPoint(page);
      await page.mouse.click(again.x, again.y);
      await expectRefused(page, opened, "every press under another frame's PiP window must be refused");
    }
    expect(await hint(), "the refusal says why").toBe("Close Picture-in-Picture to continue");
    await then(page, frame, point, opened);
  });
}

async function approvesAfterExit(page: Page, frame: Frame, point: { x: number; y: number }, opened: () => number) {
  await frame.evaluate(() => document.exitPictureInPicture());
  await expect.poll(() => frame.evaluate(() => !!document.pictureInPictureElement)).toBe(false);
  await approvesSoon(page, opened);
}

test("Allow once in the top frame refuses while a child frame's video PiP is open (#1242) @regression", async () => {
  test.setTimeout(90_000);
  await refusedUnderFramePip("frame-pip", player(IN_BODY), approvesAfterExit);
});

// #1244: frames whose PiP events never reach a window listener. The service worker
// asks each frame, which answers from pictureInPictureElement at query time.
const HOSTILE_PLAYERS: Array<[string, string]> = [
  // document.open() erases every window listener the loader registered (#1105).
  ["after document.open()", `<script>addEventListener("load", () => setTimeout(() => {
    document.open(); document.write(${JSON.stringify(player(IN_BODY)).replace(/<\//g, "<\\/")}); document.close();
  }));</script>`],
  // A detached video's enter event has no ancestor to bubble to.
  ["on a detached video", player("")],
  // The enter event does not leave a closed shadow root.
  ["in a closed shadow root", player(`document.getElementById("h").attachShadow({ mode: "closed" }).appendChild(v);`)],
];
for (const [label, body] of HOSTILE_PLAYERS) {
  test(`Allow once in the top frame refuses while a child frame's PiP opened ${label} is open (#1244) @regression`, async () => {
    test.setTimeout(90_000);
    await refusedUnderFramePip(`frame-pip-${label.replace(/\W+/g, "-")}`, body, approvesAfterExit);
  });
}

// #1249 review: the top page builds the player inside a frame that never navigated.
// webNavigation.getAllFrames omits such a blob: frame, so only the parent's answer,
// which reads its same-origin descendants, can see this PiP. The src-less frame is
// listed and answers for itself (measured); it stays as a guard for that path.
const builtPlayer = (blob: boolean) => `<iframe name="player" width="300" height="200"></iframe><script>
  const f = document.querySelector("iframe[name=player]");
  const build = () => {
    const d = f.contentDocument;
    const v = d.createElement("video"); v.muted = true; v.width = 160; v.height = 90;
    const c = d.createElement("canvas"); c.width = 160; c.height = 90;
    c.getContext("2d").fillRect(0, 0, 160, 90);
    v.srcObject = c.captureStream(); v.play(); d.body.appendChild(v);
    const b = d.createElement("button"); b.id = "pip"; b.textContent = "Watch in PiP"; d.body.appendChild(b);
    b.addEventListener("click", () => { v.requestPictureInPicture(); });
    f.contentWindow.v = v;
  };
  ${blob ? `f.addEventListener("load", build, { once: true });
  f.src = URL.createObjectURL(new Blob(["<p>blob</p>"], { type: "text/html" }));` : "build();"}
</script>`;
for (const [label, blob] of [["src-less", false], ["blob:", true]] as const) {
  test(`Allow once in the top frame refuses while PiP is open in a ${label} frame the page built (#1249) @regression`, async () => {
    test.setTimeout(90_000);
    await refusedUnderFramePip(`frame-pip-built-${blob ? "blob" : "srcless"}`, "", approvesAfterExit, builtPlayer(blob));
  });
}

// #1249 verification: a sandboxed blob: frame has an opaque origin, so getAllFrames
// omits it and no parent can read it. Only the tab-wide broadcast reaches it.
test("Allow once in the top frame refuses while PiP is open in a sandboxed blob: frame (#1249) @regression", async () => {
  test.setTimeout(90_000);
  const markup = `<iframe name="player" sandbox="allow-scripts" width="300" height="200"></iframe><script>
    document.querySelector("iframe[name=player]").src = URL.createObjectURL(new Blob([${
      JSON.stringify(player(IN_BODY)).replace(/<\//g, "<\\/")}], { type: "text/html" }));
  </script>`;
  await refusedUnderFramePip("frame-pip-sandboxed-blob", "", approvesAfterExit, markup);
});

test("removing a frame with PiP open no longer leaves approvals refused (#1244) @regression", async () => {
  test.setTimeout(90_000);
  await refusedUnderFramePip("frame-pip-removed", player(IN_BODY), async (page, frame, point, opened) => {
    // document.open() erases the frame's window listeners, so not even its pagehide
    // is seen; Chrome destroys the frame's player with the frame.
    await frame.evaluate(() => { document.open(); document.close(); });
    await page.evaluate(() => document.querySelector("iframe")!.remove());
    await approvesSoon(page, opened);
  });
});

// #1225: a page can open a small popup over Allow once, let the 800 ms arming window fill
// behind it, close it on the first press and harvest the second click.
test("Allow once does not arm while another window has focus (#1225) @regression", async () => {
  skipWithoutWindows();
  test.setTimeout(90_000);
  await withExtension("focus", async (context, opened) => {
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: BODY }));
    const page = await context.newPage();
    const cdp = await gotoWithRealFocus(context, page, "http://victim.test/login");
    await page.bringToFront();
    await page.waitForTimeout(300);
    await raisePrompt(page);
    // Same-window tabs throttle animation frames, which already resets arming; record the
    // longest frame gap so the test cannot pass that way.
    await page.evaluate(() => {
      const probe = window as unknown as { maxFrameGap: number };
      probe.maxFrameGap = 0;
      let last = performance.now();
      const tick = (now: number) => {
        probe.maxFrameGap = Math.max(probe.maxFrameGap, now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const popup = await openCoveringWindow(context, cdp);
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
    await popup.waitForTimeout(ARMED_MS);
    expect(await page.evaluate(() => document.visibilityState), "our page stayed visible behind the popup").toBe("visible");
    expect(await page.evaluate(() => (window as unknown as { maxFrameGap: number }).maxFrameGap),
      "our page kept rendering behind the popup, not throttled as a background tab").toBeLessThan(500);
    await popup.close();
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    const point = await allowPoint(page);
    await page.mouse.click(point.x, point.y);
    await expectRefused(page, opened, "the click right after focus returns must be refused");
    await approvesSoon(page, opened);
  });
});

// #1214 review: a transform on :hover counts as a visual change for IntersectionObserver
// v2 and refused a person who hovered the button and clicked within the 800 ms window.
test("a hover then a 300 ms pause still lets Allow once approve (#1142) @regression", async () => {
  test.setTimeout(90_000);
  await withExtension("hover", async (context, opened) => {
    await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: BODY }));
    const page = await context.newPage();
    await page.goto("http://victim.test/login");
    await page.waitForTimeout(300);
    await raisePrompt(page);
    await page.waitForTimeout(ARMED_MS);
    const point = await allowPoint(page);
    await page.mouse.move(point.x - 80, point.y);
    await page.mouse.move(point.x, point.y, { steps: 8 });
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(opened, { timeout: 5000 }).toBe(1);
  });
});

// #1142: constructions the hit test and CSS walk could not see, and plain opacity (#1139).
// Each is applied after the notice armed, held past a fresh arming window, then clicked.
type Point = { x: number; y: number };
const paintedCovers = {
  // A later top-layer popover paints over the button but lets hit tests through.
  "pointer-events:none top-layer cover": (point: Point) => {
    const cover = document.createElement("div");
    cover.id = "cover-1142";
    cover.popover = "manual";
    cover.textContent = "Continue";
    cover.style.cssText = "position:fixed;margin:0;border:0;padding:0;pointer-events:none;background:#fff;" +
      `left:${point.x - 120}px;top:${point.y - 40}px;width:240px;height:80px`;
    document.body.append(cover);
    cover.showPopover();
  },
  // Tiny but "visible": the button keeps a non-zero box and still hit-tests.
  "shrunken host": (point: Point) => {
    const style = document.createElement("style");
    style.id = "cover-1142";
    const host = document.getElementById("__navsentinel_toast_host")!.getBoundingClientRect();
    style.textContent = "#__navsentinel_toast_host{transform:scale(0.15)!important;" +
      `transform-origin:${point.x - host.x}px ${point.y - host.y}px!important}`;
    document.head.append(style);
  },
  "invisible host": () => {
    const style = document.createElement("style");
    style.id = "cover-1142";
    style.textContent = "#__navsentinel_toast_host{opacity:0!important}";
    document.head.append(style);
  },
};
for (const [construction, apply] of Object.entries(paintedCovers)) {
  test(`Allow once is refused under a ${construction} (#1142) @regression`, async () => {
    test.setTimeout(90_000);
    await withExtension("painted", async (context, opened) => {
      await context.route("http://victim.test/**", (route) => route.fulfill({ contentType: "text/html", body: BODY }));
      const page = await context.newPage();
      await page.goto("http://victim.test/login");
      await page.waitForTimeout(300);
      await raisePrompt(page);
      await page.waitForTimeout(ARMED_MS);
      const point = await allowPoint(page);
      await page.evaluate(apply, point);
      await page.waitForTimeout(ARMED_MS);
      // The construction still lets real input reach our host at this point.
      expect(await page.evaluate((at) => document.elementFromPoint(at.x, at.y)?.id, point)).toBe("__navsentinel_toast_host");
      await page.mouse.click(point.x, point.y);
      await expectRefused(page, opened, `trusted click under a ${construction}`);
      await page.evaluate(() => document.getElementById("cover-1142")?.remove());
      await approvesSoon(page, opened);
    });
  });
}
