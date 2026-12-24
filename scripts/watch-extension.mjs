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
    timer = setTimeout(run, settleMs);
  };
}

/** A build that stopped half way can still hold Vite's manifest: remove it, so Chrome cannot load it. */
export function discardFailedBuild(dist) {
  fs.rmSync(path.join(dist, "manifest.json"), { force: true });
}

function buildOnce() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, "scripts", "build-extension.mjs"), ...process.argv.slice(2)], {
      cwd: root,
      stdio: "inherit",
    });
    child.on("error", (error) => console.error(`[watch] ${error.message}`));
    child.on("close", (code) => {
      if (code === 0) console.log("[watch] built; waiting for changes");
      else {
        discardFailedBuild(path.join(root, "extension", "dist"));
        console.error("[watch] build failed; extension/dist cannot be loaded until the next good build");
      }
      resolve();
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = rebuildOnChange(buildOnce);
  for (const directory of ["extension/src", "extension/public", "extension/assets", "config", "scripts"]) {
    const target = path.join(root, directory);
    if (fs.existsSync(target)) fs.watch(target, { recursive: true }, changed);
  }
  // Editors replace files, so watch the folders of the two single files.
  for (const file of ["extension/manifest.json", "vite.config.ts"]) {
    const target = path.join(root, file);
    fs.watch(path.dirname(target), (_event, name) => { if (name === path.basename(target)) changed(); });
  }
  changed();
}
