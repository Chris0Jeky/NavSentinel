import { describe, expect, it } from "vitest";
// Importing the build script must NOT trigger its network fetch — main() is guarded
// to run only when the script is invoked directly. (#322 / disc#15)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildTrie, dropDefaultSuffixes, encodeTrie, packTrie, parsePSL, renderTrieModule, assertEnoughRules, MIN_PSL_RULES } from "../scripts/update-psl.mjs";
import { decodePslTrie, getRegistrableDomain, unpackPslLine } from "../extension/src/shared/domain";
import { PSL_TRIE, PSL_WORDS } from "../extension/src/shared/psl_trie";

type Trie = ReturnType<typeof decodePslTrie>;
const unpackAll = ({ words, lines }: { words: string; lines: string }): Trie =>
  Object.assign(Object.create(null), ...lines.split("\n").map((line) => decodePslTrie(unpackPslLine(line, words))));

describe("update-psl build script: fail-closed on short rule sets (#322 / disc#15)", () => {
  it("parsePSL('') yields an empty rule set (the truncated-/empty-body case)", () => {
    expect(parsePSL("")).toEqual([]);
  });

  it("assertEnoughRules throws on an empty rule set", () => {
    expect(() => assertEnoughRules([])).toThrow(/too short/i);
  });

  it("assertEnoughRules throws on a truncated parse (tiny body)", () => {
    const rules = parsePSL("// comment\ncom\norg\nnet\n");
    expect(rules.length).toBeLessThan(MIN_PSL_RULES);
    // Pre-fix: main() had no such guard and would buildTrie([])/short -> overwrite
    // psl_trie.ts with a near-empty trie. Now it fails closed before writing.
    expect(() => assertEnoughRules(rules)).toThrow(/too short/i);
  });

  it("assertEnoughRules throws on a non-array", () => {
    expect(() => assertEnoughRules(null)).toThrow();
    expect(() => assertEnoughRules(undefined)).toThrow();
  });

  it("assertEnoughRules passes for a full-size rule set", () => {
    const rules = Array.from({ length: MIN_PSL_RULES }, (_, i) => ({
      type: "exact",
      labels: [`tld${i}`],
    }));
    expect(() => assertEnoughRules(rules)).not.toThrow();
  });

  it("parsePSL parses exact / wildcard / exception rule types", () => {
    const rules = parsePSL("com\n*.ck\n!www.ck\n");
    expect(rules).toContainEqual({ type: "exact", labels: ["com"] });
    expect(rules).toContainEqual({ type: "wildcard", labels: ["ck"] });
    expect(rules).toContainEqual({ type: "exception", labels: ["ck", "www"] });
  });

  it("compacts endpoint-only nodes without changing wildcard or exception structure", () => {
    expect(buildTrie(parsePSL("com\nco.uk\n*.ck\n!www.ck\n"))).toEqual({
      com: 1,
      uk: { co: 1 },
      ck: { "*": 1, www: { "!": 1 } },
    });
  });
});

describe("update-psl build script: fail-closed on malformed rules (#322 / #18)", () => {
  // A bare "*" does not match the "*." wildcard branch, so pre-fix it parsed as
  // { type: "exact", labels: ["*"] } and buildTrie wrote root["*"][""] = 1 — i.e. a
  // root-level wildcard marking every TLD label a public suffix, silently corrupting
  // registrable-domain computation. The same class of corruption applies to any rule
  // whose labels hit a reserved trie key ("" / "*" / "!") or an empty label.
  it("throws on a bare '*' rule (would become a root-level wildcard)", () => {
    expect(() => parsePSL("*")).toThrow(/Malformed PSL rule/);
  });

  it("throws on a bare '!' rule (empty exception label)", () => {
    expect(() => parsePSL("!")).toThrow(/Malformed PSL rule/);
  });

  it("throws on a '*.' wildcard with no base", () => {
    expect(() => parsePSL("*.")).toThrow(/Malformed PSL rule/);
  });

  it("throws on empty labels from a leading dot, trailing dot, or double dots", () => {
    expect(() => parsePSL(".com")).toThrow(/Malformed PSL rule/);
    expect(() => parsePSL("a..b")).toThrow(/Malformed PSL rule/);
    expect(() => parsePSL("com.")).toThrow(/Malformed PSL rule/); // trailing dot
    expect(() => parsePSL("!www.ck.")).toThrow(/Malformed PSL rule/);
  });

  it("throws on a bare-dot line (all labels empty)", () => {
    expect(() => parsePSL(".")).toThrow(/Malformed PSL rule/);
  });

  it("throws on a stray non-leftmost wildcard label", () => {
    expect(() => parsePSL("foo.*.bar")).toThrow(/Malformed PSL rule/);
  });

  it("throws on a stray-whitespace rule whose first token has an empty label", () => {
    // "a. .b" reads as "a." (PSL: read up to first whitespace) -> trailing empty label.
    expect(() => parsePSL("a. .b")).toThrow(/Malformed PSL rule/);
  });

  it("aborts the whole parse on a poisoned line (no partial trie reaches buildTrie)", () => {
    expect(() => parsePSL("com\norg\n*\nnet")).toThrow(/Malformed PSL rule/);
  });

  it("still accepts well-formed rules unchanged (no false positives)", () => {
    expect(parsePSL("com\n*.ck\n!www.ck\nco.uk\n")).toEqual([
      { type: "exact", labels: ["com"] },
      { type: "wildcard", labels: ["ck"] },
      { type: "exception", labels: ["ck", "www"] },
      { type: "exact", labels: ["uk", "co"] },
    ]);
  });

  it("reads a rule only up to the first whitespace (PSL annotation dropped, not rejected)", () => {
    // Spec behavior: trailing content after whitespace is an annotation, ignored.
    expect(parsePSL("com    trailing annotation")).toEqual([
      { type: "exact", labels: ["com"] },
    ]);
  });

  it("accepts genuine Unicode (IDN U-label) rules and stores them in punycode, as browsers report hosts", () => {
    // The real PSL lists IDN rules in Unicode (U-label) form; an ASCII-only filter would
    // reject hundreds of valid rules and break update:psl. Reserved/empty labels are the only
    // structural corruption the guard targets. (#337 review)
    expect(parsePSL("公司.cn\nみんな\nامارات\n*.公司.cn\n!個人.香港\n")).toEqual([
      { type: "exact", labels: ["cn", "xn--55qx5d"] },
      { type: "exact", labels: ["xn--q9jyb4c"] },
      { type: "exact", labels: ["xn--mgbaam7a8h"] },
      { type: "wildcard", labels: ["cn", "xn--55qx5d"] },
      { type: "exception", labels: ["xn--j6w193g", "xn--gmqw5a"] },
    ]);
  });

  it("throws on a non-ASCII label with no punycode form of its own", () => {
    expect(() => parsePSL("ｃｏｍ")).toThrow(/no punycode form/); // folds to plain "com"
    expect(() => parsePSL("a．b公司")).toThrow(/no punycode form/); // folds to two labels
    expect(() => parsePSL("公\u0000司")).toThrow(/no punycode form/); // rejected by the URL parser
  });
});

describe("update-psl build script: compact text trie round-trips", () => {
  it("decodes encodeTrie output to the same trie, including suffix nodes, wildcards and exceptions", () => {
    const trie = buildTrie(parsePSL("uk\nco.uk\nac.uk\njp\n*.kawasaki.jp\n!city.kawasaki.jp\n*.ck\n!www.ck\ncom\n"));
    const text = encodeTrie(trie);
    expect(text).toBe("+uk{co,ac},+jp{kawasaki{*,city{!}}},ck{*,www{!}},com");
    expect(decodePslTrie(text)).toEqual(trie);
  });

  const SECTIONS = "// ===BEGIN ICANN DOMAINS===\nuk\nco.uk\nac.uk\n*.ck\n!www.ck\n// ===END ICANN DOMAINS===\n" +
    "// ===BEGIN PRIVATE DOMAINS===\n123.uk\nshop.co.uk\n*.host.uk\nhost.uk\na.b.ck\n// ===END PRIVATE DOMAINS===\n";

  it("carries the PRIVATE section as the value 2, behind one marker per node", () => {
    const trie = buildTrie(parsePSL(SECTIONS));
    expect(trie).toEqual({
      uk: { "": 1, co: { "": 1, shop: 2 }, ac: 1, "123": 2, host: { "": 2, "*": 2 } },
      ck: { "*": 1, www: { "!": 1 }, b: { a: 2 } },
    });
    // "123" sorts first in a JS object, yet stays behind the marker; "ac" after a marked node is ICANN again.
    const text = encodeTrie(trie);
    expect(text).toBe("+uk{+co{-,shop},ac,-,123,+host{*}},ck{*,www{!},-,b{a}}");
    expect(decodePslTrie(text)).toEqual(trie);
  });

  it("refuses what the marker cannot express", () => {
    expect(() => parsePSL("-.uk")).toThrow(/Malformed PSL rule/);
    expect(() => encodeTrie(buildTrie(parsePSL("a.b.uk\n// ===BEGIN PRIVATE DOMAINS===\nb.uk")))).toThrow(/below PRIVATE/);
    expect(() => packTrie(buildTrie(parsePSL("// ===BEGIN PRIVATE DOMAINS===\na.b")))).toThrow(/cannot be packed/);
  });

  it("the committed table knows hosting suffixes from country ones", () => {
    const trie = unpackAll({ words: PSL_WORDS, lines: PSL_TRIE });
    const at = (suffix: string) => suffix.split(".").reverse().reduce<Trie | 1 | 2 | undefined>(
      (node, label) => (typeof node === "object" ? node[label] : undefined), trie);
    const mark = (suffix: string) => { const node = at(suffix); return typeof node === "object" ? node[""] : node; };
    for (const suffix of ["vercel.app", "surge.sh", "claude.app", "github.io", "uk.com", "blogspot.com"]) expect(mark(suffix), suffix).toBe(2);
    for (const suffix of ["co.uk", "com.au", "co.jp", "com.br", "*.ck"]) expect(mark(suffix), suffix).toBe(1);
  });

  it("the committed psl_trie.ts is what the script writes and decodes to a full-size trie", () => {
    const trie = unpackAll({ words: PSL_WORDS, lines: PSL_TRIE });
    const moduleText = readFileSync(resolve(__dirname, "../extension/src/shared/psl_trie.ts"), "utf-8");
    expect(moduleText).toBe(renderTrieModule({ words: PSL_WORDS, lines: PSL_TRIE }));
    expect(Object.keys(trie).length).toBeGreaterThan(300);
    expect(encodeTrie(trie).split(/[,{]/).length).toBeGreaterThan(8000);
    expect(createHash("sha256").update(encodeTrie(trie)).digest("hex")).toBe("7829b5d92dec5b574cffc7b1cca28fa4e653b7d0806046e07349438c3e1e8af9"); // change it with a list update only; list revision 05b6f1614e187f8a54ad40181c790a28bcad0b71
    // Browsers report hosts in punycode, so a label outside ASCII would never match.
    expect(encodeTrie(trie)).toMatch(/^[\x21-\x7e]+$/);
    // Every label left after unpacking is one the text form can carry: no pack symbol survives.
    expect(encodeTrie(trie)).not.toMatch(/[A-Z#%&()./:;<=>?@[\]^_|~']/);
    expect(Object.getPrototypeOf(trie)).toBeNull();
  });

  it("packs repeated text without changing the trie, one top-level suffix per line", () => {
    const shared = ["execute-api", "dualstack.s3", "lambda-url"];
    const rules = ["uk", "co.uk", "*.ck", "!www.ck", "jp", "*.kawasaki.jp", "!city.kawasaki.jp",
      ...["com", "net", "org"].flatMap((top) => [top, ...shared.map((rule) => `${rule}.region.${top}`)])];
    const trie = dropDefaultSuffixes(buildTrie(parsePSL(rules.join("\n"))));
    const packed = packTrie(trie);
    expect(packed.words).not.toBe("");
    expect(packed.lines.split("\n").map((line) => line.slice(0, line.indexOf("{")))).toEqual(["+uk", "ck", "+jp", "+com", "+net", "+org"]);
    expect(packed.words.length + packed.lines.length).toBeLessThan(encodeTrie(trie).length);
    expect(unpackAll(packed)).toEqual(trie);
  });

  it("goes on with two-character symbols once the single ones run out", () => {
    // 60 labels under three suffixes, in another order each time, so each label is a repeated run of its own.
    const labels = Array.from({ length: 60 }, (_, n) => createHash("sha256").update(`${n}`).digest("hex").slice(0, 12));
    const rules = ["com", "net", "org"].flatMap((top, t) => labels.map((_, n) => `${labels[(n * [1, 7, 23][t]!) % 60]}.${top}`));
    const trie = dropDefaultSuffixes(buildTrie(parsePSL(rules.join("\n"))));
    const packed = packTrie(trie);
    const size = (word: string) => (/^['~]/.test(word) ? 2 : 1);
    const words = packed.words.split(" ");
    expect(words.filter((word) => size(word) === 2).length).toBeGreaterThan(5);
    // The most used runs have the one-character symbols.
    const uses = (symbol: string) => `${packed.words}\n${packed.lines}`.match(/['~]?[^]/g)!.filter((token) => token === symbol).length;
    const counts = [1, 2].map((n) => words.filter((word) => size(word) === n).map((word) => uses(word.slice(0, n))));
    expect(Math.min(...counts[0]!)).toBeGreaterThanOrEqual(Math.max(...counts[1]!));
    expect(unpackAll(packed)).toEqual(trie);
  });

  it("refuses a rule the per-suffix lookup could not find, and a label holding a pack symbol", () => {
    expect(() => packTrie({ com: 1 })).toThrow(/cannot be packed/);
    expect(() => packTrie({ "*": { a: 1 } })).toThrow(/cannot be packed/);
    expect(() => packTrie({ com: { "a_b": 1 } })).toThrow(/pack symbol _/);
    expect(() => packTrie({ com: { "a~b": 1 } })).toThrow(/pack symbol ~/);
    expect(() => packTrie({ "c_m": { a: 1 } })).toThrow(/pack symbol _/);
    expect(() => packTrie({ com: { "a$b": 1 } })).toThrow(/pack symbol \$/);
    expect(() => packTrie({ com: { "a'b": 1 } })).toThrow(/pack symbol '/);
    expect(() => packTrie({ com: { a: 1 } })).toThrow(/does not unpack/); // nothing repeats: not the real list
  });

  it("every committed rule still decides the registrable domain through the real lookup", () => {
    const walk = (node: Trie, suffix: string): void => {
      for (const [label, child] of Object.entries(node)) {
        if (label === "") continue;
        const rule = `${label === "*" ? "any" : label}${suffix && `.${suffix}`}`;
        if (typeof child === "number" || child[""]) expect(getRegistrableDomain(`www.registrant.${rule}`)).toBe(`registrant.${rule}`);
        else if (child["!"]) expect(getRegistrableDomain(`www.registrant.${rule}`)).toBe(rule);
        if (typeof child === "object" && !child["!"]) walk(child, rule);
      }
    };
    walk(unpackAll({ words: PSL_WORDS, lines: PSL_TRIE }), "");
  });

  it("leaves out only top-level suffixes without rules below them", () => {
    const trie = buildTrie(parsePSL("yoga\nuk\nco.uk\n*.ck\n!www.ck\nblogspot.example"));
    expect(Object.keys(dropDefaultSuffixes(trie)).sort()).toEqual(["ck", "example", "uk"]);
    expect(Object.values(unpackAll({ words: PSL_WORDS, lines: PSL_TRIE }))).not.toContain(1);
    expect(getRegistrableDomain("a.b.yoga")).toBe("b.yoga");
    expect(getRegistrableDomain("yoga")).toBe("yoga");
    expect(getRegistrableDomain("a.b.co.uk")).toBe("b.co.uk");
  });

  it("refuses labels the text form cannot carry", () => {
    expect(() => encodeTrie({ "a,b": 1 })).toThrow(/cannot be encoded/);
    expect(() => encodeTrie({ "+a": 1 })).toThrow(/cannot be encoded/);
  });
});
