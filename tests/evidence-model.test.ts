import { describe, expect, it } from "vitest";
import { createEvidenceExport, evidenceHostname, filterEvidence, MAX_EVIDENCE_EVENTS, projectEvidence, summarizeEvidence, type EvidenceEvent } from "../extension/src/evidence/evidence_model";
import type { EventLogEntry } from "../extension/src/shared/storage";

const event = (patch: Partial<EventLogEntry> = {}): EventLogEntry => ({
  id: "private-correlation-id", ts: 1_700_000_000_000, kind: "nav_click_block", site: "Example.COM", ...patch,
});
describe("minimized extension evidence", () => {
  it("projects only allowlisted fields and known reasons, never IDs, URL, extra or free text", () => {
    const output = projectEvidence([event({ url: "https://example.com/private?token=secret", extra: { password: "secret" }, reasons: ["no_accessible_name", "secret", "__proto__", "no_accessible_name"], destHost: "target.example", score: 42 })]);
    expect(output).toEqual([{ id: "event-1", timestamp: "2023-11-14T22:13:20.000Z", kind: "nav_click_block", sourceSite: "example.com", destinationSite: "target.example", outcome: "recorded", reasons: ["no_accessible_name"], score: 42 }]);
    expect(JSON.stringify(output)).not.toMatch(/secret|private|password|__proto__/);
  });
  it.each(["https://example.com", "user@example.com", "example.com/path", "example.com?secret", " example.com", "example.com:443", "a..com", "-a.com", "a-.com", "x".repeat(64) + ".com", "example.com\n"])("rejects non-host metadata %j", host => {
    expect(evidenceHostname(host)).toBeNull();
  });
  it("uses browser-associated page hostname and preserves unknown endpoints as null", () => {
    expect(projectEvidence([event({ pageSite: "TOP.EXAMPLE", destHost: "https://target.example/secret" })])[0]).toMatchObject({ sourceSite: "top.example", destinationSite: null });
  });
  it("rejects malformed records and omits non-finite, negative and implausible scores", () => {
    const rows = projectEvidence([event({ ts: NaN }), event({ ts: 1e30 }), event({ kind: "invented" as EventLogEntry["kind"] }), ...[NaN, Infinity, -1, 1000.01, 5000].map(score => event({ score })), event({ score: 0 })]);
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 5).every(row => row.score === undefined)).toBe(true);
    expect(rows[5]?.score).toBe(0);
  });
  it("shows real scores above 100 as 100 instead of dropping them (#883)", () => {
    // computeNRS applies diminishing returns above 100 rather than clamping, so
    // the riskiest blocks journal scores such as 104. The popup gauge (#715)
    // clamps the same way, and the Lab importer accepts only 0-100.
    const rows = projectEvidence([100.01, 104, 150, 1000].map(score => event({ score })));
    expect(rows.map(row => row.score)).toEqual([100, 100, 100, 100]);
    expect(summarizeEvidence(rows).scored).toBe(4);
    expect(createEvidenceExport(rows, new Date(0)).events.map(row => row.score)).toEqual([100, 100, 100, 100]);
  });
  it("bounds history and does not mutate stored entries", () => {
    const rows = Array.from({ length: MAX_EVIDENCE_EVENTS + 2 }, (_, i) => event({ ts: i }));
    const original = JSON.stringify(rows);
    const projected = projectEvidence(rows);
    expect(projected).toHaveLength(MAX_EVIDENCE_EVENTS);
    expect(projected[0]?.timestamp).toBe(new Date(2).toISOString());
    expect(JSON.stringify(rows)).toBe(original);
  });
  it("exports a fresh allowlist even when an intermediate event has extra fields", () => {
    const rows = projectEvidence([event()]);
    const result = createEvidenceExport([{ ...rows[0]!, url: "secret" } as typeof rows[number]], new Date(0));
    expect(result).toMatchObject({ format: "navsentinel-evidence", schema: 1, exportedAt: "1970-01-01T00:00:00.000Z", source: "navsentinel-extension", evidence: "recorded-observation" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  it("combines hostname/category/score filters, newest first, without claiming prevention", () => {
    const rows = projectEvidence([event({ score: 0 }), event({ kind: "cred_submit_prompt", destHost: "target.test", score: 50 }), event({ kind: "suite_config_update", site: "" })]);
    expect(filterEvidence(rows, "TARGET", "credential", true).map(row => row.kind)).toEqual(["cred_submit_prompt"]);
    expect(filterEvidence(rows, "", "all", false)[0]?.kind).toBe("suite_config_update");
    expect(filterEvidence(rows, "", "navigation", true)).toHaveLength(1);
    expect(summarizeEvidence(rows)).toEqual({ recorded: 3, scored: 2, sites: 2 });
    expect(rows.every(row => row.outcome === "recorded")).toBe(true);
  });
  it("strips journal-only codes on export while preserving the portable code", () => {
    const local = projectEvidence([event({ reasons: ["NON_HTTPS_PAGE", "IP_HOST", "no_accessible_name", "unrecognized-free-text-xyz"] })]);
    expect(local[0]?.reasons).toEqual(["NON_HTTPS_PAGE", "IP_HOST", "no_accessible_name"]);
    const result = createEvidenceExport(local, new Date(0));
    expect(result.events[0]?.reasons).toEqual(["no_accessible_name"]);
    expect(JSON.stringify(result)).not.toContain("NON_HTTPS_PAGE");
    expect(JSON.stringify(result)).not.toContain("IP_HOST");
    expect(JSON.stringify(result)).not.toContain("unrecognized-free-text-xyz");
  });
  it("exports empty reasons when only journal-only and unrecognized codes are present", () => {
    const local = projectEvidence([event({ reasons: ["NON_HTTPS_PAGE", "IP_HOST", "unrecognized-free-text-xyz"] })]);
    expect(local[0]?.reasons).toEqual(["NON_HTTPS_PAGE", "IP_HOST"]);
    const result = createEvidenceExport(local, new Date(0));
    expect(result.events[0]?.reasons).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("NON_HTTPS_PAGE");
    expect(JSON.stringify(result)).not.toContain("IP_HOST");
    expect(JSON.stringify(result)).not.toContain("unrecognized-free-text-xyz");
  });
});

describe("projectEvidence reason limits", () => {
  it("deduplicates and filters reasons before applying the 16-code limit", () => {
    const alternating = Array.from({ length: 20 }, (_, i) =>
      ["no_accessible_name", "nrs_cross_site", "not_a_registry_code_xyz"][i % 3]!);
    const [row] = projectEvidence([event({ reasons: alternating })]);
    expect(row?.reasons).toEqual(["no_accessible_name", "nrs_cross_site"]);

    const distinct = [
      "no_accessible_name", "minimal_accessible_name", "overlay_large_interactive",
      "overlay_medium_interactive", "intent_mismatch_under_interactive",
      "retargeted_target_mismatch", "overlay_high_zindex", "overlay_elevated_zindex",
      "invisible_but_clickable", "near_invisible_opacity", "low_opacity",
      "cursor_pointer_no_affordance", "keyboard_activation", "legit_modal_backdrop",
      "composite_escalation", "nrs_new_tab_window", "nrs_cross_site", "nrs_fast_attempt",
      "nrs_user_activation_active", "nrs_multiple_attempts",
    ];
    const [capped] = projectEvidence([event({ reasons: [...alternating, ...distinct] })]);
    expect(capped?.reasons).toHaveLength(16);
    expect(capped?.reasons).toEqual([
      "no_accessible_name", "nrs_cross_site",
      ...distinct.filter(code => code !== "no_accessible_name" && code !== "nrs_cross_site"),
    ].slice(0, 16));
  });
});

describe("createEvidenceExport re-projects a caller-supplied view", () => {
  const view = (patch: Partial<EvidenceEvent> = {}): EvidenceEvent => ({
    id: "event-1", timestamp: "2023-11-14T22:13:20.000Z", kind: "nav_click_block", sourceSite: "a.test",
    destinationSite: "b.test", outcome: "recorded", reasons: ["no_accessible_name"], score: 42, ...patch,
  });
  it("nulls URL-shaped hosts instead of exporting them", () => {
    const [row] = createEvidenceExport([view({ sourceSite: "https://evil.test/p?token=secret", destinationSite: "user@evil.test" })], new Date(0)).events;
    expect(row).toMatchObject({ sourceSite: null, destinationSite: null });
  });
  it("drops unknown kinds and invalid timestamps, and clamps or drops hostile scores", () => {
    const events = createEvidenceExport([
      view({ kind: "invented" as EvidenceEvent["kind"] }), view({ timestamp: "not a date" }),
      view({ score: 150 }), view({ score: -1 }), view({ score: NaN }),
    ], new Date(0)).events;
    expect(events.map(e => e.score)).toEqual([100, undefined, undefined]);
  });
  it("exports only registry reasons, deduplicated", () => {
    const [row] = createEvidenceExport([view({ reasons: ["no_accessible_name", "no_accessible_name", "free text", "__proto__"] })], new Date(0)).events;
    expect(row?.reasons).toEqual(["no_accessible_name"]);
  });
});

describe("filterEvidence guards", () => {
  const rows = projectEvidence([
    event({ site: "src.test", destHost: "dst.test", score: 5 }),
    event({ kind: "cred_form_evaluated", site: "cred.test" }),
    event({ kind: "mutation_alert", site: "act.test" }),
    event({ kind: "suite_config_update", site: "cfg.test" }),
    event({ kind: "clickfix_detected", site: "" }),
  ]);
  it("splits kinds into navigation, credential and activity by prefix", () => {
    const kindsOf = (category: "navigation" | "credential" | "activity") => filterEvidence(rows, "", category, false).map(r => r.kind);
    expect(kindsOf("navigation")).toEqual(["nav_click_block"]);
    expect(kindsOf("credential")).toEqual(["cred_form_evaluated"]);
    expect(kindsOf("activity")).toEqual(["clickfix_detected", "suite_config_update", "mutation_alert"]);
  });
  it("keeps only scored events (including a score of 0) when scoredOnly is set", () => {
    const mixed = projectEvidence([event({ score: 0 }), event({ site: "unscored.test" }), event({ score: 90 })]);
    expect(filterEvidence(mixed, "", "all", true).map(r => r.score)).toEqual([90, 0]);
    expect(filterEvidence(mixed, "", "all", false)).toHaveLength(3);
  });
  it("matches the destination host and trims and lowercases the query", () => {
    expect(filterEvidence(rows, "  DST.Test ", "all", false).map(r => r.kind)).toEqual(["nav_click_block"]);
    expect(filterEvidence(rows, "nomatch.test", "all", false)).toEqual([]);
  });
  it("skips events with no host rather than throwing or matching them", () => {
    expect(filterEvidence(rows, "test", "all", false).map(r => r.kind)).not.toContain("clickfix_detected");
  });
  it("bounds the query at the 253-char hostname maximum", () => {
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    expect(host).toHaveLength(253);
    const long = projectEvidence([event({ site: host })]);
    expect(long).toHaveLength(1);
    expect(filterEvidence(long, `${host}zzz`, "all", false)).toHaveLength(1);
  });
});

describe("eventTitle for the password-focus warning (#1198)", () => {
  it("names the focus trigger and leaves a real paste warning alone", async () => {
    const { eventTitle } = await import("../extension/src/evidence/evidence_model");
    expect(eventTitle("cred_paste_warn", ["UNTRUSTED_DOMAIN", "PASSWORD_FOCUS_WARNING"])).toBe("credential password focus warning");
    expect(eventTitle("cred_paste_warn", ["UNTRUSTED_DOMAIN"])).toBe("credential paste warn");
    expect(eventTitle("cred_paste_warn")).toBe("credential paste warn");
    expect(eventTitle("cred_paste_warn", ["CONSENTFIX_PASTE_BLOCKED"])).toBe("credential sign-in code paste stopped");
  });
});
