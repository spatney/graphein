/**
 * Line chart (also handles `line` specs with `area: true` and point markers).
 * Multi-series, gap-aware (missing values break the line), curve-configurable.
 */

import type { Surface } from '../render/surface';
import type { LineSpec } from '../spec/types';
import type { Point } from '../types';
import { accessor, toNumber } from '../util/data';
import { line, area } from '../shape';
import { decimate } from '../decimate';
import { resolveCurve, type CartesianModel, type ResolvedSeries } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import { minFinite, verticalFill } from './fill';
import { seriesEmphasisMode, type SeriesEmphasisMode } from './emphasis';
import { isolatedPoints, lineStrokeWidth, markerRadius, markerStroke } from '../render/metrics';
import { recordRuns } from '../render/evidence';

/** Longest single-series point run — drives density-aware marker sizing. */
function maxSeriesLength(allSeries: SeriesPoints[]): number {
  let n = 0;
  for (const s of allSeries) {
    const finite = s.points.filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y)).length;
    if (finite > n) n = finite;
  }
  return n;
}

interface SeriesPoints {
  series: ResolvedSeries;
  points: Point[];
  markers: Point[];
  alpha: number;
  mode: SeriesEmphasisMode;
  matchPoints: Point[];
  usableRows: number;
}

interface LineGeometry {
  strokeWidth: number;
  markerR: number;
  markerSW: number;
  showPoints: boolean;
}

function buildSeriesPoints(
  model: CartesianModel,
  s: ResolvedSeries,
): { points: Point[]; usableRows: number } {
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const pts: Array<Point & { sortKey: number }> = [];
  let usableRows = 0;
  for (const d of s.rows) {
    const xv = readX(d);
    const px = model.x.pixel(xv);
    const yRaw = readY(d);
    const py = yRaw == null || yRaw === '' ? NaN : model.y.pixel(yRaw);
    if (px != null && Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(toNumber(yRaw)))
      usableRows++;
    pts.push({
      x: px == null ? NaN : px,
      y: Number.isNaN(toNumber(yRaw)) ? NaN : py,
      sortKey: px == null ? Number.POSITIVE_INFINITY : px,
    });
  }
  pts.sort((a, b) => a.sortKey - b.sortKey);
  const points: Point[] = pts.map(({ x, y }) => ({ x, y }));
  const threshold = Math.max(2, Math.round(model.plot.width));
  return {
    usableRows,
    points: decimate(points, threshold, {
      getX: (p) => p.x,
      getY: (p) => p.y,
      gap: () => ({ x: NaN, y: NaN }),
    }),
  };
}

function matchPointPixels(model: CartesianModel, s: ResolvedSeries): Point[] {
  const emphasis = model.emphasis;
  if (!emphasis) return [];
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const out: Point[] = [];
  for (const d of s.rows) {
    if (!emphasis.match(d)) continue;
    const px = model.x.pixel(readX(d));
    if (px == null) continue;
    const yRaw = readY(d);
    if (yRaw == null || yRaw === '') continue;
    const py = model.y.pixel(yRaw);
    if (Number.isNaN(py)) continue;
    out.push({ x: px, y: py });
  }
  return out;
}

function buildAllSeries(model: CartesianModel, spec: LineSpec): SeriesPoints[] {
  return model.series.map((s) => {
    const mode = seriesEmphasisMode(model.emphasis, s);
    const resolved = buildSeriesPoints(model, s);
    const defined = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
    return {
      series: s,
      ...resolved,
      markers:
        spec.points === false
          ? []
          : spec.points
            ? resolved.points.filter(defined)
            : isolatedPoints(resolved.points, defined),
      alpha: mode === 'all' ? 1 : (model.emphasis?.dim ?? 1),
      mode,
      matchPoints: matchPointPixels(model, s),
    };
  });
}

function lineGeometry(model: CartesianModel, allSeries: SeriesPoints[]): LineGeometry {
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
  geometry: LineGeometry,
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
  surface.evidence?.data(represented, 'rows', reduced);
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
  if (filled) {
    for (const { series, points, alpha } of allSeries) {
      const prev = ctx.globalAlpha;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      for (const run of finiteRuns(points)) {
        if (run.length < 2) continue;
        const poly: Point[] = [
          ...run,
          ...run.map((p) => ({ x: p.x, y: model.y.baseline })).reverse(),
        ];
        pen.polygon(poly, { fill: series.color, fillAlpha: 0.5 });
      }
      if (alpha !== 1) ctx.globalAlpha = prev;
    }
  }

  for (const { series, points, alpha } of allSeries) {
    const prev = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    pen.trendStroke(points, { stroke: series.color, strokeWidth });
    if (alpha !== 1) ctx.globalAlpha = prev;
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
  geometry: LineGeometry,
  lineGen: ReturnType<typeof line>,
  areaGen: ReturnType<typeof area> | null,
): void {
  const { plot, tokens } = model;
  // Area fills first (behind the strokes) — a vertical gradient that's richest
  // just under the line and fades to transparent at the baseline.
  if (areaGen) {
    for (const { series, points, alpha } of allSeries) {
      const top = minFinite(
        points.map((p) => p.y),
        plot.y,
      );
      ctx.beginPath();
      areaGen(
        points.map((p) => ({ x: p.x, y0: model.y.baseline, y1: p.y })),
        ctx,
      );
      ctx.globalAlpha = alpha;
      ctx.fillStyle = verticalFill(ctx, series.color, top, model.y.baseline, 0.26, 0.0);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = geometry.strokeWidth;

  for (const { series, points, alpha } of allSeries) {
    ctx.beginPath();
    lineGen(points, ctx);
    ctx.strokeStyle = series.color;
    ctx.globalAlpha = alpha;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Point markers.
  if (geometry.showPoints) {
    for (const { series, markers, alpha } of allSeries) {
      ctx.fillStyle = series.color;
      ctx.strokeStyle = tokens.color.background;
      ctx.lineWidth = geometry.markerSW;
      ctx.globalAlpha = alpha;
      for (const p of markers) {
        if (Number.isNaN(p.x) || Number.isNaN(p.y)) continue;
        ctx.beginPath();
        ctx.arc(p.x, p.y, geometry.markerR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  for (const { series, mode, matchPoints } of allSeries) {
    if (mode !== 'partial') continue;
    ctx.fillStyle = series.color;
    ctx.strokeStyle = tokens.color.background;
    ctx.lineWidth = geometry.markerSW;
    ctx.globalAlpha = 1;
    for (const p of matchPoints) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, geometry.markerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

export function drawLine(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('rows');
  const ctx = surface.marks.ctx;
  const spec = model.spec as LineSpec;
  const curve = resolveCurve(spec.curve);
  const lineGen = line({ curve });
  const areaGen = spec.area ? area({ curve }) : null;
  const allSeries = buildAllSeries(model, spec);

  // Adaptive geometry: line weight grows with plot size; markers grow with size
  // but shrink as points get denser, so the same spec reads well at any extent.
  const geometry = lineGeometry(model, allSeries);
  recordLineEvidence(surface, model, spec, allSeries, geometry);

  ctx.save();
  clipPlot(ctx, model);

  if (model.sketch) {
    drawLineSketch(
      ctx,
      model,
      allSeries,
      new RoughPen(ctx, model.sketch),
      Boolean(areaGen),
      geometry.showPoints,
      geometry.strokeWidth,
      geometry.markerR,
      geometry.markerSW,
    );
    ctx.restore();
    return;
  }

  drawLineNormal(ctx, model, allSeries, geometry, lineGen, areaGen);
  ctx.restore();
}
