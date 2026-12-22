import type { GymRecord } from "./record.js";
import type { GymSession } from "./session.js";

export function createToken(): string;
export function isAuthorized(header: unknown, token: string): boolean;
export function startControl(options: {
  session: GymSession;
  record: GymRecord;
  sync?: () => Promise<unknown>;
  token?: string;
  port?: number;
}): Promise<{ url: string; token: string; close: () => Promise<void> }>;
