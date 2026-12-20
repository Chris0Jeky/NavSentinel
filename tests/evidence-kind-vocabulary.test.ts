// Guard for #1273: every EventKind must be in EVIDENCE_KINDS or JOURNAL_ONLY_KINDS.
// `satisfies readonly EventKind[]` only checks that those lists are subsets, so a
// new kind added to the union but to neither list was silently dropped from both
// the Protection Center journal and the portable export.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EVIDENCE_KINDS, JOURNAL_ONLY_KINDS } from "../extension/src/evidence/evidence_model";
import type { EventKind } from "../extension/src/shared/storage";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type JournalVocabulary = (typeof EVIDENCE_KINDS)[number] | (typeof JOURNAL_ONLY_KINDS)[number];

// Compile-time half, enforced by `npm run typecheck`: this line stops compiling if
// EventKind and the two lists ever differ in either direction.
const vocabularyMatchesEventKind: Equal<EventKind, JournalVocabulary> = true;

const STORAGE_IMPL = resolve(import.meta.dirname, "../extension/src/shared/storage_impl.ts");

function literalsIn(block: string): string[] {
  return [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string);
}

/** The string literals of `export type EventKind = ...;`, read from source. */
function eventKindUnion(): string[] {
  const source = readFileSync(STORAGE_IMPL, "utf8");
  const match = /export type EventKind =([^;]+);/.exec(source);
  if (!match?.[1]) throw new Error("EventKind union not found in storage_impl.ts");
  return literalsIn(match[1]);
}

/** The runtime EVENT_KINDS set that isEventKind() accepts, read from source. */
function runtimeEventKinds(): string[] {
  const source = readFileSync(STORAGE_IMPL, "utf8");
  const match = /const EVENT_KINDS: ReadonlySet<EventKind> = new Set<EventKind>\(\[([^\]]+)\]\)/.exec(source);
  if (!match?.[1]) throw new Error("EVENT_KINDS set not found in storage_impl.ts");
  return literalsIn(match[1]);
}

describe("#1273: event kind vocabulary", () => {
  it("compiles only while EventKind equals EVIDENCE_KINDS plus JOURNAL_ONLY_KINDS", () => {
    expect(vocabularyMatchesEventKind).toBe(true);
  });

  it("the source EventKind union equals EVIDENCE_KINDS plus JOURNAL_ONLY_KINDS", () => {
    const union = eventKindUnion();
    expect(union.length).toBeGreaterThan(0);
    expect(new Set(union).size).toBe(union.length);
    expect([...new Set<string>([...EVIDENCE_KINDS, ...JOURNAL_ONLY_KINDS])].sort()).toEqual([...union].sort());
  });

  it("no kind is in both lists, so each kind has one export decision", () => {
    const exported = new Set<string>(EVIDENCE_KINDS);
    expect(JOURNAL_ONLY_KINDS.filter((kind) => exported.has(kind))).toEqual([]);
    expect(new Set(EVIDENCE_KINDS).size).toBe(EVIDENCE_KINDS.length);
  });

  it("the runtime EVENT_KINDS set accepts exactly the EventKind union", () => {
    // isEventKind() rejects any kind missing here, which drops it on read.
    expect(runtimeEventKinds().sort()).toEqual(eventKindUnion().sort());
  });
});
