import { composite, contrastRatio } from './contrast';
import { rgbaToCss } from './format';
import { parseColor } from './parse';

/** Text below this contrast with its background is hard to read (WCAG AA). */
export const READABLE_CONTRAST = 4.5;

/** Contrast between two CSS colors; Infinity when either can't be judged. */
export function cssContrast(color: string, background: string): number {
  const [fg, bg] = [parseColor(color), parseColor(background)];
  return fg && bg ? contrastRatio(fg, bg) : Infinity;
}

/** `color`, mixed with `strong` just far enough to be readable on `background`. */
export function readableShade(color: string, strong: string, background: string): string {
  const [from, to] = [parseColor(color), parseColor(strong)];
  if (!from || !to || cssContrast(color, background) >= READABLE_CONTRAST) return color;
  const shades = [0.25, 0.5, 0.75].map((a) => rgbaToCss(composite({ ...to, a }, from)));
  return shades.find((shade) => cssContrast(shade, background) >= READABLE_CONTRAST) ?? strong;
}
