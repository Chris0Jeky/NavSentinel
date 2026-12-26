#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import {
  composeMainGuardScript,
  contentAddressedLoaderPath,
  credentialLoaderTemplate,
  finalizeUiGuardLoader,
  uiGuardLoaderTemplate,
} from "./content-loader-contract.mjs";
import { compactKnownOptionsHtml, dropNeedlessQuotes } from "./packaged-html.mjs";
import { deferPageScripts, UNFINISHED_MANIFEST_FILE } from "./page-scripts.mjs";
import { RELEASE_PROFILE_ENV, resolveReleaseProfile } from "./release-profile.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const viteBin = path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js");

if (process.argv.length > 3) {
  console.error("Usage: node scripts/build-extension.mjs [interaction-only|research-reputation]");
  process.exit(1);
}

let profile;
try {
  // An ambient shell variable must not silently turn the normal release build
  // into a research artifact. Positional profile selection is explicit; no
  // argument resolves the committed default even when the parent environment
  // contains NAVSENTINEL_BUILD_PROFILE.
  profile = resolveReleaseProfile(process.argv[2] ?? "");
} catch (error) {
  console.error(`[build] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

function runNode(scriptPath, args = [], extraEnv = {}) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function compactPackagedHtml() {
  const distSrc = path.join(root, "extension", "dist", "src");
  const distAssets = path.join(root, "extension", "dist", "assets");
  const stylesheetsByHref = new Map();
  try {
    for (const entry of fs.readdirSync(distAssets, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".css")) continue;
      stylesheetsByHref.set(
        `/assets/${entry.name}`,
        fs.readFileSync(path.join(distAssets, entry.name), "utf8"),
      );
    }
  } catch {
    // The options-only compactor treats an empty map as unresolved and returns
    // the original HTML. Later build checks remain responsible for missing assets.
  }
  for (const relative of fs.readdirSync(distSrc, { recursive: true })) {
    if (!relative.endsWith(".html")) continue;
    const file = path.join(distSrc, relative);
    const html = fs.readFileSync(file, "utf8");
    // Comments are source guidance, not extension payload. Keep conditional
    // comments if one is ever added, and make artifact bytes platform-stable.
    const normalized = html
      .replace(/\r\n?/g, "\n")
      .replace(/<!--(?!\[if\b)[\s\S]*?-->/gi, "");
    const compacted = dropNeedlessQuotes(compactKnownOptionsHtml(
      relative.split(path.sep).join("/"),
      normalized,
      stylesheetsByHref,
    ));
    if (compacted !== html) fs.writeFileSync(file, compacted, "utf8");
  }
}

// The built manifest is written compact: Chrome only parses it, and the bytes
// count against the total-dist budget.
function installEarlyUiFence() {
  const dist = path.join(root, "extension", "dist");
  const manifestPath = path.join(dist, UNFINISHED_MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const captureEntry = manifest.content_scripts?.find(
    (entry) => entry.world === "ISOLATED" && /capture_isolated/.test(entry.js?.[0] ?? ""),
  );
  const captureScript = captureEntry?.js?.[0];
  if (!captureScript) throw new Error("Isolated-world capture content-script loader is missing");
  const loaderPath = path.join(dist, captureScript);
  const generated = fs.readFileSync(loaderPath, "utf8");
  const chunkPath = generated.match(/chrome\.runtime\.getURL\(\s*["']([^"']+)["']\s*\)/)?.[1];
  if (!chunkPath) throw new Error("Isolated-world capture content-script chunk import is missing");

  // The synchronous document_start fence and focus/PiP recorder: see
  // uiGuardLoaderTemplate in content-loader-contract.mjs.
  const fencedLoaderTemplate = uiGuardLoaderTemplate(chunkPath);
  const { content: fencedLoader, revision } = finalizeUiGuardLoader(fencedLoaderTemplate);
  const finalCaptureScript = contentAddressedLoaderPath(captureScript, fencedLoader);
  const finalLoaderPath = path.join(dist, finalCaptureScript);
  fs.writeFileSync(finalLoaderPath, fencedLoader, "utf8");
  if (finalLoaderPath !== loaderPath) fs.rmSync(loaderPath, { force: true });
  captureEntry.js[0] = finalCaptureScript;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`, "utf8");
  return revision;
}

/** Replace CRXJS's credential-guard loader with one that holds early password forms. */
function installCredentialSubmitHold() {
  const dist = path.join(root, "extension", "dist");
  const manifestPath = path.join(dist, UNFINISHED_MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entry = manifest.content_scripts?.find((candidate) => /credential_guard/.test(candidate.js?.[0] ?? ""));
  if (!entry) throw new Error("Credential-guard content-script loader is missing");
  const generatedPath = path.join(dist, entry.js[0]);
  const chunkPath = fs.readFileSync(generatedPath, "utf8")
    .match(/chrome\.runtime\.getURL\(\s*["']([^"']+)["']\s*\)/)?.[1];
  if (!chunkPath) throw new Error("Credential-guard chunk import is missing from its loader");
  const loader = credentialLoaderTemplate(chunkPath);
  const finalScript = contentAddressedLoaderPath(entry.js[0], loader);
  fs.rmSync(generatedPath, { force: true });
  fs.writeFileSync(path.join(dist, finalScript), loader, "utf8");
  entry.js[0] = finalScript;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`, "utf8");
}

/**
 * Replace CRXJS's async MAIN-world loader with one synchronous script (#1219)
 * and drop the guard chunk from web_accessible_resources, where pages could
 * fetch it and so recognise the extension.
 */
async function installSynchronousMainGuard() {
  const dist = path.join(root, "extension", "dist");
  const manifestPath = path.join(dist, UNFINISHED_MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const mainEntry = manifest.content_scripts?.find(
    (entry) => entry.world === "MAIN" && /main_guard/.test(entry.js?.[0] ?? ""),
  );
  const isolated = manifest.content_scripts?.findIndex((entry) => /capture_isolated/.test(entry.js?.[0] ?? ""));
  if (isolated < 0 || isolated > manifest.content_scripts.indexOf(mainEntry)) {
    throw new Error("capture_isolated must be listed before the MAIN-world guard, or it misses the bridge port (#186)");
  }
  const loaderScript = mainEntry?.js?.[0];
  if (!loaderScript) throw new Error("MAIN-world guard content-script loader is missing");
  const loaderPath = path.join(dist, loaderScript);
  const chunkName = fs.readFileSync(loaderPath, "utf8").match(/["'][^"']*?(main_guard\.ts-[^"'/]+\.js)["']/)?.[1];
  if (!chunkName) throw new Error("MAIN-world guard chunk import is missing from its loader");
  const chunkPath = path.join(dist, "assets", chunkName);

  const { output } = await build({
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    build: { write: false, rolldownOptions: { input: chunkPath, output: { format: "iife" } } },
  });
  if (output.length !== 1) throw new Error("MAIN-world guard must bundle into exactly one script");

  const finalScript = composeMainGuardScript(output[0].code);
  const finalLoader = contentAddressedLoaderPath(loaderScript, finalScript);
  fs.rmSync(loaderPath, { force: true });
  const inlined = [...fs.readFileSync(chunkPath, "utf8").matchAll(/["']\.\/([^"'/]+\.js)["']/g)].map((match) => match[1]);
  fs.rmSync(chunkPath, { force: true });
  fs.writeFileSync(path.join(dist, finalLoader), finalScript, "utf8");
  mainEntry.js[0] = finalLoader;

  // Drop the chunks that only the guard imported; nothing names them any more.
  const assets = path.join(dist, "assets");
  const sources = fs.readdirSync(assets).filter((name) => name.endsWith(".js"))
    .map((name) => ({ name, text: fs.readFileSync(path.join(assets, name), "utf8") }));
  const orphaned = inlined.filter((name) => !sources.some((file) => file.name !== name && file.text.includes(name)));
  for (const name of orphaned) fs.rmSync(path.join(assets, name), { force: true });
  const gone = new Set([chunkName, ...orphaned].map((name) => `assets/${name}`));
  for (const entry of manifest.web_accessible_resources ?? []) {
    entry.resources = entry.resources.filter((resource) => !gone.has(resource));
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`, "utf8");
}

console.log(`[build] profile=${profile.id}; releaseEligible=${profile.releaseEligible}`);
const env = { [RELEASE_PROFILE_ENV]: profile.id, NAVSENTINEL_BUILD_SCRIPT: "1" };
runNode(viteBin, ["build", "--config", path.join(root, "vite.config.ts")], env);
const uiGuardRevision = installEarlyUiFence();
await installSynchronousMainGuard();
installCredentialSubmitHold();
// Last manifest edit: from here on Chrome injects nothing until the worker registers it (#455).
deferPageScripts(path.join(root, "extension", "dist"));
runNode(path.join(root, "scripts", "check-content-loader-identity.mjs"));
compactPackagedHtml();
runNode(path.join(root, "scripts", "check-mv3-worker-imports.mjs"));
runNode(path.join(root, "scripts", "check-release-profile.mjs"), [`--expect=${profile.id}`]);

console.log(
  "[build] owner action for unpacked Chrome: load or reload extension/dist before reloading target pages."
);
console.log(
  `[build] expected runtime markers: capture=1, bridge=1, ui-guard=${uiGuardRevision}; ` +
  "browser automation cannot prove that Chrome accepted this artifact."
);
