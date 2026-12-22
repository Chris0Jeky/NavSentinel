export type GymEvent = { seq: number; at: number; type: string; [key: string]: unknown };
export type GymAnswer = { at: number; question: string; choice: string };
export type GymRecord = {
  dir: string;
  events: GymEvent[];
  answers: GymAnswer[];
  event: (type: string, data?: Record<string, unknown>) => GymEvent;
  answer: (data: { question: string; choice: string }) => GymAnswer;
  file: (name: string, value: unknown) => void;
};
export function sanitizeHeedlineEntry(entry: Record<string, unknown>): Record<string, unknown>;
export function sessionDirName(date: Date): string;
export function createRecord(dir: string, now?: () => number): GymRecord;
