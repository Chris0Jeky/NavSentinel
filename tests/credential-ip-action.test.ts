// Regression for #801: a credential form posting to an IP literal gets an IP signal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isCrossSiteCredentialAction, shouldPromptCredentialSubmit } from "../extension/src/content/credential_guard_model";
import { computeCredentialRisk } from "../extension/src/shared/domain";
import { addTrustedDomain, getTrustedDomains } from "../extension/src/shared/storage";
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

// The warning decision the submit guard makes from that score.
const warns = (pageUrl: string, actionUrl: string, trusted: string[], settings: Partial<CredentialSettings> = {}) => {
  const cfg = { ...config, ...settings };
  const r = computeCredentialRisk({ pageUrl, actionUrl, trustedDomains: trusted, config: cfg });
  return shouldPromptCredentialSubmit({
    mode: cfg.mode,
    riskScore: r.score,
    pageTrusted: r.page.isTrusted,
    actionTrusted: r.action.isTrusted,
    isHttpsOk: r.page.isHttps && r.action.isHttps,
    crossSite: isCrossSiteCredentialAction(r),
    config: cfg,
  });
};

describe("#801: a trusted page posting to a trusted IP address", () => {
  const PAGE_SITE = "example.org";
  const IP = "203.0.113.5";
  const ACTION = `https://${IP}/session`;
  const BOTH = [PAGE_SITE, IP];
  const SETTINGS: Array<[string, Partial<CredentialSettings>]> = [
    ["default", {}],
    ["strict", { mode: "strict" }],
    ["no prompt on untrusted sites", { promptOnUntrustedDomain: false }],
  ];

  it.each(SETTINGS)("both trusted: no warning (%s)", (_label, settings) => {
    expect(warns(PAGE, ACTION, BOTH, settings)).toBe(false);
  });

  it("both trusted: no IP signal, only the trusted cross-site one", () => {
    const r = risk(PAGE, ACTION, BOTH);
    expect(codes(r)).toEqual(["CROSS_SITE_ACTION_TRUSTED"]);
    expect(r.score).toBe(5);
  });

  it.each(SETTINGS)("only the page or only the address trusted: still warns (%s)", (_label, settings) => {
    for (const trusted of [[PAGE_SITE], [IP]]) {
      expect(ipCodes(risk(PAGE, ACTION, trusted))).toEqual(["IP_ACTION_HOST"]);
      expect(warns(PAGE, ACTION, trusted, settings)).toBe(true);
    }
  });

  it.each(SETTINGS)("an address nobody trusted still warns (%s)", (_label, settings) => {
    expect(ipCodes(risk(PAGE, ACTION))).toEqual(["IP_ACTION_HOST"]);
    expect(warns(PAGE, ACTION, [], settings)).toBe(true);
  });

  it.each([
    ["the next IPv4 address", "https://203.0.113.6/session"],
    ["an IPv6 address", "https://[2001:db8::1]/session"],
    ["the IPv4-mapped form of the trusted address", `https://[::ffff:${IP}]/session`],
  ])("trust does not carry to %s", (_label, action) => {
    expect(ipCodes(risk(PAGE, action, BOTH))).toEqual(["IP_ACTION_HOST"]);
    expect(warns(PAGE, action, BOTH)).toBe(true);
  });

  it("IPv6: the trusted address is quiet, its neighbour is not", () => {
    const trusted = [PAGE_SITE, "2001:db8::1"];
    expect(warns(PAGE, "https://[2001:db8::1]/session", trusted)).toBe(false);
    expect(warns(PAGE, "https://[2001:db8::2]/session", trusted)).toBe(true);
  });

  // Trust is kept per host, for an address as for a domain, so it covers every port.
  it("another port on the trusted address is covered by the existing per-host trust", () => {
    expect(warns(PAGE, `https://${IP}:8443/session`, BOTH)).toBe(false);
  });

  it.each([true, false])("plain HTTP to the trusted address still warns (block HTTP: %s)", (block) => {
    expect(warns(PAGE, `http://${IP}/session`, BOTH, { blockHttpPasswordSubmit: block })).toBe(true);
  });
});

// The same through storage, the way "Trust destination" saves the address.
describe("#801: a saved IP address stays trusted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["203.0.113.5", "2001:db8::1", "::1", "fd00::1", "fe80::1", "dead::beef"])(
    "%s",
    async (address) => {
      const store: Record<string, unknown> = {};
      vi.stubGlobal("chrome", {
        storage: {
          local: {
            get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
            set: async (next: Record<string, unknown>) => {
              Object.assign(store, next);
            },
          },
        },
      });
      await addTrustedDomain("example.org");
      await addTrustedDomain(address);
      const trusted = await getTrustedDomains();
      expect(trusted).toContain(address);
      const host = address.includes(":") ? `[${address}]` : address;
      expect(warns(PAGE, `https://${host}/session`, trusted)).toBe(false);
    },
  );
});
