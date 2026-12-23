# Gym play: browse a small fake web that tries to trick you

You get ten ordinary errands on invented sites. Some clicks are tricks, about as
many are not, and nothing tells you which. A debrief at the end says what was
tried, what got through, what Heedline did, and why each trick works.

Everything is local and inert. No real site, account or password is involved.

## Play (separate gym Chrome)

Needs the installed Google Chrome.

```powershell
npm run build
```

```powershell
npm run gym:play
```

A new Chrome window opens with a throwaway profile and the build you just made.
Pick an errand from the list. When you are done, choose "I am finished" on the
list page, then close the window (or press Ctrl+C in the terminal). The profile
is deleted.

The runner accepts Heedline's consent question in that throwaway profile only, and
refuses to start if Heedline is not running on the gym page.

- Choose a level: `npm run gym:play -- --level easy`, `normal` (the default) or `hard`.
  - `easy`: three tricks, and the list page says so.
  - `normal`: six of the nine tricks, without saying how many.
  - `hard`: two to six tricks that hide better. The invisible layer covers only the link, the
    fake play button on an episode also plays it, and the moves to another site wait longer.
- Repeat a run: `npm run gym:play -- --level normal --seed 1234` (both are printed at the end).
  A seed gives the same plan only until the gym gains new tricks.
- With an AI agent sitting in: see [gym/play/AGENT.md](../../gym/play/AGENT.md).

Only the gym's own `.test` hosts load in that window; everything else is refused.
The certificate is made in memory for each run and accepted by that window only.

The fake human check really does put a line on your clipboard, so copy anything you
need again afterwards. If you run that line, it only prints a sentence.

Some ordinary moments are there because they look like tricks: a cookie notice over
the whole page, a real "I am human" box, a shop that sends you to a payment site
and back, a real sign-in window, and a photo page that opens a window and then moves on
within its own site. If Heedline interrupts one of those, that is a false alarm.

## The record

`.runtime/gym-sessions/<time>/` (ignored by git): `events.jsonl`, `answers.jsonl`,
`debrief.json`. It holds which pages and moments you reached, Heedline's own log
entries (address without query, no extra fields) and the answers you clicked.
Typed text and passwords are never read or stored. No screenshots or video.

## Scores over time

The debrief lists your last 20 runs: tricks Heedline stopped, tricks that got
through, ordinary moments it interrupted, and how many tricks you said you noticed.
They come from `.heedline-gym/scores.jsonl` in your user folder, outside the
repository. It holds the time, seed, level, mode and Heedline version of each run, the counts
and your answer about how many tricks you noticed. It holds no addresses.
Delete the file to start again. Runs differ in seed and pages, so read it as a diary,
not a grade.

## Play in your everyday Chrome

This tries the copy of Heedline you already run, with your other extensions and
settings. Loading or reloading an extension at `chrome://extensions` is yours to do.

```powershell
npm run gym:play -- --no-browser
```

Open the printed `http://gymdesk.localhost:4680/` address. Press Ctrl+C when done.

Not measured there:

- Heedline's event log is not read, so the debrief says its behaviour is unknown.
  Note what you saw, or check the extension's Evidence page.
- The sites are plain HTTP, so Heedline will ask before any password is sent,
  including on the genuine sign-in. Do not count that as a fair false alarm.
- Network traffic is not fenced. The gym sites themselves load nothing remote.
- `*.localhost` names are not ordinary public sites; scoring that depends on the
  address can differ.

## Reading the result honestly

- "Unknown" means Heedline's log has no entry. A trick that did not get through
  may have been stopped by Chrome, or not tried fully.
- A warning on the genuine sign-in is real: Heedline asks the first time you send
  a password to a site you have not marked trusted.
- A few tricks on invented sites are practice, not a measure of protection.
