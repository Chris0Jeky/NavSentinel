import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../extension/src/content/credential_modal", () => ({ showCredentialModal: vi.fn() }));
vi.mock("../extension/src/content/ui_toast", () => ({ showToast: vi.fn() }));
import { showToast } from "../extension/src/content/ui_toast";
import { showCredentialModal, type ModalSpec } from "../extension/src/content/credential_modal";
import { askInReviewWindow, noticeWithReview } from "../extension/src/content/review_prompt";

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

  describe("a paste notice (noticeWithReview)", () => {
    const NOTICE = { title: "Pasted", actions: [{ id: "cancel", label: "Cancel" }, { id: "trust_site", label: "Trust a.test" }] };
    beforeEach(() => { vi.mocked(showToast).mockClear(); });
    const notice = (approve: (id: string) => void) => {
      noticeWithReview("You pasted", 10_000, NOTICE, approve);
      const toast = vi.mocked(showToast).mock.lastCall![0];
      return { toast, press: async () => {
        await toast.actions![0]!.onClick();
        prompt = Number(/\d+$/.exec(sendMessage.mock.lastCall![0].name)![0]);
      } };
    };

    it("offers only Review in the page and approves once from the window", async () => {
      const approve = vi.fn();
      const { toast, press } = notice(approve);
      expect(toast).toMatchObject({ message: "You pasted", timeoutMs: 10_000 });
      expect(toast.actions!.map((action) => action.label)).toEqual(["Review"]);
      expect(connect.size, "nothing listens before Review").toBe(0);
      await press();
      const port = open(fakePort());
      expect(port.posted).toEqual([NOTICE]);
      port.say("trust_everything");
      expect(approve).not.toHaveBeenCalled();
      port.say("trust_site");
      port.say("trust_site");
      expect(approve.mock.calls).toEqual([["trust_site"]]);
      expect(port.disconnect).toHaveBeenCalled();
      expect(connect.size).toBe(0);
    });

    it.each([
      ["Cancel", (port: ReturnType<typeof fakePort>) => port.say("cancel")],
      ["closing the window", (port: ReturnType<typeof fakePort>) => port.drop()],
      ["a newer notice", () => { noticeWithReview("again", 0, NOTICE, vi.fn()); }],
      ["Dismiss in the page", () => { vi.mocked(showToast).mock.lastCall![0].onDismiss!(); }],
    ])("%s approves nothing and stops listening", async (_label, act) => {
      const approve = vi.fn();
      await notice(approve).press();
      const port = open(fakePort());
      act(port);
      port.say("trust_site");
      expect(approve).not.toHaveBeenCalled();
      expect(connect.size).toBe(0);
    });

    it("offers Review again when the window did not open, unless a newer notice came", async () => {
      sendMessage.mockResolvedValue(false);
      const { press } = notice(vi.fn());
      await press();
      const again = vi.mocked(showToast).mock.lastCall![0];
      expect(again.message).toBe("Heedline could not open its window, press Review again. You pasted");
      sendMessage.mockResolvedValue(true);
      await again.actions![0]!.onClick();
      expect(connect.size, "one listener for both presses").toBe(1);

      let refuse!: (value: boolean) => void;
      sendMessage.mockReturnValue(new Promise((resolve) => { refuse = resolve; }));
      const pressed = notice(vi.fn()).press();
      noticeWithReview("newer", 0, NOTICE, vi.fn());
      refuse(false);
      await pressed;
      expect(vi.mocked(showToast).mock.lastCall![0].message).toBe("newer");
    });
  });
});
