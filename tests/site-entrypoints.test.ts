// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function page(file: string): Document {
  return new DOMParser().parseFromString(readFileSync(`site/${file}`, "utf8"), "text/html");
}
const landing = page("index.html");

it("offers a same-page, no-install illustration as the primary action", () => {
  const action = landing.querySelector(".cover .actions a:first-child");
  expect(action?.textContent).toMatch(/demo/i);
  expect(action?.getAttribute("href")).toBe("#demo");
  expect(landing.querySelector(".cover")?.textContent).toMatch(/no install/i);
  const target = landing.getElementById("demo");
  expect(target?.getAttribute("tabindex")).toBe("-1");
  expect(target?.querySelector('input[name="ticket"]')).toBeTruthy();
});

it("keeps both routes reachable from privacy under the Pages project path", () => {
  const privacy = page("privacy.html");
  for (const fragment of ["demo", "install"]) {
    const link = privacy.querySelector(`nav[aria-label="Primary"] a[href="./#${fragment}"]`);
    expect(link).not.toBeNull();
    expect(landing.getElementById(fragment)).not.toBeNull();
  }
});

it("marks setup as a separate path with build, verification and removal guidance", () => {
  const secondary = landing.querySelector('.cover .actions a[href="#install"]');
  expect(secondary?.textContent).toMatch(/developer setup.*chrome/i);
  const setup = landing.querySelector("#install");
  expect(setup?.getAttribute("tabindex")).toBe("-1");
  for (const term of ["npm ci", "npm run build", "extension/dist", "Heedline card", "Remove"]) {
    expect(setup?.textContent).toContain(term);
  }
});
