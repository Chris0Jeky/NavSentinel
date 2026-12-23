/**
 * npm run gym:play [-- --level easy|normal|hard] [-- --seed 7] [-- --no-browser [--port 4680]]
 * See docs/testing/GYM_PLAY.md and gym/play/AGENT.md.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertExtensionBuild, assertProtected, launchGymBrowser } from "./lib/browser.js";
import { startControl } from "./lib/control.js";
import { createRecord, sessionDirName } from "./lib/record.js";
import { LEVELS } from "./lib/schedule.js";
import { createScores, defaultScoresFile } from "./lib/scores.js";
import { startGymServer } from "./lib/server.js";
import { createSession } from "./lib/session.js";

const root = fileURLToPath(new URL("../../", import.meta.url));

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(args) {
  const everyday = args.includes("--no-browser");
  const extensionPath = path.join(root, "extension", "dist");
  if (!everyday) assertExtensionBuild(extensionPath);
  const seed = Number(option(args, "--seed") ?? randomInt(1, 1_000_000));
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error("--seed takes a whole number");
  const level = option(args, "--level") ?? "normal";
  if (args.includes("--level") && !Object.hasOwn(LEVELS, option(args, "--level") ?? "")) throw new Error("--level takes easy, normal or hard");

  const id = sessionDirName(new Date());
  const record = createRecord(path.join(root, ".runtime", "gym-sessions", id));
  const scoresFile = defaultScoresFile();
  const scores = createScores({
    file: scoresFile,
    run: {
      id,
      seed,
      level,
      mode: everyday ? "everyday" : "gym",
      // In your own browser the gym cannot see which copy of Heedline runs.
      version: everyday ? "yours" : JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version,
    },
  });
  const session = createSession({ seed, record, level });
  let read = async () => false;
  const sync = () => read();
  const server = await startGymServer({
    session, record, sync, scores, secure: !everyday, port: everyday ? Number(option(args, "--port") ?? 4680) : 0,
  });
  const control = await startControl({ session, record, sync });
  const agentFile = path.join(record.dir, "agent.json");
  fs.writeFileSync(agentFile, JSON.stringify({ url: control.url, token: control.token }), { mode: 0o600 });
  record.event("start", { seed, level, mode: everyday ? "everyday" : "gym" });

  let browser = null;
  let stopping = null;
  const stop = () => (stopping ??= (async () => {
    await server.debrief().catch(() => undefined);
    await browser?.close();
    await control.close();
    await server.close();
    fs.rmSync(agentFile, { force: true });
    console.log(`Session saved in ${record.dir}`);
    console.log(`Scores of all runs: ${scoresFile}`);
    console.log(`Repeat it with: npm run gym:play -- --level ${level} --seed ${seed}`);
  })());
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  // Sent when the terminal window is closed.
  process.once("SIGHUP", () => void stop());
  console.log(`Agent seat: ${agentFile}`);

  if (everyday) {
    console.log(`Open ${server.to("gymdesk")}/ in your browser. Press Ctrl+C here when you are done.`);
    console.log("Heedline's log is not read in this mode. See docs/testing/GYM_PLAY.md.");
    return;
  }

  try {
    const require = createRequire(import.meta.url);
    process.env.NAVSENTINEL_BRANDED_CHROME ||= "1";
    process.env.NAVSENTINEL_REALISTIC_CHROME ||= "1";
    require("../../tests/branded/branded-chrome-preload.cjs");
    // Accepts Heedline's consent question in the throwaway profile (#455) and waits for
    // its page scripts. It must wrap the preload, which hides --load-extension.
    await import("../../scripts/accept-consent.mjs");
    const { chromium } = require("playwright-core");
    browser = await launchGymBrowser({ chromium, server, record, extensionPath });
    read = browser.read;
    // Ctrl+C during start-up ran the shutdown before there was a browser to close.
    if (stopping) return void (await browser.close());
    const page = await browser.context.newPage();
    // The extension opens its welcome page on first install; the list comes first.
    for (const other of browser.context.pages()) if (other !== page) await other.close().catch(() => undefined);
    await page.goto(`${server.to("gymdesk")}/`);
    // The welcome page can also arrive a moment after start-up; it would cover the list.
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const welcome = browser.context.pages().find((other) => other.url().includes("onboarding.html"));
      if (welcome) {
        await welcome.close().catch(() => undefined);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await page.bringToFront();
    await assertProtected(page);
    browser.context.once("close", () => void stop());
    console.log("The gym is open. Close that Chrome window, or press Ctrl+C here, to end.");
  } catch (error) {
    await stop();
    await browser?.close();
    throw error;
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
