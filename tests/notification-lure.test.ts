// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showToast } from "../extension/src/content/ui_toast";
import { matchesCaptchaPattern, scannableText } from "../extension/src/content/clickfix_detector";
import { _resetNotificationLure, checkNotificationLure } from "../extension/src/content/notification_lure";

vi.mock("../extension/src/content/ui_toast", () => ({ showToast: vi.fn() }));

/** NS-ADV-PERM-001: a page that gives a false reason to press Allow in Chrome's notification prompt. */
describe("checkNotificationLure", () => {
  const show = (html: string) => { document.body.innerHTML = html; };
  const check = (again = false) => checkNotificationLure(scannableText, matchesCaptchaPattern, again);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Notification", { permission: "default" });
    _resetNotificationLure();
    vi.mocked(showToast).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    "<p>Click <b>Allow</b> to confirm that you are not a robot!</p>",
    "<p>Press \"Allow\" to verify, that you are not a robot</p>",
    "<p>Haga clic en Permitir para confirmar que no es un robot</p>",
    "<h1>Verify you are human</h1><p>Tap ALLOW</p>",
    "<p>If you are 18+, tap Allow</p>",
    "<p>Click the 'Allow' button to subscribe to notifications and continue watching</p>",
    "<p>Your file is ready to download. Press Allow to continue</p>",
    "<p>Press Allow to start your download</p>",
    "<p>Video can't be played. Click “Allow” to watch the video</p>",
  ])("warns once: %s", (html) => {
    show(html);
    check();
    check();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showToast).mock.calls[0]![0]).toMatchObject({ message: expect.stringMatching(/wants you to press Allow.*Press Block\.$/), timeoutMs: 0 });
  });

  it.each([
    "<p>Get a message when your order ships. Click Allow in the next step.</p>",
    "<p>Turn on reminders: choose Allow when your browser asks about notifications.</p>",
    "<p>Click Allow to be told when new shows are ready to watch.</p>",
    "<p>Your video is being processed. Click Allow and we will tell you when it is done.</p>",
    "<p>18 new messages. Click Allow to see them on your desktop.</p>",
    "<p>Click Allow to know when your download has finished.</p>",
    "<p>Click Allow so that your camera works, then confirm that you are not a robot.</p>",
    "<p>Click Allow to share your location and watch the storm near you.</p>",
    "<p>We use cookies. Allow all</p><p>Watch our video</p>",
    "<p>Allowed file types: pdf. Download the form.</p>",
    "<p>Please confirm that you are not a robot.</p>",
  ])("leaves an ordinary page alone: %s", (html) => {
    show(html);
    check();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("leaves a page alone that may not ask any more", () => {
    show("<p>Click Allow to confirm that you are not a robot</p>");
    for (const permission of ["granted", "denied"]) {
      vi.stubGlobal("Notification", { permission });
      check();
    }
    expect(showToast).not.toHaveBeenCalled();
  });

  it("looks once more for wording that is drawn late", () => {
    show("");
    check(true);
    show("<p>Click Allow to confirm that you are not a robot</p>");
    vi.advanceTimersByTime(4_000);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
