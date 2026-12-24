// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The window that asks (#601), on its real page, with a stand-in for the tab it talks to.
const page = fs.readFileSync(path.resolve("extension/src/review/review.html"), "utf8");
const listeners: { message?: (details: unknown) => void; disconnect?: () => void } = {};
const close = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  close.mockClear();
  document.body.innerHTML = page.match(/<body>([\s\S]*?)<\/body>/u)![1]!.replace(/<script[\s\S]*?<\/script>/gu, "");
  location.hash = "#7/document-1/review";
  vi.spyOn(window, "close").mockImplementation(close);
  vi.stubGlobal("chrome", { tabs: {
    sendMessage: vi.fn(async () => false),
    connect: vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: { addListener: (listener: (details: unknown) => void) => { listeners.message = listener; } },
      onDisconnect: { addListener: (listener: () => void) => { listeners.disconnect = listener; } },
    })),
  } });
  await import("../extension/src/review/review");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the review window", () => {
  it("closes when the page never says what to ask", () => {
    vi.advanceTimersByTime(4_900);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("stays open with its question, and closes when the page goes away", () => {
    listeners.message!({ title: "Sign-in code stopped", actions: [{ id: "cancel", label: "Cancel" }] });
    vi.advanceTimersByTime(60_000);
    expect(document.getElementById("title")!.textContent).toBe("Sign-in code stopped");
    expect(close).not.toHaveBeenCalled();
    listeners.disconnect!();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
