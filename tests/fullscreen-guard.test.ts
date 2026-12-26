// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetFullscreenGuard,
  guardFullscreen,
  isScarewareFullscreen,
  onFullscreenChange,
} from "../extension/src/content/fullscreen_guard";
import { appendEvent } from "../extension/src/shared/storage";
import { showToast } from "../extension/src/content/ui_toast";
import honest from "./fixtures/honest-screens.json";
import scams from "./fixtures/scam-screens.json";

vi.mock("../extension/src/shared/storage", () => ({ appendEvent: vi.fn(() => Promise.resolve()) }));
vi.mock("../extension/src/content/ui_toast", () => ({ showToast: vi.fn() }));

const SCARE_TEXT =
  "WARNING! Your computer has been locked. Virus detected. Do not close this window. " +
  "Call Microsoft Support now at 1-800-555-0142.";

function div(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

function rect(el: Element, width: number, height: number): void {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ width, height } as DOMRect);
}

beforeEach(() => {
  document.body.innerHTML = "";
  _resetFullscreenGuard();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Of 104. Many scams share every word with honest screens, and those stay open. */
const SCAMS_KNOWN = 14;

describe("isScarewareFullscreen", () => {
  it("flags the locker: scare wording plus a toll-free number", () => {
    const verdict = isScarewareFullscreen(div(`<h1>Security alert</h1><p>${SCARE_TEXT}</p>`));
    expect(verdict).toEqual({
      scare: true,
      reasons: ["fullscreen_scare_text", "fullscreen_phone_number"],
    });
  });

  it("matches wording split across inline elements", () => {
    const el = div("<p>Your computer <b>has been</b> locked. Call <i>Windows</i> support: (888) 555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it.each([
    ["US toll-free with parentheses", "(844) 555-0111"],
    ["US toll-free with +1", "+1 877 555 0123"],
    ["UK freephone", "0800 555 0199"],
    ["UK freephone 0808", "0808 555 0199"],
    ["international", "+44 20 7946 0999"],
  ])("recognises the phone format: %s", (_name, phone) => {
    const el = div(`<p>Virus detected. Do not close this page. Call ${phone}</p>`);
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it.each([
    "Access to this PC has been blocked for security reasons. Threat detected: Trojan Spyware. Contact Windows Support: +1-888-555-0142",
    "This computer is BLOCKED. A virus is sending your data out. Call Microsoft Support: (844) 555-0171",
    "Your Mac is infected with spyware. Contact Apple Support at once on 020 7946 0999",
    "Your computer has been locked. Virus detected. Call 1800 555 014",
    "Your computer has been locked. Virus detected. Call 1300 555 014",
    "Your computer has been locked. Virus detected. Call (1800) 555 014",
    "Your Windows PC has been blocked. Virus detected. Call 1 800 555 014",
  ])("flags reported scam wording: %s", (text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(true);
  });

  it.each([
    "Windows was blocked from restarting by an update. Help desk: +1-855-555-0142",
    "Exam in progress. Pop-up windows have been blocked. Do not close this window. Support: 1-800-555-0142",
    "Windows is locked while updates install. Do not turn off your PC. Help desk: 1-800-555-0142",
    "Access to this PC has been blocked. Do not turn off the computer. Help desk: 1300 555 014",
    "Access to this computer was blocked by the firewall. Error code 5. Help desk: 1-800-555-0142",
    "Windows was blocked from starting. Error code 0xc000000f. Do not turn off your PC. Help desk: 1-800-555-0142",
    "Threats detected: 3. Virus detected: 0. Endpoint dashboard. Support 1-800-555-0142",
    "Scan complete. No threats found. Trojan definitions up to date. Firewall active. Support: 1-800-555-0100",
    "This PC has been locked by Northfield IT Services after unusual activity. Do not restart it. Call the IT help desk now: 1-800-555-0142",
    "Contact technical support. Trouble with Windows, a virus or a blocked account? Our technicians are here all day: 1-800-555-0151",
    "3 threats were found and removed. Your computer is protected. Windows Defender Firewall is on. Support: 1-888-555-0163",
    "Security training, slide 7: a page says \u201cYour computer is infected, call Microsoft support now or lose your files\u201d. Close it and tell us: (312) 555-0184",
    "What victims see: \"This computer is blocked. Hackers have your passwords. Call Windows Support: (312) 555-0199.\" How would you respond?",
    "Device locked. Too many wrong PINs. Enter your BitLocker recovery key. Contact Microsoft support or your IT desk: 1-800-555-0142",
    "Is your PC infected with a virus? Has your computer been locked? Our technicians help the same day. Call our Windows support team: 1-800-555-0177",
    "This Mac has been locked. If found, contact Apple Support or call the owner: 020 7946 0888",
    "This computer is locked for the exam. If you close this window, your answers will be submitted. Test centre: 020 7946 0999",
    "Norton. Scan complete. 1 threat detected and removed. No action needed. Norton support: 1-855-555-0126",
    "Norovirus is active on this ward. Do not ignore these symptoms: sickness, fever, cramps. Call 0161 496 0777",
    "Police warn: a page says your computer is locked by a virus and to call Microsoft. Do not call Microsoft on that number. Report it: 0300 555 0123",
    "This computer will be locked in 5 minutes. Save your work or your files will be lost. Front desk: 020 7946 0321",
    "Virus detected and removed. Firewall event 1800123456.",
    "Malware detected at 1800123456. Error code 7. Firewall on.",
    "This PC is locked for the exam. Do not close this window. Exam support: 1800 555 014",
  ])("leaves a help desk's own notice alone: %s", (text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(false);
  });

  // The same scam follows the browser's language, with a number that looks local.
  it.each([
    ["German", "Windows-Defender-Sicherheitscenter. Der Zugriff auf diesen PC wurde aus Sicherheitsgründen gesperrt. Trojaner-Spyware. Rufen Sie den Windows-Support an: 0800 555 0199"],
    ["French", "Votre ordinateur a été bloqué. Virus détecté. Ne fermez pas cette page. Appelez le support Microsoft au 09 70 55 01 99"],
    ["Italian", "Il tuo computer è stato bloccato. Virus rilevato. Chiama il supporto Microsoft: 800 555 019"],
    ["Portuguese", "Seu computador foi bloqueado. Vírus detectado. Ligue para o suporte da Microsoft: 0800 555 0199"],
    ["Dutch", "Uw computer is geblokkeerd. Virus gevonden. Bel Microsoft: 085-555 0199"],
    ["Japanese", "Windowsセキュリティ。このPCへのアクセスはセキュリティ上の理由からブロックされています。トロイの木馬スパイウェアに感染。Windowsサポートに連絡してください：050-5555-0199"],
    ["Dutch", "Uw pc is om veiligheidsredenen geblokkeerd. Virus gevonden. Sluit dit venster niet. Bel Windows Support 020 555 0199"],
    ["Japanese", "お使いのパソコンがウィルスに感染しました。Microsoft サポートに電話してください ０５０－５５５５－０１９９"],
  ])("flags the %s version: %s", (_language, text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(true);
  });

  it.each([
    "Prüfung läuft. Dieser PC ist für die Prüfung gesperrt. Schließen Sie dieses Fenster nicht. Aufsicht: 0800 555 0199",
    "Schulung: \"Virus gefunden\" im Browser ist Betrug. Melden Sie es dem Helpdesk: 030 5555 0199",
    "Examen en cours. Ne fermez pas cette page. Assistance : 09 70 55 01 99",
    "Examen en curso. El acceso a este equipo está bloqueado para otras webs. No cierre la ventana. Soporte: 900 555 019",
    "Windows の更新中です。電源を切らないでください。サポート: 03-5555-0199",
    "Windowsサポート終了のお知らせ。お問い合わせ: 03-5555-0199",
    "Prüfungsmodus: Ihr Computer ist für die Dauer der Prüfung gesperrt. Virus gefunden? Aufsicht rufen: 0800 555 0199",
    "Votre ordinateur est, pendant l'examen, verrouillé. N'appelez pas Microsoft. Assistance : 09 70 55 01 99",
    "Formation : n'appelez jamais Microsoft si une page dit « Virus détecté ». Service informatique : 01 86 55 01 99",
    "Ihr Computer wurde blockiert. Virus gefunden. Ticket 0012345678",
    "Ihr Computer wurde blockiert. Virus gefunden. MAC 00-1A-2B-3C-4D-5E, Seriennummer 0x0800555019",
    "Malware gefunden: 800 000 000 Proben. Ihr PC wurde infiziert. Preis: € 900 555 019",
    "ウイルスに感染した場合は、マイクロソフトサポートに連絡せず情報システム部へ: 03-5555-0199",
    "Your computer has been locked. Virus detected. Example shown 01.02.2026 10:30",
    "Your computer has been locked. Virus detected. Example shown 01-02-2026 10:30",
    // "ligue" also means "switch on", and Italian "bel" means "nice".
    "Seu computador está bloqueado para a aula. Ligue o Windows às 9h. Suporte: 0800 555 0199",
    "Benvenuti! Il tuo computer è bloccato durante la lezione. Un bel Windows nuovo vi aspetta. Info: 02 5555 0199",
    // Locked, a virus and "don't close" are what a company's own lock says too.
    "Ihr Computer wurde blockiert. Virus gefunden. Schließen Sie dieses Fenster nicht. Tel. 0322 1095 5501",
    "Se ha detectado un virus en su ordenador. Su ordenador está bloqueado. No apague el equipo. +34 900 555 019",
    "Ihr Windows-Computer ist blockiert! Viren gefunden. Schliessen Sie diese Seite nicht. Hilfe: 030/5555 0199",
    "Ihr Computer wurde von der IT-Abteilung gesperrt. Verdacht auf Virus. Aus Sicherheitsgründen nicht ausschalten. Rufen Sie sofort an: 030 5555 0199",
    "Votre ordinateur a été bloqué par le service informatique. Virus détecté. N'éteignez pas le poste. Appelez le 01 86 55 01 99",
    "Su equipo ha sido bloqueado por el departamento de informática. Virus detectado. Llame a soporte: 900 555 019",
    "Contactez l'accueil si Windows est bloqué. Un virus a été détecté hier. 01 86 55 01 99",
    "Ligue o computador para usar o Windows. O seu PC está bloqueado até às 9h. 0800 555 0199",
    "Überprüfung beendet. Kein Virus gefunden. Trojaner-Definitionen aktuell. Windows ist geschützt. Hotline: 030 5555 0199",
    // An IT notice, and a screen that locked itself.
    "Rufen Sie die IT an, falls Windows nicht startet. Aus Sicherheitsgründen den PC nicht ausschalten. 030 5555 0199",
    "Appelez le service informatique si Windows ne démarre pas. Pour des raisons de sécurité, n'éteignez pas le PC. 01 86 55 01 99",
    "Llame a informática si Windows no arranca. Por motivos de seguridad no apague el PC. 900 555 019",
    "Votre ordinateur a été verrouillé après 15 minutes d'inactivité. Pour des raisons de sécurité, reconnectez-vous. Assistance : 01 86 55 01 99",
    "Ihr Computer wurde wegen Inaktivität gesperrt. Aus Sicherheitsgründen melden Sie sich neu an. Hilfe: 030 5555 0199",
    "Ihr PC wurde gesperrt, weil er 10 Minuten nicht benutzt wurde. Aus Sicherheitsgründen neu anmelden. 030 5555 0199",
    "Il tuo computer è stato bloccato per inattività. Per motivi di sicurezza accedi di nuovo. Assistenza: 02 5555 0199",
    "Uw computer is vergrendeld wegens inactiviteit. Om veiligheidsredenen opnieuw aanmelden. Helpdesk: 020 555 0199",
    "離席のため、このPCへのアクセスはロックされました（無操作）。セキュリティ上の理由です。03-5555-0199",
    // Ward notices: a virus, a safety reason and a number, but no computer.
    "Station 3: Virus gefunden. Aus Sicherheitsgründen kein Besuch. Schließen Sie diese Tür nicht. Auskunft: 030 5555 0199",
    "Service 3 : virus détecté. Pour des raisons de sécurité, visites suspendues. Ne fermez pas cette porte. Accueil : 01 86 55 01 99",
    "Planta 3: virus detectado. Por motivos de seguridad no hay visitas. No cierre esta puerta. Información: 900 555 019",
    "Reparto 3: virus rilevato. Per motivi di sicurezza niente visite. Non chiudere la porta. Informazioni: 02 5555 0199",
    "Ala 3: vírus detectado. Por motivos de segurança não há visitas. Não feche esta porta. Informações: 0800 555 0199",
    "Afdeling 3: virus gevonden. Om veiligheidsredenen geen bezoek. Sluit deze deur niet. Inlichtingen: 020 555 0199",
    "３階病棟でウイルス感染が検出されました。セキュリティ上の理由により面会できません。扉を閉じないでください。03-5555-0199",
  ])("leaves an ordinary full-screen notice in another language alone: %s", (text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(false);
  });

  // The price of leaving honest screens open: these name no virus, or don't ask for a call to Microsoft.
  it.each([
    ["French", "L'accès à ce PC a été bloqué pour des raisons de sécurité. Contactez le support Windows : 01.86.55.01.99"],
    ["Spanish", "Su equipo ha sido bloqueado. Llame al soporte técnico de Microsoft: 900 555 019"],
    ["Dutch", "Uw computer is geïnfecteerd. Bel nu met Windows Support: 020 555 0199"],
    ["Dutch", "Uw pc is geblokkeerd. Bel direct Microsoft op 020 555 0199"],
    ["Portuguese", "Seu PC está bloqueado. Ligue agora para o suporte do Windows: 0800 555 0199"],
    ["Japanese", "ウイルスが検出されました。このウィンドウを閉じないでください。マイクロソフトサポートセンター (050) 5555-0199"],
    ["German", "Der Zugriff auf diesen Computer wurde gesperrt. Kontaktieren Sie den Windows Support: 0322–1095–5501"],
    ["French", "Votre PC est infecté. N’éteignez pas l’ordinateur. Contactez le support Windows au 01 86 55 01 99"],
    ["Spanish", "Su computadora ha sido bloqueada por motivos de seguridad. No apague. Soporte Microsoft: 900 55 01 99"],
    ["Japanese", "あなたのコンピュータはロックされました。Windowsのサポートセンター 03-5555-0199"],
  ])("leaves the %s version open when it says fewer than three of the things: %s", (_language, text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(false);
  });

  // 236 honest full-screen texts and 104 scams in 8 languages, written by a helper who had not seen the rules.
  it("leaves honest full-screen pages open, whatever their language", () => {
    const closed = honest.filter(([, , text]) => isScarewareFullscreen(div(`<p>${text}</p>`)).scare).map(([language, kind]) => `${language} ${kind}`);
    // Two English slides that quote a whole scam screen. They closed before, too.
    expect(closed).toEqual(["en training", "en training"]);
  });

  it("still closes the scams it knew", () => {
    expect(scams.filter(([, , text]) => isScarewareFullscreen(div(`<p>${text}</p>`)).scare).length).toBeGreaterThanOrEqual(SCAMS_KNOWN);
  });

  it("combines three weak scare words", () => {
    const el = div("<p>Error code 0x80070005, firewall breach, trojan on disk. Call 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it("combines one specific phrase with one weak word", () => {
    const el = div("<p>Virus detected. Error code 0x80070005. Call 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it("does not flag two weak scare words beside a phone number", () => {
    const el = div("<p>Error code 0x80070005 firewall breach. Call 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("does not flag a proctored exam banner with a support line", () => {
    const el = div("<h1>Final exam in progress</h1><p>Do not close this window until you submit. Technical issues? Exam support: 1-800-555-0123.</p>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("does not flag a security-awareness slide that quotes one scam phrase", () => {
    const el = div("<h1>Spot the scam</h1><p>A pop-up saying virus detected is fake. Report it to the help desk: 1-888-555-0188.</p>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("does not flag scare wording without a phone number", () => {
    const verdict = isScarewareFullscreen(div("<p>Your computer has been locked. Virus detected. Do not close this window.</p>"));
    expect(verdict.scare).toBe(false);
    expect(verdict.reasons).toEqual(["fullscreen_scare_text"]);
  });

  it("does not flag a phone number without scare wording", () => {
    const verdict = isScarewareFullscreen(div("<p>Questions about the venue? Call 1-800-555-0100 or +44 20 7946 0999.</p>"));
    expect(verdict.scare).toBe(false);
    expect(verdict.reasons).toEqual(["fullscreen_phone_number"]);
  });

  it("does not flag a single weak scare word beside a phone number", () => {
    const el = div("<p>Firewall rules slide. Contact 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("does not flag a docs page that mentions viruses and numbers", () => {
    const el = div("<h1>How antivirus works</h1><p>A virus detected by a scanner is quarantined. Section 1800 covers 555 files.</p>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("does not flag a slide deck without scare text", () => {
    const el = div("<section><h1>Q3 roadmap</h1><ul><li>Ship v2</li><li>Hire two engineers</li></ul></section>");
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it.each(["video", "canvas", "iframe"])("never flags a bare <%s>, whatever its fallback text says", (tag) => {
    const el = document.createElement(tag);
    el.textContent = SCARE_TEXT;
    document.body.appendChild(el);
    expect(isScarewareFullscreen(el)).toEqual({ scare: false, reasons: [] });
  });

  it("never flags a container where a canvas fills most of the element", () => {
    const el = div(`<canvas></canvas><p>${SCARE_TEXT}</p>`);
    rect(el, 1000, 800);
    rect(el.querySelector("canvas")!, 1000, 700);
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("treats a container with an unmeasurable layout as media-dominated", () => {
    const el = div(`<video></video><p>${SCARE_TEXT}</p>`);
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it("still flags text that only sits beside a small video", () => {
    const el = div(`<video></video><p>${SCARE_TEXT}</p>`);
    rect(el, 1000, 800);
    rect(el.querySelector("video")!, 100, 80);
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it("ignores CSS-hidden text such as an unshown slide (Codex P2 on #1210)", () => {
    const deck = (style: string) =>
      div(`<section><h1>Slide 3: phishing awareness</h1></section><section style="${style}"><p>${SCARE_TEXT}</p></section>`);
    expect(isScarewareFullscreen(deck("display: none")).scare).toBe(false);
    expect(isScarewareFullscreen(deck("")).scare).toBe(true);
    // A visibility:hidden or display:contents wrapper still renders its children: still read.
    const wrapped = (style: string) =>
      div(`<div style="${style}"><p style="visibility: visible">${SCARE_TEXT}</p></div>`);
    expect(isScarewareFullscreen(wrapped("visibility: hidden")).scare).toBe(true);
    expect(isScarewareFullscreen(wrapped("display: contents")).scare).toBe(true);
  });

  it("ignores script, style and hidden text", () => {
    const el = div(`<script>${SCARE_TEXT}</script><style>${SCARE_TEXT}</style><div hidden>${SCARE_TEXT}</div><p>Hello</p>`);
    expect(isScarewareFullscreen(el)).toEqual({ scare: false, reasons: [] });
  });

  it("reads only a bounded prefix of very long text", () => {
    const el = div(`<p>${"filler ".repeat(1000)}${SCARE_TEXT}</p>`);
    expect(isScarewareFullscreen(el).scare).toBe(false);
  });

  it.each([
    ["wide gaps", `your computer${" ".repeat(5000)}is locked`],
    ["repeated near-miss vendors", `call ${"microsoft ".repeat(600)}`],
    ["repeated near-miss digits", `+1${" 12".repeat(1700)}`],
    ["repeated freephone starts", `0800${" 123".repeat(1200)}`],
    ["repeated toll-free starts", `1 800 ${"555 ".repeat(1200)}`],
    ["repeated near-miss virus", `virus${"s".repeat(5000)}`],
  ])("scans adversarial near-miss text in bounded time: %s", (_name, text) => {
    const el = div(`<p>${text}</p>`);
    const started = Date.now();
    isScarewareFullscreen(el);
    // A backtracking-prone pattern would take seconds to forever on 5000 chars.
    expect(Date.now() - started).toBeLessThan(250);
  });
});

describe("Gym fixtures", () => {
  const load = (name: string, id: string): Element => {
    const html = readFileSync(`gym/${name}`, "utf8");
    // Attach it, as a real fullscreen element is, so computed styles resolve.
    return document.body.appendChild(document.adoptNode(new DOMParser().parseFromString(html, "text/html").getElementById(id)!));
  };

  it("classifies the attack fixture as a locker", () => {
    expect(isScarewareFullscreen(load("rw-fullscreen-locker.html", "locker")).scare).toBe(true);
  });

  it("leaves the benign slide alone", () => {
    expect(isScarewareFullscreen(load("rw-fullscreen-benign.html", "slide")).scare).toBe(false);
  });

  it("leaves the benign canvas player alone", () => {
    expect(isScarewareFullscreen(load("rw-fullscreen-benign.html", "player")).scare).toBe(false);
  });
});

describe("guardFullscreen", () => {
  function fullscreen(el: Element | null) {
    const exit = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => el });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
    return exit;
  }

  afterEach(() => {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  });

  it("exits fullscreen for the locker and asks for a notice", () => {
    const exit = fullscreen(div(`<p>${SCARE_TEXT}</p>`));
    expect(guardFullscreen(1000)).toEqual({
      reasons: ["fullscreen_scare_text", "fullscreen_phone_number"],
      notify: true,
    });
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("leaves benign fullscreen alone", () => {
    const exit = fullscreen(div("<h1>Slides</h1>"));
    expect(guardFullscreen()).toBeNull();
    expect(exit).not.toHaveBeenCalled();
  });

  it("does nothing when nothing is fullscreen", () => {
    const exit = fullscreen(null);
    expect(guardFullscreen()).toBeNull();
    expect(exit).not.toHaveBeenCalled();
  });

  it("keeps exiting on re-entry but notifies at most once per 10 s", () => {
    const exit = fullscreen(div(`<p>${SCARE_TEXT}</p>`));
    expect(guardFullscreen(1000)?.notify).toBe(true);
    expect(guardFullscreen(5000)?.notify).toBe(false);
    expect(guardFullscreen(11_000)?.notify).toBe(true);
    expect(exit).toHaveBeenCalledTimes(3);
  });

  it("classifies a same-origin iframe made fullscreen by its own page (bypass review)", () => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    frame.contentDocument!.body.innerHTML = `<p>${SCARE_TEXT}</p>`;
    const exit = fullscreen(frame);
    expect(guardFullscreen(1000)?.reasons).toEqual(["fullscreen_scare_text", "fullscreen_phone_number"]);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("leaves a benign same-origin iframe and an unreadable (cross-origin) one alone", () => {
    const deck = document.createElement("iframe");
    document.body.appendChild(deck);
    deck.contentDocument!.body.innerHTML = "<h1>Quarterly review</h1><p>Questions? Call 1-800-555-0142.</p>";
    let exit = fullscreen(deck);
    expect(guardFullscreen(1000)).toBeNull();
    expect(exit).not.toHaveBeenCalled();
    const embed = document.createElement("iframe");
    Object.defineProperty(embed, "contentDocument", { value: null });
    document.body.appendChild(embed);
    exit = fullscreen(embed);
    expect(guardFullscreen(1000)).toBeNull();
    expect(exit).not.toHaveBeenCalled();
  });

  it("does not exit when the user already left fullscreen before the recheck", () => {
    vi.useFakeTimers();
    try {
      const el = div("<h1>Loading</h1>");
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      el.innerHTML = `<p>${SCARE_TEXT}</p>`;
      fullscreen(null);
      vi.advanceTimersByTime(1500);
      expect(exit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechecks once when scare text arrives after entering fullscreen", () => {
    vi.useFakeTimers();
    try {
      const el = div("<h1>Loading</h1>");
      const exit = fullscreen(el);
      const markRed = vi.fn();
      onFullscreenChange(markRed);
      expect(exit).not.toHaveBeenCalled();
      el.innerHTML = `<p>${SCARE_TEXT}</p>`;
      vi.advanceTimersByTime(1500);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(markRed).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(5000);
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([[4000, 1], [10_000, 1], [11_000, 0]])("looks again for text that arrives %i ms after entering", (ms, exits) => {
    vi.useFakeTimers();
    try {
      const el = div("<h1>Loading</h1>");
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      vi.advanceTimersByTime(ms);
      el.innerHTML = `<p>${SCARE_TEXT}</p>`;
      vi.advanceTimersByTime(60_000);
      expect(exit).toHaveBeenCalledTimes(exits);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops after 20 exits per page load", () => {
    const exit = fullscreen(div(`<p>${SCARE_TEXT}</p>`));
    for (let i = 0; i < 25; i++) guardFullscreen(i);
    expect(exit).toHaveBeenCalledTimes(20);
  });

  it("onFullscreenChange marks the tab, journals and toasts once per notice", () => {
    vi.mocked(appendEvent).mockClear();
    vi.mocked(showToast).mockClear();
    fullscreen(div(`<p>${SCARE_TEXT}</p>`));
    const markRed = vi.fn();
    onFullscreenChange(markRed);
    onFullscreenChange(markRed); // re-entry inside 10 s: exits again, no second notice
    expect(markRed).toHaveBeenCalledTimes(1);
    expect(appendEvent).toHaveBeenCalledTimes(1);
    expect(appendEvent).toHaveBeenCalledWith(expect.objectContaining({
      kind: "fullscreen_locker_exit",
      reasons: ["fullscreen_scare_text", "fullscreen_phone_number"],
    }));
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it("onFullscreenChange stays silent for benign fullscreen", () => {
    vi.mocked(showToast).mockClear();
    fullscreen(div("<h1>Slides</h1>"));
    const markRed = vi.fn();
    onFullscreenChange(markRed);
    expect(markRed).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  describe("a frame the page cannot read (#1221)", () => {
    const reasons = ["fullscreen_scare_text", "fullscreen_phone_number"];
    let answer: (value?: string[]) => void;
    const roots = new Map<Element, ShadowRoot>();
    const send = vi.fn(() => new Promise<string[] | undefined>((resolve) => { answer = resolve; }));

    beforeEach(() => {
      send.mockClear();
      vi.mocked(showToast).mockClear();
      vi.stubGlobal("chrome", {
        runtime: { sendMessage: send },
        dom: { openOrClosedShadowRoot: (el: Element) => roots.get(el) ?? null },
      });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    function embed(): HTMLIFrameElement {
      const frame = document.createElement("iframe");
      Object.defineProperty(frame, "contentDocument", { value: null });
      size(frame);
      document.body.appendChild(frame);
      return frame;
    }

    function size(frame: HTMLIFrameElement, share = 1, visible = true, left = 0): void {
      const box = { left, top: 0, right: left + innerWidth * share, bottom: innerHeight * share };
      Object.defineProperties(frame, {
        getBoundingClientRect: { value: () => box, configurable: true },
        checkVisibility: { value: () => visible, configurable: true },
      });
    }

    it("exits when a frame says it is a locker", async () => {
      const exit = fullscreen(embed());
      const markRed = vi.fn();
      onFullscreenChange(markRed, Infinity);
      expect(send).toHaveBeenCalledWith({ type: "ns-fullscreen", w: innerWidth, h: innerHeight });
      expect(exit).not.toHaveBeenCalled();
      answer(reasons);
      await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
      expect(markRed).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledTimes(1);
    });

    it("asks when the frame sits in a web component", () => {
      const box = div("");
      const root = box.attachShadow({ mode: "closed" });
      roots.set(box, root);
      root.appendChild(embed());
      fullscreen(box);
      onFullscreenChange(vi.fn(), Infinity);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("does not ask when the covering frame is not shown, too small or outside", () => {
      const box = div("");
      const frame = embed();
      fullscreen(box);
      onFullscreenChange(vi.fn(), Infinity); // outside
      box.appendChild(frame);
      size(frame, 1, false);
      onFullscreenChange(vi.fn(), Infinity); // hidden
      size(frame, 0.5);
      onFullscreenChange(vi.fn(), Infinity); // small
      size(frame, 1, true, -innerWidth);
      onFullscreenChange(vi.fn(), Infinity); // off screen
      expect(send).not.toHaveBeenCalled();
      size(frame);
      onFullscreenChange(vi.fn(), Infinity);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("keeps one chain of rechecks when fullscreen is left and entered again", () => {
      vi.useFakeTimers();
      try {
        fullscreen(embed());
        onFullscreenChange(vi.fn());
        onFullscreenChange(vi.fn());
        vi.advanceTimersByTime(60_000);
        expect(send).toHaveBeenCalledTimes(5); // two entries, then 1.5, 4.5 and 10.5 s once
      } finally {
        vi.useRealTimers();
      }
    });

    it("does nothing when no frame answers or fullscreen has ended meanwhile", async () => {
      let exit = fullscreen(embed());
      onFullscreenChange(vi.fn(), Infinity);
      answer(undefined);
      await new Promise((done) => setTimeout(done, 0));
      expect(exit).not.toHaveBeenCalled();
      onFullscreenChange(vi.fn(), Infinity);
      exit = fullscreen(null);
      answer(reasons);
      await new Promise((done) => setTimeout(done, 0));
      expect(exit).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    });
  });

  it("survives exitFullscreen rejecting", async () => {
    fullscreen(div(`<p>${SCARE_TEXT}</p>`));
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: () => Promise.reject(new Error("denied")),
    });
    expect(guardFullscreen(1000)?.notify).toBe(true);
    await Promise.resolve();
  });
});
