/**
 * Contrast helpers for renderers that pick paint from data colors: keep a mark or
 * a label legible against the backdrop the render report judges it on, adjusting
 * only as far as needed so data colors stay recognizable.
 */

import { contrastRatio, parseColor, rgbaToCss } from '../color';
import type { Surface } from '../render/surface';
import { surfaceOwner } from '../render/transient';
import type { ThemeTokens } from '../theme';
import type { RGBA } from '../types';

const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };

/**
 * The opaque backdrop marks are painted on (null when unknown or translucent).
 * Transient views (update-morph and hover frames) have no evidence ledger, so
 * this reads the owning surface's — tween frames pick the same tones as the
 * static frame they lead to.
 */
export function knownBackdrop(surface: Surface, tokens: ThemeTokens): RGBA | null {
  const bg = parseColor(surfaceOwner(surface).evidence?.background ?? tokens.color.background);
  return bg && bg.a >= 1 ? bg : null;
}

/**
 * Paint for the ring that separates overlapping marks: the backdrop itself, so
 * the gap disappears into a `background` override too (the theme's background
 * when the backdrop is unknown or see-through).
 */
export function backdropColor(surface: Surface, tokens: ThemeTokens): string {
  const backdrop = knownBackdrop(surface, tokens);
  return backdrop ? rgbaToCss(backdrop) : tokens.color.background;
}

/** `color` at `alpha` composited over an opaque `backdrop`. */
export function compositeOver(color: RGBA, alpha: number, backdrop: RGBA): RGBA {
  const a = Math.max(0, Math.min(1, color.a * alpha));
  return {
    r: color.r * a + backdrop.r * (1 - a),
    g: color.g * a + backdrop.g * (1 - a),
    b: color.b * a + backdrop.b * (1 - a),
    a: 1,
  };
}

/**
 * The smallest opacity at or above `base` at which `color` reaches `min`
 * contrast over `backdrop` — so pale hues get just enough extra ink to stay
 * identifiable without lifting every other color.
 */
export function alphaForContrast(color: string, base: number, backdrop: RGBA | null, min: number): number {
  const c = parseColor(color);
  if (!c || !backdrop) return base;
  const reaches = (alpha: number) => contrastRatio(compositeOver(c, alpha, backdrop), backdrop) >= min;
  if (reaches(base)) return base;
  if (!reaches(1)) return 1;
  let lo = base;
  let hi = 1;
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) / 2;
    if (reaches(mid)) hi = mid;
    else lo = mid;
  }
  return Math.ceil(hi * 1000) / 1000;
}

/** `color` mixed toward `toward` just far enough to reach `min` contrast on `backdrop`. */
export function toneForContrast(color: string, toward: string, backdrop: RGBA | null, min: number): string {
  const c = parseColor(color);
  const t = parseColor(toward);
  if (!c || !t || !backdrop) return color;
  for (let step = 0; step <= 20; step += 1) {
    const f = step / 20;
    const mixed = {
      r: Math.round(c.r + (t.r - c.r) * f),
      g: Math.round(c.g + (t.g - c.g) * f),
      b: Math.round(c.b + (t.b - c.b) * f),
      a: 1,
    };
    if (contrastRatio(mixed, backdrop) >= min) return step === 0 && c.a >= 1 ? color : rgbaToCss(mixed);
  }
  return toward;
}

/**
 * The neutral to deepen a color toward on `backdrop`: the theme's text ink when
 * it reads there, otherwise whichever of black/white contrasts more (e.g. a
 * custom background that does not match the theme).
 */
export function contrastTarget(backdrop: RGBA | null, tokens: ThemeTokens): string {
  const text = parseColor(tokens.color.text);
  if (!backdrop || (text && text.a >= 1 && contrastRatio(text, backdrop) >= 4.5)) return tokens.color.text;
  return contrastRatio(WHITE, backdrop) >= contrastRatio(BLACK, backdrop) ? '#ffffff' : '#000000';
}

/**
 * Text ink for a label painted directly on an opaque `fill`: the theme's light or
 * dark neutral, whichever contrasts more, falling back to pure white/black when
 * neither reaches `min` (pure white/black always clears 4.5:1 on some side).
 */
export function inkOn(fill: RGBA, tokens: ThemeTokens, min = 4.5): string {
  const light = tokens.dark ? tokens.color.text : tokens.color.background;
  const dark = tokens.dark ? tokens.color.background : tokens.color.text;
  const lightInk = parseColor(light);
  const darkInk = parseColor(dark);
  const lightRatio = lightInk && lightInk.a >= 1 ? contrastRatio(lightInk, fill) : 0;
  const darkRatio = darkInk && darkInk.a >= 1 ? contrastRatio(darkInk, fill) : 0;
  if (Math.max(lightRatio, darkRatio) >= min) return lightRatio >= darkRatio ? light : dark;
  return contrastRatio(WHITE, fill) >= contrastRatio(BLACK, fill) ? '#ffffff' : '#000000';
}
