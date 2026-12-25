/**
 * Chrome motion — lets axes, annotations and trendlines move with the marks.
 *
 * Chart chrome (gridlines, tick labels, reference lines, trendlines) is drawn by
 * shared modules from each frame's model. To animate it, every module stashes
 * what it drew — by name, on the surface the frame belongs to. While a morph
 * runs, the runtime hands the outgoing frame's chrome to the transient view the
 * tween paints on, and each module draws a blend of the outgoing and incoming
 * chrome instead of jumping to the new scale. During an entrance the surface can
 * carry a reveal progress so reference lines and trendlines draw in after the
 * marks. Static draws (no morph, no entrance) are untouched.
 */

import type { Surface } from './surface';
import { surfaceOwner } from './transient';

/** Everything chrome modules stashed while drawing one frame, keyed by module. */
export type ChromeSnapshot = ReadonlyMap<string, unknown>;

/**
 * Below this opacity a chrome element is invisible: it is neither drawn nor
 * carried into the next morph, so back-to-back updates can't pile up faded-out
 * ticks, labels or reference lines.
 */
export const CHROME_VISIBLE = 0.002;

/** The items of a blended frame that are still visible (what a morph stashes). */
export function visibleItems<T extends { alpha: number }>(items: readonly T[]): T[] {
  return items.filter((item) => item.alpha > CHROME_VISIBLE);
}

/**
 * Pair two frames' items by key: shared ones interpolate via `mix`, new ones
 * fade in where they land, and gone ones fade out where they were (first, so
 * they paint beneath).
 */
export function blendByKey<T extends { key: string; alpha: number }>(
  from: readonly T[],
  to: readonly T[],
  t: number,
  mix: (a: T, b: T) => T,
): T[] {
  const before = new Map(from.map((item) => [item.key, item]));
  const now = new Set(to.map((item) => item.key));
  return [
    ...from.filter((item) => !now.has(item.key)).map((item) => ({ ...item, alpha: item.alpha * (1 - t) })),
    ...to.map((item) => {
      const prev = before.get(item.key);
      return prev
        ? { ...mix(prev, item), alpha: prev.alpha + (item.alpha - prev.alpha) * t }
        : { ...item, alpha: item.alpha * t };
    }),
  ];
}

/**
 * Morph progress a chrome frame may report while the animation is still in
 * flight. Overshooting easings (`backOut`, `elasticOut`) pass 1 mid-flight; chrome
 * stays in its animating state until the animation completes, when it is set to 1.
 */
export const CHROME_IN_FLIGHT = 1 - 1e-6;

const STASH = new WeakMap<Surface, Map<string, unknown>>();
const MORPHS = new WeakMap<object, { from: ChromeSnapshot; t: number }>();
const ENTRANCES = new WeakMap<Surface, number>();
const FADES = new WeakMap<Surface, Map<string, number>>();

/** Remember chrome `name` as drawn on `surface` (static and tween frames alike). */
export function stashChrome(surface: Surface, name: string, frame: unknown): void {
  const owner = surfaceOwner(surface);
  let stash = STASH.get(owner);
  if (!stash) STASH.set(owner, (stash = new Map()));
  stash.set(name, frame);
  FADES.get(owner)?.delete(name);
}

/** Forget the stashed chrome (the surface is about to draw a new frame). */
export function clearChrome(surface: Surface): void {
  const owner = surfaceOwner(surface);
  STASH.delete(owner);
  FADES.delete(owner);
}

/**
 * Scale stashed chrome `name` (a list of items with `alpha`) by `factor` when it
 * is captured — for labels an entrance fades in place without redrawing, so an
 * update that interrupts it starts from how far they had faded in. Restashing
 * the name, or a factor of 1, clears it.
 */
export function fadeChrome(surface: Surface, name: string, factor: number): void {
  const owner = surfaceOwner(surface);
  let fades = FADES.get(owner);
  if (!fades) FADES.set(owner, (fades = new Map()));
  if (factor >= 1) fades.delete(name);
  else fades.set(name, Math.max(0, factor));
}

/** The chrome on screen right now — captured before a redraw replaces it. */
export function captureChrome(surface: Surface): ChromeSnapshot {
  const owner = surfaceOwner(surface);
  const snapshot = new Map(STASH.get(owner) ?? []);
  for (const [name, factor] of FADES.get(owner) ?? []) {
    const items = snapshot.get(name);
    if (Array.isArray(items)) {
      snapshot.set(name, visibleItems(items.map((item: { alpha?: number }) => ({ ...item, alpha: (item.alpha ?? 1) * factor }))));
    }
  }
  return snapshot;
}

/**
 * Mark a tween view as drawing chrome `t` of the way from `from` to the frame
 * being drawn. At `t >= 1` the view draws plain static chrome again, so the last
 * frame of a morph is exactly the static frame.
 */
export function setChromeMorph(view: Surface, from: ChromeSnapshot | undefined, t: number): void {
  if (from && from.size > 0 && t < 1) MORPHS.set(view, { from, t: Math.max(0, t) });
  else MORPHS.delete(view);
}

/** The outgoing chrome frame `name` and the morph progress, or null when not morphing. */
export function chromeMorph<T>(surface: Surface, name: string): { from: T; t: number } | null {
  const morph = MORPHS.get(surface);
  if (!morph) return null;
  const from = morph.from.get(name);
  return from === undefined ? null : { from: from as T, t: morph.t };
}

/** Set (or clear, with null) the entrance reveal progress chrome reads on `surface`. */
export function setChromeEntrance(surface: Surface, t: number | null): void {
  const owner = surfaceOwner(surface);
  if (t == null || t >= 1) ENTRANCES.delete(owner);
  else ENTRANCES.set(owner, Math.max(0, t));
}

/** Entrance progress (0..1) while the surface's marks are still entering, else null. */
export function chromeEntrance(surface: Surface): number | null {
  return ENTRANCES.get(surfaceOwner(surface)) ?? null;
}

/**
 * The share of an entrance a late element has played: 0 until `start`, rising
 * to 1 by `end` (both fractions of the entrance), eased out.
 */
export function revealAt(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  const k = (t - start) / (end - start);
  return 1 - (1 - k) * (1 - k);
}
