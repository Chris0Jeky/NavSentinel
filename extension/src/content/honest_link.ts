/**
 * Whether redirects before this page should be left out of a click's verdict: a real click,
 * in Smart mode, on an ordinary same-tab link of the main page. A sign-in page reached
 * through a few redirects scored 80 for its own logo link (myfritz.net).
 *
 * "Ordinary" is read from the link itself, because a click score of 0 is no proof: an empty
 * full-page link scores 0 when the click lands on a plain element inside it.
 */
import type { Mode } from "../shared/types";
import { isArrivalOnlyScore } from "../shared/nrs";
import { own } from "./dom_access";

/** A larger link area than this share of the window is a cover, not a link. */
const MAX_COVER = 0.1;
const PICTURE_TAGS = new Set(["IMG", "SVG"]);

export function isHonestLinkClick(click: {
  mode: Mode;
  isTopFrame: boolean;
  isTrusted: boolean;
  isSameTabAnchor: boolean;
  anchor: Element | null;
  target: EventTarget | null;
  /** Where the pointer was, or null for a key press. */
  at: { x: number; y: number } | null;
  /** Every click-deception sign, also when another one cancels its points. */
  cdsReasons: readonly string[];
  nrsFactors: readonly string[];
}): boolean {
  const { anchor, target } = click;
  if (click.mode !== "smart" || !click.isTopFrame || !click.isTrusted || !click.isSameTabAnchor) return false;
  if (click.cdsReasons.some((reason) => reason !== "keyboard_activation") || !isArrivalOnlyScore(click.nrsFactors)) return false;
  if (!anchor || !(target instanceof Element) || !anchor.contains(target)) return false;

  // The person must have had something to see: text, or the picture they clicked.
  const picture = PICTURE_TAGS.has(own(target, "tagName").toUpperCase()) || own(target, "closest").call(target, "svg") !== null;
  if (!(anchor as HTMLElement).innerText?.trim() && !picture) return false;

  // Outside its own box the click hit a pseudo-element or an overflowing cover.
  const box = own(target, "getBoundingClientRect").call(target);
  const { at } = click;
  if (at && (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom)) return false;

  // A see-through link lies on top of what the person meant to click. An ordinary one sits in
  // the page: under the pointer there is only the link and what contains it.
  if (at && document.elementsFromPoint(at.x, at.y).some((el) => !anchor.contains(el) && !own(el, "contains").call(el, anchor))) return false;

  const limit = window.innerWidth * window.innerHeight * MAX_COVER;
  for (let el: Element | null = target; el; el = el === anchor ? null : own(el, "parentElement")) {
    const { width, height } = own(el, "getBoundingClientRect").call(el);
    if (width * height > limit) return false;
  }
  return true;
}
