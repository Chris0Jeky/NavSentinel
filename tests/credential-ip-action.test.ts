// Regression for #801: a credential form posting to an IP literal gets an IP signal.
import { describe, expect, it } from "vitest";
import { computeCredentialRisk } from "../extension/src/shared/domain";
import type { CredentialSettings } from "../extension/src/shared/storage";

const config: CredentialSettings = {
  mode: "smart",
  promptOnUntrustedDomain: true,
  promptOnMediumRisk: true,
  mediumRiskThreshold: 40,
  blockHttpPasswordSubmit: true,
  warnOnPaste: true,
  similarity: { enabled: true, maxDistance: 2 },
};

const risk = (pageUrl: string, actionUrl: string, trustedDomains: string[] = []) =>
  computeCredentialRisk({ pageUrl, actionUrl, trustedDomains, config });

const codes = (r: { reasons: Array<{ code: string }> }) => r.reasons.map((x) => x.code);
const ipCodes = (r: { reasons: Array<{ code: string }> }) => codes(r).filter((c) => /(^|_)IP(_|$)/.test(c));

const PAGE = "https://blog.example.org/login";

describe("#801: credential form posting to an IP literal", () => {
  it.each([
    ["IPv4", "https://1.2.3.4/collect"],
    ["IPv6", "https://[2001:db8::1]/collect"],
  ])("%s action raises an IP signal and reaches medium", (_label, action) => {
    const ip = risk(PAGE, action);
    const domain = risk(PAGE, "https://collector.example.net/collect");
    expect(ipCodes(ip).length).toBeGreaterThan(0);
    expect(ip.score).toBeGreaterThan(domain.score);
    expect(ip.score).toBeGreaterThanOrEqual(40);
    expect(["medium", "high"]).toContain(ip.severity);
    // The cross-site signal still fires alongside it.
    expect(codes(ip)).toContain("CROSS_SITE_ACTION");
  });

  it("the IP reason has a readable label", () => {
    const ip = risk(PAGE, "https://1.2.3.4/collect");
    const reason = ip.reasons.find((r) => /(^|_)IP(_|$)/.test(r.code))!;
    expect(reason.label.length).toBeGreaterThan(5);
  });

  it("guard: a domain action is unchanged", () => {
    const r = risk(PAGE, "https://collector.example.net/collect");
    expect(ipCodes(r)).toEqual([]);
    expect(codes(r).sort()).toEqual(["CROSS_SITE_ACTION", "UNTRUSTED_DOMAIN"]);
    expect(r.score).toBe(28);
  });

  it("guard: page IP_HOST still fires for an IP page posting to a domain", () => {
    const r = risk("https://1.2.3.4/login", "https://collector.example.net/collect");
    expect(ipCodes(r)).toEqual(["IP_HOST"]);
  });

  it("guard: an IP page posting to a different IP host scores exactly as before", () => {
    // Before #801: IP_HOST (35) + CROSS_SITE_ACTION (18) + UNTRUSTED_DOMAIN (10).
    const r = risk("https://1.2.3.4/login", "https://5.6.7.8/collect");
    expect(ipCodes(r)).toEqual(["IP_HOST"]);
    expect(r.score).toBe(63);
  });

  it("guard: trusted same-site form stays quiet", () => {
    const r = risk("https://accounts.example.com/login", "/session", ["example.com"]);
    expect(r.reasons).toEqual([]);
    expect(r.score).toBe(0);
  });
});
