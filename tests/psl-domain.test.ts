import { describe, expect, it } from "vitest";
import {
  getRegistrableDomain,
  BRAND_KNOWN_ALIASES,
  detectBrandInDomain,
  detectSubdomainStuffing,
} from "../extension/src/shared/domain";

describe("BRAND_KNOWN_ALIASES registrable-domain invariant (#309)", () => {
  it("every alias is its own registrable domain (no dead subdomain/full-host entries)", () => {
    // isBrandAlias compares each Set entry against getRegistrableDomain(host)
    // output, so an alias that is not itself a registrable domain (e.g. a full
    // hostname like "appleid.apple.com" whose registrable domain is "apple.com")
    // can never match -- it is dead config. This invariant prevents reintroducing
    // such entries. (#309)
    //
    // Note: this does NOT guard against a re-introduced duplicate string (the
    // #310 class) -- the Set constructor dedups before this test runs. That is
    // acceptable: a duplicate alias is inert (the Set collapses it), so it has
    // no runtime effect to guard against.
    //
    // Iterate a defensive copy: BRAND_KNOWN_ALIASES is the live singleton used by
    // isBrandAlias, so tests must never mutate it (see its @internal contract).
    const snapshot = new Map(
      Array.from(BRAND_KNOWN_ALIASES, ([brand, aliases]) => [brand, [...aliases]]),
    );
    for (const [brand, aliases] of snapshot) {
      for (const alias of aliases) {
        expect(getRegistrableDomain(alias), `${brand} alias "${alias}"`).toBe(alias);
      }
    }
  });
});

describe("BRAND_KNOWN_ALIASES brand-ownership invariant (#320)", () => {
  // The #309 invariant above is structural only -- it proves an alias is its own
  // registrable domain, not that the named brand controls it. An alias the brand
  // does NOT control (worst case: one that is not registered at all) hands a free
  // exemption from BRAND_KEYWORD_DOMAIN and SUBDOMAIN_STUFFING to whoever buys it.

  it("no longer allowlists instagramstatic.com (unregistered as of 2026-08-07)", () => {
    for (const [brand, aliases] of BRAND_KNOWN_ALIASES) {
      expect([...aliases], `${brand} aliases`).not.toContain("instagramstatic.com");
    }
  });

  it("flags instagramstatic.com through the public detectors", () => {
    // Both assertions returned null while the alias was present.
    expect(detectBrandInDomain("instagramstatic.com")).toMatchObject({
      brand: "instagram",
      canonicalDomain: "instagram.com",
    });
    expect(detectSubdomainStuffing("login.instagram.instagramstatic.com")).toMatchObject({
      brand: "instagram",
      canonicalDomain: "instagram.com",
    });
  });

  it("keeps amazonws.com, which RDAP shows is Amazon's own registration", () => {
    // Registrar MarkMonitor, NS *.AMZNDNS.*, A record in ARIN net AMAZON-01.
    // Removing it would false-positive an Amazon-controlled domain.
    expect(BRAND_KNOWN_ALIASES.get("amazon")?.has("amazonws.com")).toBe(true);
    expect(detectBrandInDomain("amazonws.com")).toBeNull();
  });
});

describe("PSL-based getRegistrableDomain", () => {
  describe("cloud / PaaS domains treated as public suffixes", () => {
    it("herokuapp.com", () => {
      expect(getRegistrableDomain("evil.herokuapp.com")).toBe("evil.herokuapp.com");
    });

    it("cloudfront.net", () => {
      expect(getRegistrableDomain("foo.cloudfront.net")).toBe("foo.cloudfront.net");
    });

    it("azurewebsites.net", () => {
      expect(getRegistrableDomain("bar.azurewebsites.net")).toBe("bar.azurewebsites.net");
    });

    it("pages.dev", () => {
      expect(getRegistrableDomain("app.pages.dev")).toBe("app.pages.dev");
    });

    it("workers.dev", () => {
      expect(getRegistrableDomain("app.workers.dev")).toBe("app.workers.dev");
    });

    it("vercel.app", () => {
      expect(getRegistrableDomain("site.vercel.app")).toBe("site.vercel.app");
    });

    it("netlify.app", () => {
      expect(getRegistrableDomain("site.netlify.app")).toBe("site.netlify.app");
    });
  });

  describe("traditional multipart suffixes", () => {
    it("co.uk", () => {
      expect(getRegistrableDomain("sub.example.co.uk")).toBe("example.co.uk");
    });

    it("com.au", () => {
      expect(getRegistrableDomain("sub.example.com.au")).toBe("example.com.au");
    });

    it("co.jp", () => {
      expect(getRegistrableDomain("sub.example.co.jp")).toBe("example.co.jp");
    });
  });

  describe("basic domains", () => {
    it("bare domain", () => {
      expect(getRegistrableDomain("example.com")).toBe("example.com");
    });

    it("subdomain stripped", () => {
      expect(getRegistrableDomain("sub.example.com")).toBe("example.com");
    });

    it("deep subdomains stripped", () => {
      expect(getRegistrableDomain("a.b.c.example.com")).toBe("example.com");
    });
  });

  describe("intermediate trie nodes (not public suffixes themselves)", () => {
    it("layershift.co.uk is not a public suffix, co.uk is", () => {
      expect(getRegistrableDomain("example.layershift.co.uk")).toBe("layershift.co.uk");
    });

    it("j.layershift.co.uk IS a public suffix", () => {
      expect(getRegistrableDomain("site.j.layershift.co.uk")).toBe("site.j.layershift.co.uk");
    });
  });

  describe("rules changed by the list of 2026-12-23", () => {
    it("a suffix the list dropped is one site again", () => {
      expect(getRegistrableDomain("owner-a.sinaapp.com")).toBe("sinaapp.com");
      expect(getRegistrableDomain("owner-a.deta.dev")).toBe("deta.dev");
    });

    it("replit.dev and aivencloud.com moved to a wildcard, so owners stay separate", () => {
      expect(getRegistrableDomain("owner-a.replit.dev")).toBe("owner-a.replit.dev");
      expect(getRegistrableDomain("app.owner-a.picard.replit.dev")).toBe("owner-a.picard.replit.dev");
      expect(getRegistrableDomain("app.owner-a.replit.dev")).toBe("app.owner-a.replit.dev");
      expect(getRegistrableDomain("app.owner-a.aivencloud.com")).toBe("app.owner-a.aivencloud.com");
    });

    it("a hosting domain the list added separates its owners", () => {
      expect(getRegistrableDomain("www.owner-a.surge.sh")).toBe("owner-a.surge.sh");
      expect(getRegistrableDomain("www.owner-a.co.fo")).toBe("owner-a.co.fo");
    });
  });

  describe("wildcard and exception rules", () => {
    it("wildcard *.ck: any second-level .ck is a public suffix", () => {
      // foo.bar.ck -> bar.ck is public suffix, registrable = foo.bar.ck
      expect(getRegistrableDomain("foo.bar.ck")).toBe("foo.bar.ck");
    });

    it("exception !www.ck: www.ck is NOT a public suffix", () => {
      // www.ck is excepted, so ck is the public suffix, registrable = www.ck
      expect(getRegistrableDomain("www.ck")).toBe("www.ck");
      expect(getRegistrableDomain("sub.www.ck")).toBe("www.ck");
    });

    it("exception !city.kawasaki.jp: city.kawasaki.jp is registrable", () => {
      // *.kawasaki.jp is a wildcard rule, !city.kawasaki.jp is an exception
      // So kawasaki.jp is the suffix, city.kawasaki.jp is registrable
      expect(getRegistrableDomain("city.kawasaki.jp")).toBe("city.kawasaki.jp");
      expect(getRegistrableDomain("sub.city.kawasaki.jp")).toBe("city.kawasaki.jp");
    });

    it("non-excepted kawasaki.jp wildcard: foo.kawasaki.jp is public suffix", () => {
      // foo.kawasaki.jp is a public suffix (wildcard), needs one more label
      expect(getRegistrableDomain("bar.foo.kawasaki.jp")).toBe("bar.foo.kawasaki.jp");
    });
  });

  describe("IP addresses pass through", () => {
    it("IPv4", () => {
      expect(getRegistrableDomain("192.168.1.1")).toBe("192.168.1.1");
    });

    it("IPv6", () => {
      expect(getRegistrableDomain("::1")).toBe("::1");
    });
  });

  describe("edge cases", () => {
    it("empty string", () => {
      expect(getRegistrableDomain("")).toBe("");
    });

    it("single label (TLD only)", () => {
      // A bare TLD is itself a public suffix; return as-is
      expect(getRegistrableDomain("com")).toBe("com");
    });

    it("trailing dot normalized", () => {
      expect(getRegistrableDomain("sub.example.com.")).toBe("example.com");
    });

    it("uppercase normalized", () => {
      expect(getRegistrableDomain("Sub.Example.COM")).toBe("example.com");
    });
  });
});

describe("pslSuffixLength prototype-key resistance", () => {
  // "__proto__" is valid inside a URL hostname, so the trie walk must use
  // own-key lookups (same class classifyDomain already guards) and never
  // detour onto Object.prototype. No PSL rule contains such a label, so these
  // resolve by the ordinary suffix rules; the test locks that in.
  it("treats __proto__ as an ordinary label", () => {
    expect(getRegistrableDomain("__proto__.com")).toBe("__proto__.com");
    expect(getRegistrableDomain("sub.__proto__.com")).toBe("__proto__.com");
    expect(getRegistrableDomain("__proto__.co.uk")).toBe("__proto__.co.uk");
  });

  it("treats other Object.prototype keys as ordinary labels", () => {
    expect(getRegistrableDomain("constructor.com")).toBe("constructor.com");
    expect(getRegistrableDomain("hasownproperty.example.com")).toBe("example.com");
  });
});
