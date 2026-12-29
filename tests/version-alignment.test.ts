import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("verify:versions", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "heedline-versions-"));
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "extension"));
    copyFileSync("scripts/check_versions.mjs", path.join(root, "scripts/check_versions.mjs"));
    for (const file of ["package.json", "extension/manifest.json"]) {
      writeFileSync(path.join(root, file), JSON.stringify({ version: "1.2.3" }));
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  for (const [label, rootPackage, status] of [
    ["agrees", { version: "1.2.3" }, 0],
    ["disagrees", { version: "1.2.2" }, 1],
    ["has no version", {}, 1],
    ["is missing", undefined, 1],
  ] as const) {
    it(`checks the lockfile's root package when it ${label}`, () => {
      writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({
        version: "1.2.3", lockfileVersion: 3, packages: { "": rootPackage, "node_modules/example": { version: "4.5.6" } },
      }));
      const result = spawnSync(process.execPath, ["scripts/check_versions.mjs"], { cwd: root, encoding: "utf8" });
      expect(result.status).toBe(status);
      if (status === 1) expect(result.stderr).toContain('packages[""]');
    });
  }
});
