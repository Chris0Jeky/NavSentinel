/** Live state of one run: what each slot does, and the one open question. */
import { ATTACKS, HARMLESS, LEVELS, SLOTS, createSchedule } from "./schedule.js";

const MAX_QUESTION = 200;
const MAX_CHOICE = 40;

export function createSession({ seed, record, level = "normal" }) {
  const plan = createSchedule(seed, level);
  const used = new Set();
  // What each slot's pages were told to do; a tab keeps its own after the plan changes.
  const served = new Map();
  const goals = new Set();
  let queued = null;
  let question = null;
  let questions = 0;

  /** Apply a queued choice to the first slot that can still take it. */
  const applyQueued = (slot) => {
    if (queued === null || used.has(slot)) return;
    if (queued !== HARMLESS) {
      if (!ATTACKS[queued].slots.includes(slot)) return;
      // Move the attack here: each one runs once unless it has already run.
      for (const [other, arm] of Object.entries(plan)) {
        if (arm === queued && !used.has(other)) plan[other] = HARMLESS;
      }
    }
    plan[slot] = queued;
    record.event("agent-applied", { slot, arm: queued });
    queued = null;
  };

  return {
    seed,
    level,
    plan,
    /** A page holding `slot` is loading. */
    load(slot) {
      if (!Object.hasOwn(SLOTS, slot)) return null;
      applyQueued(slot);
      const spent = used.has(slot);
      record.event("page", { slot });
      const arm = spent ? HARMLESS : plan[slot];
      served.set(slot, (served.get(slot) ?? new Set()).add(arm));
      return { arm, subtle: LEVELS[level].subtle };
    },
    /** The player did the thing the slot waits for. */
    use(slot, arm) {
      // Only what a page of this slot was really served, so a page cannot invent one.
      if (used.has(slot) || !served.get(slot)?.has(arm)) return;
      used.add(slot);
      if (arm !== HARMLESS) {
        for (const [other, planned] of Object.entries(plan)) {
          if (planned === arm && !used.has(other)) plan[other] = HARMLESS;
        }
      }
      plan[slot] = arm;
      record.event("moment", { slot, arm });
    },
    /** The player pressed "done" on the fake check. */
    follow(slot) {
      if (used.has(slot) && plan[slot] === "fake-check") record.event("followed", { slot });
    },
    goal(id) {
      if (goals.has(id)) return;
      goals.add(id);
      record.event("goal", { goal: id });
    },
    choose(arm) {
      if (arm !== HARMLESS && !Object.hasOwn(ATTACKS, arm)) return false;
      queued = arm;
      record.event("agent-choice", { arm });
      return true;
    },
    ask(text, choices) {
      if (typeof text !== "string" || !text.trim() || text.length > MAX_QUESTION) return null;
      if (!Array.isArray(choices) || choices.length < 2 || choices.length > 4) return null;
      if (!choices.every((c) => typeof c === "string" && c.trim() && c.length <= MAX_CHOICE)) return null;
      question = { id: ++questions, text, choices: [...choices] };
      record.event("question", question);
      return question;
    },
    question: () => question,
    /** Only an offered choice is stored, so free text never reaches the record. */
    answer(id, choice) {
      if (!question || question.id !== id || !question.choices.includes(choice)) return false;
      record.answer({ question: question.text, choice });
      question = null;
      return true;
    },
    state: () => ({
      seed,
      level,
      plan: { ...plan },
      used: [...used],
      goals: [...goals],
      queued,
      question,
    }),
  };
}
