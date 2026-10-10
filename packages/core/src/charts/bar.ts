import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { BarSpec } from '../spec/types';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { accessor, toKey, toNumber } from '../util/data';
import { staggerProgress } from '../animation/stagger';
import { rowAlpha } from './emphasis';

type CornerSide = 'top' | 'bottom' | 'left' | 'right' | 'none';

interface BarRect {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  cornerSide: CornerSide;
}

/**
 * One bar (or stacked segment) in category/value-axis pixel space. Marks stay
 * in axis space rather than screen space so the same paint pass serves both
 * orientations and update morphs can interpolate them directly.
 */
export interface BarMark {
  /** Stable identity: series key + category key (+ a duplicate ordinal). */
  key: string;
  seriesKey: string;
  category: string;
  /** Category-axis start pixel and thickness. */
  catStart: number;
  catThick: number;
  /** Value-axis pixels of the base edge and the value end. */
  base: number;
  end: number;
  color: string;
  alpha: number;
  /** Whether the value end is rounded (false for inner stacked segments). */
  rounded: boolean;
  /** Stacked layouts: stack identity (sign + category) and level from the baseline. */
  stack?: string;
  level?: number;
}

export interface BarGeometry {
  kind: 'bar';
  marks: BarMark[];
  radius: number;
  horizontal: boolean;
  /** Value-axis pixel of the zero baseline. */
  baseline: number;
  /** Rows the layout represents (including zero-length bars). */
  represented: number;
}

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function defaultRadius(model: CartesianModel, spec: BarSpec): number {
  return Math.max(0, spec.cornerRadius ?? Math.min(4, model.tokens.radius.sm));
}

function makeRadii(side: CornerSide, radius: number): number | [number, number, number, number] {
  if (side === 'top') return [radius, radius, 0, 0];
  if (side === 'bottom') return [0, 0, radius, radius];
  if (side === 'right') return [0, radius, radius, 0];
  if (side === 'left') return [radius, 0, 0, radius];
  return 0;
}

function drawRect(
  ctx: CanvasRenderingContext2D,
  rect: BarRect,
  radius: number,
  pen?: RoughPen | null,
  alpha = 1,
): void {
  if (!finite(rect.x) || !finite(rect.y) || !finite(rect.width) || !finite(rect.height)) return;
  if (rect.width <= 0 || rect.height <= 0) return;

  const prevAlpha = ctx.globalAlpha;
  if (alpha !== 1) ctx.globalAlpha = prevAlpha * alpha;

  if (pen) {
    pen.rect(rect.x, rect.y, rect.width, rect.height, { stroke: rect.color, fill: rect.color });
    if (alpha !== 1) ctx.globalAlpha = prevAlpha;
    return;
  }

  const r = Math.min(radius, rect.width / 2, rect.height / 2);
  ctx.beginPath();
  roundedRect(ctx, rect.x, rect.y, rect.width, rect.height, makeRadii(rect.cornerSide, r));
  ctx.fillStyle = rect.color;
  ctx.fill();
  if (alpha !== 1) ctx.globalAlpha = prevAlpha;
}

/**
 * Build a screen-space rect from category-axis and value-axis pixels. `catStart`
 * and `catThick` are the bar's position and thickness along the category (band)
 * axis; `base` and `value` are pixels along the value axis. For vertical bars the
 * category axis is horizontal (screen x) and the value axis vertical; for
 * horizontal bars they swap. Corners round on the growing value end.
 */
function orientedRect(
  horizontal: boolean,
  catStart: number,
  catThick: number,
  base: number,
  value: number,
  color: string,
): BarRect | null {
  if (!finite(catStart) || !finite(catThick) || !finite(base) || !finite(value)) return null;
  const lo = Math.min(base, value);
  const len = Math.abs(value - base);
  if (catThick <= 0 || len <= 0) return null;
  if (horizontal) {
    return {
      x: lo,
      y: catStart,
      width: len,
      height: catThick,
      color,
      cornerSide: value > base ? 'right' : value < base ? 'left' : 'none',
    };
  }
  return {
    x: catStart,
    y: lo,
    width: catThick,
    height: len,
    color,
    cornerSide: value < base ? 'top' : value > base ? 'bottom' : 'none',
  };
}

/** Screen rect for a mark, or null when it has no drawable extent. */
export function barMarkRect(geometry: Pick<BarGeometry, 'horizontal'>, mark: BarMark): BarRect | null {
  const rect = orientedRect(geometry.horizontal, mark.catStart, mark.catThick, mark.base, mark.end, mark.color);
  if (rect && !mark.rounded) rect.cornerSide = 'none';
  return rect;
}

/**
 * Entrance growth along the value axis. Without a stagger every bar shares the
 * runtime's eased progress; with one, `entranceProgress` is the raw clock and
 * each category starts a little later than the previous one.
 */
function entranceGrowth(model: CartesianModel): (categoryKey: string) => number {
  const t = model.entranceProgress ?? 1;
  const stagger = model.entranceStagger ?? 0;
  if (!(stagger > 0) || t >= 1) return () => t;
  const categories = model.x.categories ?? [];
  const order = new Map(categories.map((category, index) => [category, index]));
  return (categoryKey) =>
    staggerProgress(t, order.get(categoryKey) ?? 0, categories.length, stagger, model.entranceEase);
}

function markKey(seen: Map<string, number>, seriesKey: string, categoryKey: string): string {
  const base = `${seriesKey}\u0001${categoryKey}`;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}\u0001${n}`;
}

function layoutGroupedBars(model: CartesianModel, out: BarMark[]): number {
  let represented = 0;
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const horizontal = model.orientation === 'horizontal';
  const seriesCount = model.series.length;
  const bandWidth = model.x.bandwidth;
  const subWidth = seriesCount > 1 ? bandWidth / seriesCount : bandWidth;
  const gap = seriesCount > 1 && subWidth > 3 ? Math.min(1, subWidth * 0.15) : 0;
  const barThick = Math.max(0, subWidth - gap);
  // Entrance: interpolate every value-axis pixel toward the baseline so bars
  // grow out of the axis. Identity (`grow(p) === p`) once progress reaches 1.
  const growthOf = entranceGrowth(model);
  const grow = (pixel: number, t: number): number => model.y.baseline + (pixel - model.y.baseline) * t;
  const seen = new Map<string, number>();

  model.series.forEach((series, seriesIndex) => {
    for (const row of series.rows) {
      const raw = readY(row);
      const value = toNumber(raw);
      if (raw == null || raw === '' || !finite(value)) continue;

      const xValue = readX(row);
      const center = model.x.pixel(xValue);
      if (center == null || !Number.isFinite(center)) continue;
      const valuePixel = model.y.pixel(value);
      if (!Number.isFinite(valuePixel)) continue;
      represented++;

      const categoryKey = toKey(xValue);
      const t = growthOf(categoryKey);
      const catStart = center - bandWidth / 2 + seriesIndex * subWidth + gap / 2;
      const base = grow(model.y.baseline, t);
      const end = grow(valuePixel, t);
      if (!orientedRect(horizontal, catStart, barThick, base, end, series.color)) continue;
      out.push({
        key: markKey(seen, series.key, categoryKey),
        seriesKey: series.key,
        category: categoryKey,
        catStart,
        catThick: barThick,
        base,
        end,
        color: series.color,
        alpha: rowAlpha(model.emphasis, row),
        rounded: true,
      });
    }
  });
  return represented;
}

function layoutStackedBars(model: CartesianModel, out: BarMark[]): number {
  let represented = 0;
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const horizontal = model.orientation === 'horizontal';
  const positiveTotals = new Map<string, number>();
  const negativeTotals = new Map<string, number>();
  const levels = new Map<string, number>();
  const outerSegments = new Map<string, number>();
  const bandWidth = model.x.bandwidth;
  // Entrance: scale the whole stack out of the value baseline (see grouped bars).
  const growthOf = entranceGrowth(model);
  const grow = (pixel: number, t: number): number => model.y.baseline + (pixel - model.y.baseline) * t;
  const seen = new Map<string, number>();

  for (const series of model.series) {
    for (const row of series.rows) {
      const xValue = readX(row);
      const center = model.x.pixel(xValue);
      if (center == null || !Number.isFinite(center)) continue;

      const raw = readY(row);
      const value = toNumber(raw);
      if (raw == null || raw === '' || !finite(value)) continue;
      if (value === 0) {
        if (Number.isFinite(model.y.pixel(value))) represented++;
        continue;
      }

      const categoryKey = toKey(xValue);
      const totals = value >= 0 ? positiveTotals : negativeTotals;
      const stackEndKey = `${value >= 0 ? 'pos' : 'neg'}:${categoryKey}`;
      const base = totals.get(categoryKey) ?? 0;
      const top = base + value;
      totals.set(categoryKey, top);

      const t = growthOf(categoryKey);
      const basePx = grow(model.y.pixel(base), t);
      const endPx = grow(model.y.pixel(top), t);
      const catStart = center - bandWidth / 2;
      if (!orientedRect(horizontal, catStart, bandWidth, basePx, endPx, series.color)) continue;
      represented++;

      const level = levels.get(stackEndKey) ?? 0;
      levels.set(stackEndKey, level + 1);
      out.push({
        key: markKey(seen, series.key, categoryKey),
        seriesKey: series.key,
        category: categoryKey,
        catStart,
        catThick: bandWidth,
        base: basePx,
        end: endPx,
        color: series.color,
        alpha: rowAlpha(model.emphasis, row),
        rounded: false,
        stack: stackEndKey,
        level,
      });
      outerSegments.set(stackEndKey, out.length - 1);
    }
  }
  for (const index of outerSegments.values()) out[index].rounded = true;
  return represented;
}

/**
 * Resolve every bar for the current model without drawing. Returns null when
 * the model has no band axis to lay bars out on.
 */
export function layoutBars(model: CartesianModel): BarGeometry | null {
  if (model.x.kind !== 'band' || model.x.bandwidth <= 0 || model.series.length === 0) return null;
  const marks: BarMark[] = [];
  const represented = model.stacked ? layoutStackedBars(model, marks) : layoutGroupedBars(model, marks);
  return {
    kind: 'bar',
    marks,
    radius: defaultRadius(model, model.spec as BarSpec),
    horizontal: model.orientation === 'horizontal',
    baseline: model.y.baseline,
    represented,
  };
}

/** Paint resolved bar marks onto the surface's marks layer, clipped to the plot. */
export function paintBars(surface: Surface, model: CartesianModel, geometry: BarGeometry): void {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  for (const mark of geometry.marks) {
    const rect = barMarkRect(geometry, mark);
    if (!rect) continue;
    drawRect(ctx, rect, geometry.radius, pen, mark.alpha);
    surface.evidence?.mark(
      'bar',
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      rect.color,
      mark.alpha,
      plot,
      1,
      undefined,
      mark.alpha < 1,
    );
  }
  ctx.restore();
}

export function drawBar(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const geometry = layoutBars(model);
  model.geometry = geometry ?? undefined;
  if (!geometry) return;
  paintBars(surface, model, geometry);
  surface.evidence?.data(geometry.represented);
}
