// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";

import { isHonestLinkClick } from "../extension/src/content/honest_link";

type Click = Parameters<typeof isHonestLinkClick>[0];
const box = (el: Element, left: number, top: number, width: number, height: number): void => {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
};

let anchor: HTMLAnchorElement;
let logo: HTMLImageElement;
let honest: Click;

beforeEach(() => {
  Object.assign(window, { innerWidth: 1000, innerHeight: 1000 });
  anchor = document.createElement("a");
  logo = document.createElement("img");
  anchor.append(logo);
  document.body.replaceChildren(anchor);
  box(anchor, 10, 10, 100, 40);
  box(logo, 10, 10, 100, 40);
  document.elementsFromPoint = () => [logo, anchor, document.body, document.documentElement];
  honest = {
    mode: "smart", isTopFrame: true, isTrusted: true, isSameTabAnchor: true, anchor, target: logo,
    at: { x: 50, y: 30 }, cdsReasons: [], nrsFactors: ["nrs_cross_site", "nrs_redirect_chain_depth", "nrs_redirect_via_known_redirector"],
  };
});

describe("an honest link on a page reached through redirects", () => {
  it("is a picture link, a text link, or a link opened with a key", () => {
    expect(isHonestLinkClick(honest)).toBe(true);
    anchor.textContent = "Home";
    document.elementsFromPoint = () => [anchor, document.body];
    expect(isHonestLinkClick({ ...honest, target: anchor })).toBe(true);
    expect(isHonestLinkClick({ ...honest, target: anchor, at: null, cdsReasons: ["keyboard_activation"] })).toBe(true);
  });

  it.each<[string, Partial<Click>]>([
    ["Strict", { mode: "strict" }],
    ["a frame", { isTopFrame: false }],
    ["a click made by the page", { isTrusted: false }],
    ["a link that opens a new tab", { isSameTabAnchor: false }],
    ["no link", { anchor: null }],
    ["a deception sign whose points were cancelled", { cdsReasons: ["low_opacity", "keyboard_activation"] }],
    ["another warning sign", { nrsFactors: ["nrs_redirect_chain_depth", "nrs_known_bad_domain"] }],
    ["a click outside the picture's own box", { at: { x: 500, y: 500 } }],
  ])("is not %s", (_label, change) => expect(isHonestLinkClick({ ...honest, ...change })).toBe(false));

  it("is not a link with nothing to see", () => {
    const empty = document.createElement("div");
    anchor.append(empty);
    box(empty, 10, 10, 100, 40);
    expect(isHonestLinkClick({ ...honest, target: empty })).toBe(false);
    anchor.setAttribute("aria-label", "Home");
    expect(isHonestLinkClick({ ...honest, target: empty }), "a label nobody sees").toBe(false);
  });

  it("is not a see-through link on top of something else", () => {
    const play = document.createElement("div");
    document.body.append(play);
    document.elementsFromPoint = () => [logo, anchor, play, document.body];
    expect(isHonestLinkClick(honest)).toBe(false);
  });

  it("is not a link whose only text is hidden", () => {
    const empty = document.createElement("div");
    const hidden = document.createElement("span");
    hidden.textContent = "open";
    hidden.style.display = "none";
    anchor.replaceChildren(empty, hidden);
    box(empty, 10, 10, 100, 40);
    expect(isHonestLinkClick({ ...honest, target: empty })).toBe(false);
  });

  it("is not a link that covers the page, itself or through something inside it", () => {
    box(logo, 0, 0, 1000, 1000);
    expect(isHonestLinkClick(honest)).toBe(false);
    box(logo, 10, 10, 100, 40);
    box(anchor, 0, 0, 1000, 1000);
    expect(isHonestLinkClick(honest)).toBe(false);
  });
});
