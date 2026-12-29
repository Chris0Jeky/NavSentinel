// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function page(file: string): Document {
  return new DOMParser().parseFromString(readFileSync(`site/${file}`, "utf8"), "text/html");
}
const landing = page("index.html");
const privacy = page("privacy.html");

it.each([
  ["Three modes, set separately", landing, 3],
  ["What it keeps on your computer", privacy, 7],
] as const)("names the %s table and identifies the subject of each row", (name, doc, count) => {
  const table = doc.querySelector("table")!;
  const label = doc.getElementById(table.getAttribute("aria-labelledby") ?? "");
  expect(label?.textContent).toBe(name);
  expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(2);
  const rows = table.querySelectorAll("tbody tr");
  expect(rows).toHaveLength(count);
  rows.forEach((row) => expect(row.firstElementChild?.matches('th[scope="row"]')).toBe(true));
});

it("offers the demo on the page itself as the first action, and says it needs no install", () => {
  const action = landing.querySelector(".cover .actions a:first-child");
  expect(action?.textContent).toMatch(/demo/i);
  expect(action?.getAttribute("href")).toBe("#demo");
  expect(landing.querySelector(".cover")?.textContent).toMatch(/no install/i);
  expect(landing.getElementById("demo")?.querySelector('input[name="ticket"]')).toBeTruthy();
});

it("names the install a developer setup, and says what it needs, how to tell it worked and how to remove it", () => {
  const action = landing.querySelector('.cover .actions a[href="#install"]');
  expect(action?.textContent).toMatch(/developer setup.*chrome/i);
  const setup = landing.getElementById("install")?.textContent;
  for (const term of ["Chrome 119", "Git", "Node.js", "npm ci", "npm run build", "extension/dist", "It worked if", "To remove it"]) {
    expect(setup).toContain(term);
  }
});

it("points every menu and button link at a section that exists", () => {
  const links = [landing, privacy].flatMap((doc) => Array.from(doc.querySelectorAll('a[href^="#"], a[href^="./#"]')));
  expect(links.length).toBeGreaterThan(8);
  for (const link of links) {
    const id = link.getAttribute("href")!.replace(/^(\.\/)?#/, "");
    expect((link.getAttribute("href")!.startsWith("#") ? link.ownerDocument : landing).getElementById(id), id).not.toBeNull();
  }
});
