# Public site (landing and privacy pages)

`site/` holds Heedline's public landing page (`index.html`) and privacy page
(`privacy.html`): static HTML and CSS, no scripts, no cookies, no third-party
requests, with a CSP that allows only same-origin styles, images and fonts.

Owner decision `hosting-public-demos` (option c, answered 2026-10-10 and
confirmed 2026-12-11) allows the page on free static hosting under the working
name, after its own review. The hosting manifest (`.hosting/manifest.json`)
keeps a separate gate: **the owner approves publication**. The site was
first published on 2026-12-19. A later change to `site/` goes live only when the
owner runs the publish workflow again.

## Sources for every claim

| Page section | Backed by |
| --- | --- |
| What it watches, modes, outcomes | `README.md` "What the current build does" and "Modes"; `extension/src/shared/storage_impl.ts` defaults (Smart for both guards, overlay suppression off, log limit 300) |
| ClickFix messages | `extension/src/content/clickfix_detector.ts` (warning) and `extension/src/content/clipboard_neutralizer.ts` (`CLIPBOARD_REPLACED_TOAST`, on by default, never in Off) |
| The double-click illustration | README "What the current build does", DoubleClickjacking. The two pages in it are made up, and it says so |
| Permissions | `extension/manifest.json`; Chrome 119 from `minimum_chrome_version` |
| Install (build from source) and the v0.5.0 zip caveat | README "Quickstart"; `package.json` engines; GitHub release `v0.5.0` notes; `git ls-tree v0.5.0` has no `clipboard_neutralizer.ts`; `CHANGELOG.md` and `PRIVACY.md` on the #902/#910 alert URLs |
| Limits | README pre-alpha note, OAuth and `[LegacyUnforgeable]` notes, bridge and RI-01 notes |
| Turning protection on, `scripting` | `PRIVACY.md` "Before You Say Yes"; `extension/src/sw/consent_gate.ts` |
| Approving a blocked password submit | `extension/src/content/review_prompt.ts` and `extension/src/review/` |
| Privacy page | `PRIVACY.md` (the reference if the two differ); paste and drop reading from `extension/src/content/credential_guard.ts` and `consentfix.ts` |

When a product change alters one of these facts, update the page in the same PR.

## Design

The look borrows from banknote engraving, where one line out of place gives a forgery
away: the cover is drawn in ruled lines, and the one amber line is the click that goes
somewhere else. In the drawings, amber marks the path an action takes. Both colour schemes follow
the visitor's system setting.

- `site/styles.css` holds the palette, layout and page parts. `site/kit.css` holds shared
  colour roles, type and button rules; it is a copy from the maintainer's own design
  toolkit, so change it there first.
- `site/assets/click.svg`, `landed.svg` and `seal.svg` are generated line art from the same
  toolkit, used as masks so they take the palette's colours.
- `click-flow.svg`, `gate-flow.svg` and `seal-flow.svg` are paths that dots run along. The dots are a dashed
  line whose offset is animated in CSS, so the pages move without any script.
- The cover leans toward the pointer and leaves rings behind it, through `:hover` and `:has()`. The round
  button at the lower right pauses the drawings and makes this page's anchor jumps
  and demo transitions immediate. With system reduced motion set, that behaviour
  is automatic and the button is hidden.
- "Fall for one, safely" is two radio buttons laid over each other, with no script. The first click hides the
  ticket page, so the second click of a real double click lands on Allow. Both buttons must keep exactly
  the same position and size, or the trick stops working. It opens, allows and sends nothing.
- Sizes are in `rem`, and the root size grows on windows wider than about 1700 px.
- `site/fonts/` has Besley and Sofia Sans, both under the SIL Open Font License 1.1, with
  their licences beside them.

## Check before publishing

```powershell
node scripts/check-site.mjs site
```

It fails on any file type other than HTML, CSS or SVG (the fonts and their licences
pass only as the exact reviewed bytes, pinned by SHA-256), on scripts, inline styles
or event handlers, on external URLs outside this repository and GitHub's privacy
statement, on local paths, e-mail addresses, credential-shaped strings, internal
work-queue references, broken local links (also from a stylesheet) and a missing font
or licence. The publish workflow runs it too.

Preview locally with any static server. Opened straight from disk the words show, but
Chrome leaves the cover drawing and the seal out:

```powershell
py -3 -m http.server 8080 --directory site
```

`tests/site-entrypoints.test.ts` checks the links and the setup steps. `tests/e2e/public-site.spec.ts` walks both
pages with the keyboard at phone and desktop widths, without the extension; a pull request that changes `site/` runs it.

Screenshots at 1440 px and 390 px are in `docs/assets/site/`. They show the page before the demo-first change (#1376),
so preview it locally before you publish.

## Publish (owner)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. **Actions → Publish site → Run workflow** on `main`. It runs only for the
   repository owner on `main`, scans `site/`, then deploys it.
3. The site appears at `https://chris0jeky.github.io/NavSentinel/`.

To take it down: **Settings → Pages → Unpublish site** (or set the source back
to none). A rename later only needs the page text and, if wanted, a custom domain.
