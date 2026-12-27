# Privacy

Heedline is designed to be local-first.

Local handling still counts as user-data handling under current Chrome Web
Store policy, so Heedline asks first.

## Before You Say Yes

After installation Heedline runs nothing on any page. A page opens that lists
what it handles, with one button to turn protection on. Until that button is
pressed the toolbar badge shows a red "!", no script runs in a page, and
navigation events the browser delivers are dropped unread. People who used
Heedline before this question existed are asked once, and protection is paused
until they accept.

You can withdraw on the same page (Options → Analytics links to it). Heedline
then stops running on pages you open and forgets its per-tab state. In pages
that are still open its guards switch off, it stops reading clipboard, pasted
and dropped text, and it loses access to its own storage (where the browser
supports that; older versions may not). Its idle code stays there until the page
is reloaded or closed; a button on the same screen reloads them for you.
Settings and history are kept until you clear them.

Your yes stays valid when Heedline is updated or reloaded, but Heedline has to
register its page scripts again then. A page that loads in that short moment is
not covered until you reload it; the popup says "not running on this page".

The answer itself is stored in `chrome.storage.local` with its date. It is not
in the export, and importing a file cannot answer for you.

Still open before a beta (#455): the store listing and its Privacy Practices
must say the same thing before installation. The text is drafted in
`docs/cws-listing/`; it has not been submitted.

Heedline's use of information received through Chrome APIs adheres to the
Chrome Web Store User Data Policy, including the Limited Use requirements. Data
is used only to provide or improve the disclosed local security purpose; it is
not transferred for advertising, credit, data-broker, or unrelated purposes.

## What The Extension Stores

`chrome.storage.local` contains more than settings and the visible event log.
The current development build stores:

| Data | Bound / retention | Export and deletion |
|---|---|---|
| Suite settings | Until changed or extension removal | Export/import; settings can be changed in Options |
| Navigation allowlist and trusted credential domains | Until user removal or extension removal | Export/import; each has Options controls |
| Event log | User-configured 50–5,000 entries (default 300), oldest evicted | Export/import; **Clear log**; **Clear behavioural data** |
| Prompt outcomes | Latest 500 entries | Export/import; **Clear stats**; **Clear behavioural data** |
| Adaptive per-domain scores | Up to 200 domains | Exported; ignored on import and recomputed from imported prompt outcomes; **Clear stats**; **Clear behavioural data** |
| Domain behavior profiles | Up to 500 domains; per-domain NRS history capped at 50; old counts decay | Not in export; **Clear domain profiles**; **Clear behavioural data** |
| Navigation-category profile | Category counts normalized after 10,000 observations; recent burst list capped at 20 and pruned after 24 hours | Not in export; **Clear behavioural data** |
| Smart-default cooldown pairs | Up to 200 source/destination pairs; each expires after 24 hours | Not in export; **Clear behavioural data** |

**Clear behavioural data** (Options → Analytics) is the single reset control. It
erases the event log, prompt outcomes, adaptive per-domain scores, domain
behaviour profiles, navigation-category counts, and smart-default cooldowns in
one service-worker-owned pass, and deliberately KEEPS
suite settings, the navigation allowlist, and trusted credential domains —
erasing configuration you set on purpose would be data loss. Session state is
separate and is cleared when the browser closes. A page that is already open
keeps its in-memory copy of the category counts until it next records a
navigation or is reloaded.

The reset records its remaining lanes in `chrome.storage.local` before the first
destructive write, so a service-worker termination or browser restart part-way
through finishes the remaining lanes on the next start rather than leaving
residue. If a lane cannot be cleared, the control says which store still holds
data instead of reporting success; and if every store cleared but that record
could not be retired, the control says the reset was not finalized and may run
again at the next browser start, rather than reporting a success that could
later erase records you create afterwards. One residual remains: domain profiles and
navigation-category counts are written directly by content scripts (see issue
#181), so a write already in flight when the reset runs can put that store's
earlier contents back; re-running the control clears it.

The event and prompt-outcome records can include timestamps, source/destination
hostnames, outcomes, risk scores, reason codes, bounded structural click
context, and other decision inputs. Prompt outcomes keep hostnames only, with no
URL (#518). The event row's `url` field is reduced to origin and path: its query
and fragment are dropped (#468) and likely-secret path segments are redacted
(#517). This applies to that field in new records, imports and exports, and
existing data is migrated. A remaining path can still show which page you were
on. Mutation-alert `extra.details` no longer keep form-action or cross-domain
iframe URLs. They are removed from new records, imports, stored rows (by
migration) and exports; the alert's reason and severity stay (#902, fixed by #910
after v0.5.0). The v0.5.0 pre-release still stored them.

In the Protection Center you can mark a recorded event "Should block", "Should
allow" or "Unsure". The mark and its time are stored with that event, on your
device only, and change nothing about protection. Choosing "Not assessed" again
keeps only the time of that change. The marks go when the event goes.

Detection also transiently processes bounded page text/HTML, title/form/image
signals, structural click/element properties, and clipboard text/selection in
the page's MAIN world, plus a page-rewritten copy-event payload in the isolated
content script during a `copy` event, to derive command metadata. That raw page/clipboard
content is not stored, exported, or transmitted, but it still belongs in the
#455 pre-collection disclosure and consent boundary.

RI-06 in `docs/Project_Roadmap.md` requires a purpose-specific data policy
before beta: minimize persistent logs/profiles to the least identifying form;
retain exact URLs in `chrome.storage.session` only where target authorization,
rollback, redirect, or OAuth correctness requires them; bind them to a tab and
short TTL; and add one user-facing reset that clears every behavioral store.
The unified reset now exists as **Clear behavioural data** and covers every
behavioural store listed in the table (#474).

`chrome.storage.session` holds ephemeral per-tab security state such as allow
windows, gesture tokens, rollback/forward/OAuth URLs, redirect chains,
and child-window tracking so behavior survives service-worker restarts. It is
cleared when the browser closes. Addresses are written there without the values
of parameters named like a sign-in secret: `code`, `token`, access, ID, refresh
and OAuth tokens, client secrets and assertions, and SAML and CAS answers. The rest of the address stays,
because a rollback or an allowance must still match the exact host, path and
other parameters. The running worker keeps the full address in memory only. A
secret under a name Heedline does not know, under a percent-encoded name, or in
the path is not recognised. After Chrome restarts the worker, going back to or on
to a remembered page opens it without those values: a sign-in page may ask you to
sign in again, and an ordinary page that uses `code` or `token` for something else
may open without it. Debug logging, off by default, prints addresses to the
console of the page they came from; they are not stored by it.

## Build-Time Assets And Profiles

The release-eligible `interaction-only` build bundles the static Public Suffix
List snapshot used for registrable-domain extraction. It does not contain or
load a reputation asset.

The explicit `research-reputation` build can additionally bundle the small
reserved-domain bloom fixture. That profile is for local unpacked experiments,
is marked non-release in its deterministic build receipt, and is rejected by
the package and release paths. It is not production threat intelligence.

These are read-only. They are never updated at runtime and require no network calls.

## What The Extension Does Not Do

- no telemetry upload
- no background sync
- no cloud scoring
- no credential exfiltration
- no remote allowlist or reputation lookups
- no clipboard content bridging, storage, or transmission. ClickFix logic
  transiently inspects clipboard text/selection in the page's MAIN world to
  derive length and a command-like boolean, then sends only that metadata. The
  isolated content script also reads a page-rewritten copy-event payload
  during a `copy` event to detect pastejacking; it keeps only the same length
  and boolean and drops the text immediately. Ordinary copies, where the page
  does not replace what you selected, are not read at all.
  While credential protection is not Off, the credential content script also
  reads the text of every trusted paste or drop on a page and checks the first
  4,096 characters for a sign-in authorization code pasted onto the wrong site
  (ConsentFix). The text is never stored or sent; a blocked paste logs the page
  address and a reason code, never the text, and
  Heedline's window never shows the code. The blocked text is kept in page memory
  while its notice or that window waits. "Allow once" expires after a minute. If another notice
  replaces it, or "allow once" goes unused, the text can stay until the page is
  closed.
  On a high-confidence ClickFix detection (a command-like page write together
  with fake-verification, Run-dialog or paste-instruction text) in Smart or Strict mode,
  Heedline tries to overwrite the clipboard with a fixed warning sentence (a
  write Chrome refuses leaves the warning toast as the only protection); it never reads the
  clipboard to do so.

## Import And Export

The options page supports local JSON export and import of:

- settings
- allowlist
- trusted domains
- event log
- prompt outcomes
- adaptive per-domain scores (exported for inspection; recomputed on import
  from prompt outcomes rather than trusted as imported state)

Your marks on events are part of the event log, so they are in this export too.
The Protection Center has a second, smaller export for sharing your marks. It
shows you the exact file first, and holds only marked events: the kind of event,
the time, known reason codes, your mark and its time. It leaves out hostnames,
addresses, scores and internal ids.

Domain behavior profiles, navigation-category profiles, smart-default
cooldowns, and session state are not included in the current export.

This is for operator convenience and reproducibility. Treat exported files as local security artifacts because they can reveal browsing-related decision history.

## Effective Privacy Practice

- clear the event log before recording demos if you do not want earlier decisions preserved
- use **Clear behavioural data** to reset the event log, prompt outcomes,
  adaptive scores, domain profiles, navigation-category counts, and
  smart-default cooldowns together; the per-store **Clear log**,
  **Clear stats**, and **Clear domain profiles** controls remain for narrower
  resets
- export state only when you actually need to reproduce or share a configuration
- avoid trusting domains casually; trusted-domain state affects credential prompts

## Data Retention

Bounds and controls are listed in the table above. Extension removal clears its
local/session storage. The in-product **Clear behavioural data** reset covers the
six behavioural stores named above.

## Scope

This document describes the repository's current local behavior. If future work introduces remote services, this document must be updated before release.
