import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  assertEarlyMainClock,
  EARLY_MAIN_CLOCK,
  composeMainGuardScript,
  MAIN_GUARD_ONCE,
} from "../scripts/content-loader-contract.mjs";

// A stand-in for the guard bundle that the build wraps into one script.
const BUNDLE = "(function(){window.guardRan=(window.guardRan||0)+1;})();";

describe("MAIN-world early clock capture (#877, #942)", () => {
  it("installs the capture directly after 'use strict' and before the guard", () => {
    const loader = composeMainGuardScript(BUNDLE);
    const capture = loader.indexOf(EARLY_MAIN_CLOCK);
    expect(capture).toBeGreaterThan(loader.indexOf("'use strict';"));
    expect(capture).toBeLessThan(loader.indexOf(BUNDLE));
    expect(() => assertEarlyMainClock(loader)).not.toThrow();
  });

  // #1219: an async import lets inline page script run before the guard.
  it("refuses a bundle that is empty or still loads something", () => {
    expect(() => composeMainGuardScript(" ")).toThrow(/self-contained/);
    expect(() => composeMainGuardScript('void 0;import("./guard.js");')).toThrow(/self-contained/);
    expect(() => composeMainGuardScript('import"./guard.js";void 0;')).toThrow(/self-contained/);
  });

  it("runs the guard once per realm and leaves no early capture on the page's window", () => {
    const context = vm.createContext({});
    vm.runInContext("globalThis.window=globalThis;", context);
    const script = composeMainGuardScript(BUNDLE);
    vm.runInContext(script, context);
    vm.runInContext(script, context);
    expect(vm.runInContext("guardRan", context)).toBe(1);
    expect(vm.runInContext("Object.getOwnPropertyNames(window).filter((name) => /sentinel/i.test(name)).length", context)).toBe(0);
  });

  it("names no extension file in stack traces", () => {
    expect(composeMainGuardScript(BUNDLE).trimEnd().endsWith("//# sourceURL=<anonymous>")).toBe(true);
  });

  it("rejects a capture that is missing, duplicated, detached from 'use strict', or after the import", () => {
    expect(() => assertEarlyMainClock(BUNDLE)).toThrow(/missing early clock capture/);
    const installed = composeMainGuardScript(BUNDLE);
    expect(() => assertEarlyMainClock(installed.replace(EARLY_MAIN_CLOCK, `${EARLY_MAIN_CLOCK}${EARLY_MAIN_CLOCK}`))).toThrow(/more than one/);
    expect(() => assertEarlyMainClock(installed.replace(EARLY_MAIN_CLOCK, `void 0;${EARLY_MAIN_CLOCK}`))).toThrow(/directly follow/);
    // Any import() in the final script reopens the gap, wherever it stands.
    expect(() => assertEarlyMainClock(`${installed}import("x");`)).toThrow(/asynchronously/);
    expect(() => assertEarlyMainClock(installed)).not.toThrow();
    expect(installed.split(MAIN_GUARD_ONCE).length).toBe(2);
  });

  it("does not throw when the loader is evaluated twice in the same realm, and keeps the first clock", () => {
    // The loader runs the capture inside its IIFE, so each evaluation has its
    // own function scope; only the global property is shared.
    const loaderPrefix = `(function(){'use strict';${EARLY_MAIN_CLOCK}})();`;
    const context = vm.createContext({});
    vm.runInContext(loaderPrefix, context);
    const first = vm.runInContext("globalThis.__navsentinelMainDateNow", context);
    expect(() => vm.runInContext(loaderPrefix, context)).not.toThrow();
    expect(vm.runInContext("globalThis.__navsentinelMainDateNow", context)).toBe(first);
    const descriptor = vm.runInContext("Object.getOwnPropertyDescriptor(globalThis, '__navsentinelMainDateNow')", context);
    expect(descriptor).toMatchObject({ writable: false, configurable: false });
  });

  it("does not throw on a second evaluation after the page broke Date.now", () => {
    const loaderPrefix = `(function(){'use strict';${EARLY_MAIN_CLOCK}})();`;
    const context = vm.createContext({});
    vm.runInContext(loaderPrefix, context);
    const first = vm.runInContext("globalThis.__navsentinelMainDateNow", context);
    vm.runInContext("Object.defineProperty(Date, 'now', { get() { throw new Error('page trap'); }, configurable: true })", context);
    expect(() => vm.runInContext(loaderPrefix, context)).not.toThrow();
    vm.runInContext("Object.defineProperty(Date, 'now', { value: 42, configurable: true, writable: true })", context);
    expect(() => vm.runInContext(loaderPrefix, context)).not.toThrow();
    expect(vm.runInContext("globalThis.__navsentinelMainDateNow", context)).toBe(first);
  });

  it("contrast: the unguarded capture it replaced throws on a second evaluation", () => {
    const unguarded = "(function(){'use strict';const earlyNow=Date.now.bind(Date);Object.defineProperty(globalThis,'__navsentinelMainDateNow',{value:earlyNow,writable:false,configurable:false});})();";
    const context = vm.createContext({});
    vm.runInContext(unguarded, context);
    expect(() => vm.runInContext(unguarded, context)).toThrow(/redefine/);
  });
});
