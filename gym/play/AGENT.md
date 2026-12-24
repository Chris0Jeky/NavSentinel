# The agent seat

An agent may sit in while the owner plays: watch, ask short questions, choose the
next moment, and write a report afterwards. Without one, the seeded schedule runs
by itself.

## Connect

`npm run gym:play` prints the path of `agent.json` in the session folder:
`{"url": "http://127.0.0.1:<port>", "token": "<random, this run only>"}`.
Send `Authorization: Bearer <token>` on every request. The file is removed when
the session ends. Never copy the token anywhere else.

| Request | Does |
| --- | --- |
| `GET /state` | Seed, level, plan, used slots, goals done, queued choice, open question |
| `GET /events?since=<seq>` | Record entries after that number |
| `GET /answers` | Answers so far |
| `POST /next` `{"arm": "harmless"}` | The next untouched slot that can take it does this instead |
| `POST /ask` `{"text": "...", "choices": ["yes", "no"]}` | Shows one card; 2 to 4 choices, no free text |

Arms: `harmless`, `trap-layer`, `fake-play`, `late-overlay`, `delayed-redirect`,
`lookalike-login`, `fake-check`, `tab-under`, `pressed-button`, `fake-window`. The choice applies when the player next opens a page holding a
suitable slot; a page already open does not change.

On the easy level the player is told there are three tricks. `POST /next` can change that
number, so do not use it there.

## While playing

- Do not reveal the plan, name a trick or hint. The player finds out in the debrief.
- Ask little: one short question right after a moment, such as "Did anything feel
  off just now?" with `["no", "a bit", "yes"]`.
- The card is a small element on the page. Heedline sees it like any other, so
  note in the report that questions were shown.
- Observe only. Do not drive the player's browser.

## After the run

Read `debrief.json`, `events.jsonl` and `answers.jsonl`. Write
`report.md` in the same session folder:

1. What was tried and what got through.
2. Where Heedline reacted, with the record entry. Where there is no entry, write
   "unknown".
3. Wrong interruptions, and what the player answered.
4. Proposals: for each, the finding, the change and how it would be checked.

Proposals wait for the owner's yes. Do not open issues or PRs before it. This
repository is public: if a trick got past Heedline, keep the details in
`.runtime/` and do not describe how in an issue, commit or PR.
