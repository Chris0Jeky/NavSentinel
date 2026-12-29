// The five CI shards all use Ubuntu 24.04's pinned Playwright Chromium bundle.
// A custom path, different image or unknown architecture turns off only caching.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

function chromiumCacheKey() {
  if (process.platform !== "linux" || !/^(x64|arm64)$/u.test(process.arch)
    || process.env.ImageOS !== "ubuntu24" || process.env.PLAYWRIGHT_BROWSERS_PATH) return "";

  const require = createRequire(import.meta.url);
  const packagePath = require.resolve("playwright-core/package.json");
  const { version } = JSON.parse(readFileSync(packagePath, "utf8"));
  if (typeof version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(version)) return "";
  const manifest = readFileSync(join(dirname(packagePath), "browsers.json"));
  const digest = createHash("sha256").update(manifest).digest("hex");
  return `heedline-chromium-v1-linux-${process.arch}-ubuntu24-${version}-${digest}`;
}

console.log(`key=${chromiumCacheKey()}`);
