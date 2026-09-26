/** Tiny DOM helpers (browser-only). */

import type { Size } from '../types';

/** Space available to a child, excluding host padding (client dimensions already exclude borders). */
export function measureContentSize(el: HTMLElement): Size {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el) ?? el.style;
  const pixels = (value: string): number => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    width: Math.max(0, el.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight)),
    height: Math.max(0, el.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom)),
  };
}

export function setStyle(el: HTMLElement, style: Partial<CSSStyleDeclaration>): void {
  Object.assign(el.style, style);
}

export function createDiv(
  className?: string,
  style?: Partial<CSSStyleDeclaration>,
): HTMLDivElement {
  const el = document.createElement('div');
  if (className) el.className = className;
  if (style) setStyle(el, style);
  return el;
}

/** Absolute-position a layer to fill its positioned parent. */
export const fillParentStyle: Partial<CSSStyleDeclaration> = {
  position: 'absolute',
  top: '0',
  left: '0',
};
