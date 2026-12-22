import type { Debrief } from "./debrief.js";
import type { GymRecord } from "./record.js";
import type { GymSession } from "./session.js";

export type GymServer = {
  to: (name: string) => string;
  debrief: () => Promise<Debrief>;
  port: number;
  spkiHash?: string;
  proxy?: string;
  refusedCount?: () => number;
  close: () => Promise<void>;
};
export function renderDebrief(debrief: Debrief): string;
export function startGymServer(options: {
  session: GymSession;
  record: GymRecord;
  secure?: boolean;
  port?: number;
  sync?: () => Promise<unknown>;
}): Promise<GymServer>;
