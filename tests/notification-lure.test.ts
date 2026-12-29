// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { showToast } from "../extension/src/content/ui_toast";
import { scannableText, type TextPiece } from "../extension/src/content/clickfix_detector";
import { registerExtensionOwnedOverlayElement } from "../extension/src/content/extension_owned_overlay";
import { _resetNotificationLure, checkNotificationLure } from "../extension/src/content/notification_lure";

vi.mock("../extension/src/content/ui_toast", () => ({ showToast: vi.fn() }));

/** NS-ADV-PERM-001: a page that gives a false reason to press Allow in Chrome's notification prompt. */
describe("checkNotificationLure", () => {
  const show = (html: string) => { document.body.innerHTML = html; };
  let hidden = "";
  const seen = (pieces: TextPiece[], index: number) =>
    !hidden || !pieces.filter(({ start }) => start <= index).pop()!.node.nodeValue!.includes(hidden);
  const check = () => checkNotificationLure(scannableText, seen);

  beforeEach(() => {
    _resetNotificationLure();
    hidden = "";
    vi.mocked(showToast).mockClear();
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
    "<p>„Ich bin kein Roboter“: jetzt auf Zulassen klicken</p>",
    "<p>Click \"Allow\" to pass the CAPTCHA</p>",
    "<p>Click Allow to verify that you are not a robot, and close this pop-up</p>",
    "<p>点击“允许”以确认您不是机器人</p>",
    "<p>Tap Allow so we know that you aren't a robot</p>",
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
    "<h1>Robot vacuums</h1><p>Click Allow to hear when a robot is back in stock.</p>",
    "<p>Click Allow for news about our robotics club. We are human, so expect typos.</p>",
    "<p>Haga clic en Permitir para recibir alertas de robo en su barrio.</p>",
    "<p>Permitir notificaciones: su robot aspirador no es ruidoso.</p>",
    "<p>Appuyez sur Autoriser pour suivre votre robot tondeuse.</p>",
    "<p>Klicken Sie auf Zulassen, damit der Roboter Sie erinnert. Kein Roboter fährt ohne Ihr OK.</p>",
    "<p>Нажмите «Разрешить», чтобы робот-пылесос присылал отчёты.</p>",
    "<p>ロボット掃除機の通知を「許可」してください。</p>",
    "<label><input type=checkbox> I'm not a robot</label><label><input type=checkbox> Allow us to send you news</label>",
    "<label>Ich bin kein Roboter</label><label>Zulassen, dass wir Ihnen Neuigkeiten senden</label>",
    "<label>Je ne suis pas un robot</label><label>Autoriser l'envoi de nouvelles</label>",
    "<p>To verify you are not a robot, Allow scripts from challenges.example in your blocker.</p>",
    "<p>Authorize access. Verify you are human. Cancel Allow</p>",
    "<p>Click Allow pop-ups in the menu, then confirm that you are not a robot.</p>",
    "<p>Scam pages tell you to click Allow to prove that you are not a robot.</p>",
    "<p>Betrug: „Klicken Sie auf Zulassen, um zu bestätigen, dass Sie kein Roboter sind“.</p>",
  ])("leaves an ordinary page alone: %s", (html) => {
    show(html);
    check();
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each(["not a robot", "Allow"])("ignores the lure when %j is not drawn on the screen", (words) => {
    hidden = words;
    show("<p>Click <b>Allow</b> to</p><p>confirm that you are not a robot</p>");
    check();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("is not silenced by a page's own element with that name", () => {
    show("<div id=__navsentinel_toast_host><p class=wrap>x</p></div><p>Click Allow to confirm that you are not a robot</p>");
    vi.stubGlobal("chrome", { dom: { openOrClosedShadowRoot: (el: Element) => el } });
    try {
      check();
      expect(showToast).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not take the place of another notice, and looks again once that one is gone", () => {
    show("<p>Click Allow to confirm that you are not a robot</p>");
    const host = registerExtensionOwnedOverlayElement(document.createElement("div"));
    host.id = "__navsentinel_toast_host";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = "<div class=wrap>This is Google's sign-in form</div>";
    document.documentElement.append(host);
    vi.stubGlobal("chrome", { dom: { openOrClosedShadowRoot: (el: Element) => (el === host ? root : null) } });
    try {
      check();
      expect(showToast).not.toHaveBeenCalled();
      root.replaceChildren();
      check();
      expect(showToast).toHaveBeenCalledTimes(1);
    } finally {
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
