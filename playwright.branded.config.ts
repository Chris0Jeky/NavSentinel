import { createRequire } from "node:module";
import { answerConsentOnLaunch } from "./scripts/accept-consent.mjs"; // answer the consent question in test browsers (#455)

/**
 * The default E2E lanes (smoke, regression, phase2) on the installed branded
 * Google Chrome instead of Playwright's bundled Chromium. Set
 * NAVSENTINEL_REALISTIC_CHROME=1 to also remove Playwright's realism-distorting
 * switches (back/forward cache, popup blocker, background throttling, sandbox),
 * or NAVSENTINEL_BRANDED_CHROME=<chrome path> to pick another Chrome build.
 * See tests/branded/branded-chrome-preload.cjs.
 */
process.env.NAVSENTINEL_BRANDED_CHROME ??= "1";
// No windows on the owner's screen unless asked: NAVSENTINEL_HEADED=1 shows them, and
// then the tests that need real window focus run too.
if (process.env.NAVSENTINEL_HEADED !== "1") process.env.NAVSENTINEL_HEADLESS ??= "1";
createRequire(import.meta.url)("./tests/branded/branded-chrome-preload.cjs");
answerConsentOnLaunch();

export { default } from "./playwright.config";
