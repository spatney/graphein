/**
 * Area chart. Three modes:
 *   - overlapping (default): each series filled from the zero baseline with a
 *     translucent fill + opaque top stroke, so overlaps stay legible.
 *   - stacked (`stack: true` or `'normalize'`): series are accumulated per x
 *     value; each band spans from the running total below it to the new total,
 *     with mostly-opaque fills for a clean stacked look.
 *   - ranged (`encoding.y2`): each band fills between its two values.
 *
 * Consumes the prebuilt `CartesianModel` (x/y scales, resolved series, baseline).
 */

import type { Surface } from '../render/surface';
import type { AreaSpec } from '../spec/types';
import { accessor, toKey } from '../util/data';
import { area, line, type AreaPoint } from '../shape';
import { decimateIndices, GAP_INDEX } from '../decimate';
import { columnsOf, recordRows, rowAt, seriesPixels, visibleEntries, type SeriesPixels } from '../runtime/columns';
import { withAlpha } from '../color';
import { resolveCurve, type CartesianModel, type ResolvedSeries } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import type { Point } from '../types';
import { maxFinite, minFinite, verticalFill } from './fill';
import { drawEmphasized, emphasizeSeries, type SeriesEmphasis } from './emphasis';
import { isolatedPoints, lineStrokeWidth, markerRadius, markerStroke } from '../render/metrics';
import { recordRuns } from '../render/evidence';
import { clipMarkers, drawMatchedPointMarkers, drawSeriesMarkers } from './pointMarkers';
import { plotBudget, vertexKey } from './line';

/** Longest single-band point run — drives density-aware marker sizing. */
function maxBandLength(bands: BandPoints[]): number {
  let n = 0;
  for (const b of bands) {
    let finite = 0;
    for (const p of b.points) if (!Number.isNaN(p.x) && !Number.isNaN(p.y1)) finite++;
    if (finite > n) n = finite;
  }
  return n;
}

/** A band vertex that remembers which datum it came from: its x key and row index. */
export type KeyedAreaPoint = AreaPoint & { key?: string; row?: number };

export interface BandPoints extends SeriesEmphasis {
  series: ResolvedSeries;
  points: KeyedAreaPoint[];
  markers: AreaPoint[];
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
  /** Bands fill between `y` and `y2`, so both edges are data. */
  ranged?: boolean;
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

/** A series' band edges in pixels, aligned to its {@link SeriesPixels} entries. */
export interface BandEdges {
  pixels: SeriesPixels;
  y0: Float64Array;
  y1: Float64Array;
}

/** Overlapping mode: every band rises from the zero baseline. */
function baselineEdges(model: CartesianModel): BandEdges[] {
  return model.series.map((series) => {
    const pixels = seriesPixels(model, series);
    return { pixels, y0: new Float64Array(pixels.count).fill(model.y.baseline), y1: pixels.y };
  });
}

/** Ranged mode: bands run between the `y` and `y2` columns, and break where either is missing. */
function rangedEdges(model: CartesianModel): BandEdges[] {
  return model.series.map((series) => {
    const pixels = seriesPixels(model, series);
    const { y2 } = columnsOf(model, series);
    const y0 = new Float64Array(pixels.count);
    for (let k = 0; k < y0.length; k++) y0[k] = y2 ? model.y.scale.map(y2[rowAt(pixels, k)]) : NaN;
    return { pixels, y0, y1: pixels.y.map((y, k) => (Number.isNaN(y0[k]) ? NaN : y)) };
  });
}

/** Stands for a row in the entries a stack adds where a series has none. */
const NO_ROW = 0xffffffff;

/** The entries of a series in a stack, and which of the stack's places each is at (null: entry `k` is at place `k`). */
interface StackedPixels {
  pixels: SeriesPixels;
  at: Uint32Array | null;
}

/** Line the series of a stack up, so that each has an entry wherever a band next to it could bend. */
function alignStack(stack: readonly SeriesPixels[]): { places: number; aligned: StackedPixels[] } {
  const [first] = stack;
  const fits = ({ count, x }: SeriesPixels): boolean => {
    if (count !== first.count) return false;
    for (let k = 0; k < count; k++) if (x[k] !== first.x[k] || (k > 0 && x[k] === x[k - 1])) return false;
    return true;
  };
  if (stack.every(fits)) return { places: first?.count ?? 0, aligned: stack.map((pixels) => ({ pixels, at: null })) };
  const found = new Set<number>();
  for (const { count, x } of stack) for (let k = 0; k < count; k++) found.add(x[k]);
  const places = Float64Array.from(found).sort();
  return { places: places.length, aligned: stack.map((pixels) => closeGaps(pixels, places)) };
}

/**
 * A series' entries plus one at each place it has no row for, up to the ones just
 * before and after it. It adds nothing to the stack there, and without a vertex to say
 * so the bands around it would come apart.
 */
function closeGaps(pixels: SeriesPixels, places: Float64Array): StackedPixels {
  const { count, x } = pixels;
  if (count === 0) return { pixels, at: null };
  const from = Math.max(0, places.indexOf(x[0]) - 1);
  const to = Math.min(places.length - 1, places.lastIndexOf(x[count - 1]) + 1);
  const xs: number[] = [];
  const ys: number[] = [];
  const order: number[] = [];
  const at: number[] = [];
  const add = (place: number, y: number, row: number): void => {
    xs.push(places[place]);
    ys.push(y);
    order.push(row);
    at.push(place);
  };
  let k = 0;
  for (let place = from; place <= to; place++) {
    if (x[k] !== places[place]) add(place, NaN, NO_ROW);
    // Several rows can share a place.
    for (; k < count && x[k] === places[place]; k++) add(place, pixels.y[k], rowAt(pixels, k));
  }
  return {
    pixels: { count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), order: Uint32Array.from(order) },
    at: Uint32Array.from(at),
  };
}

/** Stacked mode: accumulate per x in value space; positives and negatives stack apart. */
function stackedEdges(model: CartesianModel): BandEdges[] {
  const { places, aligned } = alignStack(model.series.map((series) => seriesPixels(model, series)));
  const up = new Float64Array(places);
  const down = new Float64Array(places);
  return model.series.map((series, i) => {
    const { pixels, at } = aligned[i];
    const values = columnsOf(model, series).y;
    const y0 = new Float64Array(pixels.count);
    const y1 = new Float64Array(pixels.count);
    let below = false;
    for (let k = 0; k < pixels.count; k++) {
      const row = rowAt(pixels, k);
      const value = row === NO_ROW ? 0 : values[row];
      const missing = Number.isNaN(value);
      if (!missing && value !== 0) below = value < 0;
      const totals = below && !missing ? down : up;
      const place = at ? at[k] : k;
      const base = totals[place];
      const top = totals[place] = base + (missing ? 0 : value);
      y0[k] = model.y.scale.map(base);
      y1[k] = missing ? NaN : model.y.scale.map(top);
    }
    return { pixels, y0, y1 };
  });
}

/** The part of a band's edges that shapes what the plot shows (see {@link visibleEntries}). */
function visibleEdges(model: CartesianModel, edges: BandEdges): BandEdges {
  const { pixels, y0, y1 } = edges;
  const [start, end] = visibleEntries(model, pixels);
  if (start === 0 && end === pixels.count) return edges;
  return {
    pixels: {
      count: end - start,
      x: pixels.x.subarray(start, end),
      y: pixels.y.subarray(start, end),
      order: pixels.order?.subarray(start, end) ?? Uint32Array.from({ length: end - start }, (_, k) => start + k),
    },
    y0: y0.subarray(start, end),
    y1: y1.subarray(start, end),
  };
}

/**
 * Entries to draw for bands that share every x sample, or null when they don't
 * (or already fit). Stacked edges only stay aligned if all bands keep the same
 * samples, so one set is chosen for the whole stack from its outline. Samples
 * where a single band is missing always stay, or it would bridge its gap.
 */
function sharedSamples(model: CartesianModel, bands: readonly BandEdges[], budget: number): number[] | null {
  const first = bands[0]?.pixels;
  if (!first || first.count <= budget * 2) return null;
  for (const { pixels } of bands) {
    if (pixels.count !== first.count) return null;
    for (let k = 0; k < first.count; k++) if (pixels.x[k] !== first.x[k]) return null;
  }

  const upper = new Float64Array(first.count).fill(NaN);
  const lower = new Float64Array(first.count).fill(NaN);
  const keep = new Set<number>();
  let below = false;
  let inGap = false;
  for (let k = 0; k < first.count; k++) {
    let missing = false;
    for (const { y1 } of bands) {
      const y = y1[k];
      if (Number.isNaN(y)) missing = true;
      else {
        if (!(y >= upper[k])) upper[k] = y;
        if (!(y <= lower[k])) lower[k] = y;
        if (y > model.y.baseline) below = true;
      }
    }
    const empty = Number.isNaN(upper[k]);
    if (missing && (!empty || !inGap)) keep.add(k);
    inGap = empty;
  }
  if (keep.size > budget) return null;
  for (const outline of below ? [upper, lower] : [upper]) {
    for (const k of decimateIndices(first.x, outline, first.count, budget * 2) ?? []) if (k !== GAP_INDEX) keep.add(k);
  }
  return [...keep].sort((a, b) => a - b);
}

/** Entries that keep the shape of both edges of a range, or null when all of them fit. */
export function bothEdgeSamples({ pixels, y0, y1 }: BandEdges, budget: number): number[] | null {
  const upper = decimateIndices(pixels.x, y1, pixels.count, budget);
  if (!upper) return null;
  const lower = decimateIndices(pixels.x, y0, pixels.count, budget) ?? [];
  const keep = new Set([...upper, ...lower].filter((k) => k !== GAP_INDEX));
  // One missing sample per gap keeps the band broken there.
  for (let k = 1; k < pixels.count; k++) if (Number.isNaN(y1[k]) && !Number.isNaN(y1[k - 1])) keep.add(k);
  return [...keep].sort((a, b) => a - b);
}

/** Build per-series area bands, reduced to roughly the vertices the plot can show. */
function buildBands(model: CartesianModel, stacked: boolean): BandPoints[] {
  const readX = accessor(model.x.field);
  const budget = plotBudget(model);
  const all = stacked ? stackedEdges(model) : model.ranged ? rangedEdges(model) : baselineEdges(model);
  const edges = all.map((edge) => visibleEdges(model, edge));
  const shared = stacked ? sharedSamples(model, edges, budget) : null;
  // Where a series has no row, its vertex goes by the x value the others have there.
  let xKeys: Map<number, string> | undefined;
  const keyAt = (x: number): string => {
    xKeys ??= new Map(model.series.flatMap((series) => {
      const pixels = seriesPixels(model, series);
      return Array.from({ length: pixels.count }, (_, k): [number, string] => [pixels.x[k], toKey(readX(series.rows[rowAt(pixels, k)]))]);
    }));
    return xKeys.get(x) ?? '';
  };

  return model.series.map((series, index) => {
    let usableRows = 0;
    const whole = all[index];
    for (let k = 0; k < whole.pixels.count; k++) if (Number.isFinite(whole.y1[k]) && Number.isFinite(whole.y0[k]) && rowAt(whole.pixels, k) !== NO_ROW) usableRows++;

    const { pixels, y0, y1 } = edges[index];
    const seen = new Map<string, number>();
    const vertex = (k: number): KeyedAreaPoint => {
      const row = rowAt(pixels, k);
      const at = { x: pixels.x[k], y0: y0[k], y1: y1[k] };
      return row === NO_ROW ? { ...at, key: vertexKey(seen, keyAt(at.x)) } : { ...at, key: vertexKey(seen, toKey(readX(series.rows[row]))), row };
    };
    const kept = stacked
      ? shared
      : model.ranged
        ? bothEdgeSamples(edges[index], budget)
        : decimateIndices(pixels.x, y1, pixels.count, budget);
    const points: KeyedAreaPoint[] = kept
      ? kept.map((k) => (k === GAP_INDEX ? { x: NaN, y0: NaN, y1: NaN } : vertex(k)))
      : Array.from({ length: pixels.count }, (_, k) => vertex(k));
    return {
      series,
      points,
      markers: areaMarkers(points),
      ...emphasizeSeries(model.emphasis, series, whole.pixels, whole.y1),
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
  // Both halves of a partly selected band restart the pen, so its strokes meet.
  const drawPart = (band: BandPoints, draw: (pen: RoughPen) => void): void =>
    drawEmphasized(ctx, model.plot, band, (alpha) => {
      const prev = ctx.globalAlpha;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      draw(band.spans.length ? new RoughPen(ctx, model.sketch!) : pen);
      if (alpha !== 1) ctx.globalAlpha = prev;
    });
  for (const band of bands) {
    drawPart(band, (own) => {
      let run: AreaPoint[] = [];
      const flush = (): void => {
        if (run.length >= 2) {
          const top: Point[] = run.map((p) => ({ x: p.x, y: p.y1 }));
          const bottom: Point[] = run.map((p) => ({ x: p.x, y: p.y0 })).reverse();
          own.polygon([...top, ...bottom], {
            fill: band.series.color,
            fillAlpha: stacked ? 0.85 : 0.5,
          });
        }
        run = [];
      };
      for (const p of band.points) {
        if (Number.isNaN(p.x) || Number.isNaN(p.y1)) flush();
        else run.push(p);
      }
      flush();
    });
  }

  for (const band of bands) {
    drawPart(band, (own) => {
      for (const edge of outlines(band.points, model.ranged)) own.trendStroke(edge, { stroke: band.series.color, strokeWidth });
    });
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
  recordRows(surface, model, represented, reduced);
}

/** The edges of a band that get a stroke: its top, and its bottom too when that is data. */
function outlines(points: readonly AreaPoint[], ranged?: boolean): Point[][] {
  const top = points.map((p) => ({ x: p.x, y: p.y1 }));
  return ranged ? [top, points.map((p) => ({ x: p.x, y: p.y0 }))] : [top];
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
  for (const band of bands) {
    const { series, points } = band;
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
    drawEmphasized(ctx, plot, band, (alpha) => {
      ctx.beginPath();
      areaGen(points, ctx);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = stacked
        ? verticalFill(ctx, series.color, top, bottom, 0.96, 0.74)
        : model.ranged
          ? withAlpha(series.color, 0.28)
          : verticalFill(ctx, series.color, top, bottom, 0.3, 0.02);
      ctx.fill();
      ctx.globalAlpha = 1;
    });
  }

  // Top edge strokes for crisp band separation.
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = geometry.strokeWidth;
  for (const band of bands) {
    drawEmphasized(ctx, plot, band, (alpha) => {
      ctx.beginPath();
      for (const edge of outlines(band.points, model.ranged)) lineGen(edge, ctx);
      ctx.strokeStyle = band.series.color;
      ctx.globalAlpha = (stacked ? 1 : 0.95) * alpha;
      ctx.stroke();
      ctx.globalAlpha = 1;
    });
  }

  if (!bands.some((band) => band.markers.length > 0 || band.matchPoints.length > 0)) return;
  ctx.restore();
  ctx.save();
  clipMarkers(ctx, plot, geometry);
  drawSeriesMarkers(ctx, tokens, bands, geometry, plot, (point) => ({ x: point.x, y: point.y1 }));
  drawMatchedPointMarkers(ctx, tokens, bands, geometry, plot);
}

/** Resolve every band's pixel vertices and adaptive metrics without drawing. */
export function layoutArea(model: CartesianModel): AreaGeometry {
  const stacked = model.stacked;
  // Painter's order: for stacked charts the topmost band must paint last so its
  // edge sits above neighbours; bottom-up matches the resolved series order.
  const bands = buildBands(model, stacked);
  // Adaptive: top-edge weight grows with plot size; markers scale with size and
  // density so overlapping areas read cleanly at any extent.
  return { kind: 'area', bands, metrics: areaMetrics(model, bands), stacked, ranged: model.ranged, baseline: model.y.baseline };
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
