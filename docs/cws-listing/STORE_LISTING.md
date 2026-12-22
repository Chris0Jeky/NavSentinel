# Heedline: Chrome Web Store listing

> **Draft, not submitted.** The name still needs formal clearance (AI-19), and
> the text must be checked again against the final beta package.

## Name
Heedline

## Summary (132 characters max)
Warns before deceptive clicks, fake "verify you're human" steps and risky sign-ins. Runs on your computer: no account, no tracking.

The store takes this line from `description` in `extension/manifest.json`, which
still has older wording. Change it there before submission.

## Detailed Description (max 16,000 characters)

**Heedline checks risky moments in your browser as they happen: a click, a
popup, a redirect, a copied command, a password form.** It works alongside your
browser's own protection. Everything runs on your computer.

### What Heedline handles

To warn you about tricks, Heedline has to look at the pages you visit. After you
install it, it does nothing until you press "Turn on protection" on a page that
describes the same data. From then on it handles:

- **Sites and addresses you visit**, including redirects and sign-in hand-offs.
  The full addresses of pages in your open tabs, which can hold search words, are
  kept until you close the browser. Sign-in codes Heedline recognises are removed
  before that; others may remain.
- **What is on the page**: text, buttons and layout, to spot fake buttons. This
  is checked and not kept.
- **Text you copy, paste or drop**, and text a page puts on your clipboard, to
  spot harmful commands and stolen sign-in codes. A password you paste passes
  through this check. The text is never kept.
- **Sign-in forms**: that a password box exists and where the form goes. Never
  what is typed in it.
- **A history** of warnings and what you chose, and of page moves and sign-ins
  that gave no warning. It keeps the time, the site you were on, the site you were
  heading to, the address without the part after "?", a risk score with its
  reasons, your window size, whether you used the mouse or keyboard, and details
  of what you clicked and anything under it: type, size, style and label length,
  not the words. It stays after you close the browser, until you clear it or newer
  entries replace it.
- **For each site**: visit counts, the last visit, risk scores and reasons. Also
  counts per kind of site, your trusted sites and your settings, so later
  warnings fit you.

It uses this only to warn you and to block or undo risky actions. Nothing is sent
to us or anyone else: no account, no tracking, no ads. You can clear the history
and counts in Options, and turn Heedline off again at any time.

### What it looks for

- **Double-click tricks:** a window that closes or changes under your second click,
  so you approve something you never saw.
- **Fake "verify you're human" pages:** a page copies a command and tells you to
  paste it into Run or Terminal. Heedline warns you, and tries to replace the
  copied command with a warning.
- **Hidden or misleading links and popups:** an invisible layer over a button, or
  a click that opens something other than what it shows.
- **Redirect chains:** a link that passes through several sites to hide where it
  goes.
- **Suspicious sign-in windows:** unusual behaviour while you sign in through
  another site. Heedline does not check which app is asking or what access it wants.
- **Risky password forms:** lookalike names, bare number addresses, and forms that
  send your password to another site.

It does not catch every trick, and it can warn about a safe page. You decide what
to allow.

### Three modes

Page moves and sign-ins each have their own setting.

- **Smart** (default): warns, blocks or undoes when the signs are strong enough.
- **Strict**: acts on weaker signs, so it interrupts you more often.
- **Off**: stops that guard's warnings and blocking. The other one keeps its own
  setting. Heedline stays active on pages, still handles the addresses you visit
  and may record some events; to stop that, turn protection off on the page where you turned it on.

### Also included

- Each warning gives its reason in plain words.
- After you allow the same pair of sites three times in a row, Heedline offers to
  remember it.
- You can export your settings and history to a file. The file can show which sites
  you visited, so treat it as private.

### Open Source

Heedline is open source. Every rule and threshold it uses is in the public
repository.

## Category
Privacy & Security

## Language
English

## Single Purpose Description (required for CWS review)
Heedline is designed to reduce interaction-level browser risk by evaluating
click context, navigation patterns, and credential submissions locally, then
warning, prompting, blocking, or rolling back suspicious actions.
