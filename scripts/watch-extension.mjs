#!/usr/bin/env node
/**
 * npm run watch: run the full build (scripts/build-extension.mjs) again after every change.
 * `vite build --watch` skipped the steps after Vite, so its output ran on pages before consent (#455).
 *
 * Usage: node scripts/watch-extension.mjs [build profile]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETTLE_MS = 200;

/**
 * Returns a function to call on every change. Changes close together make one build, and
 * a change during a build makes one more after it, so the last build always has the last change.
 */
export function rebuildOnChange(build, settleMs = SETTLE_MS) {
  let timer;
  let building = false;
  let again = false;
  const run = async () => {
    if (building) {
      again = true;
      return;
    }
    building = true;
    again = false;
    try {
      await build();
    } finally {
      building = false;
      if (again) void run();
    }
  };
  return () => {
    clearTimeout(timer);
    // The new timer owns the next build, including any older edit that had
    // already settled while building. Do not start both follow-ups.
    again = false;
    timer = setTimeout(run, settleMs);
  };
}

function buildOnce() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, "scripts", "build-extension.mjs"), ...process.argv.slice(2)], {
      cwd: root,
      stdio: "inherit",
    });
    child.on("error", (error) => console.error(`[watch] ${error.message}`));
    child.on("close", (code) => {
      console.log(code === 0 ? "[watch] built; waiting for changes" : "[watch] build failed; waiting for changes");
      resolve();
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = rebuildOnChange(buildOnce);
  const watch = (target, options, listener) => fs.watch(target, options, listener)
    .on("error", (error) => console.error(`[watch] ${target}: ${error.message}`));
  for (const directory of ["extension/src", "extension/public", "extension/assets", "config", "scripts"]) {
    const target = path.join(root, directory);
    if (fs.existsSync(target)) watch(target, { recursive: true }, changed);
  }
  // Editors replace files, so watch the folders of the two single files.
  for (const file of ["extension/manifest.json", "vite.config.ts"]) {
    const target = path.join(root, file);
    watch(path.dirname(target), {}, (_event, name) => { if (name === path.basename(target)) changed(); });
  }
  changed();
}
