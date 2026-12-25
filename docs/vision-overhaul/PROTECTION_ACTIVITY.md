# Protection Center activity (#592)

The Protection Center reads the existing bounded event journal. Its categories
describe recorded actions, never verified attacks prevented or a safety score.
The existing Options link opens the view; every category opens the filtered
journal, where each row expands into readable reasons and explicit export preview.

## Counting contract

One existing non-empty event ID contributes at most once. When an imported
snapshot repeats an ID, the last valid retained row wins, matching the journal's
replacement semantics. Each admitted row has exactly one category, or remains
an uncategorized observation. No new correlation ID is minted.

| Category | Recorded source | Important exclusions |
| --- | --- | --- |
| Overlay interventions | The #562 exact-boolean `overlayAutoDismissed` contract: detected or injected overlay, or cleanup accompanying a held click | Reassertions/already-hidden follow-ups are not new interceptions; ambiguous reasons do not count |
| Clicks blocked | `nav_click_block` without qualifying overlay cleanup | Overlay cleanup takes priority, so the same record does not count twice |
| Redirect / popup interventions | `nav_blank_prompt` or `nav_rollback` without qualifying overlay cleanup | A held or rolled-back navigation is not independent proof that a harmful consequence was prevented |
| Warnings only | `cred_paste_warn` (a stopped sign-in code says that it was kept out of the page), `clickfix_detected`, `nav_reputation_late_warn`, or a recorded high-severity overlay warning / cleanup-budget warning | Detection-only double-click and pushState observations, credential evaluations/prompts, ordinary mutation observations |
| Choices & corrections | Undo / settings restoration records, navigation allowlist edits, credential allow-once and trust edits | These are user choices, not wins and not automatic proof that an earlier decision was wrong |

Undo context uses the existing `restored` boolean. `true` means restoration was
reported successful; `false` means restoration was not confirmed; missing legacy
metadata stays unknown. The view never repeats an unconditional “restored” reason
for a failed or unconfirmed Undo. Recovery points to existing Protection settings;
the journal does not replay clicks, navigate to stored destinations or restore DOM.

Different IDs cannot be proven to refer to one physical intervention. Counts are
deduplicated action records, not unique attacks, pages, elements or consequences.
Known cleanup reassertions stay reviewable outside the headline totals. Corrections
cannot reliably be linked back to an earlier intervention and are not subtracted
from it or presented as a success rate.

## Time, retention and privacy

Today uses this device's local calendar and supported stored timestamps up to the
snapshot time. A future timestamp remains visible for review but cannot contribute
to activity totals. Invalid dates are excluded. Today is unavailable when no
supported timestamps remain. The oldest/latest supported timestamp describes the
snapshot, not continuous coverage since that date or installation.

The configured local record cap and actual timestamp span are shown. Imports may
change that span; no import provenance is invented. Legacy or malformed records
that storage rejects cannot be reconstructed by this view. Clearing the existing
event/behavioural data clears the derived counts and the first-activity milestone.
The milestone has no saved state, target, streak or incentive to browse more.

The existing Options backup remains the source-record round trip. Evidence export
remains the existing `navsentinel-evidence` schema 1, with its explicit preview and
minimized fields; it is not a backup of cleanup metadata or a new diagnostic bundle.
Category and recovery context are display-only and are not added to that format.

While a journal row is expanded or contains keyboard focus, background updates
keep its retained page, row and reading position. Counts and export still use all
current matching records; **Show latest**, filters and page controls deliberately
leave that reading view. Replacement (even with a reused ID), eviction and clear
remove old details and announce the disappearance; removed focus returns to the
journal. An already-open export preview remains the exact snapshot prepared for
review. Reading state is local to the page and never stored or exported.

## Local assessments and review packages

Expand a journal record and choose **Should block**, **Should allow** or **Unsure**
under **Your assessment**. **Not assessed** removes the opinion. Saving changes no
event facts, activity totals, trust choices or protection behavior. Opinions stay
with the retained record: clear, eviction and replacement remove them. The existing
Options backup round trip includes valid opinions. A small removal marker prevents
a delayed save from restoring a removed opinion; it clears with the record too.

**Review assessments** previews assessed records matching the current filters.
Its `navsentinel-evidence-review` schema-1 file separates observations from opinions
and uses source `navsentinel-extension`. It excludes hostnames, scores, raw values,
internal IDs and unsupported explanations/event types. The preview names omissions.
The Lab accepts this explicit review import and its existing `explicit-file-import`
packages; neither source claim authenticates a file or grants action authority.
The original **Export visible events** format remains unchanged.

Inspect the exact preview before downloading. A subsequent edit or clear does not
change that already-prepared file. Cancel and prepare again to update it. Sharing
is voluntary: attach the reviewed download yourself to a support/GitHub report;
public issue attachments are public. No endpoint, background upload, screenshot,
DOM text, form value or additional lifecycle measurement is collected.

#591 remains open for its richer lifecycle diagnostics and remaining diagnostic
metadata. Missing outcomes, frame relations and geometry are not invented.

## Browser proof and owner check

Use fictional records for populated, duplicate, corrupt/legacy, future-time and
correction states. Check every category drill-down, keyboard focus, Today, clear
and existing backup import, all three themes at normal/narrow widths, and reduced
motion. Exported JSON must keep the existing fields and exclude raw IDs, extra,
full URLs and new category metadata. The shield settles once; reduced motion
shows the same final state without animation.

For #1162, expand and focus an older row while fictional records arrive across a
25-row boundary. Check expansion, focus and scroll position at normal and narrow
widths, then Show latest, filters and page navigation. Replace the same record ID,
evict it and clear history: stale details must disappear and focus must return to
the journal. Reimporting cleared records must not restore their old expansion.
Check that an open export preview stays frozen while the journal updates.

For #591, save and remove all three opinions with fictional records, reopen the
page, and verify unchanged observed facts and totals. Clear or replace history;
opinions must not reappear on reused IDs. Review a filtered package and check the
exact downloaded bytes, omitted hostnames/scores, labelled controls, keyboard
focus and narrow/reduced-motion layout. An open preview remains a frozen snapshot.

Automated branded-Chrome receipts are not owner Gate-3. The owner-only check uses
the merged build and verifies the same journey and screen-reader/physical input
experience. No agent controls `chrome://extensions` or reloads the owner's copy.
