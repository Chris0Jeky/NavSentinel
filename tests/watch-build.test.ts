import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Build helpers are plain ESM and intentionally ship without runtime TypeScript.
import { rebuildOnChange } from "../scripts/watch-extension.mjs";
import { assertPageScriptsDeferred, deferPageScripts } from "../scripts/page-scripts.mjs";

const root = path.resolve(import.meta.dirname, "..");

describe("development builds keep the consent step (#455)", () => {
  it("refuses to build the extension with Vite alone", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-vite-alone-"));
    try {
      const { NAVSENTINEL_BUILD_SCRIPT: _flag, ...env } = process.env;
      let error = "";
      try {
        execFileSync(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--outDir", out], { cwd: root, env, stdio: "pipe" });
      } catch (failure) {
        error = String((failure as { stderr: Buffer }).stderr);
      }
      expect(error).toContain("runs before consent");
      expect(fs.readdirSync(out)).toEqual([]);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }, 30_000);

  it("names no script that runs Vite on the extension directly", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const direct = Object.entries(scripts).filter(([, command]) => /^(?:npx )?vite(?: (?!gym\b)|$)/u.test(command));
    expect(direct).toEqual([]);
    expect(scripts.watch).toContain("watch-extension.mjs");
  });

  it("makes one build of changes close together, and one more for a change during a build", async () => {
    vi.useFakeTimers();
    try {
      const done: (() => void)[] = [];
      const build = vi.fn(() => new Promise<void>((resolve) => { done.push(resolve); }));
      const changed = rebuildOnChange(build, 200);
      changed();
      changed();
      await vi.advanceTimersByTimeAsync(250);
      expect(build).toHaveBeenCalledTimes(1);
      changed();
      await vi.advanceTimersByTimeAsync(250);
      expect(build, "never two builds at once").toHaveBeenCalledTimes(1);
      done[0]!();
      await vi.advanceTimersByTimeAsync(0);
      expect(build).toHaveBeenCalledTimes(2);
      done[1]!();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no manifest Chrome can load if the build stops after Vite", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "heedline-vite-only-"));
    try {
      const env = { ...process.env, NAVSENTINEL_BUILD_SCRIPT: "1" };
      execFileSync(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--outDir", out], { cwd: root, env, stdio: "pipe" });
      expect(fs.existsSync(path.join(out, "manifest.json"))).toBe(false);
      deferPageScripts(out);
      const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8")) as { name: string; content_scripts?: unknown };
      expect(manifest.name).toBeTruthy();
      expect(manifest.content_scripts).toBeUndefined();
      expect(fs.readdirSync(out)).not.toContain("manifest.unfinished.json");
      fs.writeFileSync(path.join(out, "manifest.unfinished.json"), "{}");
      expect(() => assertPageScriptsDeferred(out)).toThrow("behind");
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});
