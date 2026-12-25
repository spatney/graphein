import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { ScatterSpec } from '../spec/types';
import type { Datum } from '../types';
import { accessor, extent, toNumber } from '../util/data';
import { columnsOf, recordRows, rowPixels } from '../runtime/columns';
import { RoughPen } from '../rough';
import { clamp } from '../util/math';
import { backOut } from '../animation/easing';
import { staggerProgress } from '../animation/stagger';
import { rowAlpha } from './emphasis';
import { SHADED_OPACITY } from './measureColors';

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
  /** Fill opacity of a full-strength point (dense clouds are more translucent). */
  fillOpacity: number;
  /** Whether a ring in the background color sets each point off from the ones under it. */
  ringed: boolean;
  /** Encoded fields, so morphs can identify observations by their other columns. */
  fields: { x: string; y: string; size?: string };
}

const QUANTIZE_MIN_POINTS = 4000;
const QUANTIZE_AREA_DIVISOR = 4;

/** Radius (px) of every point when there is no `size` channel. */
const FIXED_RADIUS = 3.75;
const FILL_OPACITY = 0.7;
/** Share of the plot full-size points may cover before a dense cloud thins out. */
const DENSE_COVERAGE = 0.6;
const DENSE_MIN_RADIUS = 1.1;
/** A lone outlier must still stand out against the background at this opacity. */
const DENSE_MIN_OPACITY = 0.55;
/** Below this radius a square reads as a dot, and is quicker to draw. */
const DOT_MIN_RADIUS = 2;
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

type PointStyle = Pick<ScatterGeometry, 'fillOpacity' | 'ringed'> & { radius: number };
const FULL_SIZE: PointStyle = { radius: FIXED_RADIUS, fillOpacity: FILL_OPACITY, ringed: true };

/**
 * How to draw a cloud of `count` points. Full-size points would pile a dense cloud
 * into one opaque blob, so past {@link DENSE_COVERAGE} they shrink and fade to keep
 * clusters, gaps and outliers readable. They also lose their rings, which would cut
 * up the points below and hide where the cloud is densest.
 */
function densityStyle(count: number, plot: CartesianModel['plot']): PointStyle {
  const coverage = (count * Math.PI * FIXED_RADIUS ** 2) / Math.max(1, plot.width * plot.height);
  if (coverage <= DENSE_COVERAGE) return FULL_SIZE;
  const excess = DENSE_COVERAGE / coverage;
  return {
    // Half of the ring was drawn over the point.
    radius: Math.max(DENSE_MIN_RADIUS, (FIXED_RADIUS - 0.5) * Math.sqrt(excess)),
    fillOpacity: Math.max(DENSE_MIN_OPACITY, FILL_OPACITY * excess ** 0.25),
    ringed: false,
  };
}

function shouldQuantize(count: number, plot: CartesianModel['plot'], hasSize: boolean): boolean {
  return !hasSize && count > QUANTIZE_MIN_POINTS && count > (plot.width * plot.height) / QUANTIZE_AREA_DIVISOR;
}

/** Drawable rows of every series, in draw order, as parallel columns. */
interface PlacedRows {
  count: number;
  x: Float64Array;
  y: Float64Array;
  series: Uint32Array;
  row: Uint32Array;
}

function placeRows(model: CartesianModel): PlacedRows {
  const total = model.series.reduce((n, series) => n + series.rows.length, 0);
  const placed: PlacedRows = {
    count: 0,
    x: new Float64Array(total),
    y: new Float64Array(total),
    series: new Uint32Array(total),
    row: new Uint32Array(total),
  };
  const readX = accessor(model.x.field);
  model.series.forEach((series, seriesIndex) => {
    const { x, y } = rowPixels(model, series);
    // A categorical axis can hold a "missing" slot, which has no meaning for a point.
    const checkRaw = !columnsOf(model, series).x;
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
      if (checkRaw && isInvalidPositionValue(readX(series.rows[i]))) continue;
      const k = placed.count++;
      placed.x[k] = x[i];
      placed.y[k] = y[i];
      placed.series[k] = seriesIndex;
      placed.row[k] = i;
    }
  });
  return placed;
}

/**
 * Entries to draw from a cloud with more points than pixels: one per pixel and
 * series, plus everything on the cloud's outer edges so its extent is exact.
 */
function quantize(placed: PlacedRows, plot: CartesianModel['plot']): number[] {
  const { count, x, y, series } = placed;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < count; k++) {
    if (x[k] < minX) minX = x[k];
    if (x[k] > maxX) maxX = x[k];
    if (y[k] < minY) minY = y[k];
    if (y[k] > maxY) maxY = y[k];
  }
  const width = Math.ceil(plot.width) + 2;
  const height = Math.ceil(plot.height) + 2;
  const seen = new Map<number, Uint8Array>();
  const keep: number[] = [];
  for (let k = 0; k < count; k++) {
    const ix = Math.round(x[k] - plot.x);
    const iy = Math.round(y[k] - plot.y);
    const edge = x[k] === minX || x[k] === maxX || y[k] === minY || y[k] === maxY;
    // Points outside the plot are clipped away; only the edges matter for evidence.
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) {
      if (edge) keep.push(k);
      continue;
    }
    let pixels = seen.get(series[k]);
    if (!pixels) seen.set(series[k], (pixels = new Uint8Array(width * height)));
    const at = iy * width + ix;
    if (edge || !pixels[at]) keep.push(k);
    pixels[at] = 1;
  }
  return keep;
}
function radiusScale(domain: [number, number] | null, plotSize: number): (value?: unknown) => number {
  const rMin = MIN_SIZED_RADIUS;
  const rMax = maxSizedRadius(plotSize);
  const mid = (rMin + rMax) / 2;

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
  const sizeField = spec.encoding.size?.field;
  const placed = placeRows(model);
  const style = sizeField ? FULL_SIZE : densityStyle(Math.max(placed.count, model.densityRows ?? 0), plot);
  const readSize = sizeField ? accessor(sizeField) : null;
  const radiusOf = sizeField
    ? radiusScale(
        model.sizeDomain ?? extent(model.series.flatMap((series) => series.rows), sizeField),
        Math.min(plot.width, plot.height),
      )
    : null;

  const pointAt = (k: number): ScatterPoint => {
    const series = model.series[placed.series[k]];
    const row = series.rows[placed.row[k]];
    return {
      x: placed.x[k],
      y: placed.y[k],
      r: readSize && radiusOf ? radiusOf(readSize(row)) : style.radius,
      color: model.measureColors?.colorOf(row) ?? series.color,
      alpha: rowAlpha(model.emphasis, row),
      seriesKey: series.key,
      row,
    };
  };
  const points = shouldQuantize(placed.count, plot, !!sizeField)
    ? quantize(placed, plot).map(pointAt)
    : Array.from({ length: placed.count }, (_, k) => pointAt(k));

  const scale = entranceScale(model, points);
  if (scale) points.forEach((point, index) => (point.r *= scale(index)));
  return {
    kind: 'scatter',
    points,
    original: placed.count,
    sized: Boolean(sizeField),
    fillOpacity: model.measureColors ? SHADED_OPACITY : style.fillOpacity,
    ringed: style.ringed,
    fields: { x: model.x.field, y: model.y.field ?? '', ...(sizeField ? { size: sizeField } : {}) },
  };
}
/** Paint resolved scatter points onto the marks layer, clipped to the plot. */
export function paintScatter(surface: Surface, model: CartesianModel, geometry: ScatterGeometry): void {
  const ctx = surface.marks.ctx;
  const { plot, tokens } = model;
  for (const p of geometry.points) {
    surface.evidence?.mark('point', p.x - p.r, p.y - p.r, p.r * 2, p.r * 2, p.color, geometry.fillOpacity * p.alpha, plot, 1, undefined, p.alpha < 1);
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
        fillAlpha: geometry.fillOpacity,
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

  let color: string | undefined;
  for (const point of drawPoints) {
    const { x, y, r } = point;
    if (!(r > 0)) continue;
    if (point.color !== color) ctx.fillStyle = color = point.color;
    ctx.globalAlpha = geometry.fillOpacity * point.alpha;
    if (r < DOT_MIN_RADIUS && !geometry.sized) {
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      continue;
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (!geometry.ringed) continue;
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
  recordRows(surface, model, model.markStats.original, model.markStats.original - model.markStats.drawn);
  paintScatter(surface, model, geometry);
}