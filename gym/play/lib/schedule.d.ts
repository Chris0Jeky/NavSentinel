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
export function createSchedule(seed: number): Record<string, string>;
