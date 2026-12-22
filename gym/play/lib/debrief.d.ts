import type { GymAnswer, GymEvent } from "./record.js";

export type Debrief = {
  heedlineRead: boolean;
  attacks: { slot: string; attack: string; name: string; status: "through" | "undone" | "stopped" | "not-through" | "not-launched"; result: string; heedline: string }[];
  harmless: { slot: string; what: string; interrupted: boolean; heedline: string }[];
  goals: { text: string; done: boolean }[];
  otherInterruptions: string[];
  answers: GymAnswer[];
};
export const INTERRUPTING: Readonly<Record<string, string>>;
export function buildDebrief(input: {
  plan: Record<string, string>;
  events: GymEvent[];
  answers: GymAnswer[];
  heedlineRead: boolean;
}): Debrief;
