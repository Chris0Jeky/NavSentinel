import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Store = Record<string, unknown>;

function createChromeMock(initial: Store = {}) {
  const store: Store = { ...initial };
  const changeListeners: Array<(changes: Record<string, { oldValue: unknown; newValue: unknown }>, areaName: string) => void> = [];

  function emitChanges(changes: Record<string, { oldValue: unknown; newValue: unknown }>) {
    if (Object.keys(changes).length === 0) return;
    for (const listener of changeListeners) {
      listener(changes, "local");
    }
  }

  return {
    store,
    chrome: {
      storage: {
        local: {
          async get(keys?: string | string[] | Record<string, unknown>) {
            if (keys === undefined) return { ...store };
            if (typeof keys === "string") {
              return keys in store ? { [keys]: store[keys] } : {};
            }
            if (Array.isArray(keys)) {
              return Object.fromEntries(
                keys
                  .filter((key) => key in store)
                  .map((key) => [key, store[key]])
              );
            }
            return Object.fromEntries(
              Object.entries(keys).map(([key, fallback]) => [key, key in store ? store[key] : fallback])
            );
          },
          async set(next: Record<string, unknown>) {
            const changes: Record<string, { oldValue: unknown; newValue: unknown }> = {};
            for (const [key, value] of Object.entries(next)) {
              const oldValue = store[key];
              store[key] = value;
              changes[key] = { oldValue, newValue: value };
            }
            emitChanges(changes);
          },
          async remove(keys: string | string[]) {
            const allKeys = Array.isArray(keys) ? keys : [keys];
            const changes: Record<string, { oldValue: unknown; newValue: unknown }> = {};
            for (const key of allKeys) {
              if (!(key in store)) continue;
              const oldValue = store[key];
              delete store[key];
              changes[key] = { oldValue, newValue: undefined };
            }
            emitChanges(changes);
          }
        },
        onChanged: {
          addListener(listener: (changes: Record<string, { oldValue: unknown; newValue: unknown }>, areaName: string) => void) {
            changeListeners.push(listener);
          }
        }
      }
    }
  };
}

describe("suite storage and allowlist migration", () => {
  it("defaults autosave on, validates its type, and round-trips the disabled preference", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);
    const { getSuiteSettings, updateSuiteSettings, exportAll, importAll, SUITE_SETTINGS_KEY } = await import("../extension/src/shared/storage");
    expect((await getSuiteSettings()).autoSave).toBe(true);
    await updateSuiteSettings({ autoSave: false });
    const exported = await exportAll();
    expect(exported.settings.autoSave).toBe(false);
    await updateSuiteSettings({ autoSave: true });
    await importAll({ settings: exported.settings });
    expect((await getSuiteSettings()).autoSave).toBe(false);
    store[SUITE_SETTINGS_KEY] = { autoSave: "false" };
    expect((await getSuiteSettings()).autoSave).toBe(true);
  });
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not resurrect a legacy allowlist when the current key is explicitly empty", async () => {
    const { chrome } = createChromeMock({
      "sentinelsuite:nav_allowlist_v1": {},
      "navsentinel:allowlist": {
        "example.com": ["legacy.example"]
      }
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { getAllowlist } = await import("../extension/src/shared/allowlist");
    const allowlist = await getAllowlist();

    expect(allowlist).toEqual({});
  });

  it("exports a normalized migrated allowlist", async () => {
    const { chrome, store } = createChromeMock({
      "navsentinel:allowlist": {
        " Example.com ": [" Login.Example.com ", 7, "login.example.com"]
      }
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { exportAll } = await import("../extension/src/shared/storage");
    const exported = await exportAll();

    expect(exported.allowlist).toEqual({
      "example.com": ["login.example.com"]
    });
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({
      "example.com": ["login.example.com"]
    });
  });

  it("minimizes event-log URLs on export, including a pre-seeded legacy full URL (RI-06)", async () => {
    const { chrome } = createChromeMock({
      "sentinelsuite:event_log_v1": [
        // Legacy entry persisted BEFORE the append-path change: a full URL with a
        // reset token in the pathname, query, and an OAuth code in the fragment.
        {
          id: "legacy-1",
          ts: 100,
          kind: "cred_submit_prompt",
          site: "accounts.example.com",
          url: "https://accounts.example.com/reset-password/short-lived-code?token=super-secret#code=abc123",
        },
        // Entry with no url must be exported untouched.
        { id: "no-url-1", ts: 101, kind: "nav_click_block", site: "x.com" },
        {
          id: "opaque-1",
          ts: 102,
          kind: "nav_click_block",
          url: "file:///C:/Users/chris/private/reset-token.txt",
        },
      ],
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { exportAll } = await import("../extension/src/shared/storage");
    const exported = await exportAll();

    const byId = Object.fromEntries(exported.eventLog.map((e) => [e.id, e]));
    // Legacy full URL reduced to an origin plus sanitized path on the way out.
    expect(byId["legacy-1"]!.url).toBe("https://accounts.example.com/reset-password/[redacted]");
    // Host-level field untouched; the no-url entry still carries no url.
    expect(byId["legacy-1"]!.site).toBe("accounts.example.com");
    expect("url" in byId["no-url-1"]!).toBe(false);
    expect(byId["opaque-1"]!.url).toBe("file:");
  });

  it("minimizes legacy event-log URLs before imported backups reach storage (RI-06)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        {
          id: "legacy-import-1",
          ts: 102,
          kind: "cred_submit_prompt",
          site: "accounts.example.com",
          url: "https://accounts.example.com/reset-password/short-lived-code?token=super-secret#code=abc123",
        },
        {
          id: "opaque-import-1",
          ts: 103,
          kind: "nav_click_block",
          url: "mailto:alice+private@example.com",
        },
        {
          id: "relative-import-1",
          ts: 104,
          kind: "nav_click_block",
          url: "/oauth/callback/short-auth-code?state=ignored#fragment",
        },
      ],
    });

    expect(store["sentinelsuite:event_log_v1"]).toEqual([
      {
        id: "legacy-import-1",
        ts: 102,
        kind: "cred_submit_prompt",
        site: "accounts.example.com",
        url: "https://accounts.example.com/reset-password/[redacted]",
      },
      {
        id: "opaque-import-1",
        ts: 103,
        kind: "nav_click_block",
        url: "mailto:",
      },
      {
        id: "relative-import-1",
        ts: 104,
        kind: "nav_click_block",
        url: "/oauth/callback/[redacted]",
      },
    ]);
  });

  it("normalizes imported allowlist payloads before storage", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      allowlist: {
        " Example.com ": [" Login.Example.com ", 7, "login.example.com", ""],
        "": ["ignored.example"]
      }
    });

    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({
      "example.com": ["login.example.com"]
    });
  });

  it("normalizes trusted domains during import to registrable domains", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      trustedDomains: [
        " Login.Example.com ",
        "https://api.example.co.uk/login",
        "127.0.0.1",
        "EXAMPLE.COM"
      ]
    });

    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual([
      "127.0.0.1",
      "example.co.uk",
      "example.com"
    ].sort());
  });

  it("normalizes trusted domain additions before storage", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains } = await import("../extension/src/shared/storage");
    await addTrustedDomain("https://Login.Example.com/account");
    await addTrustedDomain("api.example.com");
    await addTrustedDomain("127.0.0.1");

    expect(await getTrustedDomains()).toEqual(["127.0.0.1", "example.com"]);
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(["127.0.0.1", "example.com"]);
  });

  it("serializes concurrent trusted-domain adds so neither is lost (#339)", async () => {
    const { chrome } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains } = await import("../extension/src/shared/storage");

    // Two independent adds fired concurrently (e.g. the options page and credential_guard).
    // Pre-fix both read the same empty list and the second write clobbers the first -> only
    // one domain survives. Serialized: both land.
    await Promise.all([
      addTrustedDomain("a-example.com"),
      addTrustedDomain("b-example.com"),
    ]);

    expect(await getTrustedDomains()).toEqual(["a-example.com", "b-example.com"]);
  });

  it("serializes a concurrent trusted-domain remove + add without losing either (#339)", async () => {
    const { chrome } = createChromeMock({
      "sentinelsuite:trusted_domains_v1": ["existing.com"],
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, removeTrustedDomain, getTrustedDomains } =
      await import("../extension/src/shared/storage");

    // remove(existing) + add(new) concurrently: pre-fix both read ["existing.com"], so the
    // result is whichever wrote last ([] or ["existing.com","new-example.com"]) — never the
    // intended ["new-example.com"]. Serialized: existing removed AND new added.
    await Promise.all([
      removeTrustedDomain("existing.com"),
      addTrustedDomain("new-example.com"),
    ]);

    expect(await getTrustedDomains()).toEqual(["new-example.com"]);
  });

  it("serializes a concurrent clearTrustedDomains + add without losing the add (#339)", async () => {
    const { chrome } = createChromeMock({
      "sentinelsuite:trusted_domains_v1": ["old.com"],
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, clearTrustedDomains, getTrustedDomains } =
      await import("../extension/src/shared/storage");

    // clear ("clear all" button) racing an add (credential_guard). Listed first => clear runs
    // first, then add appends -> ["new-domain.com"]. Pre-fix the two race: result is [] or
    // ["new-domain.com","old.com"] (whichever wrote last), never the serialized ["new-domain.com"].
    await Promise.all([
      clearTrustedDomains(),
      addTrustedDomain("new-domain.com"),
    ]);

    expect(await getTrustedDomains()).toEqual(["new-domain.com"]);
  });

  it("concurrent add of the same domain is idempotent under the queue (#339)", async () => {
    const { chrome } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains } = await import("../extension/src/shared/storage");

    // Covers the addTrustedDomainWithResult added:false branch under concurrency: the second
    // queued op reads the now-updated list and dedupes. Both callers get the same final list.
    const [r1, r2] = await Promise.all([
      addTrustedDomain("dup-domain.com"),
      addTrustedDomain("dup-domain.com"),
    ]);

    expect(await getTrustedDomains()).toEqual(["dup-domain.com"]);
    expect(r1).toEqual(["dup-domain.com"]);
    expect(r2).toEqual(["dup-domain.com"]);
  });

  it("round-trips an IPv6-literal trusted domain (does not drop it on re-read) (#208 R2)", async () => {
    // normalizeHost emits IPv6 unbracketed; normalizeTrustedDomain must re-bracket
    // it for its fallback URL parse, else the stored value vanishes on re-read.
    const { chrome } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains } = await import("../extension/src/shared/storage");
    await addTrustedDomain("https://[2001:db8::1]/app");

    expect(await getTrustedDomains()).toContain("2001:db8::1"); // survives the re-read
  });

  it("rejects invalid trusted domain inputs during import and add", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains, importAll } = await import(
      "../extension/src/shared/storage"
    );

    await importAll({
      trustedDomains: ["nota host/path", "still not a host", "https://login.example.com/account"]
    });
    await addTrustedDomain("definitely not a host/path");

    expect(await getTrustedDomains()).toEqual(["example.com"]);
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(["example.com"]);
  });

  it("holds imported and added trusted domains to hostname syntax (#869)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomainWithResult, getTrustedDomains, importAll } = await import(
      "../extension/src/shared/storage"
    );
    const label63 = "a".repeat(63);
    await importAll({
      trustedDomains: [
        "__proto__",
        7,
        "a".repeat(5000),
        `${"b".repeat(64)}.com`,
        "under_score.example",
        "-leading-hyphen.com",
        "Example.COM",
        `${label63}.com`,
        "localhost",
        "127.0.0.1",
        "[2001:db8::1]",
        "bücher.de",
      ],
    });

    const expected = ["127.0.0.1", "2001:db8::1", `${label63}.com`, "example.com", "localhost", "xn--bcher-kva.de"];
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(expected);

    // The Options add control and the popup/credential trust actions share this
    // rule: junk is refused rather than persisted.
    expect(await addTrustedDomainWithResult("__proto__")).toBeNull();
    expect(await addTrustedDomainWithResult("x".repeat(300))).toBeNull();
    expect(await getTrustedDomains()).toEqual(expected);
  });

  it("drops junk trusted domains already in storage on the next read and write (#869)", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:trusted_domains_v1": ["__proto__", "a".repeat(5000), "example.com", 7],
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { addTrustedDomain, getTrustedDomains } = await import("../extension/src/shared/storage");
    expect(await getTrustedDomains()).toEqual(["example.com"]);
    await addTrustedDomain("example.org");
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(["example.com", "example.org"]);
  });

  it("loads settings stored by a pre-RI-05 build without the retired dnrEnabled flag", async () => {
    // An installed profile still holds the retired DNR backstop flag. Loading must
    // keep working and must not surface the retired field to callers.
    const { chrome } = createChromeMock({
      "sentinelsuite:settings_v1": {
        nav: { defaultMode: "strict", debug: true, autoDismissOverlays: true, dnrEnabled: true },
        credential: { mode: "strict" },
        logLimit: 120
      }
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { getSuiteSettings } = await import("../extension/src/shared/storage");
    const settings = await getSuiteSettings();

    expect(settings.nav).toEqual({
      defaultMode: "strict",
      debug: true,
      autoDismissOverlays: true,
    });
    expect(Object.keys(settings.nav)).not.toContain("dnrEnabled");
    expect(settings.credential.mode).toBe("strict");
    expect(settings.logLimit).toBe(120);
  });

  it("drops a stored dnrEnabled flag on the next settings write (RI-05)", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:settings_v1": {
        nav: { defaultMode: "smart", debug: false, dnrEnabled: true }
      }
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { updateSuiteSettings } = await import("../extension/src/shared/storage");
    await updateSuiteSettings({ nav: { debug: true } });

    const persisted = store["sentinelsuite:settings_v1"] as { nav: Record<string, unknown> };
    // Pre-fix the retired flag was spread forward and re-persisted forever.
    expect(persisted.nav).toEqual({
      defaultMode: "smart",
      debug: true,
      autoDismissOverlays: false,
    });
  });

  it("drops a stored js-behavior capability flag instead of honouring it (RI-07)", async () => {
    // JS-behaviour instrumentation is a build-time release-profile capability, not a
    // stored setting. An upgrading profile that carries such a flag (a local build, a
    // hand-edited store, or a future setting) must not survive a read or a write and
    // must never be treated as a runtime opt-in.
    const { chrome, store } = createChromeMock({
      "sentinelsuite:settings_v1": {
        nav: { defaultMode: "smart", debug: false, jsBehaviorEnabled: true }
      }
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { getSuiteSettings, updateSuiteSettings } = await import("../extension/src/shared/storage");

    const loaded = await getSuiteSettings();
    expect(loaded.nav).toEqual({
      defaultMode: "smart",
      debug: false,
      autoDismissOverlays: false,
    });
    expect(Object.keys(loaded.nav)).not.toContain("jsBehaviorEnabled");

    await updateSuiteSettings({ nav: { debug: true } });
    const persisted = store["sentinelsuite:settings_v1"] as { nav: Record<string, unknown> };
    expect(persisted.nav).toEqual({
      defaultMode: "smart",
      debug: true,
      autoDismissOverlays: false,
    });
  });

  it("serializes concurrent updateSuiteSettings so neither update is lost (#305)", async () => {
    const { chrome } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { updateSuiteSettings, getSuiteSettings } = await import("../extension/src/shared/storage");

    // Two independent patches fired concurrently, like the popup's nav-mode + cred-mode handlers.
    // Pre-fix both read the same state and the second write clobbers the first -> one update lost.
    await Promise.all([
      updateSuiteSettings({ nav: { defaultMode: "off" } }),
      updateSuiteSettings({ credential: { mode: "strict" } }),
    ]);

    const settings = await getSuiteSettings();
    expect(settings.nav.defaultMode).toBe("off"); // pre-fix: clobbered back to default
    expect(settings.credential.mode).toBe("strict");
  });

  describe("protection-mode validation (#866)", () => {
    const HOSTILE_MODES: unknown[] = ["bogus", "OFF", "Strict", "", 7, null, true, {}, ["off"]];

    it.each(HOSTILE_MODES)("reads a stored mode of %j as the default smart on both axes", async (bad) => {
      const { chrome } = createChromeMock({
        "sentinelsuite:settings_v1": { nav: { defaultMode: bad, debug: false }, credential: { mode: bad } },
      });
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { getSuiteSettings, getNavSettings, getCredentialSettings } = await import("../extension/src/shared/storage");
      const settings = await getSuiteSettings();
      expect(settings.nav.defaultMode).toBe("smart");
      expect(settings.credential.mode).toBe("smart");
      // Content scripts read through these; they must agree with the popup/Options read.
      expect((await getNavSettings()).defaultMode).toBe("smart");
      expect((await getCredentialSettings()).mode).toBe("smart");
    });

    it.each(["off", "smart", "strict"] as const)("keeps a valid stored mode %s unchanged", async (mode) => {
      const { chrome } = createChromeMock({
        "sentinelsuite:settings_v1": { nav: { defaultMode: mode }, credential: { mode } },
      });
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { getSuiteSettings } = await import("../extension/src/shared/storage");
      const settings = await getSuiteSettings();
      expect(settings.nav.defaultMode).toBe(mode);
      expect(settings.credential.mode).toBe(mode);
    });

    it("sanitizes hostile modes on import and round-trips the result through export", async () => {
      const { chrome, store } = createChromeMock({
        "sentinelsuite:settings_v1": { nav: { defaultMode: "off" }, credential: { mode: "off" } },
      });
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { exportAll, getSuiteSettings, importAll } = await import("../extension/src/shared/storage");
      await importAll({ settings: { nav: { defaultMode: "bogus" }, credential: { mode: 7 }, logLimit: "9999999" } });

      const persisted = store["sentinelsuite:settings_v1"] as { nav: { defaultMode: unknown }; credential: { mode: unknown }; logLimit: unknown };
      // Pre-fix the import persisted "bogus" and 7 verbatim.
      expect(persisted.nav.defaultMode).toBe("smart");
      expect(persisted.credential.mode).toBe("smart");
      expect(persisted.logLimit).toBe(300);

      const exported = await exportAll();
      expect(exported.settings.nav.defaultMode).toBe("smart");
      expect(exported.settings.credential.mode).toBe("smart");
      await importAll({ settings: exported.settings });
      expect(await getSuiteSettings()).toEqual(exported.settings);
    });

    it("imports valid modes verbatim", async () => {
      const { chrome, store } = createChromeMock();
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { importAll } = await import("../extension/src/shared/storage");
      await importAll({ settings: { nav: { defaultMode: "off" }, credential: { mode: "strict" } } });

      const persisted = store["sentinelsuite:settings_v1"] as { nav: { defaultMode: unknown }; credential: { mode: unknown } };
      expect(persisted.nav.defaultMode).toBe("off");
      expect(persisted.credential.mode).toBe("strict");
    });

    it("delivers a normalized mode to settings-change subscribers", async () => {
      const { chrome } = createChromeMock();
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { onNavSettingsChange, onSuiteSettingsChange } = await import("../extension/src/shared/storage");
      const { CONSENT_KEY, CONSENT_VERSION } = await import("../extension/src/shared/consent");
      await chrome.storage.local.set({ [CONSENT_KEY]: { granted: true, version: CONSENT_VERSION, at: 1 } });
      const suite: Array<{ nav: string; cred: string }> = [];
      const nav: string[] = [];
      onSuiteSettingsChange((s) => suite.push({ nav: s.nav.defaultMode, cred: s.credential.mode }));
      onNavSettingsChange((s) => nav.push(s.defaultMode));

      await chrome.storage.local.set({
        "sentinelsuite:settings_v1": { nav: { defaultMode: 7 }, credential: { mode: "nope" } },
      });
      await chrome.storage.local.set({ "sentinelsuite:settings_v1": "not-a-record" });

      expect(suite).toEqual([{ nav: "smart", cred: "smart" }, { nav: "smart", cred: "smart" }]);
      expect(nav).toEqual(["smart", "smart"]);
    });

    it("turns an open page's guards off for good when consent is withdrawn (#455)", async () => {
      const { chrome } = createChromeMock();
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);
      const { onGuardSettingsChange } = await import("../extension/src/shared/storage");
      const { CONSENT_KEY, CONSENT_VERSION } = await import("../extension/src/shared/consent");
      const seen: string[] = [];
      onGuardSettingsChange((s) => seen.push(`${s.nav.defaultMode}/${s.credential.mode}`));
      // The navigation and credential guards each subscribe in the same frame.
      const second: string[] = [];
      onGuardSettingsChange((s) => second.push(`${s.nav.defaultMode}/${s.credential.mode}`));
      const strict = { "sentinelsuite:settings_v1": { nav: { defaultMode: "strict" }, credential: { mode: "strict" } } };

      await chrome.storage.local.set({ [CONSENT_KEY]: { granted: true, version: CONSENT_VERSION, at: 1 } });
      await chrome.storage.local.set(strict);
      await chrome.storage.local.set({ [CONSENT_KEY]: { granted: false, version: CONSENT_VERSION, at: 2 } });
      await chrome.storage.local.set(strict);
      await chrome.storage.local.set({ [CONSENT_KEY]: { granted: true, version: CONSENT_VERSION, at: 3 } });
      await chrome.storage.local.set(strict);
      expect(seen).toEqual(["strict/strict", "off/off"]);
      expect(second).toEqual(seen);
    });

    it("normalizeStoredSuiteSettings is the shared read authority for non-record values", async () => {
      const { chrome } = createChromeMock();
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { normalizeStoredSuiteSettings, isProtectionMode } = await import("../extension/src/shared/storage");
      for (const stored of [undefined, null, 7, "x", []]) {
        const normalized = normalizeStoredSuiteSettings(stored);
        expect(normalized.nav.defaultMode).toBe("smart");
        expect(normalized.credential.mode).toBe("smart");
      }
      expect(["off", "smart", "strict"].every(isProtectionMode)).toBe(true);
      expect(HOSTILE_MODES.some(isProtectionMode)).toBe(false);
    });

    it("a direct write with a hostile mode keeps the current mode", async () => {
      // Production pages go through the worker message path, which rejects the patch
      // outright; the direct lane (worker-owned, and non-extension tests) must still
      // never persist an invalid mode.
      const { chrome, store } = createChromeMock({
        "sentinelsuite:settings_v1": { nav: { defaultMode: "strict" }, credential: { mode: "off" } },
      });
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { updateSuiteSettings } = await import("../extension/src/shared/storage");
      await updateSuiteSettings(JSON.parse('{"nav":{"defaultMode":"bogus"},"credential":{"mode":7}}'));

      const persisted = store["sentinelsuite:settings_v1"] as { nav: { defaultMode: unknown }; credential: { mode: unknown } };
      expect(persisted.nav.defaultMode).toBe("strict");
      expect(persisted.credential.mode).toBe("off");
    });

    it("the worker message path rejects a hostile mode patch", async () => {
      const { chrome, store } = createChromeMock();
      Object.assign(chrome, {
        runtime: {
          id: "suite-test",
          getURL: (path: string) => `chrome-extension://suite-test/${path}`,
        },
      });
      vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

      const { handleSuiteSettingsUpdateMessage } = await import("../extension/src/shared/storage");
      const options = { id: "suite-test", url: "chrome-extension://suite-test/src/options/options.html" } as chrome.runtime.MessageSender;
      for (const patch of [{ nav: { defaultMode: "bogus" } }, { credential: { mode: 7 } }, { nav: { defaultMode: "OFF" } }]) {
        await expect(handleSuiteSettingsUpdateMessage({ type: "ns-suite-settings-update", patch }, options))
          .rejects.toThrow("invalid");
      }
      expect(store["sentinelsuite:settings_v1"]).toBeUndefined();
    });
  });

  it("serializes popup and Options worker requests so non-overlapping patches survive (#558)", async () => {
    const { chrome } = createChromeMock();
    Object.assign(chrome, {
      runtime: {
        id: "suite-test",
        getURL: (path: string) => `chrome-extension://suite-test/${path}`,
      },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const originalGet = chrome.storage.local.get.bind(chrome.storage.local);
    let reads = 0;
    let releaseFirstRead: (() => void) | undefined;
    const firstReadStarted = new Promise<void>((resolve) => {
      chrome.storage.local.get = async (...args) => {
        reads += 1;
        if (reads === 1) {
          resolve();
          await new Promise<void>((release) => { releaseFirstRead = release; });
        }
        return originalGet(...args);
      };
    });

    const { getSuiteSettings, handleSuiteSettingsUpdateMessage } = await import("../extension/src/shared/storage");
    const popup = { id: "suite-test", url: "chrome-extension://suite-test/src/popup/popup.html" } as chrome.runtime.MessageSender;
    const options = { id: "suite-test", url: "chrome-extension://suite-test/src/options/options.html" } as chrome.runtime.MessageSender;

    const popupRequest = handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "off" } } }, popup,
    );
    await firstReadStarted;
    const optionsRequest = handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { credential: { mode: "strict" } } }, options,
    );
    await Promise.resolve();
    expect(reads).toBe(1); // The second request cannot reach its read before the first releases.
    releaseFirstRead?.();
    const [popupResponse, optionsResponse] = await Promise.all([popupRequest, optionsRequest]);

    expect(popupResponse.nav.defaultMode).toBe("off");
    expect(optionsResponse.credential.mode).toBe("strict");
    const settings = await getSuiteSettings();
    expect(settings.nav.defaultMode).toBe("off");
    expect(settings.credential.mode).toBe("strict");
  });

  it("serializes a suite import ahead of a worker settings patch so neither is lost (#891)", async () => {
    const { chrome } = createChromeMock();
    Object.assign(chrome, {
      runtime: {
        id: "suite-test",
        getURL: (path: string) => `chrome-extension://suite-test/${path}`,
      },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const {
      getSuiteSettings,
      handleSuiteImportMessage,
      handleSuiteSettingsUpdateMessage,
      SUITE_SETTINGS_KEY,
    } = await import("../extension/src/shared/storage");
    const popup = { id: "suite-test", url: "chrome-extension://suite-test/src/popup/popup.html" } as chrome.runtime.MessageSender;
    const options = { id: "suite-test", url: "chrome-extension://suite-test/src/options/options.html" } as chrome.runtime.MessageSender;

    const originalSet = chrome.storage.local.set.bind(chrome.storage.local);
    let gateOpen = false;
    let started = false;
    let signalStarted!: () => void;
    const importSetReached = new Promise<void>((resolve) => { signalStarted = resolve; });
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    chrome.storage.local.set = (async (next: Record<string, unknown>) => {
      if (SUITE_SETTINGS_KEY in next && !gateOpen) {
        if (!started) {
          started = true;
          signalStarted();
        }
        await gate;
      }
      return originalSet(next);
    }) as typeof chrome.storage.local.set;

    // Schedule the import first and hold its atomic core write before commit.
    const importPromise = handleSuiteImportMessage(
      { type: "ns-suite-import", payload: { settings: { nav: { defaultMode: "off" } } } },
      options,
    );
    await importSetReached;
    // Start a later popup patch while the import core write is still held.
    const patchPromise = handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { credential: { mode: "strict" } } },
      popup,
    );
    // Flush racing microtasks while held. Pre-fix the patch reads stale settings
    // here and later overwrites the import; post-fix it stays queued on the bulk
    // lane and reads only after the import commits.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    gateOpen = true;
    releaseGate();
    const [importRes, patchRes] = await Promise.all([importPromise, patchPromise]);

    expect(importRes).toMatchObject({ ok: true });
    expect(patchRes).toMatchObject({ credential: { mode: "strict" } });
    const settings = await getSuiteSettings();
    // Pre-fix the patch overwrites the import and nav snaps back to "smart".
    expect(settings.nav.defaultMode).toBe("off");
    expect(settings.credential.mode).toBe("strict");
  });

  it("rejects a simultaneous conflicting Options patch while preserving disjoint patches (#647)", async () => {
    const { chrome } = createChromeMock();
    Object.assign(chrome, {
      runtime: {
        id: "suite-test",
        getURL: (path: string) => `chrome-extension://suite-test/${path}`,
      },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { getSuiteSettings, handleSuiteSettingsUpdateMessage } = await import("../extension/src/shared/storage");
    const options = { id: "suite-test", url: "chrome-extension://suite-test/src/options/options.html" } as chrome.runtime.MessageSender;
    const baseline = await getSuiteSettings();

    const [first, conflicting] = await Promise.all([
      handleSuiteSettingsUpdateMessage(
        { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "off" } }, expected: baseline }, options,
      ),
      handleSuiteSettingsUpdateMessage(
        { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "strict" } }, expected: baseline }, options,
      ),
    ]);
    expect(first.nav.defaultMode).toBe("off");
    expect(conflicting).toMatchObject({ conflict: true, nav: { defaultMode: "off" } });

    const current = await getSuiteSettings();
    const disjoint = await handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { credential: { mode: "strict" } }, expected: baseline }, options,
    );
    expect(disjoint.credential.mode).toBe("strict");
    expect(current.nav.defaultMode).toBe("off");
    expect((await getSuiteSettings()).credential.mode).toBe("strict");
  });

  it("rejects untrusted and malformed suite-settings worker messages (#558)", async () => {
    const { chrome } = createChromeMock();
    Object.assign(chrome, {
      runtime: {
        id: "suite-test",
        getURL: (path: string) => `chrome-extension://suite-test/${path}`,
      },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { handleSuiteSettingsUpdateMessage } = await import("../extension/src/shared/storage");
    const popup = { id: "suite-test", url: "chrome-extension://suite-test/src/popup/popup.html" } as chrome.runtime.MessageSender;
    const content = { id: "suite-test", url: "https://attacker.example/", tab: { id: 7 } } as chrome.runtime.MessageSender;

    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "off" } } }, content,
    )).rejects.toThrow("unauthorized");
    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "off", injected: true } } }, popup,
    )).rejects.toThrow("invalid");
    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: [] }, popup,
    )).rejects.toThrow("invalid");
    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: JSON.parse('{"__proto__":{}}') }, popup,
    )).rejects.toThrow("invalid");
    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { nav: { defaultMode: "off" } }, expected: [] }, popup,
    )).rejects.toThrow("invalid");
    await expect(handleSuiteSettingsUpdateMessage(
      { type: "ns-suite-settings-update", patch: { logLimit: 999999 } }, popup,
    )).resolves.toMatchObject({ logLimit: 5000 });
  });

  it("does not fall back to a page-local settings write after worker delivery failure (#558)", async () => {
    const { chrome, store } = createChromeMock();
    Object.assign(chrome, {
      runtime: {
        sendMessage: () => Promise.reject(new Error("worker unavailable")),
      },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { updateSuiteSettings } = await import("../extension/src/shared/storage");
    await expect(updateSuiteSettings({ nav: { debug: true } })).rejects.toThrow("worker unavailable");
    expect(store["sentinelsuite:settings_v1"]).toBeUndefined();
  });

  it("clamps imported event logs to the configured log limit", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      settings: { logLimit: 50 },
      eventLog: Array.from({ length: 120 }, (_, index) => ({
        id: `evt-${index}`,
        ts: index,
        kind: "suite_config_update"
      }))
    });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string }>;
    expect(storedLog).toHaveLength(50);
    expect(storedLog[0]?.id).toBe("evt-70");
    expect(storedLog[49]?.id).toBe("evt-119");
  });

  it("clamps event log limit to minimum 50 when logLimit is below range", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      settings: { logLimit: 0 },
      eventLog: Array.from({ length: 80 }, (_, i) => ({
        id: `evt-${i}`,
        ts: i,
        kind: "suite_config_update"
      }))
    });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string }>;
    expect(storedLog).toHaveLength(50);
    expect(storedLog[0]?.id).toBe("evt-30");
  });

  it("caps the imported event log via trimEventLog: evicts silent-decision kinds first, preserves loud (#252)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    // 40 loud + 30 silent = 70 entries, limit 50 (over by 20). A plain slice(-50) would
    // drop the 20 oldest LOUD entries; trimEventLog evicts the 20 oldest SILENT entries
    // instead, so all 40 loud survive and only the newest 10 silent remain.
    const loud = Array.from({ length: 40 }, (_, i) => ({
      id: `loud-${i}`, ts: i, kind: "nav_click_block" as const,
    }));
    const silent = Array.from({ length: 30 }, (_, i) => ({
      id: `silent-${i}`, ts: 100 + i, kind: "nav_silent_allow" as const,
    }));

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ settings: { logLimit: 50 }, eventLog: [...loud, ...silent] });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string; kind: string }>;
    expect(storedLog).toHaveLength(50);
    expect(storedLog.filter((e) => e.kind === "nav_click_block")).toHaveLength(40); // all loud kept
    const silentKept = storedLog.filter((e) => e.kind === "nav_silent_allow");
    expect(silentKept).toHaveLength(10);
    expect(silentKept.map((e) => e.id)).toEqual(silent.slice(-10).map((e) => e.id)); // newest 10
  });

  it("normalizes imported pageSite hostnames and omits URL-shaped values (#585)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        { id: "ordinary", ts: 1, kind: "nav_click_block", pageSite: "Portal.Example.Test." },
        { id: "ipv4", ts: 2, kind: "nav_click_block", pageSite: "127.0.0.1" },
        { id: "ipv4-noncanonical", ts: 3, kind: "nav_click_block", pageSite: "127.000.000.001" },
        { id: "ipv6", ts: 4, kind: "nav_click_block", pageSite: "[2001:DB8::1]" },
        { id: "ipv6-noncanonical", ts: 5, kind: "nav_click_block", pageSite: "[2001:0DB8:0:0:0:0:0:1]" },
        { id: "empty", ts: 6, kind: "nav_click_block", pageSite: "" },
        { id: "full-url", ts: 7, kind: "nav_click_block", pageSite: "https://portal.example.test/account?token=secret#fragment" },
        { id: "path", ts: 8, kind: "nav_click_block", pageSite: "portal.example.test/account" },
        { id: "invalid", ts: 9, kind: "nav_click_block", pageSite: "not a hostname" },
      ],
    });

    const stored = store["sentinelsuite:event_log_v1"] as Array<{ id: string; pageSite?: string }>;
    expect(stored.map((entry) => entry.pageSite)).toEqual([
      "portal.example.test",
      "127.0.0.1",
      "127.0.0.1",
      "2001:db8::1",
      "2001:db8::1",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(JSON.stringify(stored)).not.toContain("/account");
    expect(JSON.stringify(stored)).not.toContain("token=secret");
    expect(JSON.stringify(stored)).not.toContain("#fragment");
  });

  it("caps an all-silent imported event log to the newest N via trimEventLog (#252)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    // Degenerate-path coverage (NOT a fix discriminator — the mixed loud/silent test above
    // is). For a homogeneous all-silent log, trimEventLog's silent-first eviction is
    // equivalent to the old tail slice, so this passes pre-fix too; its value is exercising
    // the full importAll -> trimEventLog -> normalizeEventLog path on the all-silent shape.
    // logLimit is clamped to a minimum of 50 (clampInt), so overflow needs >50 entries.
    const silent = Array.from({ length: 60 }, (_, i) => ({
      id: `silent-${i}`, ts: i, kind: "nav_silent_allow" as const,
    }));

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ settings: { logLimit: 50 }, eventLog: silent });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string; kind: string }>;
    expect(storedLog).toHaveLength(50);
    expect(storedLog.map((e) => e.id)).toEqual(silent.slice(-50).map((e) => e.id)); // newest 50
    expect(storedLog.every((e) => e.kind === "nav_silent_allow")).toBe(true);
  });

  it("bounds imported event-log entry content (site/url/destHost/reasons/extra) to prevent quota exhaustion (#299)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    // A crafted backup with megabyte-scale fields (shape-valid, so isEventLogEntry accepts it).
    const big = (n: number) => "C".repeat(n);
    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        {
          id: "e-1", ts: 1, kind: "nav_click_block",
          site: "https://evil.test/" + big(10000),
          url: "https://evil.test/" + big(10000),
          destHost: big(10000),
          reasons: Array.from({ length: 10000 }, () => "B".repeat(1000)),
          extra: { x: "A".repeat(5_000_000) },
        },
      ],
    });

    const stored = (store["sentinelsuite:event_log_v1"] as Array<Record<string, unknown>>)[0]!;
    expect(stored.extra).toBeUndefined(); // oversized extra dropped (fail closed)
    const reasons = stored.reasons as string[];
    expect(reasons.length).toBe(32); // exactly MAX_REASON_CODES (catches over- AND under-capping)
    expect(reasons.every((r) => r.length <= 80)).toBe(true); // MAX_REASON_CODE_LEN
    expect((stored.site as string).length).toBeLessThanOrEqual(2048); // MAX_EVENT_STRING_LEN
    expect((stored.url as string).length).toBeLessThanOrEqual(2048);
    expect((stored.destHost as string).length).toBeLessThanOrEqual(2048);
    expect(stored.id).toBe("e-1"); // small id preserved
    // Bound derived from ALL 4 capped strings (id/site/url/destHost) + reasons + overhead (was ~5MB pre-fix).
    expect(JSON.stringify(stored).length).toBeLessThan(4 * 2048 + 32 * 80 + 1000);
  });

  it("omits an out-of-range imported-event-score-range instead of storing it", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        { id: "over", ts: 1, kind: "nav_click_block", site: "evil.example", score: 999999 },
        { id: "neg", ts: 2, kind: "nav_click_block", site: "evil.example", score: -1 },
        { id: "over1001", ts: 3, kind: "nav_click_block", site: "evil.example", score: 1001 },
        { id: "zero", ts: 4, kind: "nav_click_block", site: "evil.example", score: 0 },
        { id: "hundred", ts: 5, kind: "nav_click_block", site: "evil.example", score: 100 },
        { id: "mid", ts: 6, kind: "nav_click_block", site: "evil.example", score: 40.5 },
        { id: "none", ts: 7, kind: "nav_click_block", site: "evil.example" },
        { id: "nrs104", ts: 8, kind: "nav_click_block", site: "evil.example", score: 104 },
        { id: "nrs150", ts: 9, kind: "nav_click_block", site: "evil.example", score: 150 },
        { id: "ceiling", ts: 10, kind: "nav_click_block", site: "evil.example", score: 1000 },
      ],
    });

    const stored = store["sentinelsuite:event_log_v1"] as Array<Record<string, unknown>>;
    const byId = Object.fromEntries(stored.map((e) => [e.id, e]));
    expect(stored).toHaveLength(10);
    expect("score" in byId["over"]!).toBe(false);
    expect("score" in byId["neg"]!).toBe(false);
    expect("score" in byId["over1001"]!).toBe(false);
    expect(byId["zero"]!.score).toBe(0);
    expect(byId["hundred"]!.score).toBe(100);
    expect(byId["mid"]!.score).toBe(40.5);
    expect("score" in byId["none"]!).toBe(false);
    expect(byId["nrs104"]!.score).toBe(104);
    expect(byId["nrs150"]!.score).toBe(150);
    expect(byId["ceiling"]!.score).toBe(1000);
  });

  it("preserves a small serializable extra and short fields on import (#299)", async () => {
    // Inverted-condition guard: the oversized-extra DROP must be selective — a small, valid extra
    // (like the structural objects the live path emits) and short fields must survive verbatim.
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        {
          id: "ok-1", ts: 7, kind: "nav_silent_allow",
          destHost: "good.example", reasons: ["nrs_cross_site"],
          extra: { direction: "isolated_to_main", dropped: 3 },
        },
      ],
    });

    const stored = (store["sentinelsuite:event_log_v1"] as Array<Record<string, unknown>>)[0]!;
    expect(stored.extra).toEqual({ direction: "isolated_to_main", dropped: 3 }); // PRESERVED
    expect(stored.destHost).toBe("good.example");
    expect(stored.reasons).toEqual(["nrs_cross_site"]);
    expect(stored.id).toBe("ok-1");
  });

  it("preserves entry order and identity through import sanitize+trim (#299)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const entries = [
      { id: "a", ts: 1, kind: "nav_click_block", score: 50, reasons: ["r1"] },
      { id: "b", ts: 2, kind: "nav_blank_prompt", score: 70 },
      { id: "c", ts: 3, kind: "nav_silent_allow" },
    ];
    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ eventLog: entries });

    const stored = store["sentinelsuite:event_log_v1"] as Array<Record<string, unknown>>;
    expect(stored.map((e) => e.id)).toEqual(["a", "b", "c"]); // order preserved
    expect(stored.map((e) => [e.ts, e.kind, e.score])).toEqual([
      [1, "nav_click_block", 50],
      [2, "nav_blank_prompt", 70],
      [3, "nav_silent_allow", undefined],
    ]);
    expect(stored[0]!.reasons).toEqual(["r1"]); // reasons survive sanitize+trim (not dropped)
  });

  it("keeps extra at the size boundary, drops just over, and caps an oversized id (#299)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    // Build extra whose JSON length is exactly 4096 (kept) and one at 4097 (dropped). JSON of
    // {"v":"<n A's>"} is the value length + 8 chars of envelope, so n = 4096 - 8 = 4088 keeps it.
    const atCap = { v: "A".repeat(4096 - 8) };       // JSON.stringify length === 4096
    const overCap = { v: "A".repeat(4096 - 8 + 1) }; // 4097
    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        { id: "X".repeat(10000), ts: 1, kind: "nav_click_block", extra: atCap },
        { id: "over", ts: 2, kind: "nav_click_block", extra: overCap },
      ],
    });

    const stored = store["sentinelsuite:event_log_v1"] as Array<Record<string, unknown>>;
    expect(JSON.stringify(stored[0]!.extra).length).toBe(4096); // exactly-at-cap extra preserved
    expect((stored[0]!.id as string).length).toBe(2048); // oversized id capped to MAX_EVENT_STRING_LEN
    expect(stored[1]!.extra).toBeUndefined(); // just-over-cap extra dropped
  });

  it("imports prompt outcomes and computes non-zero adaptive scores", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    const outcomes = [
      { id: "o-1", ts: 1000, domain: "example.com", destDomain: "evil.com", type: "nav", score: 80, outcome: "block" },
      { id: "o-2", ts: 2000, domain: "example.com", destDomain: "evil.com", type: "nav", score: 85, outcome: "block" },
      { id: "o-3", ts: 3000, domain: "example.com", destDomain: "evil.com", type: "nav", score: 90, outcome: "block" },
    ];
    await importAll({ promptOutcomes: outcomes });

    const storedOutcomes = store["sentinelsuite:prompt_outcomes_v1"] as Array<{ id: string }>;
    expect(storedOutcomes).toHaveLength(3);
    expect(storedOutcomes[0]?.id).toBe("o-1");

    const adaptiveScores = store["sentinelsuite:adaptive_scores_v1"] as Record<string, { adjustment: number }>;
    expect(Object.keys(adaptiveScores).length).toBeGreaterThan(0);
    const domainScore = adaptiveScores["example.com"];
    expect(domainScore).toBeDefined();
    expect(domainScore!.adjustment).toBeLessThan(0);
  });

  it("clears adaptive scores when no prompt outcomes are imported", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:adaptive_scores_v1": { "evil.com": { adjustment: 5, sampleCount: 3, lastUpdated: 1000 } },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ settings: { logLimit: 300 } });

    const adaptiveScores = store["sentinelsuite:adaptive_scores_v1"] as Record<string, unknown>;
    expect(adaptiveScores).toEqual({});
  });

  it("caps imported prompt outcomes at 500", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    const outcomes = Array.from({ length: 600 }, (_, i) => ({
      id: `o-${i}`, ts: i, domain: "a.com", type: "nav", score: 50, outcome: "allow",
    }));
    await importAll({ promptOutcomes: outcomes });

    const storedOutcomes = store["sentinelsuite:prompt_outcomes_v1"] as Array<{ id: string }>;
    expect(storedOutcomes).toHaveLength(500);
    expect(storedOutcomes[0]?.id).toBe("o-100");
  });

  it("rejects non-object import payloads", async () => {
    const { chrome } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await expect(importAll(null)).rejects.toThrow("Invalid import payload");
    await expect(importAll(undefined)).rejects.toThrow("Invalid import payload");
    await expect(importAll("string")).rejects.toThrow("Invalid import payload");
    await expect(importAll(42)).rejects.toThrow("Invalid import payload");
  });

  it("leaves the core config unchanged when a section write fails mid-import (#203)", async () => {
    // Pre-existing config the import must NOT partially overwrite.
    const { chrome, store } = createChromeMock({
      "sentinelsuite:nav_allowlist_v1": { "old.com": ["a.old.com"] },
      "sentinelsuite:trusted_domains_v1": ["old.example"],
    });
    // Simulate a storage failure (e.g. quota) that hits the event-log section. Under
    // the old sequential-write importAll, settings/allowlist/trustedDomains were
    // already committed before this rejected, leaving a partial config. The atomic
    // single-set commit must instead leave ALL core sections untouched.
    const realSet = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = (async (next: Record<string, unknown>) => {
      if ("sentinelsuite:event_log_v1" in next) {
        throw new Error("QUOTA_BYTES quota exceeded");
      }
      return realSet(next);
    }) as typeof chrome.storage.local.set;
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await expect(
      importAll({
        settings: { logLimit: 1234 },
        allowlist: { "new.com": ["b.new.com"] },
        trustedDomains: ["new.example"],
        eventLog: [{ id: "e-1", ts: 1, kind: "nav_click_block" }],
      })
    ).rejects.toThrow(/quota/i);

    // No partial application: every core section retains its original value.
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({ "old.com": ["a.old.com"] });
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(["old.example"]);
    expect(store["sentinelsuite:settings_v1"]).toBeUndefined();
    expect(store["sentinelsuite:event_log_v1"]).toBeUndefined();
  });

  it("commits every core section in a single atomic set (#203)", async () => {
    const { chrome, store } = createChromeMock();
    const setSpy = vi.spyOn(chrome.storage.local, "set");
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      settings: { logLimit: 300 },
      allowlist: { "example.com": ["login.example.com"] },
      trustedDomains: ["example.com"],
      eventLog: [{ id: "e-1", ts: 1, kind: "nav_click_block" }],
    });

    // One atomic write for all core sections, followed by the serialized
    // adaptive-reset barrier. The latter makes a concurrent startup migration
    // finish before an import without prompt outcomes declares the cache empty.
    expect(setSpy).toHaveBeenCalledTimes(2);
    const written = setSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(
      [
        "sentinelsuite:adaptive_scores_v1",
        "sentinelsuite:event_log_v1",
        "sentinelsuite:nav_allowlist_v1",
        "sentinelsuite:settings_v1",
        "sentinelsuite:trusted_domains_v1",
      ].sort()
    );
    expect(setSpy.mock.calls[1]![0]).toEqual({ "sentinelsuite:adaptive_scores_v1": {} });
    // Adaptive scores reset is in the core write and repeated as the queued
    // ordering barrier (no promptOutcomes).
    expect(store["sentinelsuite:adaptive_scores_v1"]).toEqual({});
    expect(store["sentinelsuite:trusted_domains_v1"]).toEqual(["example.com"]);
  });

  it("uses default logLimit (300) when no settings are provided in import", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: Array.from({ length: 400 }, (_, i) => ({
        id: `evt-${i}`, ts: i, kind: "suite_config_update"
      }))
    });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string }>;
    expect(storedLog).toHaveLength(300);
    expect(storedLog[0]?.id).toBe("evt-100");
  });

  it("reports valid event-log records dropped by the fixed normalization cap (#391)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    const result = await importAll({
      settings: { logLimit: 5000 },
      eventLog: Array.from({ length: 5001 }, (_, i) => ({
        id: `evt-${i}`, ts: i, kind: "suite_config_update",
      })),
    });

    expect(result).toEqual({ eventLogDropped: 1 });
    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string }>;
    expect(storedLog).toHaveLength(5000);
    expect(storedLog[0]?.id).toBe("evt-1");
  });

  it("reports no event-log truncation when the fixed normalization cap is not exceeded (#391)", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    const result = await importAll({
      settings: { logLimit: 5000 },
      eventLog: Array.from({ length: 5000 }, (_, i) => ({
        id: `evt-${i}`, ts: i, kind: "suite_config_update",
      })),
    });

    expect(result).toEqual({ eventLogDropped: 0 });
    expect(store["sentinelsuite:event_log_v1"]).toHaveLength(5000);
  });

  it("clears adaptive scores when promptOutcomes is present but not an array", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:adaptive_scores_v1": { "evil.com": { adjustment: 5, sampleCount: 3, lastUpdated: 1000 } },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ promptOutcomes: "not-an-array" });

    const adaptiveScores = store["sentinelsuite:adaptive_scores_v1"] as Record<string, unknown>;
    expect(adaptiveScores).toEqual({});
  });

  it("imports eventLog and promptOutcomes together", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({
      eventLog: [
        { id: "e-1", ts: 1, kind: "nav_click_block" },
        { id: "e-2", ts: 2, kind: "nav_rollback" },
      ],
      promptOutcomes: [
        { id: "o-1", ts: 1, domain: "a.com", type: "nav", score: 50, outcome: "allow" },
      ],
    });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<{ id: string }>;
    expect(storedLog).toHaveLength(2);
    const storedOutcomes = store["sentinelsuite:prompt_outcomes_v1"] as Array<{ id: string }>;
    expect(storedOutcomes).toHaveLength(1);
  });

  it.each(["direct", "worker"])("refuses an all-invalid prompt-history import before any %s writes", async (path) => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:settings_v1": { nav: { defaultMode: "strict" } },
      "sentinelsuite:nav_allowlist_v1": { "saved.example": ["dest.example"] },
      "sentinelsuite:trusted_domains_v1": ["saved.example"],
      "sentinelsuite:event_log_v1": [{ id: "saved", ts: 1, kind: "nav_click_block" }],
      "sentinelsuite:prompt_outcomes_v1": [{ id: "saved", ts: 1, domain: "saved.example", type: "nav", score: 60, outcome: "block" }],
      "sentinelsuite:adaptive_scores_v1": { "saved.example": { adjustment: -5, sampleCount: 3, lastUpdated: 1 } },
    });
    Object.assign(chrome, { runtime: {
      id: "suite-test", getURL: (path: string) => `chrome-extension://suite-test/${path}`,
    } });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);
    const setSpy = vi.spyOn(chrome.storage.local, "set");
    const before = structuredClone(store);
    const { importAll, handleSuiteImportMessage } = await import("../extension/src/shared/storage");
    const sender = { id: "suite-test", url: "chrome-extension://suite-test/src/options/options.html" } as chrome.runtime.MessageSender;
    for (const promptOutcomes of [[null, {}], [{ id: "bad-host", ts: 2, domain: "not a hostname", type: "nav", score: 50, outcome: "allow" }]]) {
      const payload = { settings: { nav: { defaultMode: "off" } }, allowlist: {}, trustedDomains: [], eventLog: [], promptOutcomes };
      if (path === "direct") {
        await expect(importAll(payload)).rejects.toThrow("no valid prompt outcomes");
      } else {
        expect(await handleSuiteImportMessage({ type: "ns-suite-import", payload }, sender))
          .toMatchObject({ ok: false, error: expect.stringContaining("no valid prompt outcomes") });
      }
      expect(store).toEqual(before);
      expect(setSpy).not.toHaveBeenCalled();
    }
  });

  it("refuses an all-invalid worker replacement without clearing saved prompt history", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:prompt_outcomes_v1": [{ id: "saved", ts: 1, domain: "saved.example", type: "nav", score: 60, outcome: "block" }],
      "sentinelsuite:adaptive_scores_v1": { "saved.example": { adjustment: -5, sampleCount: 3, lastUpdated: 1 } },
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);
    const before = structuredClone(store);
    const setSpy = vi.spyOn(chrome.storage.local, "set");
    const { handlePromptOutcomeStorageMessage } = await import("../extension/src/shared/storage");
    expect(await handlePromptOutcomeStorageMessage({ type: "ns-prompt-outcome-replace", outcomes: [{}] } as never, {}))
      .toMatchObject({ ok: false, error: expect.stringMatching(/no valid prompt outcomes/i) });
    expect(store).toEqual(before);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("imports surviving prompt rows from a mixed backup and accepts an explicit empty replacement", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);
    const { importAll, handlePromptOutcomeStorageMessage, getPromptOutcomes } = await import("../extension/src/shared/storage");
    const valid = { id: "valid", ts: 1, domain: "https://example.com/private?secret=omitted", type: "nav", score: 60, outcome: "block" };
    await importAll({ settings: { logLimit: 700 }, promptOutcomes: [null, valid, {}] });
    expect(store["sentinelsuite:settings_v1"]).toMatchObject({ logLimit: 700 });
    expect(await getPromptOutcomes()).toEqual([expect.objectContaining({ id: "valid", domain: "example.com" })]);
    expect(await handlePromptOutcomeStorageMessage({ type: "ns-prompt-outcome-replace", outcomes: [] }, {}))
      .toEqual({ ok: true });
    expect(store["sentinelsuite:prompt_outcomes_v1"]).toEqual([]);
    expect(store["sentinelsuite:adaptive_scores_v1"]).toEqual({});
  });

  it("handles empty arrays for eventLog and promptOutcomes", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:event_log_v1": [{ id: "old", ts: 1, kind: "nav_click_block" }],
      "sentinelsuite:prompt_outcomes_v1": [{ id: "old-o", ts: 1, domain: "a.com", type: "nav", score: 10, outcome: "allow" }],
    });
    vi.stubGlobal("chrome", chrome as unknown as typeof globalThis.chrome);

    const { importAll } = await import("../extension/src/shared/storage");
    await importAll({ eventLog: [], promptOutcomes: [] });

    const storedLog = store["sentinelsuite:event_log_v1"] as Array<unknown>;
    expect(storedLog).toEqual([]);
    const storedOutcomes = store["sentinelsuite:prompt_outcomes_v1"] as Array<unknown>;
    expect(storedOutcomes).toEqual([]);
  });
});

describe("worker-owned allowlist mutations (#753)", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  const extensionBase = "chrome-extension://test-extension/";
  const contentSender = (documentId: string) => ({
    id: "test-extension", tab: { id: 7 }, frameId: 2, documentId,
    url: "https://site.example/",
  }) as unknown as chrome.runtime.MessageSender;
  const optionsSender = {
    id: "test-extension", url: extensionBase + "src/options/options.html",
  } as chrome.runtime.MessageSender;

  it("serializes writes from separate content module instances through one worker", async () => {
    const { chrome, store } = createChromeMock();
    let sender = contentSender("first");
    const runtime = {
      id: "test-extension", getURL: (path: string) => extensionBase + path,
      sendMessage: (message: unknown) => handler(message, sender),
    };
    vi.stubGlobal("chrome", { ...chrome, runtime } as unknown as typeof globalThis.chrome);
    const { handleAllowlistMutationMessage: handler } = await import("../extension/src/shared/storage");
    vi.stubGlobal("document", {});
    const firstModule = await import("../extension/src/shared/allowlist");
    const first = firstModule.addAllowlistEntry("site.example", "first.example");
    sender = contentSender("second");
    vi.resetModules();
    const secondModule = await import("../extension/src/shared/allowlist");
    const second = secondModule.addAllowlistEntry("site.example", "second.example");
    await Promise.all([first, second]);
    expect(store[firstModule.ALLOWLIST_KEY]).toEqual({
      "site.example": ["first.example", "second.example"],
    });
  });

  it("orders imported replacement after an in-flight content add", async () => {
    const { chrome, store } = createChromeMock();
    vi.stubGlobal("chrome", { ...chrome, runtime: {
      id: "test-extension", getURL: (path: string) => extensionBase + path,
    } } as unknown as typeof globalThis.chrome);
    const { handleAllowlistMutationMessage, handleSuiteImportMessage } = await import("../extension/src/shared/storage");
    const added = handleAllowlistMutationMessage({ type: "ns-allowlist-mutate", op: "add",
      siteKey: "site.example", destHost: "added.example" }, contentSender("child"));
    const imported = handleSuiteImportMessage({ type: "ns-suite-import", payload: {
      allowlist: { "site.example": ["imported.example"] },
    } }, optionsSender);
    expect(await added).toMatchObject({ ok: true });
    expect(await imported).toMatchObject({ ok: true });
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({ "site.example": ["imported.example"] });
  });

  it("orders legacy migration with a concurrent content add", async () => {
    const { chrome, store } = createChromeMock({
      "navsentinel:allowlist": { "site.example": ["legacy.example"] },
    });
    const sender = contentSender("child");
    const runtime = {
      id: "test-extension", getURL: (path: string) => extensionBase + path,
      sendMessage: (message: unknown) => handler(message, sender),
    };
    vi.stubGlobal("chrome", { ...chrome, runtime } as unknown as typeof globalThis.chrome);
    const { handleAllowlistMutationMessage: handler } = await import("../extension/src/shared/storage");
    vi.stubGlobal("document", {});
    const { getAllowlist, addAllowlistEntry } = await import("../extension/src/shared/allowlist");
    await Promise.all([getAllowlist(), addAllowlistEntry("site.example", "new.example")]);
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({
      "site.example": ["legacy.example", "new.example"],
    });
    expect(store).not.toHaveProperty("navsentinel:allowlist");
  });

  it("rejects a content-script clear and accepts an extension-page clear", async () => {
    const { chrome, store } = createChromeMock({
      "sentinelsuite:nav_allowlist_v1": { "site.example": ["saved.example"] },
    });
    vi.stubGlobal("chrome", { ...chrome, runtime: {
      id: "test-extension", getURL: (path: string) => extensionBase + path,
    } } as unknown as typeof globalThis.chrome);
    const { handleAllowlistMutationMessage } = await import("../extension/src/shared/storage");
    const clear = { type: "ns-allowlist-mutate", op: "clear" };
    expect(await handleAllowlistMutationMessage(clear, contentSender("child"))).toMatchObject({ ok: false });
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({ "site.example": ["saved.example"] });
    expect(await handleAllowlistMutationMessage(clear, optionsSender)).toMatchObject({ ok: true });
    expect(store["sentinelsuite:nav_allowlist_v1"]).toEqual({});
  });
});
