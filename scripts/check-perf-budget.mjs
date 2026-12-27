#!/usr/bin/env node

/**
 * Performance budget check for NavSentinel extension builds.
 * Run after `npm run build` to verify bundle sizes stay within budget.
 *
 * Exit code 0 = all budgets pass, 1 = at least one budget exceeded.
 *
 * NOTE on "total dist": this budget intentionally measures the entire dist/
 * directory including all subdirectories (assets, rules, src, .vite).
 * Individual file/chunk budgets may overlap with the total — this is by design
 * so that the total catches aggregate growth even when individual budgets pass.
 * (I-03)
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "..", "extension", "dist");
const licensePath = path.resolve(__dirname, "..", "LICENSE");

const KB = 1024;

/**
 * Budget entries.
 *
 * For glob-based entries, Vite loader stubs (tiny re-export files with
 * "-loader-" in the filename) are automatically excluded so that only the
 * real hashed bundle is measured. (C-01)
 */
const budgets = [
  {
    label: "capture_isolated (content script)",
    glob: "assets/capture_isolated.ts-*.js",
    // Bumped 60 -> 61 (#206): capture_isolated was already sitting at ~60KB from
    // accumulated detection logic, and the ClickFix legit-CAPTCHA hardening
    // (hostname + render-state validation instead of a spoofable src substring)
    // tipped it just over.
    // P5-A4 adds one DOM containment hint to prevent structural navigation
    // containers from becoming delegated-click evasions.
    // Bumped 61 -> 62 (#236, P5-B1): silent-decision instrumentation — the
    // nav_silent_allow emission plus the scoping/throttle helpers in
    // silent_decision.ts (which inline into this chunk) — added ~0.9KB, landing
    // the chunk at ~61.2KB. The total-dist budget (500KB) remains the aggregate
    // guard with ample room (~449KB). NOTE: PR #249 (P5-C1) independently grows
    // this chunk; when both land, re-measure — together they may need a trim or a
    // further bump. The chunk is repeatedly near its cap — track its growth.
    // Bumped 62 -> 63 (#236 review fix): commit-confirmed silent-nav logging
    // carries event metadata through the MAIN/isolated/SW path; Linux CI measures
    // this chunk at ~62.6KB while total dist remains comfortably under 500KB.
    // Bumped 60 -> 61 (#206) for ClickFix legit-CAPTCHA hardening, then to 63
    // (#233 / P5-A2) for compact Smart Mode benign-context suppression.
    // Bumped 63 -> 65 after merging #233 + #236: Linux CI measured the combined
    // capture chunk at 64.4KB while total dist stayed under 500KB. Keep this
    // tight; the next capture growth slice should split capture_isolated into
    // smaller lazy chunks.
    // Bumped 65 -> 66 after the P5-A3/P5-A4 line: top-sites trust-tier lookup,
    // threshold wiring, container-intent hints, and silent-decision metadata
    // measure just over 65KB while total dist stays under 500KB. No further
    // capture growth should land before a split/trim slice.
    // #238 / P5-C1 then adds replay-grade outcome wiring at the call sites while
    // keeping the pure feature-selection builder in the storage chunk.
    // RI-02 removes the visual-simulation runtime from the always-on chunk, so the
    // temporary 70KB stopgap can return to the previous 66KB ceiling. #374 remains
    // limited to any future non-visual lazy-chunk work.
    // #601 is that non-visual split: the one-shot decision implementation stays
    // in lazy chunks while its import/preload bootstrap remains in capture.
    // Bumped 66 -> 67 (#593): the child-frame navigation-authority boundary adds
    // ~0.45KB (a pure predicate module, a submit-control probe, and the call
    // site). Measured on this branch: interaction-only 65.4 -> 65.8KB and the
    // research-reputation profile 65.9 -> 66.3KB, with total dist still far
    // under 500KB. The research profile is the binding one and had ~0.1KB of
    // headroom left, so this bump buys the security fix room, not a new
    // allowance for feature growth. Their integration moves signal derivation
    // behind #601's lazy boundary: 66.4KB interaction-only and 66.9KB research.
    // The next capture growth slice must split or trim this chunk again.
    // Trimmed 66.0 -> 64.2KB interaction-only by loading the opt-in debug panel
    // lazily; that margin is for the pending #886 click-concealment stack.
    maxKB: 67,
  },
  {
    label: "main_guard (MAIN world)",
    glob: "assets/main_guard.ts-loader-*.js",
    entryScript: true,
    // Bumped 20 -> 20.5 (#1086): main sat at 20.0KB (100%) and the bounded popup-name text walk adds ~0.1KB.
    // Bumped 20.5 -> 21 (#1060): main sat at 20,883 bytes after #1017/#1023 compaction and the document-start
    // form-target and baseURI invoker captures (page-tamper hardening) add ~0.2KB (~21.1KB). #1062/#1065 re-measure.
    // Re-based 21 -> 29 (#1219): the guard is now one synchronous script, so this line also measures what it
    // always loaded but never counted: the early-capture prelude and bridge_outbound. Measured 27,759 bytes just
    // before and 28,709 after the Chrome 159 popup fixes, so those fixes cost about 1KB.
    maxKB: 29,
  },
  {
    label: "credential_guard (content script)",
    glob: "assets/credential_guard.ts-*.js",
    // Bumped 30 -> 31.5 (#1084, P1): main sat 49 bytes under 30KB and the re-entrant submit retarget fix (formdata
    // destination check, window-capture listener, one re-check prompt) adds ~1.06KB after compaction (31.0KB).
    // #1085 (bounded huge-DOM htmlSnippet copy) and #1105 (document.open() listener re-registration) each asked for
    // 30.5 alone. Both fit under this ceiling together (31,901 B measured) after #1085 dropped the credential
    // prompt stylesheet's base indent, so the cap was not raised for them.
    maxKB: 31.5,
  },
  {
    label: "service worker",
    glob: "assets/sw.ts-*.js",
    // Bumped 25 -> 26 (#1172): reverse-tabnabbing tracking (opener domain at child creation,
    // pending-entry map with its session validator, onActivated handler) adds ~1.26KB:
    // 24,680 -> 25,939 B interaction-only, over the old 25,600 B ceiling by 339 B.
    // Bumped 26 -> 28 (device-code phishing): per-provider device pages with their own
    // exempt sign-in/docs hosts, the blob: source and the pending-entry hook add ~1.25KB:
    // 26,460 -> 27,714 B on main's 26,624 B ceiling. The service worker is not per-frame,
    // so only this ceiling moves.
    // Lowered 28 -> 21 (#455): the tab-state and badge code (7.5KB) moved to the
    // consent_gate file below, which has its own ceiling.
    // Raised 21 -> 21.5: the slow-server rule adds 43 B to a file that had 6 B left. The
    // owner allows up to 25KB (2026-12-23) before code has to move out.
    // Raised 21.5 -> 22 (#1326): one click pays for one move.
    // Raised 22 -> 23: the built-in list of companies' main sites, ~1KB (22.8KB measured).
    // Raised 23 -> 24 (#1221): asking a tab's frames about a full-screen scam adds 85 B.
    maxKB: 24,
  },
  {
    label: "consent gate (worker)",
    glob: "assets/consent_gate-*.js",
    // 10.0KB measured: 7.5KB of tab-state and badge code that used to count
    // against the worker entry, and 2.5KB for the gate itself.
    maxKB: 10.5,
  },
  {
    label: "storage module",
    glob: "assets/storage-*.js",
    maxKB: 200,
  },
  {
    label: "popup JS",
    glob: "assets/popup.html-*.js",
    // #601 keeps the ~3.9KB decision controller in a lazy chunk; this measured
    // 0.2KB allowance is only the popup entry's dynamic-import bootstrap.
    // Raised 10.5 -> 11.5KB for v0.5.0 (2026-09-25): #850's fail-closed save
    // resync filled the chunk to 10.5KB, and #715's exact-host "Current page"
    // gauge measures 10.7KB on top of it. The popup loads only when opened, so
    // this adds no page-load cost; the decision controller stays lazy.
    maxKB: 11.5,
  },
  {
    label: "options JS",
    glob: "assets/options.html-*.js",
    // Raised 15 -> 15.5KB for the swarm quality wave 1 security guards: the
    // ~5MB settings-import cap plus the __proto__/constructor/prototype path
    // guard measure 15.2KB on Linux CI against a 15KB ceiling that PR #935's
    // trim had filled to 15350B. The options page loads only when opened, so
    // this adds no page-load cost; total dist stays at 96% of its budget.
    maxKB: 15.5,
  },
  // I-01: Per-chunk budgets for shared modules visible in dist/assets/
  {
    label: "oauth_monitor (shared)",
    glob: "assets/oauth_monitor-*.js",
    maxKB: 8,
  },
  {
    label: "domain_profile (shared)",
    glob: "assets/domain_profile-*.js",
    maxKB: 6,
  },
  {
    // RI-06 (#474): the clear-all lives in its own module so that its
    // `domain_profile` dependency does not give that module the storage chunk's
    // entry reachability — which folded domain_profile into `storage` and made
    // the budget above MISS. This entry is the boundary's regression guard: if
    // the reset is ever pulled back into `storage.ts`, this line goes MISS
    // before the merged bytes can hide inside the 200KB storage budget.
    label: "behavioural_reset (shared)",
    glob: "assets/behavioural_reset-*.js",
    maxKB: 6,
  },
  {
    // Bumped 5 -> 8 KB for the burst-coalescing count pill (#351): when many
    // block notices fire in quick succession they collapse into one small pill
    // (count + expand) instead of a full card each, which added the pill render
    // path, idle/navigation reset logic, and pill CSS (~2.6KB). Still a tiny
    // shared chunk; total-dist budget (500KB) remains the aggregate guard.
    label: "ui_toast (shared)",
    glob: "assets/ui_toast-*.js",
    maxKB: 8,
  },
  ...(fs.existsSync(path.join(distDir, "reputation_data.bin"))
    ? [{
        // Research-profile data budget. The release-eligible interaction-only
        // profile intentionally has no reputation asset to measure.
        label: "reputation_data.bin",
        glob: "reputation_data.bin",
        maxKB: 150,
      }]
    : []),
  {
    label: "total dist",
    path: ".",
    // Raised 500 -> 540KB for the v0.5.0 release integration (2026-09-25).
    // Measured with the September fix wave merged: interaction-only 499.0KB and
    // research-reputation 502.5KB, while ~10KB of reviewed fixes are still
    // queued. The runtime-relevant guards stay unchanged: every per-chunk
    // budget above (content scripts, MAIN world, worker, popup, options) still
    // binds. Most of the total is the storage chunk's bundled public-suffix and
    // top-site data plus on-demand extension pages, which cost no page-load
    // time. This remains the aggregate growth guard.
    // The research profile never ships and carries its reputation fixture and runtime on top, so it gets 4KB
    // more (#1219): the shipped profile stays inside the 540KB the owner kept on 2026-12-18.
    maxKB: fs.existsSync(path.join(distDir, "reputation_data.bin")) ? 544 : 540,
    recursive: true,
  },
];

// One invocation measures one completed build. Reuse directory entries and file
// sizes across overlapping chunk and total budgets; never persist them across runs.
// The total itself needs no new cache entries for unrelated files or directories.
const listings = new Map();
function entriesIn(dir, retain = false) {
  if (listings.has(dir)) return listings.get(dir);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { entries = []; }
  if (retain) listings.set(dir, entries);
  return entries;
}

const sizes = new Map();
function measuredBytes(file, retain = false) {
  if (sizes.has(file)) return sizes.get(file);
  let bytes;
  // A watcher may have deleted the file between listing and stat (C-04).
  try { bytes = fs.statSync(file).size; }
  catch { bytes = 0; }
  if (retain) sizes.set(file, bytes);
  return bytes;
}

/**
 * Find files in `dir` matching a glob-style `pattern`.
 * Excludes Vite loader stubs (filenames containing "-loader-") so only the
 * real hashed bundle is measured (C-01), unless the entry is itself one script.
 */
function findFiles(dir, pattern, entryScript = false) {
  const regex = new RegExp(
    "^" +
      pattern
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*") +
      "$"
  );
  return entriesIn(dir, true)
    .filter(({ name }) => regex.test(name) && (entryScript || !name.includes("-loader-")))
    .map(({ name }) => path.join(dir, name));
}

/**
 * Recursively compute the total size of a directory.
 * Wraps statSync in try/catch to handle files deleted between readdir and
 * stat (TOCTOU race with build watchers). (C-04)
 */
function dirSizeRecursive(dir) {
  let total = 0;
  for (const entry of entriesIn(dir)) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSizeRecursive(full) : measuredBytes(full);
  }
  return total;
}

if (!fs.existsSync(distDir)) {
  console.error("dist/ not found. Run `npm run build` first.");
  process.exit(1);
}

let failures = 0;
const results = [];

for (const budget of budgets) {
  let sizeBytes;
  let matchInfo;

  if (budget.recursive) {
    const target = path.join(distDir, budget.path);
    sizeBytes = dirSizeRecursive(target);
    // Packaging copies the GPL text into dist after this check. Account for it
    // here so the aggregate budget measures the shipped ZIP rather than only
    // the pre-package build output. package.mjs normalizes it to LF so the
    // measured artifact is identical on Windows and hosted Linux.
    const packagedLicensePath = path.join(distDir, "LICENSE");
    // The packager replaces an existing build license too. Subtract those
    // already-counted bytes and always project the normalized root GPL text.
    const license = fs.readFileSync(licensePath, "utf8").replace(/\r\n?/g, "\n");
    const existingLicenseBytes = fs.existsSync(packagedLicensePath)
      ? fs.statSync(packagedLicensePath).size : 0;
    sizeBytes += Buffer.byteLength(license) - existingLicenseBytes;
    matchInfo = `${target} (including packaged LICENSE)`;
  } else {
    const dir = path.dirname(path.join(distDir, budget.glob));
    const pattern = path.basename(budget.glob);
    const files = findFiles(dir, pattern, budget.entryScript);

    if (files.length === 0) {
      // C-03: Missing chunks are a build failure — show in report table.
      failures++;
      results.push({
        label: budget.label,
        sizeKB: "0.0",
        maxKB: budget.maxKB,
        pct: "0",
        pass: false,
        status: "MISS",
        file: `no files matching ${budget.glob}`,
      });
      continue;
    }

    sizeBytes = files.reduce((sum, f) => sum + measuredBytes(f, true), 0);
    matchInfo = files.map((f) => path.relative(distDir, f)).join(", ");
  }

  const sizeKB = sizeBytes / KB;
  const pct = ((sizeKB / budget.maxKB) * 100).toFixed(0);
  const pass = sizeKB <= budget.maxKB;

  if (!pass) failures++;

  results.push({
    label: budget.label,
    sizeKB: sizeKB.toFixed(1),
    maxKB: budget.maxKB,
    pct,
    pass,
    status: pass ? "PASS" : "FAIL",
    file: matchInfo,
  });
}

console.log("\nNavSentinel Performance Budget Report");
console.log("=".repeat(60));
console.log(
  `${"Asset".padEnd(32)} ${"Size".padStart(8)} ${"Budget".padStart(8)} ${"Used".padStart(6)}  Status`
);
console.log("-".repeat(60));

for (const r of results) {
  const statusTag =
    r.status === "MISS" ? " MISS" : r.status === "FAIL" ? " FAIL" : " PASS";
  console.log(
    `${r.label.padEnd(32)} ${(r.sizeKB + "KB").padStart(8)} ${(r.maxKB + "KB").padStart(8)} ${(r.pct + "%").padStart(6)}  ${statusTag}`
  );
}

console.log("-".repeat(60));
console.log(
  failures === 0
    ? `All ${results.length} budgets pass.`
    : `${failures} budget(s) EXCEEDED or MISSING.`
);
console.log();

process.exit(failures > 0 ? 1 : 0);
