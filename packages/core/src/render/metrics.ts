/**
 * Adaptive sizing metrics.
 *
 * Fixed pixel sizes (a 2px line, a 3px marker) look right on a ~360px card but
 * weak on a large dashboard tile and cramped on a sparkline. These helpers scale
 * mark geometry with the plot's extent and the data's density so a spec renders
 * well across container sizes and data shapes without any per-chart tuning.
 */

import type { Rect } from '../types';
import { clamp } from '../util/math';

/** Points that have no defined neighbor cannot make a line/area and need a marker. */
export function isolatedPoints<T>(points: readonly T[], defined: (point: T) => boolean): T[] {
  const isolated: T[] = [];
  let start = 0;
  let length = 0;
  for (let index = 0; index <= points.length; index++) {
    if (index < points.length && defined(points[index])) {
      if (length === 0) start = index;
      length++;
    } else {
      if (length === 1) isolated.push(points[start]);
      length = 0;
    }
  }
  return isolated;
}

/** Result of enforcing a minimum mark geometry size. */
export interface MinimumGeometry {
  /** The usable pixel size after applying the minimum. */
  value: number;
  /** True when the requested size was below the minimum and was raised. */
  enforced: boolean;
}

/** The plot's diagonal — a stable "overall size" that grows with either side. */
function diagonal(plot: Rect): number {
  return Math.hypot(plot.width, plot.height);
}

/**
 * Stroke width for line-type marks, scaled to plot size. ~2px on a small card,
 * growing toward ~4.5px on a large tile so a line reads strongly against big
 * bars/areas. `base` is the floor for tiny plots.
 */
export function lineStrokeWidth(plot: Rect, base = 2): number {
  return clamp(diagonal(plot) / 260, base, 4.5);
}

/**
 * Radius for line/area point markers. Grows with plot size but shrinks as points
 * get denser (so 4 quarters on a big chart get generous dots, while 200 points
 * stay small enough not to merge). `count` is the max points in any one series.
 */
export function markerRadius(plot: Rect, count: number, base = 3): number {
  const bySize = diagonal(plot) / 150; // overall-size term
  const spacing = plot.width / Math.max(2, count); // horizontal room per point
  const bySpace = spacing * 0.34; // stay well inside the gap between points
  return clamp(Math.min(bySize, bySpace), Math.min(base, 2.5), 8);
}

/** Marker outline width, proportional to the marker radius. */
export function markerStroke(radius: number): number {
  return clamp(radius * 0.32, 1, 2.5);
}

/**
 * Ensure a categorical bar remains visible when bandwidth is extremely dense.
 * Returns whether the minimum had to be applied so diagnostics can report it.
 */
export function minimumBarWidth(width: number, minimum = 1): MinimumGeometry {
  return { value: Math.max(width, minimum), enforced: width < minimum };
}

/**
 * Ensure inter-bar gaps remain perceptible when categorical bands get dense.
 * Returns whether the minimum had to be applied so diagnostics can report it.
 */
export function minimumBarGap(gap: number, minimum = 0.5): MinimumGeometry {
  return { value: Math.max(gap, minimum), enforced: gap < minimum };
}
