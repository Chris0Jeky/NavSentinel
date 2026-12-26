/**
 * Fetches the Public Suffix List and compiles it into a trie stored as compact
 * text exported from extension/src/shared/psl_trie.ts (decoded by domain.ts).
 *
 * Trie encoding:
 *   Each node is { [label]: childNode }.
 *   A child key of "" (empty string) with value 1 marks "this path is a public suffix".
 *   A leaf public suffix is compacted to the scalar value 1 instead of {"":1}.
 *   A child key of "*" means "any label matches here" (wildcard rule).
 *   A child key of "!" means "exception — this label is NOT a public suffix despite a
 *     wildcard at the same level".  Exception nodes store their concrete labels as keys.
 *   A rule from the list's PRIVATE section (hosting services such as vercel.app) has the
 *   value 2 in place of 1; the ICANN section (co.uk) keeps 1.
 *
 * Text form (encodeTrie): entries are comma-separated; a leaf is its bare label; a node
 * is label{children}, prefixed with "+" when the node itself is a public suffix ("":1).
 * Plain top-level suffixes ("yoga") are left out: see dropDefaultSuffixes.
 * A bare "-" entry says that every later entry of that node, at any depth, is PRIVATE.
 *
 * Packed form (packTrie): one line per top-level suffix, without its closing "}", in which
 * a symbol no label can contain stands for a repeated run of text. A symbol is one
 * character, or one of ' ~ ^ _ | @ and one character once those run out. PSL_WORDS lists the runs,
 * space-separated, each behind its symbol; a run may use the symbols listed before it.
 * domain.ts unpacks only the line of the top-level suffix it is asked about.
 *
 * Non-ASCII labels are stored in punycode, the form browsers report hosts in.
 *
 * Usage:  node scripts/update-psl.mjs [revision]
 *   revision: a full commit hash of github.com/publicsuffix/list, to rebuild the table
 *   from the list as it was then; the current list when left out.
 */

import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { domainToASCII, fileURLToPath, pathToFileURL } from "node:url";

const PSL_URL = "https://publicsuffix.org/list/public_suffix_list.dat";
const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, "..", "extension", "src", "shared", "psl_trie.ts");

// The real PSL has ~9,000+ rules. A successful HTTP 200 can still return an empty
// or truncated body (CDN hiccup, partial transfer); parsePSL("") yields [] and
// buildTrie([]) yields {}, which would overwrite the committed psl_trie.ts with
// an empty trie -> getRegistrableDomain then returns TLD-only for every host,
// collapsing cross-registrant isolation for all multi-part ccTLDs (co.uk, com.au,
// ...). Fail closed: refuse to write a suspiciously small rule set. (#322 / disc#15)
export const MIN_PSL_RULES = 1000;

// A length-only sanity gate: parsePSL guarantees the element shape, so this
// guards against the truncated/empty-download failure mode (too few rules), not
// per-element corruption. Boundary is inclusive-low: exactly MIN_PSL_RULES passes;
// fewer rejects. buildTrie would still throw on a structurally bad element.
export function assertEnoughRules(rules) {
  if (!Array.isArray(rules) || rules.length < MIN_PSL_RULES) {
    throw new Error(
      `PSL too short: ${Array.isArray(rules) ? rules.length : "non-array"} rules ` +
        `(< ${MIN_PSL_RULES}) — refusing to overwrite psl_trie.ts (possible truncated download)`,
    );
  }
}

async function fetchPSL(revision) {
  if (revision !== undefined && !/^[0-9a-f]{40}$/.test(revision)) {
    throw new Error(`Not a full commit hash: ${revision}`);
  }
  const res = await fetch(
    revision ? `https://raw.githubusercontent.com/publicsuffix/list/${revision}/public_suffix_list.dat` : PSL_URL,
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch PSL: ${res.status} ${res.statusText}`);
  }
  return res.text();
}

/**
 * A label as browsers report it in a host: punycode when it is not ASCII. Throws when the
 * URL parser rejects the label or folds it to anything but one xn-- label.
 */
function toBrowserLabel(label) {
  if (/^[\x21-\x7e]+$/.test(label)) return label;
  const ascii = domainToASCII(label);
  if (!/^xn--[a-z0-9-]+$/.test(ascii)) {
    throw new Error(`PSL label has no punycode form: ${JSON.stringify(label)}`);
  }
  return ascii;
}

export function parsePSL(text) {
  const rules = [];
  let hosted = false;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.includes("===BEGIN PRIVATE DOMAINS===")) hosted = true;
    // Skip blanks and comments
    if (!line || line.startsWith("//")) continue;

    // PSL format: a rule is read only up to the first whitespace; any trailing content
    // on the line is an annotation. Truncating here is spec-correct AND turns a
    // stray-whitespace line like "a. .b" into "a." — an empty label the guard below
    // rejects. We deliberately do NOT charset-filter labels: the real PSL lists IDN
    // rules in UNICODE form (e.g. 公司, امارات, みんな), so an ASCII-only [a-z0-9-]
    // filter would reject hundreds of valid rules and break update:psl. toBrowserLabel
    // encodes them below. The reserved-key/empty-label guard catches the labels that
    // actually corrupt the trie. (#322 / #18)
    const firstToken = line.split(/\s/)[0];

    let type = "exact";
    let rule = firstToken;

    if (rule.startsWith("!")) {
      type = "exception";
      rule = rule.slice(1);
    } else if (rule.startsWith("*.")) {
      type = "wildcard";
      rule = rule.slice(2); // keep the base (e.g. "ck" from "*.ck")
    }

    const labels = rule.split(".").reverse(); // TLD first

    // Fail closed on malformed rules. The trie reserves three control keys: "" marks a
    // public-suffix endpoint, "*" marks a wildcard level, "!" marks an exception. A rule
    // whose labels include one of those (a bare "*" or "!", a stray non-leftmost "*",
    // a "*." with no base) or an empty label (a bare "!", "*.", or a ".."/leading-dot
    // line) would SILENTLY CORRUPT the compiled trie — e.g. a bare "*" lands as a
    // root-level wildcard that marks every TLD label a public suffix, breaking
    // registrable-domain computation (and therefore same-site / phishing decisions).
    // The real PSL never contains these; a feed that does is an anomaly we must not
    // ship, so we throw before buildTrie/write rather than emit a poisoned trie. (#322 / #18)
    // A bare "-" is the text form's PRIVATE marker, so it is refused too.
    for (const label of labels) {
      if (label === "" || label === "*" || label === "!" || label === "-") {
        throw new Error(
          `Malformed PSL rule (reserved or empty label ${JSON.stringify(label)}): ${JSON.stringify(line)}`,
        );
      }
    }

    rules.push({ type, labels: labels.map(toBrowserLabel), ...(hosted && { hosted }) });
  }

  return rules;
}

export function buildTrie(rules) {
  const root = {};

  for (const { type, labels, hosted } of rules) {
    const mark = hosted ? 2 : 1;
    let node = root;

    for (const label of labels) {
      if (node[label] === undefined) {
        node[label] = {};
      }
      node = node[label];
    }

    if (type === "exact") {
      // Mark this node as a public suffix endpoint
      node[""] = mark;
    } else if (type === "wildcard") {
      // Add a wildcard child: any label at the next level is a public suffix
      if (node["*"] === undefined) {
        node["*"] = {};
      }
      node["*"][""] = mark;
    } else if (type === "exception") {
      // Exception: the last label in `labels` is the exception label.
      // We mark it by adding a "!" entry on the *parent* of the excepted label.
      // Actually, for exceptions like "!www.ck" parsed as labels=["ck","www"],
      // we need to navigate to "ck" then mark "www" as an exception.
      // The loop already navigated to the deepest node (the "www" node under "ck").
      // We mark this deepest node with a special "!" flag.
      node["!"] = mark;
    }
  }

  return compactTrie(root);
}

/** Replace only endpoint-only nodes with their equivalent scalar representation. */
function compactTrie(node) {
  for (const [label, child] of Object.entries(node)) {
    if (child && typeof child === "object") node[label] = compactTrie(child);
  }
  return Object.keys(node).length === 1 && node[""] ? node[""] : node;
}

/**
 * Drop top-level suffixes that have no rules below them. getRegistrableDomain already
 * treats the last label of an unlisted host as its public suffix (the list's own
 * default rule), so listing them changes no answer and costs about 8 KB.
 */
export function dropDefaultSuffixes(trie) {
  return Object.fromEntries(Object.entries(trie).filter(([, child]) => child !== 1));
}

/** The generated module domain.ts imports: plain TS strings, so every loader (Vite, Playwright, Node) reads it. */
export function renderTrieModule({ words, lines }) {
  return "// Generated by scripts/update-psl.mjs (packTrie). Do not edit by hand.\n" +
    `export const PSL_WORDS = ${JSON.stringify(words)};\nexport const PSL_TRIE = ${JSON.stringify(lines)};\n`;
}

// Never part of a label or of the text form; quotes, backslash, backtick and "$" would need care in a JS string.
const SHORT_SYMBOLS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#%&()./:;<=>?[]"];
// "'" costs nothing extra because the built module holds the table in double quotes or a template literal.
const PACK_SYMBOLS = ["", ..."'~^_|@"].flatMap((lead) =>
  [...(lead && "abcdefghijklmnopqrstuvwxyz0123456789"), ...SHORT_SYMBOLS].map((code) => lead + code));
/** One symbol, or one character that is not part of any. */
const PACK_TOKEN = /['~^_|@]?[^]/g;
const MAX_RUN = 40;

/** The run of text whose replacement by a symbol of this size saves the most characters, or "" when none pays for itself. */
function bestRun(text, size) {
  let best = "";
  let bestGain = 0;
  // A run holds whole symbols, never half of a two-character one.
  let starts = Array.from(text, (_, index) => index).filter((index) => !/['~^_|@]/.test(text[index - 1] ?? ""));
  for (let length = size + 1; length <= MAX_RUN && starts.length > 0; length++) {
    const seen = new Map();
    for (const start of starts) {
      const run = text.slice(start, start + length);
      if (run.length < length || run.includes("\n")) continue;
      const entry = seen.get(run) ?? { count: 0, end: 0, starts: [] };
      entry.starts.push(start);
      if (start >= entry.end) {
        entry.count++;
        entry.end = start + length;
      }
      seen.set(run, entry);
    }
    starts = [];
    for (const [run, entry] of seen) {
      if (entry.starts.length < 2) continue;
      for (const start of entry.starts) starts.push(start);
      const gain = (length - size) * entry.count - length - size - 1;
      if (gain > bestGain && !/['~^_|@]$/.test(run)) [best, bestGain] = [run, gain];
    }
    starts.sort((a, b) => a - b);
  }
  return best;
}

/** Pack a trie whose top level holds only nodes (dropDefaultSuffixes) into the form unpackPslLine (domain.ts) reads. */
export function packTrie(trie) {
  const heads = [];
  const bodies = [];
  for (const [label, child] of Object.entries(trie)) {
    // The lookup goes by the last label of a host, so a rule that matches every one has no line to live on.
    if (typeof child !== "object" || label === "*" || isHostedOnly(child)) throw new Error(`Top-level rule cannot be packed: ${JSON.stringify(label)}`);
    const text = encodeTrie({ [label]: child });
    const body = text.indexOf("{") + 1;
    heads.push(text.slice(0, body));
    bodies.push(text.slice(body, -1));
  }
  let packed = bodies.join("\n");
  const plain = encodeTrie(trie);
  // "$" stays out: "${" would end the template literal the build may hold the table in.
  const taken = [...SHORT_SYMBOLS, ..."'~^_|@$"].find((symbol) => plain.includes(symbol));
  if (taken) throw new Error(`PSL label contains the pack symbol ${taken}`);
  let words = [];
  for (const symbol of PACK_SYMBOLS) {
    const run = bestRun(packed, symbol.length);
    if (!run) break;
    packed = packed.replace(new RegExp(`(?<!['~^_|@])${run.replace(/[^a-z0-9]/gi, "\\$&")}`, "g"), symbol);
    words.push(symbol + run);
  }
  // The runs were found in the order of what each saved then. Now that every use is known, the
  // most used run gets the shortest symbol; the order of the words stays, so they still unpack.
  const uses = new Map(words.map((word) => [word.match(PACK_TOKEN)[0], 0]));
  for (const token of [packed, ...words].join("\n").match(PACK_TOKEN)) if (uses.has(token)) uses.set(token, uses.get(token) + 1);
  const renamed = new Map([...uses].sort((a, b) => b[1] - a[1]).map(([symbol], index) => [symbol, PACK_SYMBOLS[index]]));
  const rename = (text) => text.replace(PACK_TOKEN, (token) => renamed.get(token) ?? token);
  packed = rename(packed);
  words = words.map(rename);
  const lines = packed.split("\n").map((body, index) => heads[index] + body);
  // Same steps as unpackPslLine (domain.ts): never write a table the extension would read differently.
  const runs = new Map();
  const unpack = (text) => text.replace(PACK_TOKEN, (token) => runs.get(token) ?? token);
  for (const word of words) {
    const [symbol] = word.match(PACK_TOKEN);
    runs.set(symbol, unpack(word.slice(symbol.length)));
  }
  const unpacked = lines.map((line) => `${unpack(line)}}`);
  if (words.length === 0 || unpacked.join(",") !== plain) throw new Error("Packed suffix table does not unpack to its source");
  return { words: words.join(" "), lines: lines.join("\n") };
}

/** True when every rule at or below this node is from the PRIVATE section. */
function isHostedOnly(node) {
  return typeof node === "object" ? Object.values(node).every(isHostedOnly) : node === 2;
}

/** Serialise a compacted trie to the text form decodePslTrie (domain.ts) reads. */
export function encodeTrie(node, hosted = false) {
  const entries = Object.entries(node).filter(([label]) => label !== "");
  const encode = ([label, child], inHosted) => {
    if (!/^[^,{}+\s]+$/.test(label)) {
      throw new Error(`PSL label cannot be encoded: ${JSON.stringify(label)}`);
    }
    if (typeof child !== "object") return label;
    // The marker covers whole branches, so a PRIVATE suffix cannot hold an ICANN one.
    if (child[""] === 2 && !inHosted) throw new Error(`ICANN rule below PRIVATE suffix: ${JSON.stringify(label)}`);
    return `${child[""] ? "+" : ""}${label}{${encodeTrie(child, inHosted)}}`;
  };
  if (hosted) return entries.map((entry) => encode(entry, true)).join(",");
  const later = entries.filter(([, child]) => isHostedOnly(child));
  return [
    ...entries.filter((entry) => !later.includes(entry)).map((entry) => encode(entry, false)),
    ...(later.length > 0 ? ["-"] : []),
    ...later.map((entry) => encode(entry, true)),
  ].join(",");
}

async function main() {
  console.log("Fetching Public Suffix List...");
  const text = await fetchPSL(process.argv[2]);
  console.log("Parsing rules...");
  const rules = parsePSL(text);
  console.log(`Parsed ${rules.length} rules.`);

  // Fail closed before touching the committed file (see assertEnoughRules / #322).
  assertEnoughRules(rules);
  // Without the section header every hosting suffix would read as a country one.
  if (!rules.some((rule) => rule.hosted)) throw new Error("PSL has no PRIVATE section");

  console.log("Building trie...");
  const trie = dropDefaultSuffixes(buildTrie(rules));

  const moduleText = renderTrieModule(packTrie(trie));
  writeFileSync(OUT_PATH, moduleText, "utf-8");
  const sizeKB = (Buffer.byteLength(moduleText, "utf-8") / 1024).toFixed(1);
  console.log(`Wrote ${OUT_PATH} (${sizeKB} KB)`);
}

// Only run when invoked directly (`node scripts/update-psl.mjs`), so tests can
// import parsePSL / assertEnoughRules without triggering the network fetch.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
