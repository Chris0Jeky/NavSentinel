import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error Plain ESM CI helper, intentionally without type declarations.
import { hasNoBrowserEffect, listSpecs, planShards, selectSpecs, SHARD_COUNT } from "../scripts/ci-e2e-plan.mjs";

type Shard = { shard: number; files: string };
const specs: string[] = listSpecs();
const seconds = JSON.parse(readFileSync("scripts/ci-e2e-seconds.json", "utf8")) as Record<string, number>;
const filesOf = (shards: Shard[]) => shards.flatMap((shard) => shard.files.split(" "));

describe("browser-test shard plan", () => {
  it("puts every spec in exactly one shard", () => {
    const shards: Shard[] = planShards(specs, seconds);
    expect(shards).toHaveLength(SHARD_COUNT);
    expect(filesOf(shards).sort()).toEqual(specs);
  });

  it("still covers every spec when the timings are missing", () => {
    expect(filesOf(planShards(specs, {})).sort()).toEqual(specs);
    // An empty shard would run Playwright with no file argument: the whole suite.
    const zero = Object.fromEntries(specs.map((spec) => [path.posix.basename(spec), 0]));
    expect(planShards(specs, zero).every((shard: Shard) => shard.files !== "")).toBe(true);
  });

  it("names specs so that each Playwright filter selects only its own file", () => {
    // Playwright treats a file argument as a regular expression.
    for (const spec of specs) expect(specs.filter((other) => new RegExp(spec).test(other))).toEqual([spec]);
    expect(specs.every((spec) => /^[\w./-]+$/.test(spec)), "safe to pass unquoted").toBe(true);
  });

  it("keeps specs independent, because a shard never loads the others", () => {
    // Playwright rejects a spec that imports another one, but only when it loads both.
    const importing = specs.filter((spec) => /(?:from|import|require)\s*\(?\s*["'`][^"'`]*\.spec(?:\.[jt]s)?["'`]/.test(readFileSync(spec, "utf8")));
    expect(importing, "move shared code to a helper file").toEqual([]);
  });

  it("gates the E2E result on every shard and the release on that result", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    const job = (name: string) => new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|$)`).exec(workflow)?.[1] ?? "";
    expect(job("e2e-shard")).toContain("fail-fast: false");
    expect(job("e2e")).toContain("needs: [e2e-plan, e2e-shard]");
    expect(job("e2e")).toContain("if: always()");
    expect(job("e2e")).toContain('test "$PLAN" = success');
    expect(job("e2e")).toContain('if [ "$MODE" = none ]; then test "$SHARDS" = skipped; else test "$SHARDS" = success; fi');
    expect(job("release")).toContain("needs: [build-and-unit, e2e]");
  });
});

describe("browser-test selection", () => {
  const smoke = ["tests/e2e/navsentinel.spec.ts"];
  const tagged = specs.filter((spec) => spec !== "tests/e2e/navsentinel.stress.spec.ts");
  const mode = (...changed: string[]) => selectSpecs(changed, specs, smoke, tagged).mode as string;

  it("runs the full suite when there is no pull-request diff", () => {
    for (const changed of [null, []]) expect(selectSpecs(changed, specs, smoke, tagged)).toMatchObject({ mode: "full", specs });
  });

  it.each([
    "extension/src/content/main_guard.ts", "extension/src/popup/popup.css", "extension/manifest.json",
    "gym/level1-basic-opacity.html", "tests/e2e/extension_test_utils.ts", "tests/corpus/manifest.json",
    "tests/acceptance/fixtures/credential-fallback-frames.html", "tests/acceptance/acceptance_harness.ts", "package-lock.json", "vite.config.ts",
    "playwright.config.ts", "scripts/build-extension.mjs", "scripts/ci-e2e-plan.mjs", "config/release-profiles.json",
    ".github/workflows/ci.yml", "LICENSE", "a-new-folder/file.ts", "extension/README.md",
  ])("runs the full suite for %s, also beside harmless paths", (file) => {
    expect(mode(file)).toBe("full");
    expect(mode("docs/a.md", "tests/e2e/evasion.spec.ts", file)).toBe("full");
  });

  it("skips the suite only when every path is known to be harmless", () => {
    expect(mode("README.md", "docs/a/b.md", "site/index.html", "tests/nrs.test.ts", ".github/workflows/stress.yml")).toBe("none");
  });

  it("runs changed specs plus smoke, and drops deleted ones", () => {
    expect(selectSpecs(["tests/e2e/evasion.spec.ts", "tests/e2e/deleted.spec.ts", "docs/a.md"], specs, smoke, tagged))
      .toMatchObject({ mode: "specs", specs: ["tests/e2e/evasion.spec.ts", "tests/e2e/navsentinel.spec.ts"] });
  });

  it("runs the full suite for a changed spec the default projects do not select", () => {
    expect(mode("tests/e2e/navsentinel.stress.spec.ts")).toBe("full");
    expect(selectSpecs(["tests/e2e/deleted.spec.ts"], specs, [], tagged).mode).toBe("full");
  });

  it("does not skip any repository file the browser tests import or name", () => {
    const named = new Set<string>();
    for (const entry of readdirSync("tests/e2e", { recursive: true })) {
      const file = `tests/e2e/${String(entry).replaceAll("\\", "/")}`;
      if (!/\.[cm]?[jt]s$/.test(file)) continue;
      for (const [, , literal] of readFileSync(file, "utf8").matchAll(/(["'`])([\w@./-]+)\1/g)) {
        for (const target of [literal!, path.posix.join(path.posix.dirname(file), literal!)]) {
          for (const candidate of [target, `${target}.ts`]) {
            if (/^[\w.-]+\//.test(candidate) && /\.\w+$/.test(candidate) && existsSync(candidate)) named.add(candidate);
          }
        }
      }
    }
    expect(named).toContain("extension/src/shared/storage.ts");
    expect(named).toContain("tests/acceptance/fixtures/credential-fallback-frames.html");
    // Unit tests named in a comment and in a receipt label; no spec opens them.
    for (const label of ["tests/ui-toast-coalesce.test.ts", "tests/proving-ground-fake-sink.test.ts"]) named.delete(label);
    expect([...named].filter((file) => hasNoBrowserEffect(file))).toEqual([]);
  });
});
