/** @vitest-environment happy-dom */

import { beforeEach, describe, expect, it } from "vitest";
import { analyzeCSP } from "../extension/src/content/csp_analyzer";

const SVG = "http://www.w3.org/2000/svg";

function addPolicy(policy: string, { namespace = "http://www.w3.org/1999/xhtml", httpEquiv = "Content-Security-Policy" } = {}): void {
  const meta = document.createElementNS(namespace, "meta");
  meta.setAttribute("http-equiv", httpEquiv);
  meta.setAttribute("content", policy);
  document.head.append(meta);
}

describe("analyzeCSP on a live document", () => {
  beforeEach(() => { document.head.innerHTML = ""; });

  it("reads the page's own policy, however http-equiv is written", () => {
    addPolicy("script-src * 'unsafe-inline'", { httpEquiv: "CONTENT-security-policy" });
    expect(analyzeCSP(document)).toEqual({
      hasCSP: true, score: 6, reasons: ["csp_permissive", "csp_wildcard"], isStrict: false,
    });
  });

  it("does not read a report-only policy, which restricts nothing", () => {
    addPolicy("script-src 'self'", { httpEquiv: "Content-Security-Policy-Report-Only" });
    expect(analyzeCSP(document).reasons).toEqual(["csp_no_policy"]);
  });

  it("does not take an SVG element named meta for a policy", () => {
    addPolicy("script-src 'nonce-abc'", { namespace: SVG });
    expect(analyzeCSP(document)).toEqual({ hasCSP: false, score: 5, reasons: ["csp_no_policy"], isStrict: false });
  });

  it("still reads the page's weak policy when an SVG element named meta comes first", () => {
    addPolicy("anything", { namespace: SVG });
    addPolicy("script-src *");
    expect(analyzeCSP(document)).toMatchObject({ hasCSP: true, score: 3, reasons: ["csp_wildcard"] });
  });
});
