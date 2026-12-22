import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isStaleDelivery } from "../extension/src/content/rollback_staleness";
import { withoutSecrets } from "../extension/src/shared/url_secrets";

const CALLBACK = "https://app.test/cb?code=s3cret-code&state=xyz";

describe("withoutSecrets", () => {
  it.each([
    [CALLBACK, "https://app.test/cb?code=&state=xyz"],
    ["https://app.test/cb#access_token=s3cret&token_type=bearer&id_token=ey.J.x", "https://app.test/cb#access_token=&token_type=bearer&id_token="],
    ["https://app.test/#/cb?code=s3cret", "https://app.test/#/cb?code="],
    ["https://idp.test/next?to=https%3A%2F%2Fapp.test%2Fcb%3Fcode%3Ds3cret%26state%3D1&x=2", "https://idp.test/next?to=https%3A%2F%2Fapp.test%2Fcb%3Fcode%3D%26state%3D1&x=2"],
    ["https://app.test/acs?SAMLResponse=PHNhbWw%2B&RelayState=a", "https://app.test/acs?SAMLResponse=&RelayState=a"],
    ["https://app.test/?ticket=ST-1-s3cret", "https://app.test/?ticket="],
    ["https://idp.test/logout?id_token_hint=ey.J.x&state=1", "https://idp.test/logout?id_token_hint=&state=1"],
    ["https://sp.test/acs?SAMLart=AAQA&RelayState=a", "https://sp.test/acs?SAMLart=&RelayState=a"],
    ["https://app.test/cb?code=ab%23c%26d;e&state=1", "https://app.test/cb?code=&state=1"],
    ["https://a.test/?u=b%3Fcode%3Dx%2523y%26state%3D1", "https://a.test/?u=b%3Fcode%3D%26state%3D1"],
    ["https://a.test/?u=b%253Fcode%253Ds3cret%2526state%253D1", "https://a.test/?u=b%253Fcode%253D%2526state%253D1"],
    ["https://a.test/?u=b%3Fnext%3Dc%253Fcode%253Ds3cret%26amount%3D1", "https://a.test/?u=b%3Fnext%3Dc%253Fcode%253D%26amount%3D1"]
  ])("empties the secret in %s", (url, expected) => {
    expect(withoutSecrets(url)).toBe(expected);
    expect(withoutSecrets(expected)).toBe(expected);
  });

  it.each([
    "https://shop.test/list?zipcode=10115&promo_code=SAVE&page=2",
    "https://app.test/code=abc/token/x?tokens=3",
    "about:blank",
    ""
  ])("leaves %j alone", (url) => expect(withoutSecrets(url)).toBe(url));
});

describe("isStaleDelivery", () => {
  it("keeps a rollback deliverable after a restart", () => {
    expect(isStaleDelivery(withoutSecrets(CALLBACK), CALLBACK)).toBe(false);
    expect(isStaleDelivery(withoutSecrets(CALLBACK), "https://app.test/home")).toBe(true);
    expect(isStaleDelivery(CALLBACK, CALLBACK.replace("s3cret", "other"))).toBe(true);
  });
});

describe("stored tab state", () => {
  let stored: Record<string, unknown>;
  beforeEach(() => {
    stored = {};
    vi.resetModules();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async () => structuredClone(stored),
          set: async (items: Record<string, unknown>) => { Object.assign(stored, structuredClone(items)); }
        }
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("never writes a secret, keeps it in memory, and restores the rest", async () => {
    const { SessionStateManager } = await import("../extension/src/shared/session_state");
    const live = new SessionStateManager();
    await live.hydrate();
    live.lastUrlByTab.set(7, CALLBACK);
    live.allowStartedByTab.set(7, CALLBACK);
    live.moveStartByTab.set(7, { url: CALLBACK, ts: 1 });
    live.pendingForwardByTab.set(7, { url: CALLBACK, ts: 1, returnUrl: CALLBACK });
    live.pendingRollbackByTab.set(7, { url: CALLBACK, prevUrl: CALLBACK, qualifiers: [] });
    live.redirectChainData.set(7, { hops: [{ url: CALLBACK, ts: 1 }], startedAt: 1 });
    live.persistAll();
    live.persistMap(live.lastUrlByTab, "lastUrl");
    await Promise.resolve();

    expect(JSON.stringify(stored)).toContain("app.test/cb?code=&state=xyz");
    expect(JSON.stringify(stored)).not.toContain("s3cret");
    expect(live.lastUrlByTab.get(7)).toBe(CALLBACK);

    const restarted = new SessionStateManager();
    await restarted.hydrate();
    const restored = restarted.allowStartedByTab.get(7);
    expect(restarted.isRemembered(restored, CALLBACK)).toBe(true);
    for (const [a, b] of [["app.test", "evil.test"], ["/cb", "/pay"], ["xyz", "abc"]] as const) {
      expect(restarted.isRemembered(restored, CALLBACK.replace(a, b))).toBe(false);
    }
    // Remembered live, an address with an empty or another code is a different address.
    expect(live.isRemembered(withoutSecrets(CALLBACK), CALLBACK)).toBe(false);
    expect(live.isRemembered(CALLBACK, CALLBACK.replace("s3cret", "other"))).toBe(false);
    expect(restarted.redirectChainData.get(7)?.hops).toHaveLength(1);
  });
});
