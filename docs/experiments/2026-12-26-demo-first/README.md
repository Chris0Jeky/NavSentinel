# Heedline: try the demo before deciding to install

Offline candidate for [NavSentinel #1292](https://github.com/Chris0Jeky/NavSentinel/issues/1292).
Base: `64d8d06a676d882813d98bb416a11e71e497fc6a`. Local verification preceded publication of this candidate branch. No PR, deployment or hosted CI. No changes to the extension, its monitoring or any permissions.

**What changes.** “Try the demo” opens the existing harmless illustration, directly, from the hero. The header and privacy page also offer a Demo link. The developer path is separately labelled; setup specifies compatible desktop Chrome and Node versions, the locked build, folder to select, what success looks like and how to uninstall. Pre-alpha, no store listing and audit caveats remain. The original engraving remains on mobile but follows the explanation and choices. No JavaScript, new external links or tracking.

**What was tested.** Exact site blobs served locally under `/NavSentinel/` in fresh Chromium 151.0.7922.34 contexts with reduced motion; requests outside loopback blocked. Full keyboard walkthrough, repeat simulation, developer guidance, return from privacy page. Native focus lands on each requested destination in the candidate. The demo already worked at baseline once manually located; the improvement is finding it without being directed to install.

| Task | Original | Candidate |
|---|---:|---:|
| Dedicated header/hero demo entry | Neither | Both |
| First keyboard route to the ticket, 1440×900 | 11 Tabs without a demo shortcut | 3 Tabs, Enter on Demo, 1 Tab |
| First keyboard route to the ticket, 390×844 and 320×740 | 9 Tabs without a demo shortcut | 3 Tabs, Enter on Demo, 1 Tab |
| Top of primary action at 390px wide | 1055px, below fold | 575px, in first viewport |
| Top of primary action at 320px wide | 993px, below fold | 647px, in first viewport |
| Finish the illustration by keyboard, then reset | 3/3 viewports | 3/3 viewports |
| Horizontal overflow, external requests, page errors | 0 in all three | 0 in all three |
| New entry-point regression tests | 0/3 pass | 3/3 pass |

**Inspect.** Paired JSON traces are in `before.json` and `after.json`; screenshots are in the separately retained evidence pack. No physical phone, screen reader, extension installation, production page or full repo suite was tested; viewport tests used Chromium keyboard input, not touch.

**Use on a clean checkout at the base above:**
```sh
git apply --index --check /path/to/navsentinel-demo-first.patch
git apply --index /path/to/navsentinel-demo-first.patch
node scripts/check-site.mjs
# With the repository's pinned developer dependencies installed:
npx --no-install vitest run tests/site-entrypoints.test.ts
npx --no-install eslint tests/site-entrypoints.test.ts
```

The patch passed Git's index validation on a clean exact-base site tree; all resulting blobs matched the tested candidate. The repository's static-publication check (15 files) and focused ESLint passed. Optional QA replay needs Python Playwright and Chromium: `python replay-browser.py site /tmp/heedline-qa --expect-fixed` serves, tests and closes a loopback preview. Set `CHROMIUM_PATH` to use a system or cached browser. The script records keyboard traces, browser and network/error state, and matching screenshots. Run the replay script from this evidence directory or provide its full path.
