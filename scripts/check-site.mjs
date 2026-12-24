#!/usr/bin/env node
// Pre-publication scan of the public static site (site/). Fails on anything that
// must not go public: unexpected file types, scripts, external origins other than
// the allowlist, local paths, e-mail addresses, credential-shaped strings, and
// broken local links. Run before every publish; the Pages workflow runs it too.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, dirname, extname, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "site");
const ALLOWED_EXT = new Set([".html", ".css", ".svg"]);
// Fonts and their licences are the only other files, and only these exact bytes: this
// scan cannot read inside a font, and a licence names addresses the pages may not.
const PINNED = new Map([
  ["fonts/besley.woff2", "30e2c48785f47b244332377ec5257876cd516c6c02fae0619203a45fb52904df"],
  ["fonts/sofia-sans.woff2", "1ca6b888cdcd25a781cfef1618f76a5844c19eff5c0c68b4c79e0764c0b92375"],
  ["fonts/besley.OFL.txt", "e8d81ba3b06080b764626d4385f319344e102ddf2c08bb4209412ac22d695f69"],
  ["fonts/sofia-sans.OFL.txt", "3e824d5099202de2c98cbd8e5ecba54da7d220c1ad851330726e65f3e60842d1"],
]);
// Each entry must match up to a URL boundary, so a sibling repository whose name
// merely starts with NavSentinel does not pass.
const ALLOWED_URLS = [
  /^https:\/\/github\.com\/Chris0Jeky\/NavSentinel(?:[/?#]|$)/,
  /^https:\/\/docs\.github\.com\/en\/site-policy\//,
  /^http:\/\/www\.w3\.org\/2000\/svg$/, // SVG namespace, not a request
];
const BANNED = [
  [/<script\b/i, "script element"],
  [/\son[a-z]+\s*=/i, "inline event handler"],
  [/\bstyle\s*=\s*["']|<style\b/i, "inline style (blocked by the page CSP)"],
  [/&(?!amp;)(#|[a-z][a-z0-9]*;)/i, "character reference other than &amp; (could hide a URL from this scan)"],
  [/\b(?:href|src)\s*=\s*'/i, "single-quoted href/src (this scan reads double-quoted ones)"],
  [/@import\b/i, "CSS @import"],
  [/(?<![A-Za-z])[A-Za-z]:\\/, "Windows path"],
  [/[A-Za-z]:\/(Users|cc-wt|Windows|Program)/i, "Windows path"],
  [/\/(home|Users)\/[a-z0-9._-]+\//i, "home-directory path"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "e-mail address"],
  [/\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{10,}/, "GitHub token"],
  [/\bsk-[A-Za-z0-9_-]{16,}/, "API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\b(ACTION_ITEMS|HUMAN_TODO)\b|\bAI-\d+\b/, "internal work-queue reference"],
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const problems = [];
const files = walk(root);
for (const file of files) {
  const rel = relative(root, file).replaceAll("\\", "/");
  if (PINNED.has(rel)) {
    if (createHash("sha256").update(readFileSync(file)).digest("hex") !== PINNED.get(rel)) {
      problems.push(`${rel}: differs from the reviewed file`);
    }
    continue;
  }
  if (!ALLOWED_EXT.has(extname(file).toLowerCase())) {
    problems.push(`${rel}: file type not allowed in the public bundle`);
    continue;
  }
  const text = readFileSync(file, "utf8");
  for (const [re, what] of BANNED) {
    if (re.test(text)) problems.push(`${rel}: ${what}`);
  }
  for (const m of text.matchAll(/(?:https?:\/\/|(?<![:\w])\/\/)[^\s"'<>)]+/gi)) {
    const url = m[0];
    if (url.includes("%")) {
      problems.push(`${rel}: percent-encoding in URL (could hide a dot segment): ${url}`);
      continue;
    }
    if (/\/\.\.?(?:[/?#]|$)/.test(url.replace(/^https?:\/\//, ""))) {
      problems.push(`${rel}: dot segment in URL (escapes the allowlisted path): ${url}`);
      continue;
    }
    if (!ALLOWED_URLS.some((re) => re.test(url))) problems.push(`${rel}: external URL not allowlisted: ${url}`);
  }
  // Links in a page, and the fonts and drawings a stylesheet loads.
  const links = { ".html": /\b(?:href|src)="([^"]+)"/g, ".css": /\burl\(\s*["']?([^"')]+)/gi }[extname(file)];
  if (links) {
    for (const m of text.matchAll(links)) {
      const target = m[1].trim();
      if (/^(https?:|#)/.test(target)) continue;
      if (target.startsWith("/")) {
        problems.push(`${rel}: root-relative link ${target} breaks under the /NavSentinel/ project path`);
        continue;
      }
      const path = target.split("#")[0];
      const resolved = join(dirname(file), path === "./" || path === "" ? "index.html" : path);
      if (!existsSync(resolved)) problems.push(`${rel}: broken local link ${target}`);
    }
  }
}

for (const name of PINNED.keys()) {
  if (!existsSync(join(root, name))) problems.push(`${name}: reviewed file is missing`);
}

if (problems.length) {
  console.error(`check-site: ${problems.length} problem(s) in ${root}`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-site: ${files.length} file(s) clean in ${relative(process.cwd(), root) || "."}`);
