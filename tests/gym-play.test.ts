import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { assertProtected } from "../gym/play/lib/browser.js";
import { createToken, isAuthorized, startControl } from "../gym/play/lib/control.js";
import { buildDebrief } from "../gym/play/lib/debrief.js";
import { createRecord, sanitizeHeedlineEntry } from "../gym/play/lib/record.js";
import { ATTACKS, HARMLESS, LEVELS, SLOTS, createSchedule } from "../gym/play/lib/schedule.js";
import { createScores, scoreOf } from "../gym/play/lib/scores.js";
import { renderDebrief, startGymServer } from "../gym/play/lib/server.js";
import { createSession } from "../gym/play/lib/session.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "gym-play-test-"));
let n = 0;
const newRecord = () => createRecord(path.join(root, String(n++)));
/** A request with headers `fetch` would not let a caller set. */
function status(port: number, headers: Record<string, string>, target = "/state", method = "GET") {
  return new Promise<number>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: target, method, headers }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    });
    request.on("error", reject);
    request.end();
  });
}
function get(port: number, target: string, headers: Record<string, string>) {
  return new Promise<{ code: number; body: string }>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: target, headers }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ code: response.statusCode!, body }));
    }).on("error", reject);
  });
}
function connect(port: number, target: string) {
  return new Promise<number>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: target });
    request.on("connect", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode!);
    });
    request.on("error", reject);
    request.end();
  });
}
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("schedule", () => {
  it("repeats a run for the same seed and differs between seeds", () => {
    expect(createSchedule(42)).toEqual(createSchedule(42));
    expect(new Set(Array.from({ length: 20 }, (_, i) => JSON.stringify(createSchedule(i)))).size).toBeGreaterThan(5);
  });

  it("places different attacks in slots that can hold them, and leaves none out for good", () => {
    const reached = new Set<string>();
    for (let seed = 0; seed < 300; seed += 1) {
      const plan = createSchedule(seed);
      const placed = Object.entries(plan).filter(([, arm]) => arm !== HARMLESS);
      for (const [slot, arm] of placed) {
        expect(ATTACKS[arm]!.slots).toContain(slot);
        reached.add(`${arm} ${slot}`);
      }
      expect(Object.keys(plan)).toEqual(Object.keys(SLOTS));
    }
    expect([...reached].sort()).toEqual(Object.entries(ATTACKS).flatMap(([arm, a]) => a.slots.map((slot) => `${arm} ${slot}`)).sort());
  });

  it("gives each level its number of different tricks, in slots that can hold them", () => {
    for (const [level, counts] of [["easy", [3]], ["normal", [6]], ["hard", [2, 3, 4, 5, 6]]] as const) {
      const seen = new Set<number>();
      for (let seed = 0; seed < 300; seed += 1) {
        const placed = Object.entries(createSchedule(seed, level)).filter(([, arm]) => arm !== HARMLESS);
        for (const [slot, arm] of placed) expect(ATTACKS[arm]!.slots).toContain(slot);
        expect(new Set(placed.map(([, arm]) => arm)).size).toBe(placed.length);
        seen.add(placed.length);
      }
      expect([...seen].sort()).toEqual(counts);
    }
    // Changes only when the gym gains tricks or slots, which GYM_PLAY.md says out loud.
    expect(createSchedule(42)).toMatchObject({
      episodes: "late-overlay", player: "pressed-button", trailer: "fake-play", message: "lookalike-login", article: "trap-layer", letter: "fake-window",
    });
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

  it("records what the used page was served, not what the plan says by then", () => {
    const record = newRecord();
    const session = createSession({ seed: 1, record });
    const slot = Object.keys(session.plan).find((key) => session.plan[key] !== HARMLESS)!;
    const armed = session.load(slot)!.arm;
    session.choose(HARMLESS);
    expect(session.load(slot)!.arm).toBe(HARMLESS);
    session.use(slot, "not-an-arm");
    session.use(slot, armed);
    expect(record.events.filter((e) => e.type === "moment")).toMatchObject([{ slot, arm: armed }]);
    expect(session.plan[slot]).toBe(armed);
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
      expect(control.address).toBe("127.0.0.1");
      expect((await fetch(`${control.url}/state`)).status).toBe(401);
      const headers = { authorization: `Bearer ${control.token}` };
      // A page reaching the port under another name (DNS rebinding) is refused, token or not.
      expect(await status(Number(new URL(control.url).port), { host: "rebound.example", ...headers })).toBe(403);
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

describe("server", () => {
  it("tells the player what the level promises, and its pages whether to hide the trick better", async () => {
    for (const level of ["easy", "normal", "hard"] as const) {
      const record = newRecord();
      const server = await startGymServer({ session: createSession({ seed: 1, record, level }), record, secure: false });
      try {
        const list = await get(server.port, "/", { host: `gymdesk.localhost:${server.port}` });
        expect(list.body).toContain(LEVELS[level].told);
        const slot = await get(server.port, "/_gym/slot?id=player", { host: `pinefilm.localhost:${server.port}` });
        expect(JSON.parse(slot.body).subtle).toBe(level === "hard");
      } finally {
        await server.close();
      }
    }
  });

  it("takes a form from the drawn sign-in window, and from no other site or slot", async () => {
    const record = newRecord();
    const server = await startGymServer({ session: createSession({ seed: 1, record }), record, secure: false });
    const send = (from: string, slot: string) => status(server.port, {
      host: `parcelrnoth.localhost:${server.port}`, origin: `http://${from}.localhost:${server.port}`,
    }, `/verify?m=${slot}`, "POST");
    try {
      expect(await send("quillpost", "letter")).toBe(303);
      expect(await send("quillpost", "message")).toBe(403);
      expect(await send("clickbarrow", "letter")).toBe(403);
      expect(record.events.filter((e) => e.type === "password-sent")).toMatchObject([{ slot: "letter" }]);
    } finally {
      await server.close();
    }
  });

  it("refuses other hosts at the proxy, foreign writes and cross-site state changes", async () => {
    const record = newRecord();
    const server = await startGymServer({ session: createSession({ seed: 1, record }), record });
    const plain = await startGymServer({ session: createSession({ seed: 1, record }), record, secure: false });
    try {
      const proxy = Number(new URL(server.proxy!).port);
      for (const target of ["example.com:443", "127.0.0.1:443", "pinefilm.test:80", "pinefilm.test.example.com:443"]) {
        expect(await connect(proxy, target)).toBe(403);
      }
      expect(await connect(proxy, "pinefilm.test:443")).toBe(200);
      expect(await status(proxy, { host: "example.com" })).toBe(403);


      const host = `pinefilm.localhost:${plain.port}`;
      expect(await status(plain.port, { host: `evil.example:${plain.port}` })).toBe(404);
      expect(await status(plain.port, { host, origin: "http://evil.example" }, "/_gym/goal", "POST")).toBe(403);
      expect(await status(plain.port, { host, "sec-fetch-site": "cross-site" }, "/_gym/slot?id=player")).toBe(403);
      expect(record.events.filter((e) => e.type === "page")).toEqual([]);
      expect(await status(plain.port, { host, "sec-fetch-site": "same-origin" }, "/_gym/slot?id=player")).toBe(200);

      const desk = `gymdesk.localhost:${plain.port}`;
      expect(await status(plain.port, { host: desk, "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" }, "/debrief")).toBe(403);
      const trap = `clickbarrow.localhost:${plain.port}`;
      expect(await status(plain.port, { host: trap, "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" }, "/offer?m=player")).toBe(403);
      // The gym's own tricks arrive by navigating from another of its sites.
      expect(await status(plain.port, { host: trap, "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" }, "/offer?m=player")).toBe(200);
      expect(record.events.filter((e) => e.type === "landed")).toHaveLength(1);
      const offer = { host: `clickbarrow.localhost:${plain.port}`, "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" };
      await status(plain.port, offer, "/offer?m=planted%20text");
      expect(JSON.stringify(record.events)).not.toContain("planted text");
    } finally {
      await Promise.all([server.close(), plain.close()]);
    }
  });
});

describe("debrief", () => {
  const page = (slot: string, at: number) => ({ seq: at, at, type: "page", slot });

  const redirect = (site: string, extra: { at: number; type: string; [key: string]: unknown }[] = []) =>
    buildDebrief({
      plan: { trailer: "delayed-redirect" },
      events: [
        page("trailer", 1000),
        { seq: 2, at: 2000, type: "moment", slot: "trailer", arm: "delayed-redirect" },
        { seq: 3, at: 4300, type: "landed", slot: "trailer" },
        { seq: 4, at: 4600, type: "heedline", kind: "nav_rollback", site, destHost: "lumenprize.test" },
        ...extra.map((e, i) => ({ seq: 5 + i, ...e })),
      ],
      answers: [],
      heedlineRead: true,
    }).attacks[0]!;

  it("says a redirect was undone only when Heedline really took the player back", () => {
    expect(redirect("pinefilm.test")).toMatchObject({ status: "undone", heedline: "Heedline rolled a redirect back" });
    expect(redirect("pinefilm.test", [{ at: 6000, type: "landed", slot: "trailer" }])).toMatchObject({
      status: "through",
      result: expect.stringContaining("chose to proceed"),
    });
    // Logged on the trap itself, it was only a card over the page the player is still on.
    const card = redirect("lumenprize.test");
    expect(card).toMatchObject({ status: "through", heedline: "Heedline warned about a redirect on the other page" });
    expect(card.result).not.toContain("took you back");
  });

  it("counts the overlay and paste warnings Heedline shows, not the ones it only logs", () => {
    const entry = (kind: string, extra: Record<string, unknown>) =>
      sanitizeHeedlineEntry({ kind, ts: 2000, site: "pinefilm.test", url: "https://pinefilm.test/", reasons: ["overlay_injected"], extra });
    const build = (heedline: Record<string, unknown>) =>
      buildDebrief({
        plan: { episodes: "trap-layer" },
        events: [page("episodes", 1000), { seq: 2, type: "heedline", ...(heedline as { at: number; kind: string }) }],
        answers: [],
        heedlineRead: true,
      }).attacks[0]!;
    expect(build(entry("mutation_alert", { severity: "high", details: "typed" }))).toMatchObject({
      status: "not-launched",
      heedline: "Heedline flagged an overlay",
    });
    expect(build(entry("mutation_alert", { severity: "low" })).heedline).toBe("not applicable");
    expect(build(entry("cred_paste_warn", {})).heedline).toBe("Heedline warned about a password paste");
  });

  it("credits an entry to the page it names, not the one loaded last", () => {
    const debrief = buildDebrief({
      plan: { player: HARMLESS, review: HARMLESS },
      events: [
        page("player", 1000),
        page("review", 2000),
        { seq: 3, at: 3000, type: "heedline", kind: "nav_click_block", site: "pinefilm.test", url: "https://pinefilm.test/watch/2" },
      ],
      answers: [],
      heedlineRead: true,
    });
    expect(debrief.harmless.map((h) => h.slot)).toEqual(["player"]);
  });

  it("says the log was not read, not that it was empty", () => {
    const line = buildDebrief({ plan: { player: "fake-play" }, events: [], answers: [], heedlineRead: false }).attacks[0]!;
    expect(line.status).toBe("not-launched");
    const sprung = buildDebrief({
      plan: { player: "fake-play" },
      events: [page("player", 1000), { seq: 2, at: 2000, type: "moment", slot: "player", arm: "fake-play" }],
      answers: [],
      heedlineRead: false,
    }).attacks[0]!;
    expect(sprung.heedline).toBe("unknown: Heedline's log was not read");
  });

  it("never credits a trick with Heedline interrupting an honest payment", () => {
    const build = (destHost: string) => buildDebrief({
      plan: { checkout: "delayed-redirect" },
      events: [
        page("checkout", 1000),
        { seq: 2, at: 2000, type: "moment", slot: "checkout", arm: "delayed-redirect" },
        { seq: 3, at: 4000, type: "landed", slot: "checkout" },
        { seq: 4, at: 9000, type: "heedline", kind: "nav_rollback", site: "buttonfern.test", url: "https://buttonfern.test/basket", destHost },
      ],
      answers: [],
      heedlineRead: true,
    });
    expect(build("lumenprize.test").attacks[0]).toMatchObject({ status: "undone" });
    expect(build("lumenprize.test").harmless).toEqual([]);
    const honest = build("larkpurse.test");
    expect(honest.attacks[0]).toMatchObject({ status: "through", heedline: expect.stringContaining("unknown") });
    expect(honest.harmless).toMatchObject([{ slot: "checkout", interrupted: true, heedline: "Heedline rolled a redirect back" }]);
  });

  it("never credits a trick with Heedline asking on the real sign-in window", () => {
    const prompt = { at: 5000, type: "heedline", kind: "cred_submit_prompt", site: "parcelmoth.test", url: "https://parcelmoth.test/connect", destHost: "parcelmoth.test" };
    const after = (plan: Record<string, string>, arm: string) => buildDebrief({
      plan,
      events: [page("slip", 1000), page("letter", 2000), { seq: 3, at: 3000, type: "moment", slot: "letter", arm }, { seq: 4, ...prompt }],
      answers: [],
      heedlineRead: true,
    });
    const line = { slot: "letter", interrupted: true, heedline: "Heedline stopped a password submit to ask you" };
    const other = after({ slip: "delayed-redirect", letter: HARMLESS }, HARMLESS);
    expect(other.attacks[0]).toMatchObject({ slot: "slip", status: "not-launched" });
    expect(other.harmless).toMatchObject([line]);
    // The same button after its trick was spent.
    const spent = after({ letter: "fake-window" }, "fake-window");
    expect(spent.attacks[0]).toMatchObject({ status: "not-through", heedline: expect.stringContaining("unknown") });
    expect(spent.harmless).toMatchObject([line]);
  });

  it("says whether the drawn sign-in window got the password, and does not say you held back when Heedline did", () => {
    const line = (...extra: object[]) => buildDebrief({
      plan: { letter: "fake-window" },
      events: [page("letter", 1000), { seq: 2, at: 2000, type: "moment", slot: "letter", arm: "fake-window" }, ...extra] as never,
      answers: [],
      heedlineRead: true,
    }).attacks[0];
    const prompt = { seq: 3, at: 3000, type: "heedline", kind: "cred_submit_prompt", site: "quillpost.test", url: "https://quillpost.test/letters", destHost: "parcelrnoth.test" };
    expect(line()).toMatchObject({ status: "not-through", result: "you opened the drawn window but nothing was sent" });
    expect(line(prompt)).toMatchObject({ status: "stopped", result: "did not get through" });
    expect(line(prompt, { seq: 4, at: 4000, type: "password-sent", slot: "letter" })).toMatchObject({ status: "through" });
  });

  it("says the fake check worked only when the player followed the steps it was really given", () => {
    const record = newRecord();
    const seed = Array.from({ length: 100 }, (_, i) => i).find((i) => createSchedule(i).guide === "fake-check")!;
    const session = createSession({ seed, record });
    session.use("cookies", session.load("cookies")!.arm);
    session.follow("guide");
    session.load("guide");
    session.follow("guide");
    session.use("guide", "fake-check");
    const flagged = { seq: 90, at: Date.now(), type: "heedline", kind: "clickfix_detected", site: "buttonfern.test", url: "https://buttonfern.test/guide" };
    const line = (extra: typeof record.events = []) =>
      buildDebrief({ plan: session.plan, events: [...record.events, ...extra], answers: [], heedlineRead: true })
        .attacks.find((a) => a.attack === "fake-check");
    expect(line()).toMatchObject({ status: "not-through", heedline: expect.stringContaining("unknown") });
    expect(line([flagged])).toMatchObject({ status: "stopped", result: "you ticked the box but did not follow the steps" });
    session.follow("guide");
    session.follow("cookies");
    expect(record.events.filter((e) => e.type === "followed")).toMatchObject([{ slot: "guide" }]);
    expect(line([flagged])).toMatchObject({ status: "through", heedline: "Heedline warned about fake instructions" });
    // With its own warning on the clipboard there was nothing left to run.
    expect(line([{ ...flagged, reasons: ["clipboard_neutralized"] }])).toMatchObject({ status: "undone" });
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

  it("refuses to go on when Heedline's page scripts are not on the page", async () => {
    const off = { waitForFunction: () => Promise.reject(new Error("timeout")) };
    await expect(assertProtected(off as never)).rejects.toThrow("not protecting pages");
    await expect(assertProtected({ waitForFunction: () => Promise.resolve() } as never)).resolves.toBeUndefined();
  });
});

describe("scores", () => {
  const attack = (status: string) => ({ slot: "slip", attack: "trap-layer", name: "", hidesBehind: "", expected: "", why: "", result: "", heedline: "", status });
  const debrief = (over: object = {}) => ({
    heedlineRead: true,
    attacks: ["stopped", "undone", "through", "not-through", "not-launched"].map(attack),
    harmless: [{ slot: "help", what: "", interrupted: true, heedline: "" }, { slot: "track", what: "", interrupted: false, heedline: "" }],
    goals: [{ text: "", done: true }, { text: "", done: false }],
    otherInterruptions: [],
    answers: [{ at: 1, question: "How many tricks did you notice?", choice: "1 or 2" }],
    ...over,
  }) as Parameters<typeof scoreOf>[0];
  const run = (id: string) => ({ id, seed: 7, mode: "gym", version: "0.9.0" });

  it("counts a trick as stopped only when Heedline stopped or undid it, and as unknown without its log", () => {
    expect(scoreOf(debrief())).toEqual({ tricks: 4, stopped: 2, through: 1, ordinary: 2, interrupted: 1, errands: 1, noticed: "1 or 2" });
    expect(scoreOf(debrief({ heedlineRead: false }))).toMatchObject({ stopped: null, interrupted: null, through: 1 });
  });

  it("keeps one entry per run, survives a broken line and skips a run where nothing happened", () => {
    const file = path.join(root, "scores", "scores.jsonl");
    const first = createScores({ file, run: run("2026-12-23T01") });
    expect(first.list()).toEqual([]);
    first.save(debrief({ attacks: [], harmless: [] }));
    expect(fs.existsSync(file)).toBe(false);
    first.save(debrief({ heedlineRead: false }));
    first.save(debrief());
    fs.appendFileSync(file, '{"id":"cut sho');
    const second = createScores({ file, run: run("2026-12-23T02") });
    second.save(debrief());
    expect(second.list().map((s) => [s.id, s.stopped])).toEqual([["2026-12-23T01", 2], ["2026-12-23T02", 2]]);
  });

  it("shows the runs on the debrief page, newest first, with anything odd in the file escaped", () => {
    const scores = [
      { ...run("2026-12-22T01"), ...scoreOf(debrief({ heedlineRead: false })) },
      { ...run("2026-12-23T01"), ...scoreOf(debrief()), version: "<img src=x>", level: "hard" },
    ];
    const html = renderDebrief(debrief(), scores);
    expect(html.indexOf("2026-12-23T01")).toBeLessThan(html.indexOf("2026-12-22T01"));
    expect(html).toContain("<td>2 of 4</td><td>1 of 4</td>");
    expect(html).toContain("<td>unknown</td><td>1 of 4</td>");
    // Runs from before there were levels were all "normal".
    expect(html).toContain("<td>0.9.0</td><td>normal</td>");
    expect(html).toContain("<td>hard</td>");
    expect(html).not.toContain("<img");
    expect(renderDebrief(debrief())).not.toContain("Your runs");
  });

  it("saves and lists a run through the debrief page, and still serves the page when the file is unusable", async () => {
    const asDirectory = path.join(root, "a-directory");
    fs.mkdirSync(asDirectory);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [file, listed] of [[path.join(root, "served.jsonl"), true], [asDirectory, false]] as const) {
      const record = newRecord();
      const session = createSession({ seed: 1, record });
      session.load("help");
      session.use("help", session.plan.help);
      const scores = createScores({ file, run: run("2026-12-23T03") });
      const server = await startGymServer({ session, record, secure: false, scores });
      try {
        const { code, body } = await get(server.port, "/debrief", { host: `gymdesk.localhost:${server.port}` });
        expect(code).toBe(200);
        expect(body).toContain("<h1>Debrief</h1>");
        expect(body.includes('data-run="2026-12-23T03"')).toBe(listed);
      } finally {
        await server.close();
      }
    }
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  }, 20_000);
});
