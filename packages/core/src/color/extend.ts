import type { RGBA } from '../types';
import { oklabToOklch, oklabToRgb, oklchToOklab, rgbToOklab, type OKLab } from './convert';
import { quantileSorted, sortedFinite } from '../util/math';

/** Palettes this long are general-purpose; a shorter one is a deliberate choice and repeats as given. */
const MIN_EXTENDABLE = 8;
/** Past this many categories no color set stays readable, so colors repeat again. */
const MAX_COLORS = 32;

interface Candidate {
  rgb: RGBA;
  lab: OKLab;
}

function withLab(rgb: RGBA): Candidate {
  return { rgb, lab: rgbToOklab(rgb) };
}

/** Hues around the wheel at the palette's own chroma and three of its lightness levels. */
function candidates(palette: readonly Candidate[]): Candidate[] {
  const lch = palette.map((color) => oklabToOklch(color.lab));
  const lightness = sortedFinite(lch.map((color) => color.L));
  const C = quantileSorted(sortedFinite(lch.map((color) => color.C)), 0.5);
  const out: Candidate[] = [];
  for (const p of [0.1, 0.5, 0.9]) {
    const L = quantileSorted(lightness, p);
    for (let degrees = 0; degrees < 360; degrees += 10) {
      out.push(withLab(oklabToRgb(oklchToOklab({ L, C, h: (degrees * Math.PI) / 180 }))));
    }
  }
  return out;
}

function distanceToNearest(color: OKLab, used: readonly Candidate[]): number {
  let nearest = Infinity;
  for (const { lab } of used) {
    nearest = Math.min(nearest, Math.hypot(color.L - lab.L, color.a - lab.a, color.b - lab.b));
  }
  return nearest;
}

function extend(palette: readonly RGBA[]): RGBA[] {
  const used = palette.map(withLab);
  const pool = candidates(used);
  while (used.length < MAX_COLORS) {
    let best = pool[0];
    let bestDistance = -1;
    for (const candidate of pool) {
      const distance = distanceToNearest(candidate.lab, used);
      if (distance > bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    used.push(best);
  }
  return used.map((color) => color.rgb);
}

const keyOf = (color: RGBA): string => `${color.r},${color.g},${color.b},${color.a}`;
const cache = new Map<string, readonly RGBA[]>();

/**
 * Palette colors followed by generated ones, each as far (in OKLab) as possible
 * from every color before it, so a 12th series does not reuse the 2nd one's color.
 */
export function extendedPalette(palette: readonly RGBA[]): readonly RGBA[] {
  if (palette.length < MIN_EXTENDABLE || palette.length >= MAX_COLORS) return palette;
  const key = palette.map(keyOf).join(';');
  let colors = cache.get(key);
  if (!colors) cache.set(key, (colors = extend(palette)));
  return colors;
}

/** How many different colors `count` categories get from a palette. */
export function distinctColorCount(palette: readonly RGBA[], count: number): number {
  return new Set(extendedPalette(palette).slice(0, count).map(keyOf)).size;
}
