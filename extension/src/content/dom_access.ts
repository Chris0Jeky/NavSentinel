// Isolated-world prototypes bypass HTMLFormElement's named control properties.
export function domProperty<T, K extends keyof T>(prototype: T, node: T, key: K): T[K] {
  return Object.getOwnPropertyDescriptor(prototype, key)!.get!.call(node);
}

/**
 * A member of any element. A form's controls hide the form's own members:
 * <input name="getAttribute"> turns form.getAttribute into that input, in this world too.
 */
export function own<E extends Node, K extends keyof E>(el: E, key: K): E[K] {
  return el instanceof HTMLFormElement ? Reflect.get(HTMLFormElement.prototype, key, el) : el[key];
}

export function domAttribute(node: Element, name: string): string | null {
  return Element.prototype.getAttribute.call(node, name);
}

/** The element an element is drawn in, out of its shadow root too. */
export function composedParentElement(el: Element): Element | null {
  const above = own(el, "assignedSlot") || own(el, "parentElement");
  if (above) return above;
  const root = own(el, "getRootNode").call(el);
  return root instanceof ShadowRoot ? root.host : null;
}

/** What this document shows full screen. An image named "fullscreenElement" hides the plain property. */
export const fullscreenElement = (): Element | null => domProperty(Document.prototype, document, "fullscreenElement");
