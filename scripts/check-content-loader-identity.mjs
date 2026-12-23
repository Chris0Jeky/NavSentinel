#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertContentAddressedLoader,
  assertCredentialSubmitHold,
  assertEarlyMainPrelude,
  assertUiFocusFence,
  assertUiGuardRevision,
} from "./content-loader-contract.mjs";
import { assertPageScriptsDeferred, pageScriptFile } from "./page-scripts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "extension", "dist");
const manifestPath = path.join(dist, "manifest.json");

if (!fs.existsSync(manifestPath)) {
  throw new Error("Built extension manifest is missing; run npm run build first");
}

assertPageScriptsDeferred(dist);
const captureScript = pageScriptFile(dist, "capture_isolated");

const loaderPath = path.join(dist, captureScript);
if (!fs.existsSync(loaderPath)) {
  throw new Error(`Isolated-world capture loader does not exist: ${captureScript}`);
}

const loader = fs.readFileSync(loaderPath, "utf8");
const digest = assertContentAddressedLoader(captureScript, loader);
const revision = assertUiGuardRevision(loader);
assertUiFocusFence(loader);

const mainScript = pageScriptFile(dist, "main_guard");
const mainPath = path.join(dist, mainScript);
if (!fs.existsSync(mainPath)) throw new Error(`MAIN-world guard loader does not exist: ${mainScript}`);
const mainLoader = fs.readFileSync(mainPath, "utf8");
assertContentAddressedLoader(mainScript, mainLoader);
assertEarlyMainPrelude(mainLoader);

const credentialScript = pageScriptFile(dist, "credential_guard");
const credentialLoader = fs.readFileSync(path.join(dist, credentialScript), "utf8");
assertContentAddressedLoader(credentialScript, credentialLoader);
assertCredentialSubmitHold(credentialLoader);

console.log(
  `[content-loader] final isolated capture loader identity OK; revision=` +
  `${revision}; sha256=${digest}`,
);
