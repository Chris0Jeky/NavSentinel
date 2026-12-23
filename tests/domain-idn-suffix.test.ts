import { describe, expect, it } from "vitest";
import { getRegistrableDomain } from "../extension/src/shared/domain";

/** The host as a page, a sender or a navigation event reports it: IDN labels in punycode. */
const browserHost = (host: string): string => new URL(`https://${host}/`).hostname;

describe("getRegistrableDomain on suffixes with non-ASCII labels", () => {
  it.each([
    ["second-level label under an ASCII name", "公司.cn"],
    ["second-level label with a Latin diacritic", "ålesund.no"],
    ["third-level label under an ASCII name", "våler.østfold.no"],
    ["right-to-left label under an IDN top-level name", "ישוב.ישראל"],
    ["IDN label under an IDN top-level name", "個人.香港"],
    ["right-to-left IDN top-level name", "امارات"],
    ["IDN top-level name", "みんな"],
  ])("keeps two owners apart: %s (%s)", (_, suffix) => {
    const encoded = browserHost(suffix);
    expect(encoded).toMatch(/xn--/);
    expect(getRegistrableDomain(browserHost(`www.owner-a.${suffix}`))).toBe(`owner-a.${encoded}`);
    expect(getRegistrableDomain(browserHost(`www.owner-b.${suffix}`))).toBe(`owner-b.${encoded}`);
  });

  it("still joins the hosts of one owner", () => {
    expect(getRegistrableDomain(browserHost("login.owner.公司.cn"))).toBe(getRegistrableDomain(browserHost("shop.owner.公司.cn")));
  });
});
