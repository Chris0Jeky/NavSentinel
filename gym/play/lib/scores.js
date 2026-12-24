/** One line per run, kept on this PC outside the repository, so runs can be compared. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const FINISH_QUESTION = "How many tricks did you notice?";

export const defaultScoresFile = () => path.join(os.homedir(), ".heedline-gym", "scores.jsonl");

/** Counts only what the debrief says; null where Heedline's log was not read. */
export function scoreOf(debrief) {
  const tried = debrief.attacks.filter((a) => a.status !== "not-launched");
  const count = (...statuses) => tried.filter((a) => statuses.includes(a.status)).length;
  return {
    tricks: tried.length,
    stopped: debrief.heedlineRead ? count("stopped", "undone") : null,
    through: count("through"),
    ordinary: debrief.harmless.length,
    interrupted: debrief.heedlineRead ? debrief.harmless.filter((h) => h.interrupted).length : null,
    errands: debrief.goals.filter((g) => g.done).length,
    noticed: debrief.answers.filter((a) => a.question === FINISH_QUESTION).at(-1)?.choice ?? null,
  };
}

/** `run` names this run: its id, seed, mode, level and Heedline version. */
export function createScores({ file, run }) {
  // The debrief matters more than the diary: a file problem is said once, never thrown.
  let warned = false;
  const warn = (error) => {
    if (!warned) console.warn(`Scores file not usable (${error.code ?? error.message}): ${file}`);
    warned = true;
  };
  const list = () => {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") warn(error);
    }
    const byId = new Map();
    for (const line of text.split("\n")) {
      try {
        const score = JSON.parse(line);
        // A run is written each time its debrief is made; the last line counts.
        if (typeof score?.id === "string") byId.set(score.id, score);
      } catch {
        // A half-written or hand-edited line loses that line only.
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  };
  return {
    list,
    save(debrief) {
      const score = { ...run, ...scoreOf(debrief) };
      if (!score.tricks && !score.ordinary) return;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // The leading newline closes a line an earlier crash may have cut short.
        fs.appendFileSync(file, `\n${JSON.stringify(score)}\n`);
      } catch (error) {
        warn(error);
      }
    },
  };
}
