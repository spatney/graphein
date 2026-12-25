/**
 * Hover focus — recede everything except the marks under the pointer.
 *
 * The interaction canvas sits above the marks layer, so focus is painted as a
 * translucent veil of the chart background over the plot (dimming every mark
 * beneath it) with the focused subset of the frame's mark geometry repainted on
 * top at full strength. Nothing touches the marks layer or the render report.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import { paintGeometry, type CartesianGeometry } from '../charts/geometry';
import { paintFocusedUncertainty } from '../charts/uncertainty';

export { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil, paintFocusVeil } from './veil';

/** What a hover focuses: a category (bar group), a series, or both. */
export interface FocusTarget {
  category?: string;
  series?: string;
}

/** Subsets by geometry and target: every frame of a hover glide asks for the same one. */
const SUBSETS = new WeakMap<CartesianGeometry, Map<string, CartesianGeometry | null>>();

/** The subset of `geometry` a hover focuses, or null when nothing would be emphasized. */
export function focusSubset(geometry: CartesianGeometry | undefined, target: FocusTarget | null): CartesianGeometry | null {
  if (!geometry || !target) return null;
  let subsets = SUBSETS.get(geometry);
  if (!subsets) SUBSETS.set(geometry, (subsets = new Map()));
  const key = `${target.category ?? '\u0000'}\u0001${target.series ?? '\u0000'}`;
  let subset = subsets.get(key);
  if (subset === undefined) subsets.set(key, (subset = selectMarks(geometry, target)));
  return subset;
}

function selectMarks(geometry: CartesianGeometry, target: FocusTarget): CartesianGeometry | null {
  const { category, series } = target;
  switch (geometry.kind) {
    case 'bar': {
      const marks = geometry.marks.filter(
        (mark) => (category == null || mark.category === category) && (series == null || mark.seriesKey === series),
      );
      return marks.length ? { ...geometry, marks } : null;
    }
    case 'line': {
      const kept = geometry.series.filter((s) => s.series.key === series);
      return kept.length ? { ...geometry, series: kept } : null;
    }
    case 'area': {
      const bands = geometry.bands.filter((band) => band.series.key === series);
      return bands.length ? { ...geometry, bands } : null;
    }
    case 'scatter': {
      const points = geometry.points.filter((point) => point.seriesKey === series);
      return points.length ? { ...geometry, points } : null;
    }
    case 'box': {
      const marks = geometry.marks.filter(
        (mark) => (category == null || mark.category === category) && (series == null || mark.seriesKey === series),
      );
      return marks.length ? { ...geometry, marks } : null;
    }
    case 'violin': {
      const marks = geometry.marks.filter(
        (mark) => (category == null || mark.category === category) && (series == null || mark.seriesKey === series),
      );
      return marks.length ? { ...geometry, marks } : null;
    }
  }
}

/** A copy of `geometry` with every mark's opacity scaled by `alpha`. */
function fadeGeometry(geometry: CartesianGeometry, alpha: number): CartesianGeometry {
  if (alpha >= 1) return geometry;
  switch (geometry.kind) {
    case 'bar':
      return { ...geometry, marks: geometry.marks.map((mark) => ({ ...mark, alpha: mark.alpha * alpha })) };
    case 'line':
      return { ...geometry, series: geometry.series.map((s) => ({ ...s, alpha: s.alpha * alpha })) };
    case 'area':
      return { ...geometry, bands: geometry.bands.map((band) => ({ ...band, alpha: band.alpha * alpha })) };
    case 'scatter':
      return { ...geometry, points: geometry.points.map((point) => ({ ...point, alpha: point.alpha * alpha })) };
    case 'box':
      return { ...geometry, marks: geometry.marks.map((mark) => ({ ...mark, alpha: mark.alpha * alpha })) };
    case 'violin':
      return { ...geometry, marks: geometry.marks.map((mark) => ({ ...mark, alpha: mark.alpha * alpha })) };
  }
}

/** Repaint focused geometry onto `ctx` (the interaction layer) at `alpha`. */
export function paintFocusedGeometry(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  geometry: CartesianGeometry,
  alpha = 1,
): void {
  if (!(alpha > 0)) return;
  const surface = { marks: { ctx } } as unknown as Surface;
  const opacity = Math.min(1, alpha);
  paintFocusedUncertainty(ctx, model, geometry, opacity, () => paintGeometry(surface, model, fadeGeometry(geometry, opacity)));
}

/** The color a veil should use for this chart: its background. */
export function focusVeilColor(model: CartesianModel): string {
  return model.spec.background ?? model.tokens.color.background;
}
