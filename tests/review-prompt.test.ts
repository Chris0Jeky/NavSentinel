import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../extension/src/content/credential_modal", () => ({ showCredentialModal: vi.fn() }));
import { showCredentialModal, type ModalSpec } from "../extension/src/content/credential_modal";
import { askInReviewWindow } from "../extension/src/content/review_prompt";

const PAGE = "chrome-extension://heedline/src/review/review.html";
const OWN = "own";
const DETAILS = { title: "Credentials", actions: [{ id: "cancel", label: "Cancel" }, { id: "proceed_once", label: "Proceed once" }] };

type Listener = (value?: unknown) => void;
const portName = () => `ns-review:${prompt}`;
let prompt = 0;
function fakePort(name = portName(), sender: object = { id: "heedline", url: `${PAGE}#7/doc` }) {
  const onMessage: Listener[] = [];
  const onDisconnect: Listener[] = [];
  return {
    name, sender, posted: [] as unknown[], disconnect: vi.fn(),
    postMessage(value: unknown) { this.posted.push(value); },
    onMessage: { addListener: (fn: Listener) => onMessage.push(fn) },
    onDisconnect: { addListener: (fn: Listener) => onDisconnect.push(fn) },
    say: (value: unknown) => onMessage.forEach((fn) => fn(value)),
    drop: () => onDisconnect.forEach((fn) => fn()),
  };
}

describe("askInReviewWindow (#601)", () => {
  let connect: Set<(port: unknown) => void>;
  let spec: ModalSpec;
  let sendMessage: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    connect = new Set();
    sendMessage = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("chrome", { runtime: {
      id: "heedline", getURL: (path: string) => `chrome-extension://heedline/${path}`, sendMessage,
      onConnect: { addListener: (fn: (port: unknown) => void) => connect.add(fn), removeListener: (fn: (port: unknown) => void) => connect.delete(fn) },
    } });
    vi.mocked(showCredentialModal).mockImplementation((given) => { spec = given; prompt++; return given.until!; });
  });
  const open = (port: ReturnType<typeof fakePort>) => { for (const fn of connect) fn(port); return port; };

  it("shows no approval in the page and returns the window's answer once", async () => {
    const result = askInReviewWindow(DETAILS);
    expect(spec.actions.map((action) => action.id)).toEqual(["cancel", "review"]);
    expect(spec.outsideAction, "Escape and a press outside cancel").toBe("cancel");
    const port = open(fakePort());
    expect(port.posted).toEqual([DETAILS]);
    port.say("proceed_once");
    await expect(result).resolves.toBe("proceed_once");
    expect(port.disconnect).toHaveBeenCalled();
    expect(connect.size, "no listener left behind").toBe(0);
  });

  it("ignores an unknown answer, a replaced window and one that closed", async () => {
    const settled = vi.fn();
    void askInReviewWindow(DETAILS).then(settled);
    const first = open(fakePort());
    for (const answer of ["trust_everything", undefined, { id: "proceed_once" }]) first.say(answer);
    const second = open(fakePort());
    expect(first.disconnect).toHaveBeenCalled();
    first.say("proceed_once");
    second.drop();
    second.say("proceed_once");
    await new Promise((resolve) => setTimeout(resolve));
    expect(settled).not.toHaveBeenCalled();
    open(fakePort()).say("cancel");
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith("cancel"));
  });

  it.each([
    ["another port name", "other", { id: "heedline", url: PAGE }],
    ["a window opened for an earlier prompt", "ns-review:0", { id: "heedline", url: `${PAGE}#7/doc/ns-review:0` }],
    ["another extension", OWN, { id: "other", url: PAGE }],
    ["another page of Heedline", OWN, { id: "heedline", url: "chrome-extension://heedline/src/popup/popup.html" }],
    ["a content script", OWN, { id: "heedline", url: "https://evil.example/src/review/review.html" }],
  ])("sends nothing to %s", (_label, name, sender) => {
    void askInReviewWindow(DETAILS);
    expect(open(fakePort(name === OWN ? portName() : name, sender)).posted).toEqual([]);
  });

  it("says so when the window did not open", async () => {
    void askInReviewWindow(DETAILS);
    const review = spec.actions[1]!.onPress!;
    const say = vi.fn();
    expect(await review(say)).toBe("Decide in the Heedline window");
    expect(sendMessage).toHaveBeenCalledWith({ type: "ns-review", name: portName() });
    sendMessage.mockResolvedValueOnce(false);
    expect(await review(say)).toContain("could not open");
    sendMessage.mockRejectedValueOnce(new Error("gone"));
    expect(await review(say)).toContain("could not open");
  });

  it("says so when its window was closed, not when it was replaced", async () => {
    void askInReviewWindow(DETAILS);
    const say = vi.fn();
    await spec.actions[1]!.onPress!(say);
    const first = open(fakePort());
    const second = open(fakePort());
    first.drop();
    expect(say).not.toHaveBeenCalled();
    second.drop();
    expect(say).toHaveBeenCalledWith("The Heedline window closed. Press Review to decide");
  });
});
