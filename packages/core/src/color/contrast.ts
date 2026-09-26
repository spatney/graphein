import type { RGBA } from '../types';
import { srgbToLinear } from './convert';

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };

/** WCAG relative luminance of a color. */
export function relativeLuminance(c: RGBA): number {
  const r = srgbToLinear(c.r / 255);
  const g = srgbToLinear(c.g / 255);
  const b = srgbToLinear(c.b / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colors (1..21). */
export function contrastRatio(fg: RGBA, bg: RGBA, backdrop: RGBA = WHITE): number {
  const base = composite(bg, backdrop);
  const la = relativeLuminance(composite(fg, base));
  const lb = relativeLuminance(base);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Alpha-composite `fg` over `bg`; translucent backgrounds are assumed over white by default. */
export function composite(fg: RGBA, bg: RGBA = WHITE): RGBA {
  const a = Math.min(1, Math.max(0, fg.a));
  const ba = Math.min(1, Math.max(0, bg.a));
  const outA = a + ba * (1 - a);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const blend = (fc: number, bc: number) => (fc * a + bc * ba * (1 - a)) / outA;
  return { r: blend(fg.r, bg.r), g: blend(fg.g, bg.g), b: blend(fg.b, bg.b), a: outA };
}

/**
 * Pick whichever of two candidate text colors (default white/black) has the
 * higher contrast against the given background — for legible labels on marks.
 */
export function readableTextColor(
  bg: RGBA,
  options: { light?: RGBA; dark?: RGBA } = {},
): RGBA {
  const light = options.light ?? WHITE;
  const dark = options.dark ?? BLACK;
  return contrastRatio(light, bg) >= contrastRatio(dark, bg) ? light : dark;
}
