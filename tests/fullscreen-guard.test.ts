// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetFullscreenGuard,
  guardFullscreen,
  isScarewareFullscreen,
  onEscape,
  onFullscreenChange,
} from "../extension/src/content/fullscreen_guard";
import { appendEvent } from "../extension/src/shared/storage";
import { showToast } from "../extension/src/content/ui_toast";

const mode = vi.hoisted(() => ({ defaultMode: "smart" }));
vi.mock("../extension/src/shared/storage", () => ({
  appendEvent: vi.fn(() => Promise.resolve()),
  getNavSettings: vi.fn(() => Promise.resolve(mode)),
}));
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

  it("combines three weak scare words", () => {
    const el = div("<p>Error code 0x80070005, firewall breach, trojan on disk. Call 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  it("combines one specific phrase with one weak word", () => {
    const el = div("<p>Virus detected. Error code 0x80070005. Call 1-800-555-0100</p>");
    expect(isScarewareFullscreen(el).scare).toBe(true);
  });

  // What public write-ups quote of real pages, with the numbers replaced.
  it.each([
    ["2021", "Windows_Firewall_Protection_Alert ! Pornographic_Spyware Alert - Error Code: #0x268d3(00x7) Access to this PC has been blocked for security reasons. Contact Windows Support: +1-866-555-0110 [Quick Support]"],
    ["2021, a local number", "Windows Defender Security Center. Threat Detected: DOSAttack Spyware. Access to this PC has been blocked for security reasons. Contact Windows Support: 1-865-555-0172 (Toll Free) OK Cancel"],
    ["2023", "Windows Defender Security Center App: Ads.financetrack(2).dll Threats Detected: Trojan Spyware Access to this PC has been blocked for security reasons. Contact Windows Support: +1-888-555-0137 (Security Toll-Free)"],
    ["2023, little text", "IP: Location: ISP: Access to this PC has been blocked for security reasons. Contact Windows Support: +1-844-555-0157"],
    ["September 2026", "Microsoft Defender Security Center. Scan complete. Malware infection found on this PC. Do not restart or operate the computer. Call immediately 1-888-555-0103"],
    ["December 2026", "Windows Security. Windows blocked unauthorized scripts. A certified Microsoft technician must verify the system. Trojan:Win32/Hive.ZY. Identity theft attempt. Microsoft Support +1 (888) 555-0109"],
  ])("flags the wording of real pages: %s", (_year, text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(true);
  });

  it.each([
    "How to get help from Microsoft. If your device is locked, sign in at account.microsoft.com. If a virus is found, run Defender Offline. You can also contact Microsoft Support by phone: 1-800-555-0176.",
    "Access to this PC is blocked after 10 pm. Reception: 1-800-555-0100",
    "Our Microsoft certified technicians remove viruses, spyware and trojans the same day. 1-800-555-0177",
  ])("leaves honest wording alone: %s", (text) => {
    expect(isScarewareFullscreen(div(`<p>${text}</p>`)).scare).toBe(false);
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
    Object.defineProperty(Document.prototype, "fullscreenElement", { configurable: true, get: () => el });
    Object.defineProperty(Document.prototype, "exitFullscreen", { configurable: true, value: exit });
    return exit;
  }

  afterEach(() => {
    Reflect.deleteProperty(Document.prototype, "fullscreenElement");
    Reflect.deleteProperty(Document.prototype, "exitFullscreen");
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

  describe("a page that holds the person there", () => {
    // Too little for the wording alone, in any language.
    const FRENCH = "Alerte Windows. Votre PC est bloqué. Cheval de Troie détecté. Appelez l'assistance Microsoft : 01 55 50 01 33";
    const ENGLISH = "Windows: this computer is infected by a virus. Do not turn it off. 1-888-555-0119";
    const EXAM = "This computer is locked until you submit. Do not close the browser. Error code 14: test centre office (312) 555-0173";
    /** capture_isolated hears the key itself: tests/fullscreen-escape-wiring.test.ts. */
    const press = (): void => onEscape(vi.fn());
    const later = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
    beforeEach(() => {
      vi.useFakeTimers();
      mode.defaultMode = "smart";
      vi.mocked(appendEvent).mockClear();
    });
    afterEach(() => { vi.useRealTimers(); });

    it("closes when Escape did not get the person out", async () => {
      const exit = fullscreen(div(`<p>${FRENCH}</p>`));
      onFullscreenChange(vi.fn());
      await later(20_000);
      expect(exit).not.toHaveBeenCalled();
      press();
      await later(500);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(appendEvent).toHaveBeenCalledWith(expect.objectContaining({
        reasons: ["fullscreen_held", "fullscreen_scare_text", "fullscreen_phone_number"],
      }));
    });

    it.each<[string, string, () => void]>([
      ["an exam that locks the keyboard", EXAM, () => press()],
      ["Heedline switched off meanwhile", FRENCH, () => { mode.defaultMode = "off"; press(); }],
    ])("stays out of it: %s", async (_name, text, act) => {
      const exit = fullscreen(div(`<p>${text}</p>`));
      onFullscreenChange(vi.fn());
      act();
      await later(20_000);
      expect(exit).not.toHaveBeenCalled();
    });

    it("does not count an Escape that worked", async () => {
      const el = div(`<p>${FRENCH}</p>`);
      fullscreen(el);
      onFullscreenChange(vi.fn());
      press();
      const exit = fullscreen(null);
      await later(20_000);
      fullscreen(el);
      onFullscreenChange(vi.fn());
      await later(20_000);
      expect(exit).not.toHaveBeenCalled();
    });

    /** Leaves full screen and is back in it after `ms`. */
    const back = async (el: Element, ms: number) => {
      fullscreen(null);
      window.dispatchEvent(new Event("fullscreenchange"));
      await later(ms);
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      return exit;
    };

    it.each([
      ["tells the person about their computer, back once", ENGLISH, 1, 5_000, 1],
      ["the same, but later", ENGLISH, 1, 11_000, 0],
      ["says less, back once: the person may have pressed the button again", FRENCH, 1, 5_000, 0],
      ["says less, back time after time", FRENCH, 2, 5_000, 1],
      ["says less, back now and then", FRENCH, 4, 11_000, 0],
    ])("a page that is back in full screen: %s", async (_name, text, times, ms, exits) => {
      const el = div(`<p>${text}</p>`);
      fullscreen(el);
      onFullscreenChange(vi.fn());
      let exit = vi.fn(() => Promise.resolve());
      for (let i = 0; i < times; i++) exit = await back(el, ms);
      expect(exit).toHaveBeenCalledTimes(exits);
    });

    it("closes a page again that is back after Heedline closed it", async () => {
      const el = div(`<p>${FRENCH}</p>`);
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      press();
      await later(500);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(await back(el, 1_000)).toHaveBeenCalledTimes(1);
    });

    it("still knows of the Escape when the page shows another element full screen", async () => {
      const el = div(`<div>${FRENCH}</div>`);
      fullscreen(el);
      onFullscreenChange(vi.fn());
      press();
      const exit = fullscreen(el.firstElementChild);
      await later(500);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it("counts the strong wording too when the number is an unusual one", async () => {
      const exit = fullscreen(div("<p>Your computer has been locked. Do not close this window. Call Microsoft Support: 910 555 014</p>"));
      onFullscreenChange(vi.fn());
      expect(exit).not.toHaveBeenCalled();
      press();
      await later(500);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it("looks again at every Escape: the number may come late", async () => {
      const el = div("<p>Alerte Windows. Votre PC est bloqué. Cheval de Troie détecté.</p>");
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      press();
      await later(30_000);
      expect(exit).not.toHaveBeenCalled();
      el.append(" Appelez l'assistance Microsoft : 01 55 50 01 33");
      press();
      press();
      await later(500);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it("knows a phone number from a date, span of years, round amount, address or version", async () => {
      const news = "Hackers target Windows servers.";
      for (const [text, exits] of [
        ["Updated 2026-12-28.", 0], ["Updated 28 12 2026.", 0], ["The years 2025-2026.", 0], ["10 000 000 victims.", 0],
        ["Call 910 555 014 now.", 1],
        ["Call 910 555 014.", 1], ["Llame al 91 555 01 88. No cierre esta ventana.", 1], ["Rufen Sie 030 23125 811 an.", 1],
        ["Server 192.168.100.200.", 0], ["Build 10.0.19045.3803.", 0], ["Since 12:30:45 on 01.12.2026.", 0],
      ] as const) {
        _resetFullscreenGuard();
        const exit = fullscreen(div(`<p>${news} ${text}</p>`));
        press();
        await later(500);
        expect(exit, text).toHaveBeenCalledTimes(exits);
      }
    });

    it("counts a pointer that is hidden at once, not one that a slide deck puts away later", async () => {
      const el = div(`<p>${ENGLISH}</p>`);
      const exit = fullscreen(el);
      onFullscreenChange(vi.fn());
      await later(4_000);
      el.style.cursor = "none";
      await later(20_000);
      expect(exit).not.toHaveBeenCalled();
      _resetFullscreenGuard();
      onFullscreenChange(vi.fn());
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it("counts an alarm that loops, not a sound that ends", () => {
      const exit = fullscreen(div(`<p>${ENGLISH}</p>`));
      const alarm = document.body.appendChild(document.createElement("audio"));
      Object.defineProperty(alarm, "paused", { value: false });
      guardFullscreen(1000);
      expect(exit).not.toHaveBeenCalled();
      alarm.loop = true;
      alarm.muted = true;
      guardFullscreen(1500);
      expect(exit, "nobody hears it").not.toHaveBeenCalled();
      alarm.muted = false;
      guardFullscreen(2000);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    // <img name="fullscreenElement"> and the like hide the document's own members.
    it.each(["fullscreenElement", "elementFromPoint", "exitFullscreen", "addEventListener", "body"])(
      "works on a page with an image named %s", async (name) => {
        const image = document.createElement("img");
        const exit = fullscreen(div(`<p>${SCARE_TEXT}</p>`));
        Object.defineProperty(document, name, { configurable: true, value: image });
        try {
          onFullscreenChange(vi.fn());
        } finally {
          Reflect.deleteProperty(document, name);
        }
        expect(exit).toHaveBeenCalledTimes(1);
      });

    it("closes no honest screen for its topic or its number alone", () => {
      const lesson = div("<p>Lesson 4: how hackers spread a virus. Questions? (312) 555-0173</p>");
      expect(isScarewareFullscreen(lesson, 2).scare, "it claims nothing about a computer").toBe(false);
      // One sign of a hold is not enough to take any local number for the scam's.
      const strong = div("<p>Virus detected. Do not close this window. (312) 555-0173</p>");
      expect(isScarewareFullscreen(strong, 1).scare).toBe(false);
      expect(isScarewareFullscreen(strong, 2).scare).toBe(true);
    });

    it("leaves a wallboard with a hidden pointer alone", () => {
      const el = div("<p>SOC wall. Blocked today: malware 12. Windows servers patched: 98%. On call: +1 512 555 0147</p>");
      el.style.cursor = "none";
      const exit = fullscreen(el);
      guardFullscreen(1000);
      expect(exit).not.toHaveBeenCalled();
    });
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
      expect(send).toHaveBeenCalledWith({ type: "ns-fullscreen", w: innerWidth, h: innerHeight, hold: 0 });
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
