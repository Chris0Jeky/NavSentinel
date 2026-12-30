# Changelog

All notable changes to NavSentinel will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Heedline asks before it looks at any page.** After installation nothing runs on a page until you press "Turn on protection" on a screen that lists what Heedline handles. The toolbar badge shows a red "!" until then, and the popup shows the question.
  - If you already use Heedline, you are asked once, and protection is paused until you accept.
  - "Turn off and withdraw" on the same screen stops it again and keeps your settings and history.
  - Chrome's new `scripting` permission is used only to start and stop Heedline's own bundled scripts (#455).

- **Heedline remembers when you choose "Proceed" on a move it undid.** A shop that is slow to open its payment page was interrupted on every order, and again on the way back. Now you are asked once. After "Proceed", moves between those two addresses, such as `shop.example` and `pay.example`, are left alone in both directions. A move to any other address is still undone, another subdomain included. The pair is on the Allowlist in Options, where you can remove it. Pairs already on that list are no longer undone either.

- **You can say what you think of a recorded warning.** Each event in the Protection Center can be marked "Should block", "Should allow" or "Unsure". The mark stays on your device and changes nothing about protection. "Review assessments" saves only the events you marked, without site names, addresses or scores, and shows you the exact file first (#591).

- **A page that wants you to press Allow for a false reason is named.** "Click Allow to prove you are not a robot" pages use the browser's own notification question to send scam ads and false virus alarms to your desktop later. Heedline now says so while the question is open. A page that simply offers notifications is left alone.

### Fixed

- **A company's own GitLab or GitHub server raises no brand warning.** Addresses such as `gitlab.company.com` are how companies run it. The warning stays where the rest of the address talks of signing in, such as `github.secure-login.top`, and on free website hosts. Known limit: the address alone can't tell a company's server from someone else's, and a page that sends a password by script, without a form, gets no other question.
- **Signing in to a raw IP address does not ask every time.** A form that sends your password to a bare address such as `203.0.113.5` raises a warning. Once you have trusted both the site and that address, Heedline stays quiet; trusting only one of them is not enough. Trusting an IPv6 address that starts with a letter, such as `fd00::1`, used to save nothing and now works (#801).
- **A click that opens a tab no longer also sends the old tab to an ad.** Many sites open what you wanted in a new tab and move the page you came from to an advert. Heedline let that pass, because it was the same click. Now one click pays for one move: the old tab comes back with the usual message, also when the page sends a form. The new tab stays open. Your next click, and moves within the same site, work as before.
- **Sign-in and payment redirects are undone less.** Three ordinary cases were taken back by mistake:
  - A page you opened from a link in a new tab, or by an address whose server redirects, and that then goes on to its sign-in page. The first page of a tab may now move on for 5 seconds, as a typed address already could, unless the page that opened the tab can still move it.
  - A bank or sign-in page that returns you after you approve on your phone. A tab may now always go back to one of the last five sites it came from. A site that Heedline took you back from doesn't count, nor does another address of a company that also hosts strangers' pages, such as Google. Nor does any site while another window can move the tab.
  - A link on Chrome's new tab page. Heedline said it had undone a redirect although it can't return there.
- **Slow sites are interrupted less.** A page may now move on up to 5 seconds after your click, instead of 1.5. If a slow server answers your click by sending you to another address, that is no longer undone, however long it took. Strict keeps the 1.5 seconds, now for a form in a frame too. The cost: a bad page you click also gets those 5 seconds. A click Heedline holds or blocks ends them, and so does Cancel in its sign-in prompt.
- **A double click sends a sign-in or a payment once.** While Heedline checked a form with a password, the page could not switch its button off yet, so the second press was sent too. A second press also closed the warning before you could read it.
- **More look-alike addresses are named when you reach the password box.** An address that spells a whole brand name with other characters, such as `paypa1.com`, now warns before you type, also on a page that put the cursor in the box while it was loading.
- **A brand's exact name on a hosting service raises the brand warning.** Anyone can publish at `paypal.vercel.app` or `paypal.surge.sh`, yet clicking into the password field there showed nothing. Country addresses such as `paypal.co.uk` stay quiet, and so do the GitHub Pages addresses of 14 companies whose GitHub account is verified, such as `microsoft.github.io`. The warning can also show on a hosting address that a brand really owns, because the address alone cannot tell; trust the site and it stops. Known limit: a brand name with extra words on a hosting service, such as `paypal-login.vercel.app`, still raises only the weaker signal, which shows when you submit.
- **A sign-in you approved is no longer stopped a second time.** Many sign-in pages stop the form, check it and then send it by script. When you took more than a moment in Heedline's window, that second step was held as "Blocked form submit". Your approval now covers it, for the address you were shown and for 5 seconds.
- **A sign-in keeps its button's value.** Many pages switch their button off right after the click, so that nobody presses twice. While Heedline checked the form, the browser then left the button out of what it sent, and a server that asks which button was pressed did nothing or the wrong thing.
- **The message after an undone move no longer goes missing.** Heedline took you back, but about 1 time in 25 in a test it did not say so or offer "Proceed". The page could start the same undo twice, and the second one cancelled the message.
- **Heedline says so when a page moves you again right after an undo.** Heedline took you back, the page loaded, and it could send you to the same place at once without a word. The tab still stays there, because another undo would go round in circles, but a message now names the page that did it.
- **Popups that got through on Chrome 159 are held again.** Each trick was measured on a local page in Chrome 159 and has a Gym case (`gym/popup-tricks.html`).
  - The page guard is now one script that runs before any page script. It used to load asynchronously, so an inline script could keep the browser's own `window.open` first (#1219).
  - Popups are held from the first moment. The guard used to stay off until the settings arrived, which took more than ten seconds on a busy PC.
  - A copy made by a page before the settings arrive is reported too, so an early fake CAPTCHA is no longer missed.
  - A form that opens a new window needs a click on a visible, named control. Since #864 any click on the page was enough.
  - A click that a page sends to a submit button follows the same rule as the form when it would open a window.
  - Clicks that a page sends to a link follow the popup rules when they would open a window: links outside the document, middle and Ctrl clicks, and named windows.
  - A form cannot pass a new window off as one of the page's own frames, or as the page itself.
  - A page that rewrites its own document with `document.open()` stays covered, and its ordinary buttons keep working.
  - A click on Play, Close, Skip and similar in-page controls lets a page open only its own site. Other visible, named buttons still allow one popup.
  - Known limit: a page can still take an unguarded `window.open` from a frame that is loading, because Chrome runs no extension script there yet. It can also change a same-tab link into a new-tab one inside its own click handler.
- **Fewer false phishing warnings on sign-in pages.** A hidden frame or form no longer counts as a phishing kit: tag managers, reCAPTCHA and "forgot password" forms use them. Nor does a frame whose address merely holds "log" or "collect", or a form sent by `javascript:void(0)`. A password form that sends elsewhere is still flagged. Amazon and Google sign-in pages in more countries are known, and short names such as eBay and Etsy, or UPS and USPS, are no longer taken for each other's look-alikes.
- **Pages can recognise Heedline less easily.** The guard leaves no named globals, its functions still read as native code, and its errors no longer show the extension's id.
- **A copy of Google's sign-in form raises a warning.** Pages that pass Google's own sign-in form on from another address can take over an account even with two-step sign-in. Clicking into the password field there now shows the same warning as for Microsoft's form (#1248). Known limit: a copy that rewrites the field is not recognised.
- **Script-submitted sign-in forms work in the top frame.** A page that submits its own declared form synchronously or in a microtask from its handler for a trusted click is no longer blocked. This covers Stack Overflow "Log in with Google" (jQuery `.trigger("submit")`), validation libraries, and `<a href=# onclick=form.submit()>`. The same submit one task later always passed (#864, #895).
  - In a child frame, a same-task submit stays gated: a page handler could rewrite the declared action before NavSentinel reads it.
  - A keyboard-only selection that auto-submits stays gated.
  - Posts into the page's own named iframe are still blocked (#865).
- **Sign-in and payment pop-ups recognise the page that opened them.** Heedline puts its own object in place of `window.opener`. A pop-up that checks a message with `event.source === window.opener`, as many do, then ignored its own page and hung. The two now compare as one window, and functions of the opening page keep what they carry.
- **A logo made of two stacked pictures no longer counts as a hidden trap.** Some sites fade between a white and a coloured logo inside one labelled link. Clicking it landed on the invisible one, and Heedline blocked the click.
- **A search box next to a login box raises no password warning.** Some sites put the whole page in one form, so every button there sent the login box too, and Heedline asked each time. An empty password box no longer raises the question while nobody has been in a password box on that page, except in Strict, on look-alike addresses, and on a page titled as a known brand on another address. The form is still held for a moment, and the question comes after all if the page fills the box while sending.
- **YouTube's embedded "Watch on YouTube" link opens.** The player cancels the click on its `target="_blank"` link and calls `window.open()` itself, and that open was blocked (#943).
  - A trusted click on a visible, named new-tab link now lets the page open that link's own origin and path once, within one second, in a new window only.
  - The page's open replaces the link's own navigation, so one click never produces two tabs (#946).
  - Another destination, a `_top`/`_self`/`_parent` or named target, a late open, a replayed or untrusted click, and a click elsewhere all stay gated.
- **Fewer false alarms when you copy something, and more fake checks caught.** Copying a coupon code or a share link from a pop-up that says "copy and paste" no longer raises the fake verification warning, and copying an install command from an ordinary page or pop-up is left alone more often. Heedline now also knows wording that current fake checks use, such as "Verify that you are human", "Windows Button + R" and "Open File Explorer and select the address bar". These newer wordings count only on a page that doesn't show the command it has you copy, because honest guides do show it. Where a guide could still say the same, Heedline warns and leaves your copy alone.
  - The steps count in twelve more languages, such as "Windows-Taste + R", "touche Windows + R" and "Windowsキー＋R". So does a robot or human check beside "paste this in the terminal".
- **The Protection Center says when a sign-in code was stopped.** A pasted sign-in code that Heedline kept out of a page was listed as a password paste warning "without a block" (#1217).
- **A page can no longer switch checks off by naming a form field.** A field's name hides the form's own properties, also from Heedline. A hidden field with a name such as `getRootNode` made the check of a click stop with an error, so an invisible link inside that form opened its page unseen. Other names switched off the watch for password boxes and frames added later, hiding an overlay, and the check of full-screen pages. Heedline now reads the browser's own properties.
- **A button that opens its page in the same tab works.** Some sites move on with `window.open(address, "_self")`. Heedline held that as a pop-up, on every click. It opens no window, so it now counts as an ordinary move: one that no click asked for is still undone.
- **"Allow once" works for as long as it is shown.** After three blocked windows the notes shrink to a small count that waits 12 seconds. "Allow once" there did nothing, because Heedline had already forgotten the window after 5.
- **An honest guide keeps the command you copied.** A page that says "press Windows + R and paste this" and shows the command gets a warning in plain words now, and the copy is left alone. Before, Heedline replaced it. It is still replaced when the page asks for a "human check", when the command hides its window or its own words, and when the page shows another command than the one it copied, or none.

- **This autumn's full-screen "call Microsoft" scams are closed.** Public reports since 2021 quote the wording of nine such pages. Seven got past Heedline, among them the one spread through adverts from October to December 2026. All nine are recognised now. A page in other words or another language is closed when you press Escape and it won't let you out, or when it keeps filling the screen again within seconds of you leaving. It must still speak of a virus and show a phone number, so an exam that locks the keyboard stays. A page can't switch this off any more by naming an image after a part of the browser.

### Security

- **A page can no longer borrow a frame's guard to pass its own form.** A frame may submit a form to itself without a prompt. A page could call the frame's copy of `form.submit()`, `form.requestSubmit()` or `window.open()` on its own form or window, where "itself" is the whole tab, and the check let it through. Heedline now holds those, also from a frame that is brand new or already removed. A frame that reopens itself no longer clears a move of the whole tab to the same address (#1134).
- **A form in a frame can no longer take over the whole tab by changing its target late.** A frame could submit a form to itself and point it at the tab in its own `submit` listener, after the page guard had checked it. Heedline now undoes that move when it leaves the site, and offers to continue. Forms you submit yourself, sign-ins you approve and pages that post their own form are left alone, and so is a frame that posts its form within 5 seconds of your click in it, as slow payment forms do. If your form in a frame waits for a slow server and another frame sends one meanwhile, the move is still undone once, and "Proceed" remembers the pair of sites (#898).
- **A page can no longer reach the link between the page guard and the rest of Heedline.** The guard hands over its private port before any page script exists, and nothing accepts a port from the page afterwards. Before, a page could offer its own port and switch protection off in its tab (#186).
- **Automatic approval of a blocked form submit is scoped to its URL.** For an allowlisted destination, the service worker now gets an allowance for that URL only, instead of a tab-wide rollback window (#920).
- **A sign-in form inside a web component no longer skips the warning when it opens a new tab.** Many sites build their sign-in box as a component with its own closed-off part of the page. A password sent from there to another site was held only if the answer loaded in the same tab. It left without a warning if the form opened a new tab or window, or if the page turned the password box into a text box as it was sent. Both are now held for your decision. Known limit: a page that stops the form's event inside its own component can still avoid the warning for a new tab (#1228).
- **Blocked submits and popups resolve relative URLs the way Chrome does.** A relative form action, `window.open()` URL or link now resolves against the page's base URL. An empty or whitespace-only action still means the page itself. Before, a `<base href>` pointing at another origin could make a prompt name the page's own site while the submit went elsewhere (#900).
  - A blocked popup's URL is fixed when it is blocked, so moving `<base href>` while the prompt waits cannot change where an approval opens.
  - For a blocked submit, a `<base href>` moved between the block and its approval is caught by the destination re-check from #890.
  - A page's own `submit` listener can still change the destination after the check (#898).
- **The MAIN-world clock is captured before the guard's async import**, so an early inline page script can no longer replace `Date.now` first (#877, #921). Follow-ups are tracked in #942.
- **Page script can no longer reach the credential prompt's buttons.** The prompt now sits in a closed shadow root, so a page cannot move focus onto Trust or Proceed once just before the user's next Enter or Space (#894). Keyboard use is unchanged, and the prompt stays in the accessibility tree that screen readers read; no screen reader was run. The notice toasts still use an open root (#601).
- **A page can no longer change a password box into a text box and send the form in one step.** Heedline remembers a password box that changes its type, but heard of the change only after the page's own script had finished. It now checks for changes the moment a form is sent (#1228).

- **Approvals for passwords and sign-in codes moved out of the page.** The page shares its space with anything Heedline draws there, so an approval button in it could be covered or moved. For a risky sign-in, a password pasted on an untrusted site and a stopped sign-in code, the only way to approve is now Review, which opens a small Heedline window that the page cannot reach (#601).
  - Closing that window approves nothing.
  - "Allow once" for a sign-in code now ends after a minute, or when another code is stopped. It used to wait until the page was left (#1217).
  - A page can no longer raise the password notice itself with a made-up paste, which could push a stronger warning off the screen.
- **Showing a harmless command no longer calms Heedline down.** Any command anywhere on a page, seen or unseen, used to switch off many of the wordings that give a fake "human check" away. Only one like the command that was copied does so now, and only if it is really on show and hides nothing.

### Changed

- **NavSentinel is now Heedline.** The new name appears everywhere users see the product:
  - the extension name, and the popup, Options, onboarding and Protection Center;
  - notices and prompts;
  - export filenames (`heedline-evidence-*.json`, `heedline-suite-export-*.json`);
  - the release zip (`heedline-v<version>.zip`).

  Internal identifiers keep the former name, so an existing install keeps its settings and history, and older exports still import. Formal trademark clearance is still pending before any store submission (AI-19).
- **Mutation alerts no longer store destination URLs.** Form-action and cross-domain iframe URLs are removed from `mutation_alert` details in new records, imports, migrated rows and exports. The reason and severity stay (#902, #910).
- **The bundled public suffix list is the one of 2026-12-23**, up from 2026-04-08. It decides which addresses belong to the same site. Hosting domains added since then, such as `surge.sh`, `claude.app` and `codepen.app`, now count each customer as a separate site. Domains dropped without a replacement, such as `sinaapp.com` and `deta.dev`, count as one site again. If you trusted one address under such a domain, the whole domain is now trusted; you can remove it in Options.

### Tests and evidence

- An acceptance spec now automates the AI-47 row 8 owner procedure, and the v0.5.0 agent pass is recorded (#944). That first procedure could not detect a #599 regression, because the benign prewrite alone warned (#947); #952 replaced it with a clipboard-pressure procedure whose spec fails against a #599-regressed build.
- The popup acceptance helper waits for the pending-decision controller's first render (#884, #899).

## [0.5.0] - 2026-09-26

The release channel for v0.5.0 is a GitHub pre-release for the owner and testers. The Chrome Web Store beta has not been submitted; it keeps its own gates and will ship later as a 0.5.x release. The packaged build uses the `interaction-only` profile: it contains no URL-reputation runtime or data, and JavaScript-behaviour instrumentation is off. The owner's manual browser checks for this release (ACTION_ITEMS.md, AI-47) are still open; the automated branded-Chrome and acceptance lanes are supporting evidence, not a substitute. The extension still makes no runtime network calls. This section summarizes notable changes merged to `main` since v0.4.0 (2026-05-03), including the v0.5.0 release push, and replaces the stale `[Unreleased]` notes.

Known form-submit limits remain: page-handler submissions made synchronously or in a microtask can still be blocked (#864), and posts to page-owned named iframes are still blocked (#865). The proposed #895 fix is not part of this release.

### Added

- **Protection Center.** A new extension page, linked from the popup and Options, lists locally recorded events with category filters and plain-language risk explanations, in Forest, Paper and Midnight themes (#640).
- **Evidence export with preview.** Protection Center shows every filtered event before saving a local evidence file. Cancel or Escape discards the snapshot; Download writes exactly the bytes you reviewed, even if the journal changes in the meantime. Files are capped at 8 MiB (exactly 8 MiB is accepted, one byte more is refused) (#641, #696).
- **Held new-tab navigations are approved from the extension popup.** When a suspicious `_blank` HTTP(S) navigation is held, "Proceed once" is offered in the NavSentinel popup instead of in page-injected UI, and the page warning offers Dismiss only. Before opening the tab, the service worker re-checks the tab, window, frame, document, destination hash and expiry, and it fails closed on expiry, replay or a changed context (#466, #608).
- **Opt-in automatic overlay cleanup** (off by default). When enabled, high-severity deceptive foreground overlays in the top document and ordinary child frames are hidden under one Undo group. Accessible dialogs, low z-index layers and small benign controls are left alone, and nothing is hidden while Navigation is Off (#557). Options and the popup show the cleanup status as Disabled, Active, or Paused · Navigation Off (#643).
- **Options auto-save**, on by default. Validated edits save automatically. Turning auto-save off is saved at once and shows an "Unsaved changes" reminder with Save and Discard (#643).
- **Settings conflict choice.** When another Options window changed the same setting from the same starting value, you choose "Keep my edits" or "Use external values"; unrelated unsaved edits are kept (#643, #658).
- **Clear behavioural data.** The Options reset clears the event log, prompt outcomes, adaptive per-domain scores and domain behaviour profiles (#535), and also navigation-category counts and smart-default cooldown pairs (#474). Settings, the allowlist and trusted domains are kept.
- **Block-notice count pill.** After three block notices within 8 seconds on one page, further notices collapse into a single "NavSentinel blocked N navigations" pill instead of one card each (#353).
- **Plain-English risk explanations** in toasts instead of raw scores, with explanation text for every active reason code (#64, #92, #151, #344).
- **Toolbar badge risk indicator:** green, yellow or red by page risk, gray when protection is off, with the page's block count (#65).
- **Adaptive per-domain thresholds.** Your own allow and block decisions on a domain move its block threshold by at most 15 points (effective threshold 30-100). Allows at high scores count less, and small or indecisive histories do not move it (#66, #212, #276).
- **First-install onboarding page** (#73).
- **Visual redesign** of every UI surface with shared design tokens and an SVG icon set: a HUD-style popup with a risk gauge and signal chips, an Options dashboard with sidebar navigation and segmented mode controls, and a restyled credential prompt, toasts and onboarding page (direct commits, 2026-05-16).
- **Accessibility:** keyboard navigation and ARIA roles for segmented controls and toggles, popup landmarks and live regions, hidden decorative icons, a focus trap in the credential prompt, and popup chip and trust-pill colours checked against WCAG AA contrast (#80, #132, #133, #134, #135, #183, #525, #582, #583).
- **New Navigation Risk Score (NRS) signals:** navigation-pattern anomalies (#78), weak page Content-Security-Policy (#71), Subresource Integrity coverage on credential pages (none +8, under 50% +5, 50-99% neutral, full -3) (#68, #587), and per-domain behavioural profiles (#69).
- **Top-sites trust tier.** A filtered, build-time list of popular sites reduces false positives. A lone low-risk heuristic toward a listed destination no longer triggers a Smart-mode new-tab prompt. When the score comes only from click-layout (CDS) reasons and benign navigation structure, the block threshold for a listed destination is 20 points higher; that value is a starting point that has not yet been measured against false-positive and attack sets. Known-bad and attack-grade signals keep the full threshold (#257, #354).
- **Fewer Smart-mode prompts on benign new-tab links:** same-host or same-organisation links with a low click-deception score, known identity-provider OAuth URLs and listed payment processors open without a prompt. This applies only after a trusted pointerdown and click, with a below-threshold score and only benign factors (#255).
- **Navigation containers:** clicks inside `nav` or `role=navigation` containers no longer raise the intent-mismatch signal when the clicked control is inside the container (#256).
- **Silent decisions are journaled locally.** Allowed navigations (`nav_silent_allow`) and evaluated credential forms (`cred_form_evaluated`) are now recorded; this changes no decision (#253). Top-frame links with `target="_top"` or `_parent` are now recorded as same-tab navigations (#840).
- **Prompt outcomes record the score components** that drove each decision, so decisions can be re-scored offline (#249).
- **Overlay cleanup activity in Options Analytics.** An "Overlays auto-dismissed" metric counts the cleanups retained in the local event log, split into page-settle, injected-overlay and blocked-click paths. It reads only existing local events (#935).
- **Per-section settings reset in storage.** A storage operation resets one settings section to its defaults; there is no UI for it yet (#939).
- **Import reports truncation.** Options now says how many event-log entries the 5,000-entry import cap dropped (#542).
- **Opaque-scheme iframes.** The DOM mutation monitor now flags injected `data:`, `blob:` and `javascript:` iframes (#190).

### Changed

- **The release build is `interaction-only`.** It is the default and only packageable profile, with no reputation runtime, asset, manifest entry or user-facing claim. A deterministic `research-reputation` build that uses a reserved-domain test fixture (not real threat data) remains for unpacked local experiments; packaging and release reject it, and the artifact verifier rejects reputation or superiority wording in shipped HTML (#509, #430).
- **JavaScript-behaviour instrumentation is off in every build.** The `fetch`, `XMLHttpRequest`, `sendBeacon` and password-value monitors (#101, #104, #105, #107, #108, #402, #506) are now a declared release-profile capability set to false in all profiles, including the release build (#532). Its dormant form-destination and credential signals was hardened for a future opt-in build (#930).
- **An active user gesture is shown as risk evidence, not reassurance.** The popup and toasts present it as a warning, and its explanation now describes the gesture state when navigation was attempted. Its score contribution is unchanged (#716, #719). Popup and toasts share one risk-reducing-signal rule (#541).
- **Popup and Options write settings through one service-worker queue.** Options saves only the fields you changed and picks up popup changes live (#589). Imports, manual saves and auto-save run in order: auto-save pauses during an import, overlapping writes are refused until the page reconciles, and unsaved edits are recovered after an ambiguous failure (#699).
- **Log limit** accepts any whole number from 50 to 5,000, matching what import accepts (#655).
- **Licence changed to GPL-3.0-only.** The former MIT grant is kept in `LICENSES/MIT.txt`, and release packages include the licence text (#553, #554, #760).
- **Size budgets.** The aggregate size guard rose from 500 KB to 540 KB (#876), and the popup script budget from 10.5 KB to 11.5 KB; the popup loads only when opened (#885). The budgets for scripts injected into pages are unchanged. The storage chunk shrank by about 49.6 KB through a compacted public-suffix trie (#590), and CI enforces the budgets on every run (#83, #99, #120).
- **Release packaging** now writes deterministic, link-safe ZIP archives (#746). Release tooling checks the exact committed inputs before tagging and runs with a sanitized environment (#67, #516, #712, #728, #731, #765).
- **Toolchain:** Vite 8, Vitest 4 and CRXJS 2.7, an ESLint flat config, and dev-dependency upgrades that cleared the reported advisories. None of these packages ship in the extension (#94, #114, #116, #118, #463, #502, #573, #660, #667, #673).
- **Code cleanup:** no explicit `any` in source or tests, dead exports, duplicate handlers and stale TODOs removed, and shared helpers extracted (#93, #100, #102, #117, #119, #128, #130, #131, #170, #171, #804, #811).
- **Firefox groundwork:** a `browser.*` compatibility shim and `manifest.firefox.json` were added (#173), but no Firefox build exists yet. Chrome remains the only supported browser.
- **Tests:** broader unit and property-based coverage across scoring, storage, domain handling, analyzers and UI models (#72, #84, #87, #103, #121, #122, #123, #124, #125, #126, #136, #137, #138, #139, #140, #141, #142, #143, #144, #147, #148, #149, #150, #152, #155, #159, #160, #161, #162, #163, #164, #278, #519, #550, #551, #749, #751, #752, #754, #915, #923).
- **Browser test lanes:** the Phase-2 end-to-end lane was repaired and is selected by default again, mutation-observer and bridge-ordering tests were made deterministic, headed lanes run serially, and branded-Chrome acceptance lanes were added (#112, #503, #504, #524, #543, #544, #574, #576, #602, #603, #607, #611, #623, #625, #682, #697, #730, #733, #734, #735, #743, #845, #846, #861, #871, #881, #893, #917, #919).
- **Release-integrity regression tests:** interaction-only builds reject reputation artifacts, packages without GPL terms are refused, and the unpacked research profile rejects missing, corrupt, or unexpectedly exposed reputation assets (#907, #908, #909).
- **Browser evidence stability:** acceptance fixtures now bring trusted controls into view, wait for the actual popup and gauge state, locate bridge logic across built chunks, and enter child frames before trusted clicks (#903, #904, #905, #906).
- **Local test ranges (not shipped):** the Gym, Proving Ground and adversarial programme now use loopback-only destinations and typed harm receipts, the phishing corpus scores "protected" separately from "fired", and a maintainer-run branded-Chrome runner was added (#70, #251, #435, #597, #598, #605, #610, #613, #614, #615, #616, #617, #618, #619, #620, #621, #624, #626, #627, #628, #629, #630, #631, #632, #633, #634, #635, #654, #663, #666, #669, #681, #683, #687, #714, #912).
- **Developer tools outside the extension (not shipped):** the Evidence Observatory and the Vision Lab with its native shell (#645, #651, #656, #664, #703, #704, #705, #706, #708, #710, #724, #725, #726, #727, #729, #744).
- **CI:** workflows run on Node 24 actions, use read-only tokens by default, pin actions to commits, run on stacked pull requests, bound job durations, and fail on auxiliary-lane flakes (#512, #538, #670, #674, #675, #676, #677, #678, #679, #732, #747). A scheduled, advisory branded-Chrome lane and a label-triggered branded browser check for pull requests were added (#911, #913, #937).
- **Build diagnostics:** each build prints a reminder to reload the unpacked extension, and stale-loader failures in tests now explain themselves (#571).
- **Documentation** now describes only shipped and measured behaviour: a claims-honesty pass, a verified-claims policy, and a repositioning around authority and replayable evidence (#429, #433, #527, #713). A Chrome Web Store listing draft and a security audit scope were added (#81, #82).

### Fixed

- **Site breakage from MAIN-world hooks.** Strict-mode single-page-app routers (for example claude.ai, which showed a grey screen) failed because NavSentinel installed `pushState`/`replaceState` as read-only. Those hooks and the form-submit, Location and `window.open` hooks are now writable and configurable, with the page's wrapper chaining to NavSentinel's (#352, #356).
- **Unresponsive toast buttons.** Dismiss, Allow once and Undo could be visible but do nothing. Toasts now take input through an isolated-world input fence and render in the top layer (#600).
- **NavSentinel's own credential prompt** was flagged as a suspicious overlay (a spurious toast at default settings) and could be hidden by overlay cleanup. It is now registered as extension-owned and shown in the browser's top layer, so page layers cannot cover its buttons (#825).
- **Overlay cleanup recovery.** The "safety limit" toast shown after 128 hidden overlays now offers Undo (#768), and one hostile element no longer stops the rest of a batch from being hidden or restored (#769).
- **Popup "Current page" gauge.** It could show another site's risk; it is now scoped to the active site (#214), attributes child-frame alerts to the top-level page (#586), validates and canonicalises stored page sites with a fallback to the legacy site field (#644, #657), has a distinct state for threats that carry no score (#533), and uses only evidence from the last ten minutes for the exact active host. Negative, non-finite and implausible scores are ignored, and scores above 100 are shown as 100 (#715).
- **Stale redirect-chain scoring.** Chain context is cleared after typed, bookmark, address-bar, Back and Forward navigations and when a page is restored from the back/forward cache, and it is primed earlier at page start (#609, #520). Allowlisted hosts are fully exempt from chain scoring (#294).
- **Browser Back and Forward** are no longer rolled back: Chrome's `forward_back` commits count as user intent, while later page-initiated redirects are still checked (#570).
- **Rollback and forward-offer reliability:** fixes for double sends and re-queued offers (#332), send races (#359, #379), a forward offer lost on a navigation error (#341), a delivered offer that was never cleared (#521), and a suppress window left open after an unrelated navigation (#326). A rollback that arrives after the tab has already moved on is now ignored instead of navigating twice (#839).
- **OAuth flow tracking:** a commit is treated as the callback only when it carries an OAuth response indicator and the code or error is corroborated. Callbacks are recognised even when the callback URL does not look like an OAuth endpoint, a second authorization URL no longer wipes the flow, and completed flows are cleaned up (#220, #268, #333, #369, #531).
- **Content-analysis false positives:** ordinary relative form paths are no longer called base64-encoded (#383), a CSP nonce or hash is no longer scored as permissive `unsafe-inline` (#388), duplicated CSP directives are read first-wins as browsers enforce them (#781), and image names such as `purchase-logo.png` or `pineapple.png` no longer count as a brand match for common-word brands (#838).
- **Domain detection gaps:** pure look-alike-character brand spoofs and IPv6-literal hosts are now detected (#208). Dead or duplicate brand aliases were removed, and trie walks and trusted lists are prototype-safe and null-safe (#319, #802).
- **Password fields hidden inline** no longer trigger the credential-page SRI gate, and field visibility is checked with the browser's CSS engine (#195, #197).
- **Service-worker restarts:** message and navigation handlers wait for restored session state (#265, #280, #361). The default mode is re-read on every worker start (#316, #370), child-window tracking before restore is deferred (#191), and restored session data is shape-checked (#345, #365, #392). A missing response for an undefined tab id was also fixed (#158).
- **Toolbar badge races** that could leave a stale or wrong badge, or reject when tab queries fail (#271, #283, #334, #396, #798).
- **Lost updates in local storage:** domain profiles, prompt outcomes, settings and trusted domains are now written in order (#180, #182, #313, #340). Imports commit their core sections atomically and apply the event-log cap (#154, #270, #284). A reset now persists before any clear or replace (#513), and failed appends retry instead of vanishing silently (#153, #343). A settings change made while a suite import is committing no longer erases the other imported settings; a change to the same setting still applies after the import (#916).
- **Options reliability:** concurrent Save clicks are guarded (#194), and failures are reported when the worker is unreachable (#202). Stats count plain "allow" outcomes, and empty numeric fields fall back safely (#368). A successful import is reported as success even if the refresh afterwards fails (#828).
- **Messaging failures fail closed.** If creating a pending new-tab prompt fails, navigation stays blocked and a toast is still attempted. Failed popup mode or auto-dismiss saves re-sync the popup from stored state instead of showing unsaved values (#850).
- **Always-allow suggestions** skip pairs that are already allowlisted, count earlier "always allow" choices, and use a bounded cooldown map (#314, #381).
- **Allowlist migration** handles falsy and truthy-invalid legacy values and prototype-named site keys (#317, #808).
- **Corrupt or non-finite stored values** no longer skew scoring: adaptive thresholds, navigation-anomaly counters, domain-profile counters, redirector hop counts and element-context fields are validated on read (#372, #375, #793, #795, #800, #833, #835).
- **Navigation-anomaly and profile bookkeeping:** the anomaly score no longer lags one navigation behind or records a phantom burst after a storage failure, and stale domain profiles can no longer escape eviction (#189, #293, #296).
- **Hostile-page performance bounds:** capped regexes (ReDoS), title, image-signal, form, meta, script-text and form-action scans on the credential and snapshot paths, plus a capped blocked-action list with deduplicated pushState alerts (#193, #376, #403, #406, #407, #522, #789).
- **Mutation monitor:** nested shadow observers disconnect when an ancestor is removed, removed-node cleanup and shadow-root discovery continue past the alert cap, and form-action and iframe URLs resolve against the document base URL (#405, #412, #526, #844).
- **Build-time data fails closed** on empty or malformed public-suffix, bloom-filter or top-sites inputs, and the generated outputs are deterministic and line-ending-safe (#261, #329, #330, #331, #335, #336, #337, #338, #505).
- **Reputation code (research build only):** degenerate or oversized filter parameters are rejected (#291, #318, #806, #862).
- **Clicking a link's own child** (text in a `<span>`, an `<h3>` title or an icon) is scored as a click on the link. It no longer adds an intent-mismatch score that held ordinary cross-site links in Smart mode. See-through children that hide the link keep their concealment signals (#882).
- **Protection modes are validated on every read and import.** An unknown or non-string mode from an import or corrupt storage no longer makes the popup and Options show Off while Smart is enforced, and no longer crashes them (#875).
- **Protection Center reasons.** Real stored events, including credential reason codes and blocked new-tab prompts, now show readable reasons instead of raw codes (#878). Scores above 100, which the risk formula produces for the riskiest blocks, are shown as 100 instead of being dropped (#888).
- **Toast and journal tidy-ups:** rollback and ClickFix toasts show one Dismiss button, oversized legacy journal rows are re-capped once without rewriting already-bounded rows, and imported trusted domains keep valid hostnames only (#880).
- **Local journal reliability.** One failed read of the reset marker no longer blocks every later event-log write until the service worker restarts, and the prompt-outcome log is no longer rewritten on every worker start (#892).
- **Smaller fixes:** detached elements get opacity 1 instead of `NaN` (#854), and write-only persisted fields were dropped (#841). A replaced credential prompt no longer leaks its pending promise or restores focus too early (#122). `__proto__` lookups are guarded, `normalizeHost` strips every trailing dot (#165, #167, #170), and `SuiteSettingsPatch.credential.similarity` is a true partial (direct commit). Silent failures now log diagnostics (#156, #157, #168, #169).

### Security

- **Pages cannot operate NavSentinel's own controls.** Page-script clicks, key presses, Escape and backdrop clicks no longer activate or dismiss credential-prompt, navigation and rollback controls such as Allow, Proceed and Trust, and a synthetic Tab no longer moves focus between the credential prompt's actions. Real keyboard and assistive-technology input still works (#784, #827, #889). Page script can still call `.focus()` on an action through the prompt's open shadow root (issue #894, open).
- **Synthetic events grant no navigation authority.** Page-generated pointer and click events no longer allow navigations or popups in the service worker or the MAIN world (#464).
- **Child-frame authority.** A trusted click inside a child frame no longer grants tab-wide navigation allowance unless the frame declared a destination, either a link to another document or a form submit control. Such navigations fall through to the existing redirect rollback (#636). A child frame's form allowance applies only to the action of the clicked submit control (#649).
- **Allow-once is bound to the approved URL.** It is consumed only by a `window.open` of that exact URL, so another page-initiated open cannot use or burn it (#852).
- **An approved blocked form submit is refused if its destination changed.** When a blocked `form.submit()` or `requestSubmit()` is approved, including the automatic approval for an allowlisted destination, the form must still point at the approved URL, so changing `action` or `formaction` after the block no longer works (#897). A change made inside the page's own `submit` or `formdata` handler can still redirect it (issue #898, open).
- **Pending decisions** are bound to Chrome-derived tab, frame and document context, and only the latest decision for a context can be shown or used (#466, #711).
- **Credential submit hardening.** The prompt now assesses the submit button's `formaction`, catches disabled decoy fields and form-associated inputs, and re-checks the destination after the prompt and after the trust write. Analyzer exceptions no longer bypass the guard, and the one-shot bypass is scoped to its own re-dispatch (#263, #281, #342, #364).
- **`<base href>` can no longer disguise a credential destination.** Form actions, SRI resource URLs and the page-wide form scan now resolve against the document base URL, as the browser does (#776, #788, #823).
- **Upper-case attribute values no longer evade detection.** `type="PASSWORD"` fields, submit controls, `target` values and stylesheet `rel` tokens now match case-insensitively (#821, #823).
- **MAIN-world bridge hardening:** a challenge-response handshake before a port is accepted (issue #86), a generation counter so stale retries cannot close a live port (issue #90), an order-preserving outbound buffer with a handshake timeout (#185), and reserved queue slots so floods cannot crowd out rare signals (#384). Before the bridge is verified, clipboard receipts collapse to the latest command-like and the latest other receipt, so a clipboard flood cannot crowd out the fake-verification warning (#599). MAIN-world code no longer exposes the extension ID (#85), MAIN-world patches resist bypass and fingerprinting (#79), protocol injection and `lastError` handling were fixed (#89), and rollback URLs and TTLs are validated (#88). The handshake proves possession of the port, not the isolated world's identity (issue #186, open): a page that races the handshake can switch the in-page guard off for itself, while the service-worker rollback and the isolated-world detectors keep running.
- **Bridge timing belongs to the receiver.** Clipboard, pushState, double-click and shadow-prompt correlation use the isolated world's receipt time, and MAIN-world timing uses a `Date.now` captured at start-up, so later page changes to `Date.now` cannot stretch those windows (#757). An inline script that runs before that capture can still replace it (issue #877, open).
- **Allowlist writes are serialized in the service worker** and ordered with import, reset and migration. Content scripts may only add or migrate entries, and remove, clear and replace require an extension page (#761).
- **Rollback cannot be dodged by a same-document URL rewrite:** staleness is judged against the committed URL, not a `pushState`-changed one (#856).
- **Hostile pages cannot blind detection.** Deeply nested shadow DOM no longer crashes the mutation monitor, and one throwing record or callback affects only itself (#814, #771).
- **ClickFix and iframe allowlists** match parsed hostnames instead of substrings, and a real CAPTCHA provider iframe must be rendered before it suppresses the ClickFix text signal (#210, #230, #386).
- **Trust lists trimmed:** three brand-alias and tracking-prefix entries whose ownership or registration could not be verified were removed (#529).
- **Local data minimisation:** the event-log `url` field is reduced to origin and path (#468), likely-secret path segments are redacted (#517), and prompt outcomes keep hostnames only (#518). These rules apply to new records, imports and exports, and existing data is migrated. Mutation-alert `extra.details` can still retain full URLs in this release (#902; fix proposed in #910).
- **Bounded local journal.** Event text and extras are capped on live appends and imports so a page cannot exhaust storage quota (#311, #830). Exports revalidate page sites to a canonical hostname or IP and omit anything else (#696).

### Removed

- **Visual similarity detection**, including its runtime, brand-template asset, viewport capture and scoring factor. It had only placeholder templates (#514; previously #109, #110, #111, #146, #172, #174, #187).
- **The placeholder `declarativeNetRequest` ruleset,** its "DNR backstop / Experimental hard blocklist" Options toggle and the related permissions. The two rules were localhost-scoped test rules and gave users no protection; the stored flag is dropped on upgrade (#528).
- **URL-reputation filtering from the release build.** The bloom filter and its data ship only in the unpacked `research-reputation` build (#509).
- **`Location.prototype.assign`/`replace` wrappers.** They never intercepted `location.assign()` or `location.replace()`, and the documentation now states the real interception boundary (#534).
- **The repository-local agent harness** (hooks, command floor and harness CI) was retired by owner decision (#501; earlier harness PRs #248, #438, #457, #467, #469, #472, #482, #486, #487, #492, #500).

## [0.4.0] - 2026-05-03

### Added
- DoubleClickjacking detection -- detects and blocks double-click hijack attacks
- ClickFix / fake CAPTCHA detection -- identifies clipboard-hijacking fake verification dialogs
- Local bloom filter URL reputation -- catches known-bad domains without network calls
- Page content fingerprinting -- detects brand/domain mismatches and phishing kit patterns
- OAuth consent flow monitoring -- tracks and flags suspicious OAuth redirect patterns
- Redirect chain correlation -- scores multi-hop redirect chains as a unit
- DOM mutation monitoring -- detects post-load overlay injection and form manipulation
- History.pushState gating -- flags suspicious URL manipulation after user gestures
- NRS scoring ceiling with diminishing returns above 100 points
- ClickFix scoring integration into NRS pipeline
- Bloom filter per-frame loading optimization (top-frame only, SW fallback for child frames)
- Smart defaults with allowlist suggestions after repeated allows
- Service worker state migration to chrome.storage.session for restart resilience
- jsdom test environment for ClickFix DOM tests
- Bloom filter size monitoring in CI (2MB cap)
- Issue templates for bug reports, feature requests, false positives, and security vulnerabilities
- Comprehensive Phase 2 gym fixtures and E2E tests (22 tests across 6 detection types)

### Changed
- NRS now applies diminishing returns for scores above 100
- Previously-allowed popups reduce NRS by 20 points

## [0.3.0] - 2026-05-02

### Added
- Navigation Risk Score (NRS) -- composite scoring layering CDS with navigation context
- Public Suffix List integration -- accurate registrable domain extraction for cloud-hosted domains
- Enhanced lookalike detection -- subdomain stuffing, visual homoglyphs, brand keyword matching
- CDS evasion hardening -- gradient scoring, composite escalation, no single-factor bypass
- False positive measurement infrastructure (Tranco top-200)
- Real-world phishing test corpus infrastructure (100 pages)
- CDS evasion red-team test suite
- Local prompt telemetry -- tracks allow/block/trust/dismiss outcomes locally
- Same-organization domain groups to suppress cross-site penalty for multi-domain ecosystems

## [0.2.0] - 2026-04-25

### Added
- Property tests for CDS scoring and state machine (fast-check)
- Wave 5 gym fixtures (RW-21 through RW-25) and stress test infrastructure
- Stress test lane in CI (nightly schedule)
- Recovered 13 missing Wave 2-4 E2E tests

### Changed
- Archived stale planning documents (Execution_Tracker, Implementation_Roadmap)
- Cleaned up stale remote branches

## [0.1.0] - 2026-03-01

### Added
- Initial release with navigation intent firewall
- Click Deception Score (CDS) -- 9-factor composite scoring for overlay/clickjacking detection
- Credential submission guardrails -- domain trust, risk scoring, paste warnings
- Allowlist system with per-source-destination entries
- Debug overlay for development
- Gym test fixtures for deterministic local testing
- E2E test suite with Playwright
