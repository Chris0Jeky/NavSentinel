/**
 * Bounded outbound buffer for cross-world bridge messages produced before the
 * bridge handshake is verified (used in both directions: main_guard → isolated
 * and capture_isolated → main).
 *
 * Overflow policy: ALERTS are never evicted by routine traffic, and among items
 * of equal priority the EARLIEST are preserved (newest overflow dropped).
 * Callers may also supply one of their own finite coalescing keys. A later
 * message with the same key replaces the earlier message and moves to the end,
 * preserving current metadata and temporal order without increasing queue size.
 *
 * Rationale: the pre-verification window buffers attack-onset evidence — the
 * first `ns-nav-blocked`, `ns-dblclick-second-click`, exfil, or relay signals.
 * A pure drop-oldest policy let a page flood post-onset noise to evict the first
 * alerts; a pure drop-newest policy is the mirror weakness (pre-fill the buffer
 * with noise so a later real alert is dropped). Tagging detection/relay messages
 * as priority and evicting routine messages first defeats both: routine noise
 * can never push out a buffered alert. Dropped messages are counted (not
 * silently discarded) so the count can be surfaced once the bridge is ready.
 */
export interface OutboundMessage {
  type: string;
  payload?: Record<string, unknown>;
}

interface QueuedMessage {
  message: OutboundMessage;
  priority: boolean;
  floodable: boolean;
  coalesceKey?: string;
}

export class OutboundQueue {
  private readonly cap: number;
  private readonly reservedForScarce: number;
  private readonly items: QueuedMessage[] = [];
  private floodableCount = 0;
  private dropped = 0;
  private coalesced = 0;

  // MAIN injects its document-start capture. The isolated world's default is
  // trusted; never look up a page-clobberable Window named property here.
  constructor(cap: number, reservedForScarce = 0, private readonly define = Reflect.defineProperty) {
    // Guard against a non-finite cap (e.g. NaN), which would otherwise make the
    // length comparison always false and leave the queue effectively unbounded.
    this.cap = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
    // Slots that floodable alerts may never occupy, so a per-navigation flood cannot
    // crowd out the scarce once-per-event signals. Clamped to [0, cap].
    this.reservedForScarce = Number.isFinite(reservedForScarce)
      ? Math.max(0, Math.min(Math.floor(reservedForScarce), this.cap))
      : 0;
  }

  private put<T>(items: T[], index: number, value: T): void {
    this.define(items, index, { value, writable: true, enumerable: true, configurable: true });
  }

  private remove(index: number): void {
    for (let next = index + 1; next < this.items.length; next++) {
      this.put(this.items, next - 1, this.items[next]!);
    }
    this.items.length--;
  }

  /**
   * Buffer a message. `priority` marks security-relevant alerts that must not be
   * evicted by routine traffic. On overflow the oldest routine message is
   * dropped to make room; if every buffered message is priority, the earliest
   * are kept and this incoming one is dropped.
   *
   * `floodable` marks high-frequency per-navigation priority telemetry
   * (`ns-nav-blocked`/`ns-nav-allowed`). A synchronous flood of these before the
   * bridge handshake would otherwise fill all `cap` slots and starve the scarce
   * once-per-event correlation signals (`ns-dblclick-*`, `ns-js-*`,
   * `ns-pushstate-suspicious`), which are then dropped — losing irreplaceable
   * evidence. Floodable priority alerts are therefore capped at `cap -
   * reservedForScarce`; beyond that the surplus is dropped (the navigation is still
   * blocked/allowed and recorded; only the redundant bridge telemetry is shed).
   * (#377/F2)
   */
  enqueue(
    message: OutboundMessage,
    priority = false,
    floodable = false,
    coalesceKey?: string,
  ): void {
    if (coalesceKey) {
      let existingIndex = -1;
      for (let index = 0; index < this.items.length; index++) {
        if (this.items[index]!.coalesceKey === coalesceKey) { existingIndex = index; break; }
      }
      if (existingIndex !== -1) {
        const existing = this.items[existingIndex];
        if (!existing) return;
        // A coalescing key is an internal policy identifier, never page input. If
        // a caller accidentally reuses one across priority classes, fail closed:
        // retain the earlier item instead of weakening its admission semantics.
        if (existing.priority !== priority || existing.floodable !== floodable) {
          this.dropped++;
          return;
        }
        this.remove(existingIndex);
        this.put(this.items, this.items.length, { message, priority, floodable, coalesceKey });
        this.coalesced++;
        return;
      }
    }
    if (priority && floodable && this.floodableCount >= this.cap - this.reservedForScarce) {
      this.dropped++;
      return;
    }
    if (this.items.length < this.cap) {
      this.put(this.items, this.items.length, { message, priority, floodable, ...(coalesceKey ? { coalesceKey } : {}) });
      if (floodable) this.floodableCount++;
      return;
    }
    if (!priority) {
      // Routine overflow: keep the earliest buffered messages, drop this one.
      this.dropped++;
      return;
    }
    // An alert must be admitted: displace the oldest routine message. If the
    // buffer is entirely alerts, keep the earliest and drop this one.
    let routineIdx = -1;
    for (let index = 0; index < this.items.length; index++) {
      if (!this.items[index]!.priority) { routineIdx = index; break; }
    }
    if (routineIdx === -1) {
      this.dropped++;
      return;
    }
    this.remove(routineIdx);
    this.dropped++;
    this.put(this.items, this.items.length, { message, priority, floodable, ...(coalesceKey ? { coalesceKey } : {}) });
    if (floodable) this.floodableCount++;
  }

  /**
   * Remove and return all buffered messages (in order) plus the dropped and
   * intentionally coalesced counts since the last drain, resetting all queue
   * counters. Safe to call when empty.
   */
  drain(): { items: OutboundMessage[]; dropped: number; coalesced: number } {
    const items: OutboundMessage[] = [];
    for (let index = 0; index < this.items.length; index++) this.put(items, index, this.items[index]!.message);
    this.items.length = 0;
    const dropped = this.dropped;
    const coalesced = this.coalesced;
    this.dropped = 0;
    this.coalesced = 0;
    this.floodableCount = 0;
    return { items, dropped, coalesced };
  }

  /** Number of messages currently buffered. */
  get size(): number {
    return this.items.length;
  }

  /** Number of messages dropped since the last drain. */
  get droppedCount(): number {
    return this.dropped;
  }

  /** Number of same-key messages intentionally replaced since the last drain. */
  get coalescedCount(): number {
    return this.coalesced;
  }
}
