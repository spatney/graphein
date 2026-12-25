/**
 * Cartesian hit-testing.
 *
 * Builds an `InteractionModel` from a resolved `CartesianModel`:
 *   - line / area / bar / point-x  → shared-x "index" hover (crosshair + one
 *     tooltip row per series at the focused x).
 *   - scatter (quantitative x)      → nearest-point hover (focus ring).
 *
 * Hovers focus what's under the pointer — the hovered bar group, or the nearest
 * series of a multi-series line/area/scatter — by receding the rest of the plot
 * behind a veil, and glide their crosshair/markers between positions. All
 * highlight drawing targets the interaction canvas in CSS px; nothing here
 * mutates the marks layer, so hover never triggers a full redraw.
 */

import type { Datum, Rect } from '../types';
import type { CartesianModel } from '../runtime/cartesian';
import { barMarkRect } from '../charts/bar';
import { inPlot } from '../charts/pointMarkers';
import type { CartesianGeometry } from '../charts/geometry';
import { accessor, toKey } from '../util/data';
import { columnsOf, firstAtOrPast, rowAt, rowPixels, seriesPixels, type SeriesColumns, type SeriesPixels } from '../runtime/columns';
import { formatValue, inLocale } from '../format';
import { withAlpha } from '../color';
import type { Hover, HoverPaintState, HoverSteps, InteractionModel, TooltipRow } from './types';
import type { SelectionValue } from '../spec/selection';
import { lazy } from '../util/lazy';
import { FOCUS_VEIL, focusSubset, focusVeilColor, hoverFocusEnabled, paintFocusedGeometry, paintFocusVeil, type FocusTarget } from './focus';

const HIT_RADIUS = 26; // scatter nearest-point pickup radius (px)

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The focused marks a hover emphasizes, keyed so equal focus doesn't re-fade. */
interface HoverFocus {
  key: string;
  geometry: CartesianGeometry;
}

function resolveFocus(model: CartesianModel, target: FocusTarget | null): HoverFocus | null {
  if (!hoverFocusEnabled(model.spec)) return null;
  const geometry = focusSubset(model.geometry, target);
  return geometry && target ? { key: `${target.category ?? ''}\u0001${target.series ?? ''}`, geometry } : null;
}

/**
 * Recede the plot and repaint the focused marks, cross-fading from the previous
 * hover's focus while gliding so emphasis moves with the pointer.
 */
function paintFocus(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  focus: HoverFocus | null,
  previous: HoverFocus | null | undefined,
  state: HoverPaintState,
): void {
  if (!focus && !previous) return;
  paintFocusVeil(ctx, model.plot, focusVeilColor(model), FOCUS_VEIL * state.focus);
  const crossfade = previous && previous.key !== focus?.key && state.glide < 1;
  if (crossfade) paintFocusedGeometry(ctx, model, previous.geometry, 1 - state.glide);
  if (focus) paintFocusedGeometry(ctx, model, focus.geometry, crossfade ? state.glide : 1);
}

export function tooltipEnabled(spec: { tooltip?: unknown }): boolean {
  const tt = spec.tooltip;
  return tt !== false && !(tt && typeof tt === 'object' && (tt as { show?: unknown }).show === false);
}

/**
 * What the runtime adds to every renderer's model: hovering answers in the chart's
 * locale, or shows nothing with `tooltip: false` (clicks and legend toggles keep working).
 */
export function finishInteraction(spec: { tooltip?: unknown }, model: InteractionModel | null): InteractionModel | null {
  return model && { ...model, hitTest: tooltipEnabled(spec) ? inLocale(model.hitTest) : () => null };
}

export function buildCartesianInteraction(model: CartesianModel): InteractionModel | null {
  const scatter = model.spec.type === 'scatter';
  if (!hasHoverTarget(model, scatter)) {
    return model.legendHits?.length
      ? { region: model.plot, hitTest: () => null, legendHits: model.legendHits }
      : null;
  }
  const interaction = scatter ? scatterInteraction(model) : indexInteraction(model);
  interaction.legendHits = model.legendHits;
  return interaction;
}

/** Whether any row can be hovered; stops at the first one. */
function hasHoverTarget(model: CartesianModel, needsValue: boolean): boolean {
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? model.spec.encoding.y.field);
  return model.series.some((series) =>
    series.rows.some((row) => model.x.pixel(readX(row)) != null && (!needsValue || !Number.isNaN(model.y.pixel(readY(row))))),
  );
}


function inside(r: Rect, px: number, py: number, pad = 0): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.width + pad &&
    py >= r.y - pad &&
    py <= r.y + r.height + pad
  );
}

/* ------------------------------------------------------------------ */
/* Shared-x index hover (line / area / bar / point)                    */
/* ------------------------------------------------------------------ */

interface Stop {
  key: string;
  value: unknown;
  px: number;
}

interface SeriesLookup {
  key: string;
  label: string;
  color: string;
  seriesValue: unknown;
  rows: readonly Datum[];
  columns: SeriesColumns;
  /** Row positions in x order, for binary search. */
  pixels: SeriesPixels;
}

interface IndexContext {
  model: CartesianModel;
  xField: string;
  yField: string;
  xFormat: string | undefined;
  band: boolean;
  horizontal: boolean;
  showDots: boolean;
  lookups: SeriesLookup[];
  multi: boolean;
  /** The distinct x position nearest to a category-axis pixel. */
  nearestStop(px: number): Stop | undefined;
  /** The row a series plots at a stop, or undefined when it has no value there. */
  rowAtStop(lookup: SeriesLookup, stop: Stop): number | undefined;
}

/** What a mark's color measures, for charts that shade by a value. */
function colorRow({ measureColors }: CartesianModel, row: Datum): TooltipRow | undefined {
  const value = measureColors?.textOf(row);
  return measureColors && value != null ? { swatch: measureColors.colorOf(row), label: measureColors.title, value } : undefined;
}

/** A row's value as the tooltip states it, with its share, range or uncertainty when it has one. */
function valueText({ raw, y, y2, lo, hi }: SeriesColumns, row: number, format: string | undefined): string {
  const text = (value: number): string => formatValue(value, format);
  const span = (a: number, b: number): string => `${text(Math.min(a, b))} \u2013 ${text(Math.max(a, b))}`;
  if (raw) return format?.includes('%') ? text(y[row]) : `${text(raw[row])} (${formatValue(y[row], '.0%')})`;
  if (y2) return Number.isNaN(y2[row]) ? text(y[row]) : span(y[row], y2[row]);
  if (lo && hi && !Number.isNaN(lo[row]) && !Number.isNaN(hi[row])) return `${text(y[row])} (${span(lo[row], hi[row])})`;
  return text(y[row]);
}

function buildIndexContext(model: CartesianModel): IndexContext {
  const { x, y, series } = model;
  const xField = x.field;
  const yField = y.field ?? model.spec.encoding.y.field;
  const readX = accessor(xField);
  const band = x.kind === 'band';
  const lookups = series.map((s): SeriesLookup => ({
    key: s.key,
    label: s.label,
    color: s.color,
    seriesValue: s.value,
    rows: s.rows,
    columns: columnsOf(model, s),
    pixels: seriesPixels(model, s),
  }));

  // A narrowed domain leaves rows outside the plot, where nothing is drawn to hover.
  const { plot } = model;
  const [from, to] = model.orientation === 'horizontal' ? [plot.y, plot.y + plot.height] : [plot.x, plot.x + plot.width];
  const nearestStop = (px: number): Stop | undefined => {
    let best = NaN;
    let bestDist = Infinity;
    for (const { pixels } of lookups) {
      const at = firstAtOrPast(pixels, px);
      for (let k = Math.max(0, at - 1); k <= at && k < pixels.count; k++) {
        if (pixels.x[k] < from - 0.5 || pixels.x[k] > to + 0.5) continue;
        const dist = Math.abs(pixels.x[k] - px);
        // Equidistant stops resolve to the left one.
        if (dist < bestDist || (dist === bestDist && pixels.x[k] < best)) {
          bestDist = dist;
          best = pixels.x[k];
        }
      }
    }
    for (const { pixels, rows } of lookups) {
      const k = firstAtOrPast(pixels, best);
      if (k >= pixels.count || pixels.x[k] !== best) continue;
      const value = readX(rows[rowAt(pixels, k)]);
      return { key: toKey(value), value, px: best };
    }
    return undefined;
  };

  const rowAtStop = ({ pixels, rows, columns }: SeriesLookup, stop: Stop): number | undefined => {
    let found: number | undefined;
    for (let k = firstAtOrPast(pixels, stop.px); k < pixels.count && pixels.x[k] === stop.px; k++) {
      const row = rowAt(pixels, k);
      // Repeated x values: the last row wins, as it paints on top.
      if (!Number.isNaN(columns.y[row]) && toKey(readX(rows[row])) === stop.key) found = row;
    }
    return found;
  };

  return {
    model,
    xField,
    yField,
    xFormat: model.spec.encoding.x?.format,
    band,
    horizontal: model.orientation === 'horizontal',
    showDots: !model.stacked && !band,
    lookups,
    multi: series.length > 1,
    nearestStop,
    rowAtStop,
  };
}

function indexInteraction(model: CartesianModel): InteractionModel {
  // Most frames of an animating or resizing chart are never hovered.
  const context = lazy(() => buildIndexContext(model));
  return {
    region: model.plot,
    hitTest: indexHitTest(model, context),
    pick: indexPick(model, context),
    steps: () => indexSteps(context()),
  };
}

/** Steps a keyboard takes through a long series; more would be endless, fewer would skip its shape. */
const MAX_STEPS = 200;

/** One step per x, listing each series' mark there from top to bottom. */
function indexSteps(ctx: IndexContext): HoverSteps {
  const { model, lookups, horizontal } = ctx;
  const { plot } = model;
  const [from, to] = horizontal ? [plot.y, plot.y + plot.height] : [plot.x, plot.x + plot.width];
  const xs = new Set<number>();
  for (const { pixels } of lookups) {
    for (let k = 0; k < pixels.count; k++) if (pixels.x[k] >= from - 0.5 && pixels.x[k] <= to + 0.5) xs.add(pixels.x[k]);
  }
  const all = [...xs].sort((a, b) => a - b);
  const skip = Math.max(1, Math.ceil(all.length / MAX_STEPS));
  return all
    .filter((_, i) => i % skip === 0)
    .flatMap((px) => {
      const stop = ctx.nearestStop(px);
      const marks = stop ? markCenters(ctx, stop) : [];
      return marks.length ? [marks.sort((a, b) => a.y - b.y || a.x - b.x)] : [];
    });
}

/** The middle of each mark drawn at a stop. */
function markCenters({ model, lookups, horizontal, rowAtStop }: IndexContext, stop: Stop): Array<{ x: number; y: number }> {
  const { geometry } = model;
  if (geometry?.kind === 'bar') {
    return geometry.marks
      .filter((mark) => mark.category === stop.key)
      .map((mark) => model.project(mark.catStart + mark.catThick / 2, (mark.base + mark.end) / 2));
  }
  if (geometry?.kind === 'area' && geometry.stacked) {
    return geometry.bands.flatMap(({ points }) => {
      const point = points.find((p) => p.x === stop.px && Number.isFinite(p.y1));
      return point ? [{ x: point.x, y: (point.y0 + point.y1) / 2 }] : [];
    });
  }
  return lookups.flatMap((lookup) => {
    const row = rowAtStop(lookup, stop);
    if (row === undefined) return [];
    const at = model.project(stop.px, model.y.scale.map(lookup.columns.y[row]));
    // A value beyond the axis is still part of the step; reach it from inside the plot.
    const { plot } = model;
    return [horizontal ? at : { x: at.x, y: Math.min(plot.y + plot.height, Math.max(plot.y, at.y)) }];
  });
}

interface IndexDot {
  key: string;
  py: number;
  color: string;
}

/** What an index hover last painted, so the next hover can glide from it. */
interface IndexFrame {
  focus: HoverFocus | null;
  px: number;
  dots: Map<string, number>;
}

const INDEX_FRAMES = new WeakMap<Hover, IndexFrame>();

/** Distance from `v` to the span between `a` and `b` (0 inside it). */
function spanDistance(v: number, a: number, b: number): number {
  return Math.max(0, Math.min(a, b) - v, v - Math.max(a, b));
}

/**
 * The series whose drawn mark is under (or, failing that, nearest to) the
 * pointer at a stop. Grouped bars sit side by side and stacked marks are offset
 * by what lies beneath them, so a series' raw value says nothing about where
 * its mark is; only the painted geometry does.
 */
function drawnSeriesAt(geometry: CartesianGeometry | undefined, stop: Stop, px: number, py: number): string | undefined {
  let found: string | undefined;
  let bestDist = Infinity;
  const consider = (series: string, distance: number): void => {
    // Marks later in paint order are on top.
    if (distance > bestDist) return;
    bestDist = distance;
    found = series;
  };
  if (geometry?.kind === 'bar') {
    for (const mark of geometry.marks) {
      if (mark.category !== stop.key) continue;
      const rect = barMarkRect(geometry, mark);
      if (!rect) continue;
      consider(
        mark.seriesKey,
        Math.hypot(spanDistance(px, rect.x, rect.x + rect.width), spanDistance(py, rect.y, rect.y + rect.height)),
      );
    }
  } else if (geometry?.kind === 'area' && geometry.stacked) {
    for (const band of geometry.bands) {
      let nearest: { x: number; y0: number; y1: number } | undefined;
      for (const p of band.points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y1)) continue;
        if (!nearest || Math.abs(p.x - stop.px) < Math.abs(nearest.x - stop.px)) nearest = p;
      }
      if (nearest) consider(band.series.key, spanDistance(py, nearest.y0, nearest.y1));
    }
  }
  return found;
}

function indexHitTest(model: CartesianModel, context: () => IndexContext): (px: number, py: number) => Hover | null {
  return (px, py) => {
    const { plot, y } = model;
    if (!inside(plot, px, py, 6)) return null;
    const ctx = context();
    const { yField, xFormat, horizontal, showDots, lookups, multi } = ctx;
    const { title, format } = model.spec.encoding.y;
    const best = ctx.nearestStop(horizontal ? py : px);
    if (!best) return null;
    const rows: TooltipRow[] = [];
    const rowKeys: string[] = [];
    const dots: IndexDot[] = [];
    let nearestDy = Infinity;
    let nearestIdx = -1;
    let nearestKey: string | undefined;

    for (const lk of lookups) {
      const row = ctx.rowAtStop(lk, best);
      if (row === undefined) continue;
      const dotY = y.scale.map(lk.columns.y[row]);
      if (showDots) {
        const dy = Math.abs(dotY - py);
        if (dy < nearestDy) {
          nearestDy = dy;
          nearestIdx = dots.length;
          nearestKey = lk.key;
        }
        dots.push({ key: lk.key, py: dotY, color: lk.color });
      }
      rowKeys.push(lk.key);
      const shade = colorRow(model, lk.rows[row]);
      rows.push({
        ...(shade ? {} : { swatch: lk.color }),
        label: multi ? lk.label : (title ?? yField),
        value: valueText(lk.columns, row, format),
      });
      if (shade) rows.push(shade);
    }

    if (rows.length === 0) return null;
    // The tooltip's strong row is the series a click here would select.
    const activeSeries = multi ? (nearestKey ?? drawnSeriesAt(model.geometry, best, px, py)) : undefined;
    const activeRow = multi ? rowKeys.indexOf(activeSeries ?? '\u0000') : nearestIdx;
    if (activeRow >= 0) rows[activeRow].strong = true;

    // Bars focus their whole category; multi-series lines/areas focus the series
    // nearest the pointer (or, when stacked, the band under it).
    const focusSeries = ctx.band ? undefined : activeSeries;
    const target: FocusTarget | null = ctx.band ? { category: best.key } : focusSeries != null ? { series: focusSeries } : null;
    const anchorY = showDots && nearestIdx >= 0 ? dots[nearestIdx].py : py;

    const hover: Hover = {
      key: activeSeries != null ? `${best.key}\u0001${activeSeries}` : best.key,
      anchorX: horizontal ? px : best.px,
      anchorY: horizontal ? best.px : anchorY,
      content: { title: formatValue(best.value, xFormat), rows },
      paint: (canvasCtx, state) => paintIndexHover(ctx, hover, best, dots, nearestIdx, target, canvasCtx, state),
    };
    hover.draw = (canvasCtx) => paintIndexHover(ctx, hover, best, dots, nearestIdx, target, canvasCtx, { focus: 1, glide: 1 });
    return hover;
  };
}

function paintIndexHover(
  state: IndexContext,
  hover: Hover,
  best: Stop,
  dots: IndexDot[],
  nearestIdx: number,
  target: FocusTarget | null,
  ctx: CanvasRenderingContext2D,
  paint: HoverPaintState,
): void {
  const { model, band, horizontal } = state;
  const { plot, x } = model;
  let frame = INDEX_FRAMES.get(hover);
  if (!frame) {
    frame = { focus: null, px: best.px, dots: new Map() };
    INDEX_FRAMES.set(hover, frame);
  }
  // Resolve focus from the current geometry each paint, so a hover that began
  // mid-entrance or mid-morph settles onto the finished marks.
  frame.focus = resolveFocus(model, target);
  const prev = paint.from ? INDEX_FRAMES.get(paint.from) : undefined;
  paintFocus(ctx, model, frame.focus, prev?.focus, paint);

  const pos = prev ? lerp(prev.px, best.px, paint.glide) : best.px;
  frame.px = pos;
  ctx.save();
  ctx.globalAlpha = paint.focus;
  // Crosshair / category band (focused bars already carry the emphasis).
  if (band) {
    if (!frame.focus) {
      const half = x.bandwidth / 2;
      ctx.fillStyle = withAlpha(model.tokens.color.text, 0.06);
      if (horizontal) ctx.fillRect(plot.x, pos - half, plot.width, x.bandwidth);
      else ctx.fillRect(pos - half, plot.y, x.bandwidth, plot.height);
    }
  } else {
    ctx.strokeStyle = withAlpha(model.tokens.color.text, 0.28);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(pos) + 0.5, plot.y);
    ctx.lineTo(Math.round(pos) + 0.5, plot.y + plot.height);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Focus dots glide with their series.
  for (let i = 0; i < dots.length; i++) {
    const dot = dots[i];
    const fromY = prev?.dots.get(dot.key);
    const dotY = fromY != null ? lerp(fromY, dot.py, paint.glide) : dot.py;
    frame.dots.set(dot.key, dotY);
    drawIndexDot(ctx, model, pos, dotY, dot.color, i === nearestIdx);
  }
  ctx.restore();
}

function drawIndexDot(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  px: number,
  py: number,
  color: string,
  strong: boolean,
): void {
  ctx.beginPath();
  ctx.fillStyle = model.tokens.color.background;
  ctx.arc(px, py, strong ? 6 : 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.arc(px, py, strong ? 4 : 3, 0, Math.PI * 2);
  ctx.fill();
}

function indexPick(model: CartesianModel, context: () => IndexContext): (px: number, py: number) => SelectionValue | null {
  return (px, py) => {
    if (!inside(model.plot, px, py, 6)) return null;
    const ctx = context();
    const { xField, horizontal, lookups } = ctx;
    const best = ctx.nearestStop(horizontal ? py : px);
    if (!best) return null;
    if (model.seriesField) {
      const drawn = drawnSeriesAt(model.geometry, best, px, py);
      let nearest = lookups.find((lk) => lk.key === drawn);
      let bestDist = nearest ? -1 : Infinity;
      const valuePx = horizontal ? px : py;
      for (const lk of lookups) {
        const row = ctx.rowAtStop(lk, best);
        if (row === undefined) continue;
        const d = Math.abs(model.y.scale.map(lk.columns.y[row]) - valuePx);
        if (d < bestDist) {
          bestDist = d;
          nearest = lk;
        }
      }
      if (nearest) {
        return { kind: 'point', fields: [xField, model.seriesField], tuples: [[best.value, nearest.seriesValue]] };
      }
    }
    return { kind: 'point', fields: [xField], tuples: [[best.value]] };
  };
}
/* ------------------------------------------------------------------ */
/* Scatter nearest-point hover                                         */
/* ------------------------------------------------------------------ */

/** The hovered observation, resolved from its row on demand. */
interface ScatterPoint {
  px: number;
  py: number;
  color: string;
  seriesKey: string;
  seriesLabel: string;
  seriesValue: unknown;
  row: Datum;
  /** The series' parsed values, and this observation's place in them. */
  columns: SeriesColumns;
  index: number;
  xVal: unknown;
  yVal: unknown;
  sizeVal?: unknown;
}

interface ScatterState {
  model: CartesianModel;
  xField: string;
  yField: string;
  sizeField?: string;
  xFormat?: string;
  yFormat?: string;
  sizeFormat?: string;
  multi: boolean;
  /** Points that can be hovered. */
  count: number;
  pointAt(index: number): ScatterPoint;
  nearest(px: number, py: number): number;
}

/**
 * Bucket points into a grid of pickup-radius cells, stored as flat arrays: the
 * items of cell `c` are `items[starts[c] … starts[c + 1]]`, in ascending order.
 * Points too far outside the plot to be picked up are left out.
 */
function pointGrid(xs: Float64Array, ys: Float64Array, plot: Rect) {
  const reach = HIT_RADIUS * 2;
  const x0 = plot.x - reach;
  const y0 = plot.y - reach;
  const cols = Math.ceil((plot.width + reach * 2) / HIT_RADIUS) + 1;
  const rows = Math.ceil((plot.height + reach * 2) / HIT_RADIUS) + 1;
  const cellOf = (i: number): number => {
    const col = Math.floor((xs[i] - x0) / HIT_RADIUS);
    const row = Math.floor((ys[i] - y0) / HIT_RADIUS);
    return col >= 0 && row >= 0 && col < cols && row < rows ? row * cols + col : -1;
  };
  const starts = new Uint32Array(cols * rows + 1);
  for (let i = 0; i < xs.length; i++) {
    const cell = cellOf(i);
    if (cell >= 0) starts[cell + 1]++;
  }
  for (let c = 0; c < cols * rows; c++) starts[c + 1] += starts[c];
  const items = new Uint32Array(starts[cols * rows]);
  const next = starts.slice();
  for (let i = 0; i < xs.length; i++) {
    const cell = cellOf(i);
    if (cell >= 0) items[next[cell]++] = i;
  }
  return { x0, y0, cols, rows, starts, items };
}

function buildScatterState(model: CartesianModel): ScatterState {
  const { plot, x, y, series } = model;
  const xField = x.field;
  const yField = y.field ?? model.spec.encoding.y.field;
  const readX = accessor(xField);
  const readY = accessor(yField);
  const sizeField = model.spec.encoding.size?.field;
  const readSize = sizeField ? accessor(sizeField) : null;

  // Points are numbered across series in draw order, skipping unplaceable rows.
  const total = series.reduce((n, s) => n + s.rows.length, 0);
  const seriesOf = new Uint32Array(total);
  const rowOf = new Uint32Array(total);
  const allX = new Float64Array(total);
  const allY = new Float64Array(total);
  let count = 0;
  series.forEach((s, seriesIndex) => {
    const pixels = rowPixels(model, s);
    for (let i = 0; i < pixels.x.length; i++) {
      // Rows a narrowed domain leaves outside the plot are not drawn, so they can't be hovered.
      if (!inPlot(plot, pixels.x[i], pixels.y[i])) continue;
      seriesOf[count] = seriesIndex;
      rowOf[count] = i;
      allX[count] = pixels.x[i];
      allY[count++] = pixels.y[i];
    }
  });
  const xs = allX.subarray(0, count);
  const ys = allY.subarray(0, count);
  const grid = pointGrid(xs, ys, plot);

  const nearest = (px: number, py: number): number => {
    if (!inside(plot, px, py, HIT_RADIUS)) return -1;
    let best = -1;
    let bestSq = HIT_RADIUS * HIT_RADIUS;
    const col = Math.floor((px - grid.x0) / HIT_RADIUS);
    const row = Math.floor((py - grid.y0) / HIT_RADIUS);
    for (let r = Math.max(0, row - 1); r <= Math.min(grid.rows - 1, row + 1); r++) {
      for (let c = Math.max(0, col - 1); c <= Math.min(grid.cols - 1, col + 1); c++) {
        const cell = r * grid.cols + c;
        for (let k = grid.starts[cell]; k < grid.starts[cell + 1]; k++) {
          const i = grid.items[k];
          const dx = xs[i] - px;
          const dy = ys[i] - py;
          const sq = dx * dx + dy * dy;
          // Coincident points resolve to the one painted last (on top).
          if (sq < bestSq || (sq === bestSq && i > best)) {
            bestSq = sq;
            best = i;
          }
        }
      }
    }
    return best;
  };

  const pointAt = (i: number): ScatterPoint => {
    const s = series[seriesOf[i]];
    const row = s.rows[rowOf[i]];
    return {
      px: xs[i],
      py: ys[i],
      color: s.color,
      seriesKey: s.key,
      seriesLabel: s.label,
      seriesValue: s.value,
      row,
      columns: columnsOf(model, s),
      index: rowOf[i],
      xVal: readX(row),
      yVal: readY(row),
      sizeVal: readSize ? readSize(row) : undefined,
    };
  };

  return {
    model,
    xField,
    yField,
    sizeField,
    xFormat: model.spec.encoding.x?.format,
    yFormat: model.spec.encoding.y?.format,
    sizeFormat: model.spec.encoding.size?.format,
    multi: series.length > 1,
    count,
    pointAt,
    nearest,
  };
}

function scatterInteraction(model: CartesianModel): InteractionModel {
  const state = lazy(() => buildScatterState(model));
  return {
    region: model.plot,
    hitTest: scatterHitTest(state),
    pick: scatterPick(state),
    steps: () => {
      const { count, pointAt } = state();
      const skip = Math.max(1, Math.ceil(count / MAX_STEPS));
      const points = Array.from({ length: Math.ceil(count / skip) }, (_, i) => pointAt(i * skip));
      return points.sort((a, b) => a.px - b.px || a.py - b.py).map(({ px, py }) => [{ x: px, y: py }]);
    },
  };
}

/** What a scatter hover last painted, so the next hover can glide from it. */
interface ScatterFrame {
  focus: HoverFocus | null;
  x: number;
  y: number;
}

const SCATTER_FRAMES = new WeakMap<Hover, ScatterFrame>();

function scatterHitTest(state: () => ScatterState): (px: number, py: number) => Hover | null {
  return (px, py) => {
    const { model, xField, yField, sizeField, xFormat, yFormat, sizeFormat, multi, pointAt, nearest } = state();
    const best = nearest(px, py);
    if (best < 0) return null;
    const p = pointAt(best);
    // A label column says which observation this is, which is what a reader hovers to find out.
    const { label } = model.spec.encoding;
    const name = label ? formatValue(accessor(label.field)(p.row), label.format) : '';
    const shade = colorRow(model, p.row);
    const rows: TooltipRow[] = [
      { ...(shade ? {} : { swatch: p.color }), label: model.spec.encoding.x?.title ?? xField, value: formatValue(p.xVal, xFormat) },
      { label: model.spec.encoding.y.title ?? yField, value: valueText(p.columns, p.index, yFormat) },
    ];
    if (sizeField && p.sizeVal != null) {
      rows.push({
        label: model.spec.encoding.size?.title ?? sizeField,
        value: formatValue(p.sizeVal, sizeFormat),
        muted: true,
      });
    }
    if (shade) rows.push(shade);

    // Multi-series scatters focus the hovered point's series.
    const target: FocusTarget | null = multi ? { series: p.seriesKey } : null;
    const hover: Hover = {
      key: `${best}`,
      anchorX: p.px,
      anchorY: p.py,
      content: { title: name ? (multi ? `${name} (${p.seriesLabel})` : name) : multi ? p.seriesLabel : undefined, rows },
      paint: (ctx, paint) => paintScatterHover(model, hover, p, target, ctx, paint),
    };
    hover.draw = (ctx) => paintScatterHover(model, hover, p, target, ctx, { focus: 1, glide: 1 });
    return hover;
  };
}

function paintScatterHover(
  model: CartesianModel,
  hover: Hover,
  p: ScatterPoint,
  target: FocusTarget | null,
  ctx: CanvasRenderingContext2D,
  paint: HoverPaintState,
): void {
  let frame = SCATTER_FRAMES.get(hover);
  if (!frame) {
    frame = { focus: null, x: p.px, y: p.py };
    SCATTER_FRAMES.set(hover, frame);
  }
  frame.focus = resolveFocus(model, target);
  const prev = paint.from ? SCATTER_FRAMES.get(paint.from) : undefined;
  paintFocus(ctx, model, frame.focus, prev?.focus, paint);
  const cx = prev ? lerp(prev.x, p.px, paint.glide) : p.px;
  const cy = prev ? lerp(prev.y, p.py, paint.glide) : p.py;
  frame.x = cx;
  frame.y = cy;
  // The focus ring tightens onto the point as it fades in.
  const radius = 8 + 4 * (1 - paint.focus);
  ctx.save();
  ctx.globalAlpha = paint.focus;
  ctx.beginPath();
  ctx.strokeStyle = model.tokens.color.background;
  ctx.lineWidth = 3;
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.strokeStyle = p.color;
  ctx.lineWidth = 2;
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function scatterPick(state: () => ScatterState): (px: number, py: number) => SelectionValue | null {
  return (px, py) => {
    const { model, xField, yField, pointAt, nearest } = state();
    const best = nearest(px, py);
    if (best < 0) return null;
    const p = pointAt(best);
    if (model.seriesField) {
      return { kind: 'point', fields: [model.seriesField], tuples: [[p.seriesValue]] };
    }
    return { kind: 'point', fields: [xField, yField], tuples: [[p.xVal, p.yVal]] };
  };
}
