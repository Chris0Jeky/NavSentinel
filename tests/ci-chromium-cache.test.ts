import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const shard = (): string => /\n {2}e2e-shard:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(workflow)?.[1] ?? "";
const cacheKey = (env: Record<string, string> = {}) => spawnSync(process.execPath, ["scripts/ci-chromium-cache-key.mjs"], {
  encoding: "utf8",
  env: { ...process.env, ImageOS: "ubuntu24", PLAYWRIGHT_BROWSERS_PATH: "", ...env },
});

describe("Chromium browser cache for isolated E2E shards", () => {
  it("restores only the browser bundle after lockfile installation and still installs OS deps", () => {
    const body = shard();
    const installed = body.indexOf("run: npm ci");
    const resolved = body.indexOf("node scripts/ci-chromium-cache-key.mjs");
    const restored = body.indexOf("uses: actions/cache@");
    const browserInstall = body.indexOf("run: npx playwright install --with-deps chromium");
    const test = body.indexOf("run: xvfb-run -a npx playwright test $SPECS");
    expect(installed).toBeGreaterThan(0);
    expect(resolved).toBeGreaterThan(installed);
    expect(restored).toBeGreaterThan(resolved);
    expect(browserInstall).toBeGreaterThan(restored);
    expect(test).toBeGreaterThan(browserInstall);
    expect(body).toMatch(/uses: actions\/cache@[a-f0-9]{40}/u);
    expect(body).toContain("path: ~/.cache/ms-playwright");
    expect(body).toContain("key: ${{ steps.chromium-cache.outputs.key }}");
    expect(body).toContain("steps.chromium-cache.outputs.key != ''");
    expect(body).not.toContain("restore-keys:");
    expect(body).toContain("npm run check:content-loader");
    expect(body).toContain("npm run check:perf-budget");
  });

  it("uses the installed Playwright browser revision manifest rather than a version range", () => {
    const require = createRequire(import.meta.url);
    const packagePath = require.resolve("playwright-core/package.json");
    const { version } = JSON.parse(readFileSync(packagePath, "utf8")) as { version: string };
    const digest = createHash("sha256").update(readFileSync(join(dirname(packagePath), "browsers.json"))).digest("hex");
    const result = cacheKey();
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(process.platform === "linux"
      ? `key=heedline-chromium-v1-linux-${process.arch}-ubuntu24-${version}-${digest}`
      : "key=");
  });

  it.each([{ ImageOS: "" }, { ImageOS: "ubuntu26" }, { ImageOS: "unknown\nimage" }, { PLAYWRIGHT_BROWSERS_PATH: "0" }])(
    "skips optimization rather than matching incompatible runner/browser scope (%j)",
    env => {
      const result = cacheKey(env);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("key=");
    },
  );
});
