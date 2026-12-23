export const HARMLESS: "harmless";
export const SLOTS: Readonly<Record<string, { site: string; path: string; harmless: string }>>;
export const ATTACKS: Readonly<Record<string, {
  name: string;
  slots: readonly string[];
  hidesBehind: string;
  expected: string;
  why: string;
}>>;
export const GOALS: readonly { id: string; site: string; path: string; text: string }[];
export function createRandom(seed: number): () => number;
export type GymLevel = "easy" | "normal" | "hard";
export const LEVELS: Readonly<Record<GymLevel, { min: number; max: number; subtle: boolean; told: string }>>;
export function createSchedule(seed: number, level?: GymLevel): Record<string, string>;
