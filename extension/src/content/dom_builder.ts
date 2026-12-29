import {
  CONCEALED_OPACITY_CEILING,
  hasAccessibleName,
  type ClickContext,
  type ElementHint
} from "../shared/scoring";
import { domAttribute, own } from "./dom_access";

export interface DownCapture {
  ts: number;
  x: number;
  y: number;
  button: number;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  trusted: boolean;
  stack: Element[];
  top: Element | null;
}

export interface ClickCapture {
  ts: number;
  x: number;
  y: number;
  stack: Element[];
  top: Element | null;
}

const WS_RE = /\s/;

function approxNonWhitespaceTextLen(el: Element, cap = 80): number {
  const s = own(el, "textContent");
  if (!s) return 0;
  let count = 0;
  for (let i = 0; i < s.length && count < cap; i++) {
    const ch = s.charAt(i);
    if (!WS_RE.test(ch)) count++;
  }
  return count;
}

function attrLen(el: Element, name: string, cap = 80): number {
  const v = domAttribute(el, name);
  if (!v) return 0;
  return Math.min(v.trim().length, cap);
}

function isInteractiveCheap(el: Element): boolean {
  const tag = own(el, "tagName");
  if (tag === "A" || tag === "BUTTON") return true;
  const role = (domAttribute(el, "role") ?? "").toLowerCase();
  if (role === "button" || role === "link") return true;
  return !!domAttribute(el, "onclick");
}

function firstUnderlyingCandidate(stack: Element[], top: Element | null): Element | null {
  if (!top) return null;
  for (const el of stack) {
    if (el === top) continue;
    if (isInteractiveCheap(el)) return el;
  }
  return null;
}

function readRect(el: Element): { w: number; h: number } | undefined {
  const r = own(el, "getBoundingClientRect")?.call(el);
  if (!r) return undefined;
  return { w: Math.max(0, r.width), h: Math.max(0, r.height) };
}

function readStyleHints(el: Element): Partial<ElementHint> {
  const cs = window.getComputedStyle(el);
  const z = cs.zIndex === "auto" ? 0 : Number.parseInt(cs.zIndex, 10);
  // Detached elements report "" for computed opacity; an unguarded parse
  // plants NaN in scoring, where every comparison fails open (#853).
  return {
    opacity: effectiveOpacity(el),
    display: cs.display,
    visibility: cs.visibility,
    pointerEvents: cs.pointerEvents,
    position: cs.position,
    zIndex: Number.isFinite(z) ? z : 0,
    cursor: cs.cursor
  };
}

function buildElementHint(el: Element, opts: { wantStyle: boolean; wantRect: boolean }): ElementHint {
  const tag = own(el, "tagName");
  const hint: ElementHint = {
    tag,
    hasOnClick: !!domAttribute(el, "onclick"),
    textLength: approxNonWhitespaceTextLen(el),
    ariaLabelLength: attrLen(el, "aria-label"),
    titleLength: attrLen(el, "title")
  };
  const role = domAttribute(el, "role");
  if (role) hint.role = role;

  if (tag === "A") {
    hint.targetBlank = ((el as HTMLAnchorElement).target ?? "").toLowerCase() === "_blank";
  }

  if (opts.wantRect) {
    const rect = readRect(el);
    if (rect) hint.rect = rect;
  }
  if (opts.wantStyle) Object.assign(hint, readStyleHints(el));
  return hint;
}

function ownOpacity(el: Element): number {
  const o = Number.parseFloat(window.getComputedStyle(el).opacity);
  return Number.isFinite(o) ? o : 1;
}

export function composedParentElement(el: Element): Element | null {
  const above = own(el, "assignedSlot") || own(el, "parentElement");
  if (above) return above;
  const root = own(el, "getRootNode").call(el);
  return root instanceof ShadowRoot ? root.host : null;
}

function isTopLayerElement(el: Element): boolean {
  const root = own(el, "getRootNode").call(el);
  // Document.fullscreenElement retargets to the host for a shadow descendant;
  // use that descendant's own root to find the actual fullscreen boundary.
  if ((root instanceof ShadowRoot ? root.fullscreenElement : own(el, "ownerDocument").fullscreenElement) === el) {
    return true;
  }
  for (const selector of [":modal", ":popover-open"]) {
    try {
      if (own(el, "matches").call(el, selector)) return true;
    } catch {
      // Older engines may lack either selector; check the other independently.
    }
  }
  return false;
}

function effectiveOpacity(el: Element): number {
  let product = 1;
  const seen = new Set<Element>();
  for (let current: Element | null = el; current; current = composedParentElement(current)) {
    // Genuine composed trees are acyclic; a revisit means a spoofed
    // assignedSlot, so fail closed (fully concealed) instead of hanging
    // the synchronous click path (review rv-924-geom H2).
    if (seen.has(current)) return 0;
    // One getComputedStyle per ancestor on the synchronous click path: bound an
    // adversarially deep acyclic chain and fail closed like opacityWithin.
    if (seen.size >= 512) return 0;
    seen.add(current);
    product *= ownOpacity(current);
    // Top-layer boxes keep their own/descendant opacity, but are rendered
    // outside their former ancestors' opacity groups (#925).
    if (isTopLayerElement(current)) break;
  }
  return product;
}

/** Product of the own opacities from `el` up to, but excluding, `control`. */
function opacityWithin(el: Element, control: Element): number {
  let product = 1;
  for (let e: Element | null = el, hops = 0; e && e !== control; e = composedParentElement(e)) {
    // The control is an ancestor a few hops up; 64 hops without reaching
    // it means a spoofed cycle, so fail closed (also cheaper than a Set).
    if (++hops > 64) return 0;
    product *= ownOpacity(e);
  }
  return product;
}

/** Alpha of a computed colour; background and text use different unknown fallbacks. */
function colorAlpha(value: string, unknownAlpha = 0): number {
  // getComputedStyle serializes these CSS color tokens in lowercase.
  const color = value;
  if (!color || color === "transparent") return color ? 0 : unknownAlpha;
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash) return +slash[1]! / (slash[2] ? 100 : 1);
  const rgba = /^rgba\([^)]*,\s*([\d.]+)\s*\)$/.exec(color);
  if (rgba) return +rgba[1]!;
  return unknownAlpha || +color.startsWith("rgb(");
}

/** Test glyph runs rather than a whole text node, whose rect can include blank padding. */
function directTextPaints(el: Element, x: number, y: number): boolean {
  const style = window.getComputedStyle(el);
  if ((style.visibility && style.visibility !== "visible") ||
      colorAlpha(style.color, 1) < CONCEALED_OPACITY_CEILING ||
      colorAlpha(style.getPropertyValue("-webkit-text-fill-color"), 1) < CONCEALED_OPACITY_CEILING) {
    return false;
  }
  let remainingRuns = 32;
  const children = own(el, "childNodes");
  for (let i = 0; i < Math.min(children.length, 32); i++) {
    const node = children[i]!;
    if (node.nodeType !== Node.TEXT_NODE) continue;
    // Bound page-controlled text work on the synchronous click path. Reaching
    // the cap keeps the leaf score, which is the conservative direction.
    const content = (node.textContent ?? "").slice(0, 2048);
    const range = own(el, "ownerDocument").createRange();
    for (const run of content.matchAll(/[^\s\u200b-\u200d\ufeff]+/gu)) {
      if (remainingRuns-- <= 0) return false;
      const start = run.index;
      range.setStart(node, start);
      range.setEnd(node, start + run[0].length);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
      }
    }
  }
  return false;
}

/** The element paints a direct glyph at the point, a loaded picture, or a visible background. */
function paintsOwnContent(el: Element, x: number, y: number): boolean {
  const style = window.getComputedStyle(el);
  const own = Number.parseFloat(style.opacity);
  // Group opacity below the ceiling paints nothing visible: a transparent
  // control must not absorb a concealed child (review rv-928-vis HIGH).
  if (Number.isFinite(own) && own < CONCEALED_OPACITY_CEILING) return false;
  if (directTextPaints(el, x, y)) return true;
  // A hidden box's opaque background is not visible paint (review rv-928-vis M2).
  if (style.visibility && style.visibility !== "visible") return false;
  // Sites fade between two stacked logos in one link, so the clicked one can be invisible
  // over the one you see. A picture may itself be see-through, but clicked on its own it
  // already scores as visible, so counting it here opens nothing new.
  if (el instanceof HTMLImageElement && el.naturalWidth > 0) return true;
  return colorAlpha(style.backgroundColor) >= CONCEALED_OPACITY_CEILING;
}

/**
 * The named control a pointer click activates when the hit-test leaf is a
 * non-interactive part of it: link text in a `<span>`, an `<h3>` title, an
 * icon `<svg>`, a Material state layer (#863). Returns that control when
 *   - the leaf is not itself interactive,
 *   - the first interactive element below the leaf in the hit stack contains
 *     the leaf, so it is the ancestor whose activation the click triggers and
 *     its own box is hit at the click point,
 *   - every element painted between the leaf and that control belongs to the
 *     control, so no unrelated layer sits between the two,
 *   - the control has an accessible name. That is exactly the case in which
 *     the leaf used to score `intent_mismatch_under_interactive` against its
 *     own ancestor; unnamed controls keep their previous leaf-based score, and
 *   - the clicked content is not concealed, or the control visibly paints
 *     something of its own at the click point. A leaf (or a wrapper between it
 *     and the control) below the concealment opacity can hide the only content
 *     the user would see, so re-rooting it onto an opaque link would erase
 *     `invisible_but_clickable` and friends. A translucent state layer over a
 *     painted button, or over the button's own visible label, still re-roots.
 * Otherwise returns null and the leaf keeps being scored on its own. Overlays
 * layered above a target as siblings or unrelated elements, and descendants
 * that escape their link's box to cover other content, never qualify.
 */
function activatedAncestor(stack: Element[], leaf: Element, x: number, y: number): Element | null {
  if (isInteractiveCheap(leaf)) return null;
  const between: Element[] = [];
  for (const el of stack) {
    if (el === leaf) continue;
    if (isInteractiveCheap(el)) {
      if (!own(el, "contains").call(el, leaf)) return null;
      if (!between.every((b) => own(el, "contains").call(el, b))) return null;
      if (!hasAccessibleName(buildElementHint(el, { wantRect: false, wantStyle: false }))) return null;
      if (opacityWithin(leaf, el) >= CONCEALED_OPACITY_CEILING) return el;
      const visibleOwnPaint = paintsOwnContent(el, x, y) || between.some((b) =>
        opacityWithin(b, el) >= CONCEALED_OPACITY_CEILING && paintsOwnContent(b, x, y));
      return visibleOwnPaint ? el : null;
    }
    between.push(el);
  }
  return null;
}

function detectLegitModalBackdrop(
  top: Element | null,
  stack: Element[],
  viewport: { w: number; h: number }
): boolean {
  if (!top) return false;
  const topRect = readRect(top);
  if (!topRect) return false;
  const ratio = (topRect.w * topRect.h) / (viewport.w * viewport.h);
  if (ratio < 0.35 || isInteractiveCheap(top)) return false;

  for (const el of stack) {
    if (el === top) continue;
    const role = (domAttribute(el, "role") ?? "").toLowerCase();
    if (role === "dialog") return true;
    if ((domAttribute(el, "aria-modal") ?? "").toLowerCase() === "true") return true;
  }
  return false;
}

function opacityHitFromPoint(top: Element, x: number, y: number): Element {
  const leaf = top;
  const seen = new Set([top]);
  // Document hit testing retargets shadow descendants to their host. Follow
  // only the hit path, so effectiveOpacity can reach a real top-layer boundary.
  // Closed roots are inaccessible here and retain host-based scoring.
  for (let depth = 0; depth < 64; depth++) {
    const root = own(top, "shadowRoot");
    if (!root) break;
    const hits = root.elementsFromPoint?.(x, y) ?? [root.elementFromPoint?.(x, y)];
    // Shadow hit stacks can also include the host and document ancestors.
    const inner = hits.find((el): el is Element => !!el && own(el, "getRootNode").call(el) === root && !seen.has(el));
    if (!inner) break;
    seen.add(inner);
    top = inner;
  }
  // Ordinary components retain host-based opacity as well as their document
  // hit stack. Only a top-layer boundary inside the shadow tree needs the
  // deeper opacity path; no other scoring input uses this hit.
  const ancestors = new Set<Element>();
  for (let current: Element | null = top; current && current !== leaf; current = composedParentElement(current)) {
    if (ancestors.has(current) || ancestors.size >= 512) break;
    ancestors.add(current);
    if (isTopLayerElement(current)) return top;
  }
  return leaf;
}

export function capturePointerDown(e: PointerEvent): DownCapture {
  const x = e.clientX;
  const y = e.clientY;
  const stack = document.elementsFromPoint(x, y);
  return {
    ts: performance.now(),
    x,
    y,
    button: e.button,
    ctrl: e.ctrlKey,
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey,
    trusted: e.isTrusted,
    stack,
    top: stack[0] ?? null
  };
}

export function captureClick(e: MouseEvent): ClickCapture {
  const x = e.clientX;
  const y = e.clientY;
  const stack = document.elementsFromPoint(x, y);
  return {
    ts: performance.now(),
    x,
    y,
    stack,
    top: stack[0] ?? null
  };
}

export function buildClickContextFromEvents(params: {
  down: DownCapture | null;
  click: ClickCapture;
}): ClickContext {
  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const downTop = params.down?.top ?? null;
  const clickTop = params.click.top ?? null;
  const retargeted = !!(downTop && clickTop && downTop !== clickTop);
  const explicitNewTabIntent =
    params.down?.button === 1 || !!(params.down?.ctrl || params.down?.meta);
  const leafEl = clickTop ?? downTop ?? params.click.stack[0] ?? document.documentElement;
  // Score the control the user activated, not the non-interactive child the
  // pointer happened to land on (#863). The retargeting check above still
  // compares the raw pointerdown and click leaves.
  const topEl = activatedAncestor(params.click.stack, leafEl, params.click.x, params.click.y) ?? leafEl;
  const underEl = firstUnderlyingCandidate(params.click.stack, topEl);
  const top = buildElementHint(topEl, { wantRect: true, wantStyle: true });
  if (own(leafEl, "shadowRoot")) {
    const opacityEl = opacityHitFromPoint(leafEl, params.click.x, params.click.y);
    if (opacityEl !== leafEl) top.opacity = effectiveOpacity(opacityEl);
  }
  const isLegitModalBackdrop = detectLegitModalBackdrop(topEl, params.click.stack, viewport);

  const ctx: ClickContext = {
    viewport,
    top,
    retargeted,
    input: "pointer",
    explicitNewTabIntent,
    isLegitModalBackdrop
  };
  if (underEl) {
    ctx.underlying = buildElementHint(underEl, { wantRect: true, wantStyle: false });
    ctx.inTop = own(topEl, "contains").call(topEl, underEl);
  }
  return ctx;
}

export function buildKeyboardClickContext(target: Element | null): ClickContext {
  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const active = document.activeElement;
  const topEl = target ?? (active instanceof Element ? active : null) ?? document.documentElement;
  const top = buildElementHint(topEl, { wantRect: true, wantStyle: true });

  return {
    viewport,
    top,
    retargeted: false,
    input: "keyboard",
    explicitNewTabIntent: false,
    isLegitModalBackdrop: false
  };
}
