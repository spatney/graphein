import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { ScatterSpec } from '../spec/types';
import type { Datum } from '../types';
import { accessor, extent, toNumber } from '../util/data';
import { RoughPen } from '../rough';
import { clamp } from '../util/math';
import { backOut } from '../animation/easing';
import { staggerProgress } from '../animation/stagger';
import { rowAlpha } from './emphasis';

export interface ScatterPoint {
  x: number;
  y: number;
  r: number;
  color: string;
  alpha: number;
  seriesKey: string;
  /** Source datum, so morphs can pair the same observation across frames. */
  row?: Datum;
}

/** Resolved pixel geometry for a scatter plot. */
export interface ScatterGeometry {
  kind: 'scatter';
  /** Drawn points (after density quantization), in evidence order. */
  points: ScatterPoint[];
  /** Plottable observations before quantization. */
  original: number;
  /** True when a size channel drives radii (larger bubbles paint first). */
  sized: boolean;
  /** Encoded fields, so morphs can identify observations by their other columns. */
  fields: { x: string; y: string; size?: string };
}

const QUANTIZE_MIN_POINTS = 4000;
const QUANTIZE_AREA_DIVISOR = 4;

/** Radius (px) of every point when there is no `size` channel. */
const FIXED_RADIUS = 3.75;
/** Smallest bubble radius (px) for a size-encoded scatter. */
const MIN_SIZED_RADIUS = 3;

/** Largest bubble radius (px) a size-encoded scatter draws at this plot size. */
function maxSizedRadius(plotSize: number): number {
  return clamp(plotSize * 0.05, 10, 26);
}

/**
 * Largest circle radius (px) {@link drawScatter} can draw for `spec` at the given
 * plot size. The cartesian model uses this to reserve edge room so a bubble at a
 * data extreme renders in full instead of being clipped by the plot rect.
 */
export function maxScatterRadius(spec: ScatterSpec, plotW: number, plotH: number): number {
  return spec.encoding.size?.field ? maxSizedRadius(Math.min(plotW, plotH)) : FIXED_RADIUS;
}

function isMissing(value: unknown): boolean {
  return value == null || value === '';
}

function isInvalidPositionValue(value: unknown): boolean {
  return (
    isMissing(value) ||
    (typeof value === 'number' && Number.isNaN(value)) ||
    (value instanceof Date && Number.isNaN(value.getTime()))
  );
}

function fixedRadius(): number {
  return FIXED_RADIUS;
}

function shouldQuantize(count: number, plot: CartesianModel['plot'], hasSize: boolean): boolean {
  return !hasSize && count > QUANTIZE_MIN_POINTS && count > (plot.width * plot.height) / QUANTIZE_AREA_DIVISOR;
}

function quantizePoints(points: readonly ScatterPoint[]): ScatterPoint[] {
  if (points.length === 0) return [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const seen = new Set<string>();
  const keep: ScatterPoint[] = [];
  for (const p of points) {
    const extentPoint = p.x === minX || p.x === maxX || p.y === minY || p.y === maxY;
    const ix = Math.round(p.x);
    const iy = Math.round(p.y);
    const key = `${p.seriesKey}|${ix}|${iy}`;
    if (extentPoint || !seen.has(key)) {
      keep.push(p);
      seen.add(key);
    }
  }
  return keep;
}

function radiusScale(rows: readonly Datum[], field: string, plotSize: number): (value?: unknown) => number {
  const rMin = MIN_SIZED_RADIUS;
  const rMax = maxSizedRadius(plotSize);
  const mid = (rMin + rMax) / 2;
  const domain = extent(rows, field);

  if (!domain) return () => mid;

  const [min, max] = domain;
  if (min === max) return () => mid;

  return (value: unknown) => {
    const n = toNumber(value);
    if (Number.isNaN(n)) return rMin;
    const norm = clamp((n - min) / (max - min), 0, 1);
    return rMin + (rMax - rMin) * Math.sqrt(norm);
  };
}

/**
 * Entrance pop-in: with a staggered entrance every point scales up from its
 * center in left-to-right order with a slight overshoot. Returns null when no
 * entrance is in progress (the static, full-size state).
 */
function entranceScale(model: CartesianModel, points: readonly ScatterPoint[]): ((index: number) => number) | null {
  const t = model.entranceProgress;
  if (t == null || t >= 1) return null;
  const stagger = model.entranceStagger ?? 0;
  if (!(stagger > 0)) return () => t;
  const order = points.map((_, index) => index).sort((a, b) => points[a].x - points[b].x);
  const rank = new Array<number>(points.length);
  order.forEach((pointIndex, position) => {
    rank[pointIndex] = position;
  });
  return (index) => Math.max(0, staggerProgress(t, rank[index], points.length, stagger, backOut));
}

/** Resolve every plottable point's pixel position and radius without drawing. */
export function layoutScatter(model: CartesianModel): ScatterGeometry {
  const spec = model.spec as ScatterSpec;
  const { plot } = model;
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const sizeField = spec.encoding.size?.field;
  const allRows = model.series.flatMap((series) => series.rows);
  const readSize = sizeField ? accessor(sizeField) : null;
  const radius = sizeField ? radiusScale(allRows, sizeField, Math.min(plot.width, plot.height)) : fixedRadius;
  const points: ScatterPoint[] = [];

  for (const series of model.series) {
    for (const row of series.rows) {
      const xValue = readX(row);
      const yValue = readY(row);
      const yNumber = toNumber(yValue);
      const px = model.x.pixel(xValue);

      if (
        px == null ||
        isInvalidPositionValue(xValue) ||
        isMissing(yValue) ||
        Number.isNaN(yNumber)
      ) {
        continue;
      }

      const py = model.y.pixel(yValue);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;

      points.push({
        x: px,
        y: py,
        r: readSize ? radius(readSize(row)) : radius(),
        color: series.color,
        alpha: rowAlpha(model.emphasis, row),
        seriesKey: series.key,
        row,
      });
    }
  }

  const original = points.length;
  const drawPoints = shouldQuantize(original, plot, !!sizeField) ? quantizePoints(points) : points;
  const scale = entranceScale(model, drawPoints);
  if (scale) drawPoints.forEach((point, index) => (point.r *= scale(index)));
  return {
    kind: 'scatter',
    points: drawPoints,
    original,
    sized: Boolean(sizeField),
    fields: { x: model.x.field, y: model.y.field ?? '', ...(sizeField ? { size: sizeField } : {}) },
  };
}

/** Paint resolved scatter points onto the marks layer, clipped to the plot. */
export function paintScatter(surface: Surface, model: CartesianModel, geometry: ScatterGeometry): void {
  const ctx = surface.marks.ctx;
  const { plot, tokens } = model;
  for (const p of geometry.points) {
    surface.evidence?.mark('point', p.x - p.r, p.y - p.r, p.r * 2, p.r * 2, p.color, 0.7 * p.alpha, plot, 1, undefined, p.alpha < 1);
  }

  // Larger bubbles paint first so small ones stay visible on top.
  const drawPoints = geometry.sized ? [...geometry.points].sort((a, b) => b.r - a.r) : geometry.points;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();

  if (model.sketch) {
    const pen = new RoughPen(ctx, model.sketch);
    for (const point of drawPoints) {
      if (!(point.r > 0)) continue;
      const prev = ctx.globalAlpha;
      if (point.alpha !== 1) ctx.globalAlpha = point.alpha;
      pen.circle(point.x, point.y, point.r, {
        fill: point.color,
        fillAlpha: 0.7,
        stroke: tokens.color.background,
        strokeWidth: 1,
      });
      if (point.alpha !== 1) ctx.globalAlpha = prev;
    }
    ctx.restore();
    return;
  }

  ctx.lineWidth = 1;
  ctx.strokeStyle = tokens.color.background;

  for (const point of drawPoints) {
    if (!(point.r > 0)) continue;
    ctx.beginPath();
    ctx.arc(point.x, point.y, point.r, 0, Math.PI * 2);
    ctx.fillStyle = point.color;
    ctx.globalAlpha = 0.7 * point.alpha;
    ctx.fill();
    ctx.globalAlpha = point.alpha;
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
  ctx.restore();
}

export function drawScatter(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('rows');
  const geometry = layoutScatter(model);
  model.geometry = geometry;
  model.markStats = { drawn: geometry.points.length, original: geometry.original };
  surface.evidence?.data(model.markStats.original, 'rows', model.markStats.original - model.markStats.drawn);
  paintScatter(surface, model, geometry);
}