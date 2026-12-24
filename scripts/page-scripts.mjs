import fs from "node:fs";
import path from "node:path";

/**
 * The page scripts of a built extension (#455). The packaged manifest declares
 * none: the worker registers this list only after the person has accepted.
 */
export const PAGE_SCRIPTS_FILE = "page-scripts.json";
/**
 * What Vite writes in place of manifest.json. It still holds the page scripts, which Chrome
 * would run before consent, so a build that stops half way must not leave a loadable folder.
 */
export const UNFINISHED_MANIFEST_FILE = "manifest.unfinished.json";
const NAMES = ["capture_isolated", "main_guard", "credential_guard"];

export function readPageScripts(dist) {
  return JSON.parse(fs.readFileSync(path.join(dist, PAGE_SCRIPTS_FILE), "utf8"));
}

/** Built file name of one page script, e.g. "main_guard". */
export function pageScriptFile(dist, name) {
  const file = readPageScripts(dist).find((script) => script.id.endsWith(name))?.js?.[0];
  if (!file) throw new Error(`Built ${name} content-script loader is missing`);
  return file;
}

/** Write manifest.json without its content scripts, which go into page-scripts.json, so Chrome injects nothing by itself. */
export function deferPageScripts(dist) {
  const unfinishedPath = path.join(dist, UNFINISHED_MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(unfinishedPath, "utf8"));
  const scripts = (manifest.content_scripts ?? []).map((entry, index) => {
    const name = NAMES[index];
    if (entry.js?.length !== 1 || !entry.js[0].includes(name)) {
      throw new Error(`Expected ${name} as content script ${index + 1}, found ${entry.js}`);
    }
    return {
      // Chrome restores registrations sorted by id, so the number keeps the
      // isolated script ahead of the MAIN-world guard after a restart (#186).
      id: `${index + 1}-${name}`,
      js: entry.js,
      matches: entry.matches,
      allFrames: entry.all_frames === true,
      matchOriginAsFallback: entry.match_origin_as_fallback === true,
      runAt: entry.run_at,
      world: entry.world,
      persistAcrossSessions: true,
    };
  });
  if (scripts.length !== NAMES.length) throw new Error(`Expected ${NAMES.length} content scripts, found ${scripts.length}`);
  delete manifest.content_scripts;
  fs.writeFileSync(path.join(dist, PAGE_SCRIPTS_FILE), JSON.stringify(scripts), "utf8");
  fs.writeFileSync(path.join(dist, "manifest.json"), `${JSON.stringify(manifest)}\n`, "utf8");
  fs.rmSync(unfinishedPath);
}

/** Fail if the package could run on a page before consent, or lacks what it needs afterwards. */
export function assertPageScriptsDeferred(dist) {
  if (fs.existsSync(path.join(dist, UNFINISHED_MANIFEST_FILE))) throw new Error(`The build left ${UNFINISHED_MANIFEST_FILE} behind`);
  const manifest = JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"));
  if (manifest.content_scripts?.length) {
    throw new Error("The built manifest declares content scripts, which would run before consent (#455)");
  }
  if (!manifest.permissions?.includes("scripting")) throw new Error("The built manifest lacks the scripting permission");
  const scripts = readPageScripts(dist);
  for (const [index, name] of NAMES.entries()) {
    const file = scripts[index]?.js?.[0];
    if (scripts[index]?.id !== `${index + 1}-${name}` || !file || !fs.existsSync(path.join(dist, file))) {
      throw new Error(`${PAGE_SCRIPTS_FILE} does not name a built ${name} script`);
    }
    // Losing one of these silently uncovers frames, or lets page script run first.
    const { allFrames, matchOriginAsFallback, runAt, world } = scripts[index];
    if (!allFrames || !matchOriginAsFallback || runAt !== "document_start" ||
      world !== (name === "main_guard" ? "MAIN" : "ISOLATED")) {
      throw new Error(`${PAGE_SCRIPTS_FILE} registers ${name} with weaker coverage than the source manifest`);
    }
  }
}
