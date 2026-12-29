import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Plain ESM development build helper.
import { rebuildOnChange } from "../scripts/watch-extension.mjs";

describe("development build scheduling", () => {
  afterEach(() => vi.useRealTimers());
  it("lets a newer settling edit supersede an already queued follow-up", async () => {
    vi.useFakeTimers();
    let revision = 1;
    const snapshots: number[] = [];
    const completions: (() => void)[] = [];
    const changed = rebuildOnChange(() => new Promise<void>((done) => {
      snapshots.push(revision);
      completions.push(done);
    }), 200);
    changed();
    await vi.advanceTimersByTimeAsync(200);
    revision = 2;
    changed();
    await vi.advanceTimersByTimeAsync(200); // Follow-up is ready, first build is busy.
    revision = 3;
    changed(); // Latest edit hasn't settled yet.
    completions[0]!();
    await vi.advanceTimersByTimeAsync(199);
    expect(snapshots).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(snapshots).toEqual([1, 3]);
    completions[1]!();
    await vi.advanceTimersByTimeAsync(400);
    expect(snapshots).toEqual([1, 3]);
  });
});
