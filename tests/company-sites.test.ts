import { describe, expect, it } from "vitest";

import { COMPANY_SITES, isSameCompany } from "../extension/src/shared/company_sites";
import { getRegistrableDomain } from "../extension/src/shared/domain";

describe("main sites of one company", () => {
  it.each([
    ["www.bbc.com", "www.bbc.co.uk"],
    ["bbc.co.uk", "WWW.BBC.COM"],
    ["www.google.de", "accounts.google.com"],
    ["login.live.com", "www.microsoft.com"],
    ["www.apple.com", "account.apple.com"],
    ["yandex.ru", "sso.ya.ru"],
    ["www.myfritz.net", "sso.myfritz.net"],
    ["www.adidas.de", "www.adidas.com"],
    ["www.zalando.de", "www.zalando.at"],
    ["www.airbnb.com", "www.airbnb.co.uk"],
    ["www.amazon.com", "www.amazon.co.uk"],
  ])("%s and %s belong together", (a, b) => expect(isSameCompany(a, b)).toBe(true));

  it.each([
    ["outlook.live.com", "www.microsoft.com"],
    ["sites.google.com", "www.google.de"],
    ["forms.office.com", "www.microsoft.com"],
    ["outlook.office.com", "www.microsoft.com"],
    ["www.abc123.myfritz.net", "sso.myfritz.net"],
  ])("lets %s, where a stranger can publish, send people to %s but not the other way", (from, to) => {
    expect(isSameCompany(from, to)).toBe(true);
    expect(isSameCompany(to, from)).toBe(false);
  });

  it.each([
    ["another company", "www.bbc.com", "www.microsoft.com"],
    ["a site that is not listed", "www.bbc.com", "bbc.example"],
    ["two sites that are not listed", "a.example", "b.example"],
    ["a name that only looks alike", "www.bbc.com", "www.bbc.co.uk.example"],
    ["where anyone can share a document", "www.apple.com", "www.icloud.com"],
    ["a name that only ends alike", "www.microsoft.com", "notlive.com"],
    ["a company name in front of a stranger's", "www.microsoft.com", "www.live.com.example"],
    ["an empty name", "", ""],
  ])("does not join %s", (_label, a, b) => {
    expect(isSameCompany(a, b)).toBe(false);
    expect(isSameCompany(b, a)).toBe(false);
  });

  it("lists each address once, in plain form, and no shared ending", () => {
    const all = COMPANY_SITES.flat();
    expect(new Set(all).size).toBe(all.length);
    for (const host of all) {
      expect(host).toMatch(/^(?!www\.)[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      // A shared ending, such as co.uk, would make every name under it its own site.
      // myfritz.net is one too, but its own front page is the company's (routers are tested above).
      if (host === "myfritz.net") continue;
      expect(getRegistrableDomain(`probe.${host}`), host).not.toBe(`probe.${host}`);
    }
    for (const sites of COMPANY_SITES) expect(sites.length).toBeGreaterThan(1);
  });
});
