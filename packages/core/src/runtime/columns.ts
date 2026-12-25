/**
 * Numeric columns behind a cartesian series.
 *
 * Domains, layout and hover all need every row's position. Parsing each series
 * once into typed arrays keeps a long one to a single pass over its rows, where
 * each consumer would otherwise build a string key, a Date and an object per row.
 * Columns and pixels belong to one model build, so they never outlive a frame.
 */

import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { accessor, groupBySeries, toKey, toNumber, toTime, type Series } from '../util/data';
import type { CartesianModel, ResolvedSeries, XKind } from './cartesian';

/** A series' parsed values, aligned to its rows. NaN marks a missing or unusable value. */
export interface SeriesColumns {
  /** Continuous x (numbers or epoch ms); absent on categorical axes. */
  x?: Float64Array;
  /** What the value axis plots: the y column, or each value's share of its stack when normalized. */
  y: Float64Array;
  /** The y column itself, kept when `y` holds shares. */
  raw?: Float64Array;
  /** The other end of a range mark (`encoding.y2`). */
  y2?: Float64Array;
  /** Uncertainty bounds (`encoding.yMin` / `encoding.yMax`). */
  lo?: Float64Array;
  hi?: Float64Array;
}

/** The fields a cartesian chart plots, by channel. */
export interface PlottedFields {
  x: string;
  y: string;
  y2?: string;
  lo?: string;
  hi?: string;
}

/** Category-axis (x) and value-axis (y) positions, one per row. NaN where a row has none. */
export interface RowPixels {
  x: Float64Array;
  y: Float64Array;
}

/** A series' positions along the category (x) and value (y) axes, ordered by ascending x. */
export interface SeriesPixels {
  /** Rows that have an x position. */
  count: number;
  x: Float64Array;
  /** NaN where the value is missing or the scale can't place it. */
  y: Float64Array;
  /** Row index behind each entry, or null when the rows are already in this order. */
  order: Uint32Array | null;
}

/** Series objects are created per model build, so entries die with the frame. */
const COLUMNS = new WeakMap<ResolvedSeries, SeriesColumns>();
const ROW_PIXELS = new WeakMap<ResolvedSeries, { model: CartesianModel; pixels: RowPixels }>();
const ORDERED_PIXELS = new WeakMap<ResolvedSeries, { model: CartesianModel; pixels: SeriesPixels }>();

function parseColumn(rows: readonly Datum[], field: string, parse: (value: unknown) => number): Float64Array {
  const read = accessor(field);
  const out = new Float64Array(rows.length);
  for (let i = 0; i < out.length; i++) out[i] = parse(read(rows[i]));
  return out;
}

/** Parse a series' rows and remember the result for the rest of the frame. */
export function parseColumns(series: ResolvedSeries, fields: PlottedFields, xKind: XKind): SeriesColumns {
  const { rows } = series;
  const columns: SeriesColumns = { y: parseColumn(rows, fields.y, toNumber) };
  if (xKind === 'linear' || xKind === 'time') columns.x = parseColumn(rows, fields.x, xKind === 'time' ? toTime : toNumber);
  for (const key of ['y2', 'lo', 'hi'] as const) {
    const field = fields[key];
    if (field) columns[key] = parseColumn(rows, field, toNumber);
  }
  COLUMNS.set(series, columns);
  return columns;
}

/** A series' parsed values (parsed now if the model wasn't built by buildCartesianModel). */
export function columnsOf(model: CartesianModel, series: ResolvedSeries): SeriesColumns {
  return COLUMNS.get(series) ?? parseColumns(series, { x: model.x.field, y: model.y.field ?? '' }, model.x.kind);
}

/**
 * What identifies the stack a row belongs to: its x. Continuous x compares as a
 * number, so a `Date` and the equal ISO string stack together.
 */
export function stackKeyReader(xField: string, series: ResolvedSeries, columns: SeriesColumns): (row: number) => string | number {
  const { x } = columns;
  if (x) return (row) => x[row];
  const read = accessor(xField);
  return (row) => toKey(read(series.rows[row]));
}

/** Whether two columns hold the same values, each larger than the one before (or each smaller). */
function sameSteps(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const up = a[1] > a[0];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] || (i > 0 && (up ? !(a[i] > a[i - 1]) : !(a[i] < a[i - 1])))) return false;
  return true;
}

/**
 * The stacks of a chart, counted from 0, and for each series the one every row is in.
 * That is null when row `i` of each series is in stack `i`, as it mostly is.
 */
function stackSlots(xField: string, series: readonly ResolvedSeries[], columns: readonly SeriesColumns[]): { count: number; slots: (Uint32Array | null)[] } {
  const shared = columns[0]?.x;
  if (shared && columns.every(({ x }) => x && sameSteps(x, shared))) return { count: shared.length, slots: columns.map(() => null) };
  const known = new Map<string | number, number>();
  const slots = columns.map((column, i) => {
    const keyOf = stackKeyReader(xField, series[i], column);
    const own = new Uint32Array(column.y.length);
    for (let row = 0; row < own.length; row++) {
      const key = keyOf(row);
      let slot = known.get(key);
      if (slot === undefined) known.set(key, slot = known.size);
      own[row] = slot;
    }
    return own;
  });
  return { count: known.size, slots };
}

/** Replace each value with its share of the total magnitude at its x, so every stack is as tall. */
export function normalizeStacks(xField: string, series: readonly ResolvedSeries[], columns: readonly SeriesColumns[]): void {
  const { count, slots } = stackSlots(xField, series, columns);
  const totals = new Float64Array(count);
  columns.forEach((column, i) => {
    const values = (column.raw ??= column.y);
    const own = slots[i];
    for (let row = 0; row < values.length; row++) if (!Number.isNaN(values[row])) totals[own ? own[row] : row] += Math.abs(values[row]);
  });
  columns.forEach((column, i) => {
    const own = slots[i];
    column.y = column.raw!.map((value, row) => value / (totals[own ? own[row] : row] || 1));
  });
}

/** [min, max] the stacks reach: positives and negatives accumulate apart, from zero. */
export function stackExtent(xField: string, series: readonly ResolvedSeries[], columns: readonly SeriesColumns[]): [number, number] {
  const { count, slots } = stackSlots(xField, series, columns);
  const up = new Float64Array(count);
  const down = new Float64Array(count);
  let min = 0;
  let max = 0;
  columns.forEach((column, i) => {
    const own = slots[i];
    for (let row = 0; row < column.y.length; row++) {
      const value = column.y[row];
      if (Number.isNaN(value)) continue;
      const total = (value >= 0 ? up : down)[own ? own[row] : row] += value;
      if (total > max) max = total;
      if (total < min) min = total;
    }
  });
  // Shares add up to 1 give or take rounding, which would push the axis past 100%.
  return columns.some((column) => column.raw) ? [Math.max(-1, min), Math.min(1, max)] : [min, max];
}

/**
 * Series split and parsed from one data array, for a chart that redraws it often
 * (resizing, zooming, highlighting). The owner makes a new one whenever the rows
 * may have changed, since rows edited in place keep their array.
 */
export class ColumnCache {
  private data: readonly Datum[] | undefined;
  private readonly groups = new Map<string, Series[]>();
  private readonly parsed = new Map<string, SeriesColumns>();

  private keep(data: readonly Datum[]): void {
    if (this.data === data) return;
    this.data = data;
    this.groups.clear();
    this.parsed.clear();
  }

  series(data: readonly Datum[], field: string | undefined): Series[] {
    this.keep(data);
    let groups = this.groups.get(field ?? '');
    if (!groups) this.groups.set(field ?? '', (groups = groupBySeries(data, field)));
    return groups;
  }

  /** The columns of a series from {@link series}. A copy, because normalizing a stack rewrites them. */
  columns(series: ResolvedSeries, fields: PlottedFields, xKind: XKind): SeriesColumns {
    const key = JSON.stringify([series.key, fields, xKind]);
    let columns = this.parsed.get(key);
    if (!columns) this.parsed.set(key, (columns = parseColumns(series, fields, xKind)));
    const copy = { ...columns };
    COLUMNS.set(series, copy);
    return copy;
  }
}

/** [min, max] over the finite values of several columns, or null when there are none. */
export function columnsExtent(columns: ReadonlyArray<Float64Array | undefined>): [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (const column of columns) {
    if (!column) continue;
    for (let i = 0; i < column.length; i++) {
      const value = column[i];
      if (value < min && value !== -Infinity) min = value;
      if (value > max && value !== Infinity) max = value;
    }
  }
  return min <= max ? [min, max] : null;
}

/** Each row's position, aligned to `series.rows`. */
export function rowPixels(model: CartesianModel, series: ResolvedSeries): RowPixels {
  const cached = ROW_PIXELS.get(series);
  if (cached?.model === model) return cached.pixels;

  const { rows } = series;
  const columns = columnsOf(model, series);
  const x = new Float64Array(rows.length);
  const y = new Float64Array(rows.length);
  const continuous = model.x.continuous;
  if (columns.x && continuous) for (let i = 0; i < x.length; i++) x[i] = continuous.map(columns.x[i]);
  else {
    const readX = accessor(model.x.field);
    for (let i = 0; i < x.length; i++) x[i] = model.x.pixel(readX(rows[i])) ?? NaN;
  }
  for (let i = 0; i < y.length; i++) y[i] = model.y.scale.map(columns.y[i]);
  const pixels = { x, y };
  ROW_PIXELS.set(series, { model, pixels });
  return pixels;
}

/** Positions of a series' rows in x order; ties keep data order. */
export function seriesPixels(model: CartesianModel, series: ResolvedSeries): SeriesPixels {
  const cached = ORDERED_PIXELS.get(series);
  if (cached?.model === model) return cached.pixels;

  const byRow = rowPixels(model, series);
  const n = byRow.x.length;
  let ordered = true;
  let count = 0;
  let previous = -Infinity;
  for (let i = 0; i < n; i++) {
    const px = byRow.x[i];
    if (!Number.isFinite(px)) ordered = false;
    else {
      if (px < previous) ordered = false;
      previous = px;
      count++;
    }
  }

  let pixels: SeriesPixels;
  if (ordered) pixels = { count, x: byRow.x, y: byRow.y, order: null };
  else {
    const order = new Uint32Array(count);
    for (let i = 0, k = 0; i < n; i++) if (Number.isFinite(byRow.x[i])) order[k++] = i;
    order.sort((a, b) => byRow.x[a] - byRow.x[b] || a - b);
    pixels = { count, x: new Float64Array(count), y: new Float64Array(count), order };
    for (let k = 0; k < count; k++) {
      pixels.x[k] = byRow.x[order[k]];
      pixels.y[k] = byRow.y[order[k]];
    }
  }
  ORDERED_PIXELS.set(series, { model, pixels });
  return pixels;
}

/** Row index behind entry `k` of a series' ordered positions. */
export function rowAt(pixels: SeriesPixels, k: number): number {
  return pixels.order ? pixels.order[k] : k;
}

/**
 * The entries [start, end) that shape what the plot shows: those inside it plus
 * one on each side, so a line still runs off the edge toward its next point.
 */
export function visibleEntries(model: CartesianModel, pixels: SeriesPixels): [number, number] {
  if (pixels.count === 0) return [0, 0];
  const { plot } = model;
  const start = pixels.x[0] < plot.x ? Math.max(0, firstAtOrPast(pixels, plot.x) - 1) : 0;
  const right = plot.x + plot.width;
  const end = pixels.x[pixels.count - 1] > right ? Math.min(pixels.count, firstAtOrPast(pixels, right) + 1) : pixels.count;
  return [start, end];
}

/** First entry whose x is at or past `px`. */
export function firstAtOrPast(pixels: SeriesPixels, px: number): number {
  let lo = 0;
  let hi = pixels.count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pixels.x[mid] < px) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Account for a chart's rows: `represented` of them, `reduced` onto fewer marks, less the ones a zoomed axis leaves out of view. */
export function recordRows(surface: Surface, model: CartesianModel, represented: number, reduced: number): void {
  const { evidence } = surface;
  if (!evidence) return;
  const { continuous, full } = model.x;
  let hidden = 0;
  if (continuous && full) {
    const [from, to] = [Math.min(...continuous.domain), Math.max(...continuous.domain)];
    for (const series of model.series) {
      const { x, y } = columnsOf(model, series);
      for (let i = 0; x && i < x.length; i++) if ((x[i] < from || x[i] > to) && !Number.isNaN(y[i])) hidden++;
    }
  }
  evidence.data(represented - hidden, 'rows', Math.max(0, reduced - hidden), hidden);
}
