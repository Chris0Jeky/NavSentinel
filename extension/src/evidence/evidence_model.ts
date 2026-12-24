import type { EventKind, EventLogEntry } from "../shared/storage";
import { normalizeEventPageSite } from "../shared/storage";
import { isKnownReasonCode } from "../shared/explanations";
import { isJournalReasonCode } from "./evidence_reasons";

/** Explicit wire vocabulary. A new runtime event needs deliberate export review. */
export const EVIDENCE_KINDS = [
  "nav_blank_prompt", "nav_click_block", "nav_silent_allow", "nav_rollback",
  "nav_allowlist_add", "nav_allowlist_remove", "cred_submit_prompt",
  "cred_submit_allow_once", "cred_trust_domain", "cred_untrust_domain",
  "cred_paste_warn", "cred_form_evaluated", "suite_config_update",
  "clickfix_detected", "dblclickjack_detected", "nav_reputation_late_warn",
  "mutation_alert", "pushstate_abuse", "bridge_buffer_overflow",
] as const satisfies readonly EventKind[];
/**
 * Kinds the Protection Center journal shows but the portable export never
 * carries: the Lab/desktop importer rejects a whole file on an unknown kind, so
 * a kind joins EVIDENCE_KINDS only together with that importer.
 */
export const JOURNAL_ONLY_KINDS = ["fullscreen_locker_exit"] as const satisfies readonly EventKind[];
const kinds = new Set<string>(EVIDENCE_KINDS);
const journalKinds = new Set<string>([...EVIDENCE_KINDS, ...JOURNAL_ONLY_KINDS]);
export const MAX_EVIDENCE_EVENTS = 5000;
/** Scores above this are corrupt, not diminished NRS; same bound as the popup gauge. */
const MAX_PLAUSIBLE_EVENT_SCORE = 1000;

export interface EvidenceEvent {
  id: string;
  timestamp: string;
  kind: EventKind;
  sourceSite: string | null;
  destinationSite: string | null;
  outcome: "recorded";
  reasons: string[];
  score?: number;
}
export interface EvidenceExport {
  format: "navsentinel-evidence";
  schema: 1;
  exportedAt: string;
  source: "navsentinel-extension";
  evidence: "recorded-observation";
  events: EvidenceEvent[];
}

/** Accept hostname metadata only: never turn an arbitrary URL into exportable text. */
export function evidenceHostname(value: unknown): string | null {
  // The portable format remains stricter than backup import about whitespace.
  // Reuse the hostname/IP validator rather than adding a second URL parser.
  if (typeof value !== "string" || value !== value.trim()) return null;
  return normalizeEventPageSite(value) ?? null;
}

/**
 * New objects from a strict allowlist; never spread stored/caller-owned entries.
 * Reasons keep only codes from a finite registry: the journal keeps every code
 * it can explain, and the export passes the portable registry instead (#867).
 */
export function projectEvidence(
  log: readonly EventLogEntry[],
  isReasonCode: (code: string) => boolean = isJournalReasonCode,
  allowedKinds: ReadonlySet<string> = journalKinds,
): EvidenceEvent[] {
  const events: EvidenceEvent[] = [];
  let droppedTimestamps = 0;
  for (const entry of log.slice(-MAX_EVIDENCE_EVENTS)) {
    if (!entry || !allowedKinds.has(entry.kind)) continue;
    // A NaN/Infinity/missing ts (or one outside the Date range) cannot become an ISO
    // timestamp, so the entry stays out of the projection -- but count it and warn
    // instead of dropping it silently: a corrupt clock or a tampered journal entry
    // is exactly the kind of gap an evidence view must not hide.
    if (!Number.isFinite(entry.ts)) { droppedTimestamps++; continue; }
    const date = new Date(entry.ts);
    if (!Number.isFinite(date.getTime())) { droppedTimestamps++; continue; }
    const event: EvidenceEvent = {
      id: `event-${events.length + 1}`,
      timestamp: date.toISOString(),
      kind: entry.kind,
      sourceSite: evidenceHostname(entry.pageSite) ?? evidenceHostname(entry.site),
      destinationSite: evidenceHostname(entry.destHost),
      outcome: "recorded",
      reasons: Array.isArray(entry.reasons)
        ? [...new Set(entry.reasons.filter(code => typeof code === "string" && isReasonCode(code)))].slice(0, 16)
        : [],
    };
    // computeNRS applies diminishing returns above 100 instead of clamping, so real
    // blocks journal scores such as 104. Show them as 100, as the popup gauge does
    // (#715), and keep the export inside the Lab importer's 0-100 range. (#883)
    if (typeof entry.score === "number" && Number.isFinite(entry.score) && entry.score >= 0 && entry.score <= MAX_PLAUSIBLE_EVENT_SCORE) {
      event.score = Math.min(100, entry.score);
    }
    events.push(event);
  }
  if (droppedTimestamps > 0) {
    console.warn(
      `[NavSentinel] evidence: excluded ${droppedTimestamps} entr${droppedTimestamps === 1 ? "y" : "ies"} with invalid timestamps`,
    );
  }
  // Retention remains insertion-bounded above. Within that retained snapshot,
  // imported timestamps determine chronology; stable ties keep insertion order.
  return events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

/** Corrections show their recorded result instead of the legacy cleanup explanation. */
export function isHiddenCorrectionReason(activity: string | undefined, code: string): boolean {
  return activity === "corrections" && (code === "overlay_cleanup_undo" || code === "overlay_cleanup_setting_off");
}

/** Count records whose displayed journal explanations the portable export omits. */
export function countExportOmittedExplanations(events: readonly (EvidenceEvent & { activity?: string })[]): number {
  return events.filter(event => event.reasons.some(code =>
    isJournalReasonCode(code) && !isKnownReasonCode(code) && !isHiddenCorrectionReason(event.activity, code))).length;
}

export function createEvidenceExport(events: readonly EvidenceEvent[], now = new Date()): EvidenceExport {
  // Re-project even a caller-supplied view so export cannot inherit extra fields.
  // Only portable registry codes leave the browser: journal-only codes (credential
  // risk and similar) are shown locally but are outside the Lab importer's vocabulary,
  // and journal-only kinds are skipped for the same reason.
  const projected = projectEvidence(events.map(event => ({
    id: "", ts: Date.parse(event.timestamp), kind: event.kind,
    ...(event.sourceSite === null ? {} : { site: event.sourceSite }),
    ...(event.destinationSite === null ? {} : { destHost: event.destinationSite }),
    reasons: event.reasons, ...(event.score === undefined ? {} : { score: event.score }),
  })), isKnownReasonCode, kinds);
  return { format: "navsentinel-evidence", schema: 1, exportedAt: now.toISOString(),
    source: "navsentinel-extension", evidence: "recorded-observation", events: projected };
}

export type EvidenceCategory = "all" | "navigation" | "credential" | "activity";
export function evidenceCategory(kind: EventKind): Exclude<EvidenceCategory, "all"> {
  return kind.startsWith("cred_") ? "credential" : kind.startsWith("nav_") ? "navigation" : "activity";
}
export function filterEvidence<T extends EvidenceEvent>(events: readonly T[], query: string | null | undefined, category: EvidenceCategory, scoredOnly: boolean): T[] {
  const needle = String(query ?? "").trim().toLowerCase().slice(0, 253);
  return events.filter(event =>
    (category === "all" || evidenceCategory(event.kind) === category) &&
    (!scoredOnly || event.score !== undefined) &&
    (!needle || [event.sourceSite, event.destinationSite].some(host => host?.includes(needle)))
  ).slice().reverse();
}
export function summarizeEvidence(events: readonly EvidenceEvent[]): { recorded: number; scored: number; sites: number } {
  return { recorded: events.length, scored: events.filter(event => event.score !== undefined).length,
    sites: new Set(events.flatMap(event => [event.sourceSite, event.destinationSite].filter((site): site is string => site !== null))).size };
}
/** Other events reuse cred_paste_warn, so a marker reason names them: the focus warning (#1198) and a stopped sign-in code (#1217). */
export function eventTitle(kind: EventKind, reasons: readonly string[] = []): string {
  if (kind === "cred_paste_warn" && reasons.includes("PASSWORD_FOCUS_WARNING")) return "credential password focus warning";
  if (kind === "cred_paste_warn" && reasons.includes("CONSENTFIX_PASTE_BLOCKED")) return "credential sign-in code paste stopped";
  return kind.replace(/^nav_/, "navigation_").replace(/^cred_/, "credential_").replace(/^suite_/, "settings_").replaceAll("_", " ");
}
