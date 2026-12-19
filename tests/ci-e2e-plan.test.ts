import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error Plain ESM CI helper, intentionally without type declarations.
import { listSpecs, planShards, SHARD_COUNT } from "../scripts/ci-e2e-plan.mjs";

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
    expect(job("e2e")).toContain('test "$SHARDS" = success');
    expect(job("release")).toContain("needs: [build-and-unit, e2e]");
  });
});
