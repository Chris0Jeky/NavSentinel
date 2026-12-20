// @vitest-environment happy-dom
// measure-fp login-form survey (#801): records where password forms submit so a
// Tranco run measures how often real sites post logins to an IP literal.
import { afterEach, describe, expect, it } from "vitest";
import { classifyLoginFormActions, collectLoginFormActionsInPage, hostIsIpLiteral } from "../scripts/login-form-actions.mjs";
import { isIPAddress } from "../extension/src/shared/domain";

const PAGE = "https://www.example.org/account/login";

// happy-dom's own API for moving the document to another origin.
const happyDOM = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;

function setPage(html: string, url = PAGE) {
  happyDOM.setURL(url);
  document.body.innerHTML = html;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("hostIsIpLiteral", () => {
  const hostnames = [
    "1.2.3.4", "127.0.0.1", "[2001:db8::1]", "[::1]", "[::ffff:1.2.3.4]",
    "example.com", "1.2.3.4.example.com", "localhost", "xn--pypal-4ve.com", "",
  ];

  it.each(hostnames)("agrees with the extension's isIPAddress for %j", (hostname) => {
    expect(hostIsIpLiteral(hostname)).toBe(hostname !== "" && isIPAddress(hostname));
  });

  it("sees URL-canonicalised IPv4 forms as IP literals", () => {
    expect(hostIsIpLiteral(new URL("https://0x7f.1/x").hostname)).toBe(true);
    expect(hostIsIpLiteral(new URL("https://2130706433/x").hostname)).toBe(true);
  });
});

describe("classifyLoginFormActions", () => {
  it("flags IP-literal actions and keeps domain actions unflagged", () => {
    const rows = classifyLoginFormActions([
      { pageUrl: PAGE, actionUrl: "https://1.2.3.4/collect" },
      { pageUrl: PAGE, actionUrl: "https://[2001:db8::1]/collect" },
      { pageUrl: PAGE, actionUrl: "/session" },
    ]);
    expect(rows.map((r) => [r.actionHost, r.ipLiteral])).toEqual([
      ["1.2.3.4", true],
      ["[2001:db8::1]", true],
      ["www.example.org", false],
    ]);
    expect(rows[2]?.actionUrl).toBe("https://www.example.org/session");
  });

  it("drops non-http(s) and unparseable actions", () => {
    expect(classifyLoginFormActions([
      { pageUrl: PAGE, actionUrl: "javascript:void(0)" },
      { pageUrl: PAGE, actionUrl: "about:blank" },
      { pageUrl: "not a url", actionUrl: "also not" },
    ])).toEqual([]);
  });
});

describe("collectLoginFormActionsInPage", () => {
  it("returns only forms with a password field, resolved against the page", () => {
    setPage(`
      <form action="/search"><input name="q"></form>
      <form action="https://1.2.3.4/collect"><input type="email"><input type="PASSWORD"></form>
      <form><input type="password"></form>
    `);
    const rows = collectLoginFormActionsInPage();
    expect(rows).toEqual([
      { pageUrl: PAGE, actionUrl: "https://1.2.3.4/collect" },
      { pageUrl: PAGE, actionUrl: PAGE },
    ]);
  });

  it("includes a submit control's formaction override", () => {
    setPage(`
      <form action="/login"><input type="password">
        <button formaction="https://5.6.7.8/steal">Sign in</button>
      </form>
    `);
    const rows = classifyLoginFormActions(collectLoginFormActionsInPage());
    expect(rows.map((r) => [r.actionHost, r.ipLiteral])).toEqual([
      ["www.example.org", false],
      ["5.6.7.8", true],
    ]);
  });

  it("counts a password field and submit button joined to the form with form=id", () => {
    setPage(`
      <form id="login" action="/session"></form>
      <input type="password" form="login">
      <button form="login" formaction="https://9.9.9.9/collect">Sign in</button>
      <form id="search" action="/search"><input name="q"></form>
    `);
    const rows = classifyLoginFormActions(collectLoginFormActionsInPage());
    expect(rows.map((r) => [r.actionHost, r.ipLiteral])).toEqual([
      ["www.example.org", false],
      ["9.9.9.9", true],
    ]);
  });

  it("still works from its source text alone, as page.evaluate runs it", () => {
    // Playwright serialises the function, so it must not close over module scope.
    setPage(`<form action="https://1.2.3.4/x"><input type="password"></form>`);
    const rerun = new Function(`return (${collectLoginFormActionsInPage.toString()})();`) as () => unknown;
    expect(rerun()).toEqual([{ pageUrl: PAGE, actionUrl: "https://1.2.3.4/x" }]);
  });

  it("returns nothing on a page without login forms", () => {
    setPage(`<form action="/subscribe"><input type="email"></form>`);
    expect(collectLoginFormActionsInPage()).toEqual([]);
  });
});
