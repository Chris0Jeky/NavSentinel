/**
 * How the MAIN-world guard classifies a message for its OutboundQueue. Only the guard
 * uses this, and it ships as one self-contained script, so keep it out of
 * bridge_outbound.ts: the isolated world loads that file as its own chunk and would
 * ship a second copy that nothing calls.
 */
import type { OutboundMessage } from "./bridge_outbound";
import type { MainWorldNatives } from "./main_world_natives";

// Priority detection signals on the MAIN-world → isolated direction (never evicted by
// routine traffic). Note: the members that are also FLOODABLE_ALERT_TYPES
// (ns-nav-blocked, ns-nav-allowed) are additionally capped at cap - reservedForScarce
// slots and dropped beyond that under a flood, so they are not unconditionally
// non-droppable. (#377/F2)
const MAIN_GUARD_ALERT_TYPES = new Set<string>([
  "ns-nav-blocked",
  "ns-nav-allowed",
  "ns-clipboard-write",
  "ns-pushstate-suspicious",
]);

/**
 * Whether a MAIN-world → isolated message must survive pre-verification buffer
 * pressure. Priority = detection signals AND control relays:
 *  - `ns-js-*`        JS-behavior signals.
 *  - `ns-dblclick-*`  the DoubleClickjacking chain — including the
 *                     `ns-dblclick-window-open` precondition, without which the
 *                     priority second-click/opener-nav correlations are useless.
 *  - `ns-allow*`      control relays (e.g. `ns-allow-target-nav`) that
 *                     pre-authorize a user-approved navigation in the SW;
 *                     dropping one makes the SW re-block an allowed action.
 * Routine (config-ack, pong, bridge-ready/overflow, debug) is droppable.
 */
export function isMainGuardAlertType(type: string, natives?: MainWorldNatives): boolean {
  return (
    (natives ? natives.setHas(MAIN_GUARD_ALERT_TYPES, type) : MAIN_GUARD_ALERT_TYPES.has(type)) ||
    (natives ? natives.starts(type, "ns-js-") : type.startsWith("ns-js-")) ||
    (natives ? natives.starts(type, "ns-dblclick-") : type.startsWith("ns-dblclick-")) ||
    (natives ? natives.starts(type, "ns-allow") : type.startsWith("ns-allow"))
  );
}

/**
 * Bound page-driven clipboard telemetry only while it is waiting in the
 * unverified MAIN-world queue. One latest non-command-like and one latest
 * command-like receipt may be retained across every handshake retry until the
 * queue drains. The key contains no clipboard value or other page data.
 *
 * Post-verification messages bypass OutboundQueue entirely, so every successful
 * clipboard write remains observable once the trusted bridge is ready. (#523)
 */
export function coalesceKeyForMainGuardMessage(
  message: OutboundMessage,
): string | undefined {
  if (message.type !== "ns-clipboard-write") return undefined;
  return message.payload?.looksLikeCommand === true
    ? "ns-clipboard-write:command-like"
    : "ns-clipboard-write:other";
}

// Priority messages emitted once per navigation decision. A page can drive these in a
// synchronous loop (many blocked/allowed window.open / form.submit calls), so
// under the pre-bridge buffer they are the flood source. They are tagged
// `floodable` so the OutboundQueue caps them and reserves room for the scarce
// once-per-event correlation signals (dblclick / js / pushstate). (#377/F2)
//
// `ns-allow-target-nav` is the per-allowed-nav SW pre-authorization relay that accompanies
// every `ns-nav-allowed`. It is `priority` (never evicted by routine traffic — dropping one
// under NORMAL pressure would re-block a user-approved nav), but it is ALSO `floodable`: an
// allowed-nav flood would otherwise queue one uncapped relay per nav and refill the buffer
// past the reservation, starving the scarce signals. Capping it shifts only the SURPLUS
// relays in a flood; the SW then re-evaluates those navs (fail-safe — more restrictive,
// never a bypass), an acceptable trade vs losing irreplaceable detection signals. (#377/F2)
const FLOODABLE_ALERT_TYPES = new Set<string>([
  "ns-nav-blocked",
  "ns-nav-allowed",
  "ns-allow-target-nav",
]);

/** Whether an alert is high-frequency per-navigation telemetry subject to the
 *  OutboundQueue floodable cap. (#377/F2) */
export function isFloodableAlertType(type: string, natives?: MainWorldNatives): boolean {
  return natives ? natives.setHas(FLOODABLE_ALERT_TYPES, type) : FLOODABLE_ALERT_TYPES.has(type);
}
