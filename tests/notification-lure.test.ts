// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showToast } from "../extension/src/content/ui_toast";
import { scannableText } from "../extension/src/content/clickfix_detector";
import { _resetNotificationLure, checkNotificationLure } from "../extension/src/content/notification_lure";

vi.mock("../extension/src/content/ui_toast", () => ({ showToast: vi.fn() }));

/** NS-ADV-PERM-001: a page that gives a false reason to press Allow in Chrome's notification prompt. */
describe("checkNotificationLure", () => {
  const show = (html: string) => { document.body.innerHTML = html; };
  const check = (again = false) => checkNotificationLure(scannableText, again);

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
    "<h1>Robot check</h1><p>Tap ALLOW to continue</p>",
    "<p>Press Allow to prove you're human</p>",
    "<p>Click Allow if you are not a robot</p><footer>We use cookies to make this site work for you, see our policy for the details of each one</footer>",
    "<p>Klicken Sie auf „Zulassen“, um zu bestätigen, dass Sie kein Roboter sind</p>",
    "<p>Cliquez sur Autoriser pour confirmer que vous n'êtes pas un robot</p>",
    "<p>Haga clic en Permitir para confirmar que no es un robot</p>",
    "<p>Clique em Permitir para confirmar que você não é um robô</p>",
    "<p>Clicca su Consenti per confermare di non essere un robot</p>",
    "<p>Klik op Toestaan om te bevestigen dat u geen robot bent</p>",
    "<p>Kliknij Zezwól, aby potwierdzić, że nie jesteś robotem</p>",
    "<p>Нажмите «Разрешить», чтобы подтвердить, что вы не робот</p>",
    "<p>ロボットではないことを確認するには「許可」をクリックしてください</p>",
  ])("warns once: %s", (html) => {
    show(html);
    check();
    check();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showToast).mock.calls[0]![0]).toMatchObject({ message: expect.stringMatching(/may send notifications, press Block\./), timeoutMs: 0 });
  });

  it.each([
    "<p>Get a message when your order ships. Click Allow in the next step.</p>",
    "<p>Turn on reminders: choose Allow when your browser asks about notifications.</p>",
    "<p>Click Allow to be told when new shows are ready to watch.</p>",
    "<p>Click Allow to start your video and join the meeting</p>",
    "<p>Click Allow to download all photos</p>",
    "<p>Security verification. Verify you are human: open the app on your phone and tap Allow</p>",
    "<p>Click Allow so that your camera works, then confirm that you are not a robot.</p>",
    "<p>Click Allow to share your location and watch the storm near you.</p>",
    "<p>We use cookies. Allow all</p><p>Please confirm that you are not a robot.</p>",
    "<p>robots.txt: User-agent: * Allow: /</p>",
    "<p>Photo Viewer wants to access your account. Cancel Allow</p>",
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
