import type { Debrief } from "./debrief.js";

export type GymRun = { id: string; seed: number; mode: string; level?: string; version: string };
export type GymScore = GymRun & {
  tricks: number;
  stopped: number | null;
  through: number;
  ordinary: number;
  interrupted: number | null;
  errands: number;
  noticed: string | null;
};
export type GymScores = { list: () => GymScore[]; save: (debrief: Debrief) => void };
export const FINISH_QUESTION: string;
export function defaultScoresFile(): string;
export function scoreOf(debrief: Debrief): Omit<GymScore, keyof GymRun>;
export function createScores(options: { file: string; run: GymRun }): GymScores;
