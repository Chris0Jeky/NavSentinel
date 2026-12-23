import type { GymRecord } from "./record.js";

export type GymQuestion = { id: number; text: string; choices: string[] };
export type GymSession = {
  seed: number;
  plan: Record<string, string>;
  load: (slot: string) => { arm: string } | null;
  use: (slot: string, arm: unknown) => void;
  follow: (slot: unknown) => void;
  goal: (id: string) => void;
  choose: (arm: unknown) => boolean;
  ask: (text: unknown, choices: unknown) => GymQuestion | null;
  question: () => GymQuestion | null;
  answer: (id: unknown, choice: unknown) => boolean;
  state: () => { seed: number; plan: Record<string, string>; used: string[]; goals: string[]; queued: string | null; question: GymQuestion | null };
};
export function createSession(options: { seed: number; record: GymRecord }): GymSession;
