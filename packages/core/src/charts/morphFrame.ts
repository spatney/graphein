/**
 * Keyed update morphs for custom canvas charts.
 *
 * A renderer that supports morphing stashes the marks it just drew — keyed and
 * in pixel space — on its surface with {@link stashMorphFrame}, on static draws
 * and mid-morph frames alike. When `update()` (or a cross-filter) redraws the
 * chart, the runtime hands that stash back as `context.morphFrom` while
 * `context.morphProgress` climbs 0→1, and the renderer paints
 * {@link morphKeyed}`(from, to, t)` instead of its final marks: persisting marks
 * glide/resize/recolor, new ones grow in, leaving ones shrink out. The last frame
 * paints the final marks themselves, so it is pixel-identical to the static draw.
 */

import type { Surface } from '../render/surface';
import type { Rect } from '../types';
import { surfaceOwner } from '../render/transient';
import { interpolateOklab, parseColor, rgbaToCss, type Interpolator } from '../color';
import { unlerp } from '../util/math';
import { schemeInterpolator } from './colorRamp';
import type { RenderContext } from './index';

const FRAMES = new WeakMap<Surface, { type: string; frame: unknown; heavy?: boolean }>();

/** Remember the keyed marks a `type` chart just drew on `surface`. */
export function stashMorphFrame<T>(surface: Surface, type: string, frame: T): void {
  FRAMES.set(surfaceOwner(surface), { type, frame });
}

/** The marks a `type` chart last drew on `surface`, or undefined if it drew something else. */
export function morphFrameOf<T>(surface: Surface, type: string): T | undefined {
  const entry = FRAMES.get(surfaceOwner(surface));
  return entry && entry.type === type ? (entry.frame as T) : undefined;
}

/**
 * Record that a `type` chart drew more than can be repainted every frame, so it
 * has nothing to morph from: the runtime fades it in and cross-fades its updates.
 */
export function stashHeavyFrame(surface: Surface, type: string): void {
  FRAMES.set(surfaceOwner(surface), { type, frame: undefined, heavy: true });
}

/** Whether the chart on `surface` is too heavy to repaint every frame. */
export function isHeavyFrame(surface: Surface): boolean {
  return FRAMES.get(surfaceOwner(surface))?.heavy === true;
}

/** Forget the stashed marks (the surface now shows something that can't morph). */
export function clearMorphFrame(surface: Surface): void {
  FRAMES.delete(surfaceOwner(surface));
}

/**
 * The in-flight update morph for this draw — the outgoing marks and progress —
 * or null for static draws, entrances and the final (t = 1) frame.
 */
export function morphInput<T>(context: RenderContext | undefined): { from: T; t: number } | null {
  const t = context?.morphProgress;
  if (t == null || !(t < 1) || context?.morphFrom == null) return null;
  return { from: context.morphFrom as T, t: Math.max(0, t) };
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), width: lerp(a.width, b.width, t), height: lerp(a.height, b.height, t) };
}

const PARSED = new Map<string, ReturnType<typeof parseColor>>();

function parsed(color: string): ReturnType<typeof parseColor> {
  let out = PARSED.get(color);
  if (out === undefined && !PARSED.has(color)) {
    if (PARSED.size > 512) PARSED.clear();
    out = parseColor(color);
    PARSED.set(color, out);
  }
  return out ?? null;
}

/** Mix two CSS colors through OKLab; unparseable pairs switch over at the midpoint. */
export function mixColor(a: string, b: string, t: number): string {
  if (t <= 0 || a === b) return t >= 1 ? b : a;
  if (t >= 1) return b;
  const ca = parsed(a);
  const cb = parsed(b);
  return ca && cb ? rgbaToCss(interpolateOklab(ca, cb)(t)) : t < 0.5 ? a : b;
}

/** Where a color-scale fill sits on its scheme's ramp, so a morph can travel along it. */
export interface RampStop {
  scheme: string;
  /** Position along the ramp (0..1), as the color scale mapped the value. */
  at: number;
}

/** A fill, with its place on a scheme's ramp when it sits on one. */
export interface RampFill {
  fill: string;
  ramp?: RampStop;
}

/** The ramp position `sequentialColorScale` maps `value` to over `domain`. */
export function rampAt(domain: readonly [number, number], value: number): number {
  const [d0, d1] = domain;
  return d0 === d1 ? 0.5 : Math.min(1, Math.max(0, unlerp(d0, d1, value)));
}

const RAMPS = new Map<string, Interpolator>();

/**
 * A color-encoded mark's fill mid-morph. Fills on the same scheme
 * travel along its ramp — so a mark crossing the scale passes through the
 * scheme's own mid-tones instead of a muddy straight mix — and others mix
 * (leaving the ramp, so an interrupted morph resumes from the mixed color).
 */
export function mixFill(a: RampFill, b: RampFill, t: number): RampFill {
  if (t <= 0) return { fill: a.fill, ramp: a.ramp };
  if (t >= 1) return { fill: b.fill, ramp: b.ramp };
  const from = a.ramp;
  const to = b.ramp;
  if (!from || !to || from.scheme !== to.scheme) return { fill: mixColor(a.fill, b.fill, t) };
  let ramp = RAMPS.get(to.scheme);
  if (!ramp) {
    if (RAMPS.size >= 16) RAMPS.clear();
    RAMPS.set(to.scheme, (ramp = schemeInterpolator(to.scheme)));
  }
  const at = lerp(from.at, to.at, t);
  return { fill: rgbaToCss(ramp(at)), ramp: { scheme: to.scheme, at } };
}

/** Discrete values (text, enums, flags) switch over at the midpoint of a morph. */
export function switchAt<T>(a: T, b: T, t: number): T {
  return t < 0.5 ? a : b;
}

function decimals(value: number): number {
  if (!Number.isFinite(value)) return 0;
  for (let d = 0; d < 6; d++) {
    const scaled = value * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) <= 1e-9 * Math.max(1, Math.abs(scaled))) return d;
  }
  return 6;
}

/**
 * Interpolate a displayed value, rounded to the precision of its endpoints so
 * a label counting from 1,200 to 1,450 never shows "1,317.4021…" mid-morph.
 */
export function lerpValue(a: number, b: number, t: number): number {
  if (t >= 1 || !Number.isFinite(a)) return b;
  if (t <= 0 || !Number.isFinite(b)) return a;
  const factor = 10 ** Math.max(decimals(a), decimals(b));
  return Math.round(lerp(a, b, t) * factor) / factor;
}

export interface MorphPlan<T> {
  /** A mark present before and after, at progress `t`. */
  lerp(from: T, to: T, t: number): T;
  /** A mark that is arriving, at progress `t` (0 = its invisible start state). */
  enter?(to: T, t: number): T;
  /** A mark that is leaving, at progress `t` (1 = gone). Omit to drop leavers at once. */
  exit?(from: T, t: number): T;
}

export interface KeyedMorph<T> {
  /** One mark per final mark, index-aligned with `to` (interpolated or entering). */
  items: T[];
  /** Leaving marks, to be painted (typically beneath, fading out). */
  exits: T[];
}

/** Leaving marks {@link morphKeyed} produced; stashed mid-morph, they pair after persisting marks. */
const LEAVING = new WeakSet<object>();

/**
 * Key each item, suffixing repeats with their occurrence so duplicates pair in
 * order. Marks that were already leaving claim occurrences last, so when a morph
 * is interrupted a duplicate on its way out never steals a persisting mark's partner.
 */
function qualifiedKeys(items: readonly { key: string }[]): string[] {
  const seen = new Map<string, number>();
  const keys: string[] = new Array<string>(items.length);
  for (const leaving of [false, true]) {
    items.forEach((item, i) => {
      if (LEAVING.has(item) !== leaving) return;
      const n = seen.get(item.key) ?? 0;
      seen.set(item.key, n + 1);
      keys[i] = n === 0 ? item.key : `${item.key}\u0001${n}`;
    });
  }
  return keys;
}

/**
 * Pair marks by key (repeats by occurrence) and interpolate them at `t`: shared
 * marks via `plan.lerp`, new ones via `plan.enter` (or as-is), departing ones via
 * `plan.exit` (or dropped). At `t >= 1` this is exactly `to`.
 */
export function morphKeyed<T extends { key: string }>(
  from: readonly T[],
  to: readonly T[],
  t: number,
  plan: MorphPlan<T>,
): KeyedMorph<T> {
  if (t >= 1) return { items: [...to], exits: [] };
  const fromKeys = qualifiedKeys(from);
  const toKeys = qualifiedKeys(to);
  const fromByKey = new Map<string, T>();
  fromKeys.forEach((key, i) => fromByKey.set(key, from[i]));
  const kept = new Set(toKeys);
  const items = to.map((mark, i) => {
    const source = fromByKey.get(toKeys[i]);
    if (source) return plan.lerp(source, mark, t);
    return plan.enter ? plan.enter(mark, t) : mark;
  });
  const exits: T[] = [];
  if (plan.exit) {
    fromKeys.forEach((key, i) => {
      if (kept.has(key)) return;
      const leaving = plan.exit!(from[i], t);
      LEAVING.add(leaving);
      exits.push(leaving);
    });
  }
  return { items, exits };
}
