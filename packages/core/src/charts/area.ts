/**
 * Area chart. Two modes:
 *   - overlapping (default): each series filled from the zero baseline with a
 *     translucent fill + opaque top stroke, so overlaps stay legible.
 *   - stacked (`stack: true`): series are accumulated per x value; each band
 *     spans from the running total below it to the new total, with mostly-opaque
 *     fills for a clean stacked look.
 *
 * Consumes the prebuilt `CartesianModel` (x/y scales, resolved series, baseline).
 */

import type { Surface } from '../render/surface';
import type { AreaSpec } from '../spec/types';
import { accessor, toKey, toNumber } from '../util/data';
import { area, line, type AreaPoint } from '../shape';
import { decimate } from '../decimate';
import { resolveCurve, type CartesianModel, type ResolvedSeries } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import type { Point } from '../types';
import { maxFinite, minFinite, verticalFill } from './fill';
import { seriesEmphasisMode, type SeriesEmphasisMode } from './emphasis';
import { isolatedPoints, lineStrokeWidth, markerRadius, markerStroke } from '../render/metrics';
import { recordRuns } from '../render/evidence';
import { drawMatchedPointMarkers, drawSeriesMarkers } from './pointMarkers';
import { vertexKey } from './line';

/** Longest single-band point run — drives density-aware marker sizing. */
function maxBandLength(bands: BandPoints[]): number {
  let n = 0;
  for (const b of bands) {
    const finite = b.points.filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y1)).length;
    if (finite > n) n = finite;
  }
  return n;
}

/** A band vertex that remembers which datum (x key) it came from. */
export type KeyedAreaPoint = AreaPoint & { key?: string };

export interface BandPoints {
  series: ResolvedSeries;
  points: KeyedAreaPoint[];
  markers: AreaPoint[];
  alpha: number;
  mode: SeriesEmphasisMode;
  matchPoints: Point[];
  usableRows: number;
}

export interface AreaMetrics {
  strokeWidth: number;
  markerR: number;
  markerSW: number;
}

/** Resolved pixel geometry for an area chart (one band per series, paint order). */
export interface AreaGeometry {
  kind: 'area';
  bands: BandPoints[];
  metrics: AreaMetrics;
  stacked: boolean;
  /** Value-axis pixel of the zero baseline. */
  baseline: number;
}

/** Vertices that get markers: only isolated ones (a lone vertex can't make a band). */
export function areaMarkers(points: readonly AreaPoint[]): AreaPoint[] {
  return isolatedPoints(
    points,
    (point) => Number.isFinite(point.x) && Number.isFinite(point.y0) && Number.isFinite(point.y1),
  );
}

/** Build per-series area bands, stacking cumulatively in value-space when asked. */
function buildBands(model: CartesianModel, stacked: boolean): BandPoints[] {
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const positiveTotals = new Map<string, number>();
  const negativeTotals = new Map<string, number>();
  // Stacked bands must share x samples to stay aligned, so only the
  // independent (overlapping) mode is downsampled.
  const threshold = stacked ? Infinity : Math.max(2, Math.round(model.plot.width));

  return model.series.map((series) => {
    const mode = seriesEmphasisMode(model.emphasis, series);
    const matchPoints: Point[] = [];
    const points: Array<KeyedAreaPoint & { sortKey: number }> = [];
    const seen = new Map<string, number>();
    let usableRows = 0;
    for (const row of series.rows) {
      const xv = readX(row);
      const px = model.x.pixel(xv);
      const raw = readY(row);
      const value = toNumber(raw);
      const missing = raw == null || raw === '' || Number.isNaN(value);
      const vertex = vertexKey(seen, toKey(xv));

      if (stacked) {
        const key = toKey(xv);
        const totals = value >= 0 || missing ? positiveTotals : negativeTotals;
        const base = totals.get(key) ?? 0;
        const top = base + (missing ? 0 : value);
        totals.set(key, top);
        const y1 = missing ? NaN : model.y.pixel(top);
        points.push({
          x: px == null ? NaN : px,
          y0: model.y.pixel(base),
          y1,
          sortKey: px == null ? Number.POSITIVE_INFINITY : px,
        });
        if (model.emphasis?.match(row) && px != null && !Number.isNaN(y1))
          matchPoints.push({ x: px, y: y1 });
      } else {
        const y1 = missing ? NaN : model.y.pixel(value);
        points.push({
          x: px == null ? NaN : px,
          y0: model.y.baseline,
          y1,
          sortKey: px == null ? Number.POSITIVE_INFINITY : px,
        });
        if (model.emphasis?.match(row) && px != null && !Number.isNaN(y1))
          matchPoints.push({ x: px, y: y1 });
      }
      const last = points[points.length - 1];
      last.key = vertex;
      if (Number.isFinite(last.x) && Number.isFinite(last.y1) && Number.isFinite(last.y0))
        usableRows++;
    }
    points.sort((a, b) => a.sortKey - b.sortKey);
    const band: KeyedAreaPoint[] = points.map(({ x, y0, y1, key }) => ({ x, y0, y1, key }));
    const reduced = Number.isFinite(threshold)
      ? decimate(band, threshold, {
          getX: (p) => p.x,
          getY: (p) => p.y1,
          gap: () => ({ x: NaN, y0: NaN, y1: NaN }),
        })
      : band;
    const markers = areaMarkers(reduced);
    return {
      series,
      points: reduced,
      markers,
      alpha: mode === 'all' ? 1 : (model.emphasis?.dim ?? 1),
      mode,
      matchPoints,
      usableRows,
    };
  });
}

/** Hand-drawn path: hachure-filled bands with wobbly top edges (gap-aware). */
function drawAreaSketch(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  bands: BandPoints[],
  pen: RoughPen,
  stacked: boolean,
  strokeWidth: number,
  markerR: number,
  markerSW: number,
): void {
  for (const { series, points, alpha } of bands) {
    const prev = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    let run: AreaPoint[] = [];
    const flush = (): void => {
      if (run.length >= 2) {
        const top: Point[] = run.map((p) => ({ x: p.x, y: p.y1 }));
        const bottom: Point[] = run.map((p) => ({ x: p.x, y: p.y0 })).reverse();
        pen.polygon([...top, ...bottom], {
          fill: series.color,
          fillAlpha: stacked ? 0.85 : 0.5,
        });
      }
      run = [];
    };
    for (const p of points) {
      if (Number.isNaN(p.x) || Number.isNaN(p.y1)) flush();
      else run.push(p);
    }
    flush();
    if (alpha !== 1) ctx.globalAlpha = prev;
  }

  for (const { series, points, alpha } of bands) {
    const prev = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    pen.trendStroke(
      points.map((p) => ({ x: p.x, y: p.y1 })),
      { stroke: series.color, strokeWidth },
    );
    if (alpha !== 1) ctx.globalAlpha = prev;
  }

  for (const { series, markers, alpha } of bands) {
    ctx.globalAlpha = alpha;
    for (const point of markers) {
      pen.circle(point.x, point.y1, markerR, {
        fill: series.color,
        stroke: model.tokens.color.background,
        strokeWidth: markerSW,
      });
    }
  }

  for (const { series, mode, matchPoints } of bands) {
    if (mode !== 'partial') continue;
    ctx.globalAlpha = 1;
    for (const p of matchPoints) {
      pen.circle(p.x, p.y, markerR, {
        fill: series.color,
        stroke: model.tokens.color.background,
        strokeWidth: markerSW,
      });
    }
  }
  ctx.globalAlpha = 1;
}

function areaMetrics(model: CartesianModel, bands: BandPoints[]): AreaMetrics {
  const markerR = markerRadius(model.plot, maxBandLength(bands));
  return {
    strokeWidth: lineStrokeWidth(model.plot, Math.max(1.5, model.tokens.stroke.base)),
    markerR,
    markerSW: markerStroke(markerR),
  };
}

function recordAreaEvidence(
  surface: Surface,
  model: CartesianModel,
  bands: BandPoints[],
  stacked: boolean,
  geometry: AreaMetrics,
): void {
  let represented = 0;
  let reduced = 0;
  for (const b of bands) {
    const runs = recordRuns(
      surface.evidence,
      b.points,
      b.series.color,
      (stacked ? 1 : 0.95) * b.alpha,
      model.plot,
      geometry.strokeWidth,
      true,
      undefined,
      b.alpha < 1,
    );
    represented += b.usableRows;
    reduced += Math.max(0, b.usableRows - runs.observations);
    for (const point of b.markers) {
      surface.evidence?.mark(
        'point',
        point.x - geometry.markerR,
        point.y1 - geometry.markerR,
        geometry.markerR * 2,
        geometry.markerR * 2,
        b.series.color,
        b.alpha,
        model.plot,
        1,
        undefined,
        b.alpha < 1,
      );
    }
    if (b.mode === 'partial')
      for (const p of b.matchPoints) {
        surface.evidence?.mark(
          'point',
          p.x - geometry.markerR,
          p.y - geometry.markerR,
          geometry.markerR * 2,
          geometry.markerR * 2,
          b.series.color,
          1,
          model.plot,
        );
      }
  }
  surface.evidence?.data(represented, 'rows', reduced);
}

function clipPlot(ctx: CanvasRenderingContext2D, model: CartesianModel): void {
  const { plot } = model;
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
}

function drawAreaNormal(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  bands: BandPoints[],
  stacked: boolean,
  geometry: AreaMetrics,
  areaGen: ReturnType<typeof area>,
  lineGen: ReturnType<typeof line>,
): void {
  const { plot, tokens } = model;
  // Gradient fills: overlapping bands fade to near-transparent at the baseline;
  // stacked bands stay mostly opaque with a subtle vertical sheen for depth.
  for (const { series, points, alpha } of bands) {
    const top = minFinite(
      points.map((p) => p.y1),
      plot.y,
    );
    const bottom = stacked
      ? maxFinite(
          points.map((p) => p.y0),
          model.y.baseline,
        )
      : model.y.baseline;
    ctx.beginPath();
    areaGen(points, ctx);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = stacked
      ? verticalFill(ctx, series.color, top, bottom, 0.96, 0.74)
      : verticalFill(ctx, series.color, top, bottom, 0.3, 0.02);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Top edge strokes for crisp band separation.
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = geometry.strokeWidth;
  for (const { series, points, alpha } of bands) {
    ctx.beginPath();
    lineGen(
      points.map((p) => ({ x: p.x, y: p.y1 })),
      ctx,
    );
    ctx.strokeStyle = series.color;
    ctx.globalAlpha = (stacked ? 1 : 0.95) * alpha;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  drawSeriesMarkers(ctx, tokens, bands, geometry, (point) => ({ x: point.x, y: point.y1 }), false, false);
  drawMatchedPointMarkers(ctx, tokens, bands, geometry);
}

/** Resolve every band's pixel vertices and adaptive metrics without drawing. */
export function layoutArea(model: CartesianModel): AreaGeometry {
  const stacked = model.stacked;
  // Painter's order: for stacked charts the topmost band must paint last so its
  // edge sits above neighbours; bottom-up matches the resolved series order.
  const bands = buildBands(model, stacked);
  // Adaptive: top-edge weight grows with plot size; markers scale with size and
  // density so overlapping areas read cleanly at any extent.
  return { kind: 'area', bands, metrics: areaMetrics(model, bands), stacked, baseline: model.y.baseline };
}

/** Paint resolved area geometry onto the marks layer, clipped to the plot. */
export function paintArea(surface: Surface, model: CartesianModel, geometry: AreaGeometry): void {
  const ctx = surface.marks.ctx;
  const spec = model.spec as AreaSpec;
  const curve = resolveCurve(spec.curve);
  const areaGen = area({ curve });
  const lineGen = line({ curve });
  const { bands, stacked, metrics } = geometry;
  recordAreaEvidence(surface, model, bands, stacked, metrics);

  ctx.save();
  clipPlot(ctx, model);

  if (model.sketch) {
    drawAreaSketch(
      ctx,
      model,
      bands,
      new RoughPen(ctx, model.sketch),
      stacked,
      metrics.strokeWidth,
      metrics.markerR,
      metrics.markerSW,
    );
    ctx.restore();
    return;
  }

  drawAreaNormal(ctx, model, bands, stacked, metrics, areaGen, lineGen);
  ctx.restore();
}

export function drawArea(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('rows');
  const geometry = layoutArea(model);
  model.geometry = geometry;
  paintArea(surface, model, geometry);
}
