/** The local record of one session. It never holds typed text or passwords. */
import fs from "node:fs";
import path from "node:path";
import { SLOTS } from "./schedule.js";

/** Address without query, fragment or userinfo: none is needed for the debrief. */
function bareUrl(value) {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return undefined;
  }
}

/** The gym's own slot name in an attack page's address, and nothing else from it. */
function trapSlot(value) {
  try {
    const url = new URL(value);
    if (!/^(parcelrnoth|clickbarrow|lumenprize)\./.test(url.hostname)) return undefined;
    const slot = url.searchParams.get("m");
    return slot && Object.hasOwn(SLOTS, slot) ? slot : undefined;
  } catch {
    return undefined;
  }
}

/** The fields of one Heedline event-log entry the gym keeps; of `extra`, only two known values. */
export function sanitizeHeedlineEntry(entry) {
  const out = { kind: String(entry.kind), at: Number(entry.ts) };
  for (const key of ["site", "pageSite", "destHost"]) {
    if (typeof entry[key] === "string") out[key] = entry[key].slice(0, 253);
  }
  const url = typeof entry.url === "string" ? bareUrl(entry.url) : undefined;
  if (url) out.url = url;
  const moment = url ? trapSlot(entry.url) : undefined;
  if (moment) out.moment = moment;
  if (["low", "medium", "high"].includes(entry.extra?.severity)) out.severity = entry.extra.severity;
  if (entry.extra?.overlayAutoDismissed === true) out.overlayHidden = true;
  if (Number.isFinite(entry.score)) out.score = entry.score;
  if (Array.isArray(entry.reasons)) {
    out.reasons = entry.reasons.filter((r) => typeof r === "string").slice(0, 10).map((r) => r.slice(0, 80));
  }
  return out;
}

export function sessionDirName(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

export function createRecord(dir, now = Date.now) {
  fs.mkdirSync(dir, { recursive: true });
  const events = [];
  const answers = [];
  const write = (file, list, item) => {
    list.push(item);
    fs.appendFileSync(path.join(dir, file), `${JSON.stringify(item)}\n`);
    return item;
  };
  return {
    dir,
    events,
    answers,
    event: (type, data = {}) => write("events.jsonl", events, { seq: events.length + 1, at: now(), type, ...data }),
    answer: (data) => write("answers.jsonl", answers, { at: now(), ...data }),
    file: (name, value) => fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`),
  };
}
