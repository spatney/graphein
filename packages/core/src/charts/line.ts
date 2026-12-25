/**
 * Line chart (also handles `line` specs with `area: true` and point markers).
 * Multi-series, gap-aware (missing values break the line), curve-configurable.
 */

import type { Surface } from '../render/surface';
import type { LineSpec } from '../spec/types';
import type { Point } from '../types';
import { accessor, toKey } from '../util/data';
import { line, area } from '../shape';
import { decimateIndices, GAP_INDEX } from '../decimate';
import { recordRows, rowAt, seriesPixels, visibleEntries } from '../runtime/columns';
import { resolveCurve, type CartesianModel, type ResolvedSeries } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import { minFinite, verticalFill } from './fill';
import { drawEmphasized, emphasizeSeries, type SeriesEmphasis } from './emphasis';
import { isolatedPoints, lineStrokeWidth, markerRadius, markerStroke } from '../render/metrics';
import { recordRuns } from '../render/evidence';
import { clipMarkers, drawMatchedPointMarkers, drawSeriesMarkers } from './pointMarkers';

/** Longest single-series point run — drives density-aware marker sizing. */
function maxSeriesLength(allSeries: SeriesPoints[]): number {
  let n = 0;
  for (const s of allSeries) {
    let finite = 0;
    for (const p of s.points) if (!Number.isNaN(p.x) && !Number.isNaN(p.y)) finite++;
    if (finite > n) n = finite;
  }
  return n;
}

/** A pixel-space vertex that remembers which datum it came from: its x key and row index. */
export type KeyedPoint = Point & { key?: string; row?: number };

/** Which vertices get point markers: none, every vertex, or only isolated ones. */
export type MarkerMode = 'none' | 'all' | 'isolated';

export interface SeriesPoints extends SeriesEmphasis {
  series: ResolvedSeries;
  points: KeyedPoint[];
  markers: Point[];
  usableRows: number;
}

export interface LineMetrics {
  strokeWidth: number;
  markerR: number;
  markerSW: number;
  showPoints: boolean;
}

/** Resolved pixel geometry for a line chart (one entry per series, paint order). */
export interface LineGeometry {
  kind: 'line';
  series: SeriesPoints[];
  metrics: LineMetrics;
  markerMode: MarkerMode;
}

function finitePoint(point: Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/** Marker vertices for a series under the chart's marker mode. */
export function lineMarkers(mode: MarkerMode, points: readonly Point[]): Point[] {
  if (mode === 'none') return [];
  if (mode === 'all') return points.filter(finitePoint);
  return isolatedPoints(points, finitePoint);
}

/** Stable per-series vertex keys: the x key, plus an ordinal for repeated x values. */
export function vertexKey(seen: Map<string, number>, xKey: string): string {
  const n = seen.get(xKey) ?? 0;
  seen.set(xKey, n + 1);
  return n === 0 ? xKey : `${xKey}\u0001${n}`;
}

function buildSeriesPoints(
  model: CartesianModel,
  s: ResolvedSeries,
): { points: KeyedPoint[]; usableRows: number } {
  const pixels = seriesPixels(model, s);
  let usableRows = 0;
  for (let k = 0; k < pixels.count; k++) if (Number.isFinite(pixels.y[k])) usableRows++;

  // Reduce first, so only the vertices that will be stroked become objects.
  const readX = accessor(model.x.field);
  const seen = new Map<string, number>();
  const vertex = (k: number): KeyedPoint => {
    const row = rowAt(pixels, k);
    return { x: pixels.x[k], y: pixels.y[k], key: vertexKey(seen, toKey(readX(s.rows[row]))), row };
  };
  const budget = plotBudget(model);
  if (usableRows === 0 && pixels.count > budget) return { usableRows, points: [] };
  const [start, end] = visibleEntries(model, pixels);
  const kept = decimateIndices(pixels.x.subarray(start, end), pixels.y.subarray(start, end), end - start, budget);
  const points: KeyedPoint[] = kept
    ? kept.map((k) => (k === GAP_INDEX ? { x: NaN, y: NaN } : vertex(start + k)))
    : Array.from({ length: end - start }, (_, k) => vertex(start + k));
  return { usableRows, points };
}

/** Vertices worth stroking: about one per CSS pixel of plot width. */
export function plotBudget(model: CartesianModel): number {
  return Math.max(2, Math.round(model.plot.width));
}


function markerModeOf(spec: LineSpec): MarkerMode {
  return spec.points === false ? 'none' : spec.points ? 'all' : 'isolated';
}

function buildAllSeries(model: CartesianModel, spec: LineSpec): SeriesPoints[] {
  const markerMode = markerModeOf(spec);
  return model.series.map((s) => {
    const resolved = buildSeriesPoints(model, s);
    return {
      series: s,
      ...resolved,
      markers: lineMarkers(markerMode, resolved.points),
      ...emphasizeSeries(model.emphasis, s, seriesPixels(model, s)),
    };
  });
}

function lineMetrics(model: CartesianModel, allSeries: SeriesPoints[]): LineMetrics {
  const { plot, tokens } = model;
  const markerR = markerRadius(plot, maxSeriesLength(allSeries));
  return {
    strokeWidth: lineStrokeWidth(plot, Math.max(1.75, tokens.stroke.thick)),
    markerR,
    markerSW: markerStroke(markerR),
    showPoints: allSeries.some((series) => series.markers.length > 0),
  };
}

function recordLineEvidence(
  surface: Surface,
  model: CartesianModel,
  spec: LineSpec,
  allSeries: SeriesPoints[],
  geometry: LineMetrics,
): void {
  let represented = 0;
  let reduced = 0;
  for (const s of allSeries) {
    const runs = recordRuns(
      surface.evidence,
      s.points,
      s.series.color,
      s.alpha,
      model.plot,
      geometry.strokeWidth,
      false,
      undefined,
      s.alpha < 1,
    );
    if (spec.area) surface.evidence?.partial('colors');
    represented += s.usableRows - (spec.points === false ? runs.singletons : 0);
    reduced += Math.max(0, s.usableRows - runs.observations);
    for (const p of s.markers) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      surface.evidence?.mark(
        'point',
        p.x - geometry.markerR,
        p.y - geometry.markerR,
        geometry.markerR * 2,
        geometry.markerR * 2,
        s.series.color,
        s.alpha,
        model.plot,
        1,
        undefined,
        s.alpha < 1,
      );
    }
    if (s.mode === 'partial')
      for (const p of s.matchPoints) {
        surface.evidence?.mark(
          'point',
          p.x - geometry.markerR,
          p.y - geometry.markerR,
          geometry.markerR * 2,
          geometry.markerR * 2,
          s.series.color,
          1,
          model.plot,
        );
      }
  }
  recordRows(surface, model, represented, reduced);
}

/** Split a point list into contiguous runs of finite points (gap-aware). */
function finiteRuns(points: readonly Point[]): Point[][] {
  const runs: Point[][] = [];
  let run: Point[] = [];
  for (const p of points) {
    if (Number.isNaN(p.x) || Number.isNaN(p.y)) {
      if (run.length) runs.push(run);
      run = [];
    } else {
      run.push(p);
    }
  }
  if (run.length) runs.push(run);
  return runs;
}

/** Hand-drawn path: hachure area fills, wobbly multi-pass strokes, circle markers. */
function drawLineSketch(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  allSeries: SeriesPoints[],
  pen: RoughPen,
  filled: boolean,
  showPoints: boolean,
  strokeWidth: number,
  markerR: number,
  markerSW: number,
): void {
  // Both halves of a partly selected line restart the pen, so its strokes meet.
  const drawPart = (item: SeriesPoints, draw: (pen: RoughPen) => void): void =>
    drawEmphasized(ctx, model.plot, item, (alpha) => {
      const prev = ctx.globalAlpha;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      draw(item.spans.length ? new RoughPen(ctx, model.sketch!) : pen);
      if (alpha !== 1) ctx.globalAlpha = prev;
    });
  if (filled) {
    for (const item of allSeries) {
      drawPart(item, (own) => {
        for (const run of finiteRuns(item.points)) {
          if (run.length < 2) continue;
          const poly: Point[] = [
            ...run,
            ...run.map((p) => ({ x: p.x, y: model.y.baseline })).reverse(),
          ];
          own.polygon(poly, { fill: item.series.color, fillAlpha: 0.5 });
        }
      });
    }
  }

  for (const item of allSeries) {
    drawPart(item, (own) => own.trendStroke(item.points, { stroke: item.series.color, strokeWidth }));
  }

  if (showPoints) {
    for (const { series, markers, alpha } of allSeries) {
      const prev = ctx.globalAlpha;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      for (const p of markers) {
        if (Number.isNaN(p.x) || Number.isNaN(p.y)) continue;
        pen.circle(p.x, p.y, markerR, {
          fill: series.color,
          stroke: model.tokens.color.background,
          strokeWidth: markerSW,
        });
      }
      if (alpha !== 1) ctx.globalAlpha = prev;
    }
  }

  for (const { series, mode, matchPoints } of allSeries) {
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

function clipPlot(ctx: CanvasRenderingContext2D, model: CartesianModel): void {
  const { plot } = model;
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
}

function drawLineNormal(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  allSeries: SeriesPoints[],
  geometry: LineMetrics,
  lineGen: ReturnType<typeof line>,
  areaGen: ReturnType<typeof area> | null,
): void {
  const { plot, tokens } = model;
  // Area fills first (behind the strokes) — a vertical gradient that's richest
  // just under the line and fades to transparent at the baseline.
  if (areaGen) {
    for (const item of allSeries) {
      const { series, points } = item;
      const top = minFinite(
        points.map((p) => p.y),
        plot.y,
      );
      drawEmphasized(ctx, plot, item, (alpha) => {
        ctx.beginPath();
        areaGen(
          points.map((p) => ({ x: p.x, y0: model.y.baseline, y1: p.y })),
          ctx,
        );
        ctx.globalAlpha = alpha;
        ctx.fillStyle = verticalFill(ctx, series.color, top, model.y.baseline, 0.26, 0.0);
        ctx.fill();
        ctx.globalAlpha = 1;
      });
    }
  }

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = geometry.strokeWidth;

  for (const item of allSeries) {
    drawEmphasized(ctx, plot, item, (alpha) => {
      ctx.beginPath();
      lineGen(item.points, ctx);
      ctx.strokeStyle = item.series.color;
      ctx.globalAlpha = alpha;
      ctx.stroke();
      ctx.globalAlpha = 1;
    });
  }

  if (!geometry.showPoints && !allSeries.some((series) => series.matchPoints.length > 0)) return;
  ctx.restore();
  ctx.save();
  clipMarkers(ctx, plot, geometry);
  if (geometry.showPoints) drawSeriesMarkers(ctx, tokens, allSeries, geometry, plot, (point) => point);
  drawMatchedPointMarkers(ctx, tokens, allSeries, geometry, plot);
}

/** Resolve every series' pixel vertices and adaptive metrics without drawing. */
export function layoutLine(model: CartesianModel): LineGeometry {
  const spec = model.spec as LineSpec;
  const series = buildAllSeries(model, spec);
  // Adaptive geometry: line weight grows with plot size; markers grow with size
  // but shrink as points get denser, so the same spec reads well at any extent.
  return { kind: 'line', series, metrics: lineMetrics(model, series), markerMode: markerModeOf(spec) };
}

/** Paint resolved line geometry onto the marks layer, clipped to the plot. */
export function paintLine(surface: Surface, model: CartesianModel, geometry: LineGeometry): void {
  const ctx = surface.marks.ctx;
  const spec = model.spec as LineSpec;
  const curve = resolveCurve(spec.curve);
  const lineGen = line({ curve });
  const areaGen = spec.area ? area({ curve }) : null;
  const allSeries = geometry.series;
  const metrics = geometry.metrics;
  recordLineEvidence(surface, model, spec, allSeries, metrics);

  ctx.save();
  clipPlot(ctx, model);

  if (model.sketch) {
    drawLineSketch(
      ctx,
      model,
      allSeries,
      new RoughPen(ctx, model.sketch),
      Boolean(areaGen),
      metrics.showPoints,
      metrics.strokeWidth,
      metrics.markerR,
      metrics.markerSW,
    );
    ctx.restore();
    return;
  }

  drawLineNormal(ctx, model, allSeries, metrics, lineGen, areaGen);
  ctx.restore();
}

export function drawLine(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('rows');
  const geometry = layoutLine(model);
  model.geometry = geometry;
  paintLine(surface, model, geometry);
}
