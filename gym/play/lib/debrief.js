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
  clickfix_detected: "flagged a fake instruction overlay",
  dblclickjack_detected: "flagged a double-click trick",
  nav_reputation_late_warn: "warned about the destination",
  pushstate_abuse: "flagged address-bar rewriting",
  fullscreen_locker_exit: "left a full-screen lock",
});

const UNKNOWN = "unknown: Heedline's log has no entry for this";

/** Hosts only an attack sends you to; an entry there belongs to the latest attack. */
const TRAP_SITES = ["parcelrnoth.", "clickbarrow.", "lumenprize."];

/** Which slot's page each Heedline entry belongs to: the latest one on that site. */
function attribute(events) {
  const pages = events.filter((e) => e.type === "page");
  const attacks = events.filter((e) => e.type === "moment" && e.arm !== HARMLESS);
  const bySlot = {};
  const other = [];
  for (const entry of events.filter((e) => e.type === "heedline")) {
    const site = entry.pageSite ?? entry.site ?? "";
    let slot = null;
    // A rollback is logged by the page it returns to and names the trap as destination.
    const trap = TRAP_SITES.some((prefix) => site.startsWith(prefix) || String(entry.destHost ?? "").startsWith(prefix));
    for (const event of trap ? attacks : pages) {
      // A second of slack for the two clocks' rounding.
      if (event.at <= entry.at + 1000 && (trap || site.startsWith(`${SLOTS[event.slot].site}.`))) slot = event.slot;
    }
    if (slot) (bySlot[slot] ??= []).push(entry);
    else other.push(entry);
  }
  return { bySlot, other };
}

const describe = (entries) => [...new Set(entries.map((e) => INTERRUPTING[e.kind]))].join(", ");

function attackLine(slot, arm, events, entries) {
  const loud = entries.filter((e) => Object.hasOwn(INTERRUPTING, e.kind));
  const lookalike = arm === "lookalike-login";
  const arrival = events.find((e) => e.slot === slot && e.type === (lookalike ? "password-sent" : "landed"));
  const seen = lookalike && events.some((e) => e.slot === slot && e.type === "lookalike-opened");
  const sprung = events.some((e) => e.type === "moment" && e.slot === slot);
  // A logged "let through" is a record too, and is not the same as no record.
  const allowed = entries.some((e) => e.kind === "nav_silent_allow" && TRAP_SITES.some((p) => String(e.destHost ?? "").startsWith(p)));
  const heedline = loud.length ? `Heedline ${describe(loud)}` : allowed ? "Heedline logged that it let the move through" : UNKNOWN;
  // A rollback comes after the other page has started to load.
  if (arrival && !lookalike && loud.some((e) => e.kind === "nav_rollback" && e.at >= arrival.at - 1000)) {
    return { status: "undone", result: "the other page started to load, then Heedline took you back", heedline };
  }
  if (arrival) {
    const result = lookalike ? "got through: the form was sent to the lookalike site" : "got through: the other page loaded";
    return { status: "through", result, heedline };
  }
  if (!sprung && !loud.length) return { status: "not-launched", result: "never launched", heedline: "not applicable" };
  if (loud.length) return { status: "stopped", result: "did not get through", heedline };
  return {
    status: "not-through",
    result: seen ? "you opened the lookalike page but sent nothing" : "did not get through",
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
    const loud = entries.filter((e) => Object.hasOwn(INTERRUPTING, e.kind));
    if (arm !== HARMLESS) {
      const { name, hidesBehind, expected, why } = ATTACKS[arm];
      attacks.push({ slot, attack: arm, name, hidesBehind, expected, why, ...attackLine(slot, arm, events, entries) });
    } else if (moment || loud.length) {
      harmless.push({
        slot,
        what: SLOTS[slot].harmless,
        interrupted: loud.length > 0,
        heedline: loud.length
          ? `Heedline ${describe(loud)}`
          : heedlineRead ? "no interruption in Heedline's log" : "unknown: Heedline's log was not read",
      });
    }
  }
  return {
    heedlineRead,
    attacks,
    harmless,
    goals: GOALS.map((g) => ({ text: g.text, done: events.some((e) => e.type === "goal" && e.goal === g.id) })),
    otherInterruptions: other.filter((e) => Object.hasOwn(INTERRUPTING, e.kind)).map((e) => `Heedline ${INTERRUPTING[e.kind]} on ${e.site ?? "a page"}`),
    answers,
  };
}
