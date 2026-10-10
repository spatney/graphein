/**
 * Pie/donut slice state that outlives a draw, so an update can re-balance the
 * slices on screen into the new ones instead of cross-fading.
 */

import type { Surface } from '../render/surface';
import { surfaceOwner } from '../render/transient';

/** One slice as drawn: identity, value share, color, and angular extent. */
export interface PieSliceState {
  key: string;
  value: number;
  color: string;
  startAngle: number;
  endAngle: number;
}

const DRAWN = new WeakMap<Surface, readonly PieSliceState[]>();

/** Remember the slices just drawn on `surface` (including mid-morph frames). */
export function setPieState(surface: Surface, slices: readonly PieSliceState[]): void {
  DRAWN.set(surfaceOwner(surface), slices);
}

/** The slices last drawn on `surface`, if it hosts a pie/donut. */
export function pieStateOf(surface: Surface): readonly PieSliceState[] | undefined {
  return DRAWN.get(surfaceOwner(surface));
}

/** Forget a surface's slices (it now hosts something else). */
export function clearPieState(surface: Surface): void {
  DRAWN.delete(surfaceOwner(surface));
}

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Merge two key orders, keeping each key near its neighbours in either order. */
function mergeOrder(from: readonly string[], to: readonly string[]): string[] {
  const out = [...to];
  const placed = new Set(to);
  for (let i = 0; i < from.length; i++) {
    const key = from[i];
    if (placed.has(key)) continue;
    // Insert after the nearest preceding key from the old order that is placed.
    let anchor = -1;
    for (let j = i - 1; j >= 0 && anchor < 0; j--) anchor = out.indexOf(from[j]);
    out.splice(anchor + 1, 0, key);
    placed.add(key);
  }
  return out;
}

/**
 * Slices re-balancing from `from` toward `to` at progress `t`: each slice's
 * value interpolates (entering slices open from zero, leaving slices close to
 * zero) and the angles are re-derived from the running total, so the ring
 * always closes without gaps or overlaps. Colors interpolate per slice key.
 */
export function interpolatePieSlices<S extends PieSliceState>(
  from: readonly PieSliceState[],
  to: readonly S[],
  t: number,
  mix: (a: string, b: string, t: number) => string,
): Array<S | PieSliceState> {
  if (t >= 1) return [...to];
  const fromByKey = new Map(from.map((slice) => [slice.key, slice]));
  const toByKey = new Map(to.map((slice) => [slice.key, slice]));
  const order = mergeOrder(from.map((s) => s.key), to.map((s) => s.key));
  const values = order.map((key) => lerp(fromByKey.get(key)?.value ?? 0, toByKey.get(key)?.value ?? 0, t));
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (!(total > 0)) return [...to];
  let angle = 0;
  const out: Array<S | PieSliceState> = [];
  order.forEach((key, index) => {
    const value = Math.max(0, values[index]);
    const startAngle = angle;
    const endAngle = index === order.length - 1 ? TAU : angle + (value / total) * TAU;
    angle = endAngle;
    const target = toByKey.get(key);
    const source = fromByKey.get(key);
    const color = target && source ? mix(source.color, target.color, t) : (target ?? source)!.color;
    out.push(target ? { ...target, value, color, startAngle, endAngle } : { ...source!, value, color, startAngle, endAngle });
  });
  return out;
}
