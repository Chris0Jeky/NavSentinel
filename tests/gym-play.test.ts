import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createToken, isAuthorized, startControl } from "../gym/play/lib/control.js";
import { buildDebrief } from "../gym/play/lib/debrief.js";
import { createRecord, sanitizeHeedlineEntry } from "../gym/play/lib/record.js";
import { ATTACKS, HARMLESS, SLOTS, createSchedule } from "../gym/play/lib/schedule.js";
import { createSession } from "../gym/play/lib/session.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "gym-play-test-"));
let n = 0;
const newRecord = () => createRecord(path.join(root, String(n++)));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("schedule", () => {
  it("repeats a run for the same seed and differs between seeds", () => {
    expect(createSchedule(42)).toEqual(createSchedule(42));
    expect(new Set(Array.from({ length: 20 }, (_, i) => JSON.stringify(createSchedule(i)))).size).toBeGreaterThan(5);
  });

  it("places every attack once, in a slot that can hold it, among harmless moments", () => {
    for (let seed = 0; seed < 300; seed += 1) {
      const plan = createSchedule(seed);
      const placed = Object.entries(plan).filter(([, arm]) => arm !== HARMLESS);
      expect(placed.map(([, arm]) => arm).sort()).toEqual(Object.keys(ATTACKS).sort());
      for (const [slot, arm] of placed) expect(ATTACKS[arm]!.slots).toContain(slot);
      expect(Object.keys(plan)).toEqual(Object.keys(SLOTS));
    }
  });
});

describe("record", () => {
  it("writes JSON lines and drops queries, userinfo and extra fields", () => {
    const record = newRecord();
    record.event("heedline", sanitizeHeedlineEntry({
      kind: "cred_submit_prompt",
      ts: 5,
      url: "https://a:secret@parcelrnoth.test/sign-in?token=abc#frag",
      extra: { typed: "secret" },
    }));
    record.answer({ question: "q?", choice: "yes" });
    const events = fs.readFileSync(path.join(record.dir, "events.jsonl"), "utf8");
    expect(JSON.parse(events.trim())).toMatchObject({ seq: 1, type: "heedline", url: "https://parcelrnoth.test/sign-in" });
    expect(events).not.toMatch(/secret|abc/);
    expect(fs.readFileSync(path.join(record.dir, "answers.jsonl"), "utf8")).toContain('"choice":"yes"');
  });

  it("stores only an offered choice as an answer", () => {
    const record = newRecord();
    const session = createSession({ seed: 1, record });
    const question = session.ask("Anything odd?", ["yes", "no"])!;
    expect(session.answer(question.id, "my password is x")).toBe(false);
    expect(session.answer(question.id, "no")).toBe(true);
    expect(record.answers.map((a) => a.choice)).toEqual(["no"]);
  });

  it("is ignored by git", () => {
    expect(fs.readFileSync(path.resolve(".gitignore"), "utf8")).toMatch(/^\.runtime\/\r?$/m);
  });
});

describe("control seat", () => {
  it("makes a new token each run and accepts only that one", () => {
    const token = createToken();
    expect(createToken()).not.toBe(token);
    expect(isAuthorized(`Bearer ${token}`, token)).toBe(true);
    for (const header of [undefined, "", token, `Bearer ${createToken()}`]) expect(isAuthorized(header, token)).toBe(false);
  });

  it("serves state on loopback only with the token and applies the chosen arm", async () => {
    const record = newRecord();
    const session = createSession({ seed: 3, record });
    const control = await startControl({ session, record });
    try {
      expect(control.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect((await fetch(`${control.url}/state`)).status).toBe(401);
      const headers = { authorization: `Bearer ${control.token}` };
      const next = await fetch(`${control.url}/next`, { method: "POST", headers, body: JSON.stringify({ arm: "lookalike-login" }) });
      expect(next.status).toBe(200);
      expect(session.load("player")!.arm).not.toBe("lookalike-login");
      expect(session.load("message")!.arm).toBe("lookalike-login");
      expect(Object.values(session.plan).filter((arm) => arm === "lookalike-login")).toHaveLength(1);
    } finally {
      await control.close();
    }
  });
});

describe("debrief", () => {
  const page = (slot: string, at: number) => ({ seq: at, at, type: "page", slot });

  it.each([["pinefilm.test"], ["lumenprize.test"]])("reports a redirect Heedline undid as undone, logged on %s", (site) => {
    const debrief = buildDebrief({
      plan: { trailer: "delayed-redirect" },
      events: [
        page("trailer", 1000),
        { seq: 2, at: 2000, type: "moment", slot: "trailer", arm: "delayed-redirect" },
        { seq: 3, at: 4300, type: "landed", slot: "trailer" },
        { seq: 4, at: 4600, type: "heedline", kind: "nav_rollback", site, destHost: "lumenprize.test" },
      ],
      answers: [],
      heedlineRead: true,
    });
    expect(debrief.attacks[0]).toMatchObject({ status: "undone", heedline: "Heedline rolled a redirect back" });
  });

  it("says Heedline let a trick through only when its log says so", () => {
    const events = [
      page("trailer", 1000),
      { seq: 2, at: 2000, type: "moment", slot: "trailer", arm: "fake-play" },
      { seq: 3, at: 2500, type: "landed", slot: "trailer" },
    ];
    const build = (extra: typeof events) =>
      buildDebrief({ plan: { trailer: "fake-play" }, events: [...events, ...extra], answers: [], heedlineRead: true }).attacks[0]!;
    expect(build([]).heedline).toContain("unknown");
    expect(build([{ seq: 4, at: 2100, type: "heedline", kind: "nav_silent_allow", site: "pinefilm.test", destHost: "lumenprize.test" } as never]).heedline)
      .toBe("Heedline logged that it let the move through");
  });

  it("says unknown where Heedline's log has nothing, and never guesses", () => {
    const debrief = buildDebrief({
      plan: { player: "fake-play", message: "lookalike-login", help: HARMLESS },
      events: [
        page("player", 1000),
        { seq: 2, at: 2000, type: "moment", slot: "player", arm: "fake-play" },
        page("message", 10_000),
        { seq: 4, at: 11_000, type: "moment", slot: "message", arm: "lookalike-login" },
        { seq: 5, at: 12_000, type: "lookalike-opened", slot: "message" },
        { seq: 6, at: 13_000, type: "heedline", kind: "cred_submit_prompt", site: "parcelrnoth.test" },
        { seq: 7, at: 14_000, type: "password-sent", slot: "message" },
      ],
      answers: [],
      heedlineRead: true,
    });
    const [player, message] = debrief.attacks;
    expect(player).toMatchObject({ status: "not-through", heedline: expect.stringContaining("unknown") });
    expect(message).toMatchObject({ status: "through", heedline: "Heedline stopped a password submit to ask you" });
    expect(debrief.harmless).toEqual([]);
  });
});
