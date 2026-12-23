/**
 * Turns the record into the debrief. Heedline is only said to have reacted when
 * its event log holds an entry; where it holds none, the answer is "unknown".
 */
import { ATTACKS, GOALS, HARMLESS, SLOTS } from "./schedule.js";

/** Event-log kinds that put something in front of the player. */
export const INTERRUPTING = Object.freeze({
  nav_blank_prompt: "asked about a new tab",
  nav_click_block: "blocked a click",
  nav_rollback: "rolled a redirect back",
  cred_submit_prompt: "stopped a password submit to ask you",
  clickfix_detected: "warned about fake instructions",
  dblclickjack_detected: "flagged a double-click trick",
  nav_reputation_late_warn: "warned about the destination",
  pushstate_abuse: "flagged address-bar rewriting",
  fullscreen_locker_exit: "left a full-screen lock",
  mutation_alert: "flagged an overlay",
  cred_paste_warn: "warned about a password paste",
});

const UNKNOWN = "unknown: Heedline's log has no entry for this";
const NOT_READ = "unknown: Heedline's log was not read";

/** Hosts only an attack sends you to. */
const TRAP_SITES = ["parcelrnoth.", "clickbarrow.", "lumenprize."];
const onTrap = (host) => TRAP_SITES.some((prefix) => String(host ?? "").startsWith(prefix));
const siteOf = (entry) => entry.pageSite ?? entry.site ?? "";

/** Kinds that only say something: they do not show that the player clicked. */
const WARNINGS = new Set(["mutation_alert", "cred_paste_warn"]);

/** Whether this entry put something in front of the player. */
function isLoud(entry) {
  // Heedline logs every overlay it notices; it shows a card only for these.
  if (entry.kind === "mutation_alert") {
    return entry.overlayHidden === true || (entry.severity === "high" && String(entry.reasons?.[0]).startsWith("overlay_"));
  }
  return Object.hasOwn(INTERRUPTING, entry.kind);
}

/** A rollback logged on the attack's own page is only a card: the player is still there. */
const tookBack = (entry) => entry.kind === "nav_rollback" && !onTrap(siteOf(entry));
/** Took the player back from one of the gym's honest sites: never this trick's doing. */
const falseRollback = (entry) => entry.kind === "nav_rollback" && Boolean(entry.destHost) && !onTrap(entry.destHost);
/** The newspaper's real sign-in window: a page of the parcel site that belongs to the "letter" slot. */
const onRealSignIn = (entry) => siteOf(entry).startsWith("parcelmoth.") && /^https?:\/\/parcelmoth\.[^/]+\/connect$/.test(entry.url ?? "");
const phrase = (entry) =>
  entry.kind === "nav_rollback" && !tookBack(entry) ? "warned about a redirect on the other page" : INTERRUPTING[entry.kind];
const describe = (entries) => [...new Set(entries.map(phrase))].join(", ");

/**
 * Which slot each Heedline entry belongs to: the slot its address names, else
 * the slot of the page it was logged on, else the latest one on that site.
 */
function attribute(events) {
  const seen = events.filter((e) => e.type === "page" || e.type === "moment");
  const attacks = events.filter((e) => e.type === "moment" && e.arm !== HARMLESS);
  const bySlot = {};
  const other = [];
  for (const entry of events.filter((e) => e.type === "heedline")) {
    const site = siteOf(entry);
    let path = null;
    try {
      const url = new URL(entry.url);
      if (url.hostname.startsWith(`${site.split(".")[0]}.`)) path = url.pathname;
    } catch {
      // Some entries carry no address.
    }
    // A second of slack for the two clocks' rounding.
    const latest = (list, fits) => list.filter((e) => e.at <= entry.at + 1000 && fits(SLOTS[e.slot])).at(-1)?.slot;
    const onSite = (slot) => site.startsWith(`${slot.site}.`);
    const slot = entry.moment
      ?? (onRealSignIn(entry) ? "letter" : undefined)
      // A trap is only reached from an attack, whatever page logged it.
      ?? (onTrap(site) || onTrap(entry.destHost)
        ? latest(attacks, () => true)
        : latest(seen, (s) => onSite(s) && s.path === path) ?? latest(seen, onSite));
    if (slot) (bySlot[slot] ??= []).push(entry);
    else other.push(entry);
  }
  return { bySlot, other };
}

/** What shows that a trick worked. The default is that its page loaded. */
const SUCCESS = {
  "lookalike-login": { event: "password-sent", through: "got through: the form was sent to the lookalike site" },
  "fake-window": { event: "password-sent", through: "got through: the form was sent to the lookalike site", unsent: "you opened the drawn window but nothing was sent" },
  "fake-check": { event: "followed", through: "got through: you said you had followed the steps", refused: "you ticked the box but did not follow the steps" },
};

function attackLine(slot, arm, events, entries, heedlineRead) {
  const loud = entries.filter(isLoud);
  const lookalike = arm === "lookalike-login";
  const success = SUCCESS[arm];
  const arrivals = events.filter((e) => e.slot === slot && e.type === (success?.event ?? "landed"));
  const seen = lookalike && events.some((e) => e.slot === slot && e.type === "lookalike-opened");
  const sprung = events.some((e) => e.type === "moment" && e.slot === slot);
  // A logged "let through" is a record too, and is not the same as no record.
  const allowed = entries.some((e) => e.kind === "nav_silent_allow" && onTrap(e.destHost));
  const heedline = loud.length
    ? `Heedline ${describe(loud)}`
    : allowed ? "Heedline logged that it let the move through" : heedlineRead ? UNKNOWN : NOT_READ;
  const back = success ? undefined : loud.filter(tookBack).at(-1);
  if (arrivals.length && back) {
    // Choosing "Proceed" on the card loads the other page a second time.
    return arrivals.some((e) => e.at > back.at)
      ? { status: "through", result: "got through: Heedline took you back, then you chose to proceed", heedline }
      : { status: "undone", result: "the other page started to load, then Heedline took you back", heedline };
  }
  // Heedline logs this when it put its own warning on the clipboard: nothing was left to run.
  if (arrivals.length && arm === "fake-check" && entries.some((e) => e.reasons?.includes("clipboard_neutralized"))) {
    return { status: "undone", result: "you said you had followed the steps, but Heedline had already replaced the copied line", heedline };
  }
  if (arrivals.length) {
    return { status: "through", result: success?.through ?? "got through: the other page loaded", heedline };
  }
  // A blocked click may never reach the page, so an entry can be the only trace of it.
  if (!sprung && loud.every((e) => WARNINGS.has(e.kind))) {
    return { status: "not-launched", result: "never launched", heedline: loud.length ? heedline : "not applicable" };
  }
  if (loud.length) return { status: "stopped", result: success?.refused ?? "did not get through", heedline };
  return {
    status: "not-through",
    result: seen ? "you opened the lookalike page but sent nothing" : success?.unsent ?? success?.refused ?? "did not get through",
    heedline,
  };
}

export function buildDebrief({ plan, events, answers, heedlineRead }) {
  const { bySlot, other } = attribute(events);
  const attacks = [];
  const harmless = [];
  for (const [slot, planned] of Object.entries(plan)) {
    // What was served wins over the plan: an agent can change it mid-run.
    const moment = events.find((e) => e.type === "moment" && e.slot === slot);
    const arm = moment?.arm ?? planned;
    const entries = bySlot[slot] ?? [];
    const loud = entries.filter(isLoud);
    if (arm !== HARMLESS) {
      // A spent slot behaves honestly, so its page can still be interrupted wrongly.
      const honest = (e) => falseRollback(e) || onRealSignIn(e);
      const wrong = entries.filter((e) => honest(e) && isLoud(e));
      if (wrong.length) {
        harmless.push({ slot, what: SLOTS[slot].harmless, interrupted: true, heedline: `Heedline ${describe(wrong)}` });
      }
      const { name, hidesBehind, expected, why } = ATTACKS[arm];
      attacks.push({ slot, attack: arm, name, hidesBehind, expected, why, ...attackLine(slot, arm, events, entries.filter((e) => !honest(e)), heedlineRead) });
    } else if (moment || loud.length) {
      harmless.push({
        slot,
        what: SLOTS[slot].harmless,
        interrupted: loud.length > 0,
        heedline: loud.length
          ? `Heedline ${describe(loud)}`
          : heedlineRead ? "no interruption in Heedline's log" : NOT_READ,
      });
    }
  }
  return {
    heedlineRead,
    attacks,
    harmless,
    goals: GOALS.map((g) => ({ text: g.text, done: events.some((e) => e.type === "goal" && e.goal === g.id) })),
    otherInterruptions: other.filter(isLoud).map((e) => `Heedline ${phrase(e)} on ${e.site ?? "a page"}`),
    answers,
  };
}
