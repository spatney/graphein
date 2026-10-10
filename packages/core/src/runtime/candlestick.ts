/**
 * Candlestick model builder.
 *
 * A `candlestick` reads tidy rows of `{ x, open, high, low, close }` and draws one
 * candle per row: a wick spanning the period's true extremes and a body from the
 * open to the close, colored by whether the period closed up or down. Like the
 * waterfall / histogram builders, it resolves a synthetic `base`
 * {@link CartesianModel} so the shared axis chrome (`drawAxesUnderlay` /
 * `drawOverlay`) and annotations render the period axis, price gridlines and
 * titles unchanged — the candles themselves are painted by `drawCandlestick`.
 *
 * The period axis follows the x field type: temporal → a time axis (calendar
 * gaps such as weekends stay visible), quantitative → a linear axis, and
 * ordinal / nominal → an evenly spaced index axis (one slot per row, so a
 * trading-day series reads without gaps). Rows with a missing period or any
 * non-finite price are not drawn and are counted as unrepresented; nothing is
 * invented. Inconsistent ranges (a high below the open, say) are drawn to their
 * true extremes rather than silently corrected.
 */

import type { Datum, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { AxisConfig, CandlestickSpec, LegendConfig } from '../spec/types';
import { accessor, inferType, toDate, toKey, toNumber } from '../util/data';
import { ticks as numericTicks, timeTicks } from '../ticks';
import { bandScale, linearScale, timeScale, type BandScale, type ContinuousScale } from '../scales';
import { formatNumber, formatValue, prettyDate, smartDate } from '../format';
import { parseColor } from '../color';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { fontString, measureText } from '../render/text';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { BuildOptions, CartesianModel, Tick, XModel } from './cartesian';

const DAY = 86_400_000;
/** Widest a candle body may grow, however few periods share the plot. */
export const MAX_BODY_WIDTH = 22;
/** Bodies at least this wide get a 2px wick so the candle keeps its proportions. */
const WIDE_BODY = 15;
/** Default share of each period's slot left open between neighbouring bodies. */
const DEFAULT_SLOT_GAP = 0.3;
/** Breathing room above the highest high and below the lowest low (share of the range). */
const PRICE_PAD = 0.06;

/** How the period axis is laid out. */
export type CandleAxisKind = 'time' | 'linear' | 'band';
export type CandleStyle = 'candle' | 'ohlc';

/** One drawable period. Prices are the raw row values; geometry is snapped pixels. */
export interface Candle {
  /** Period identity for keyed updates (epoch ms on a time axis, the raw key otherwise). */
  key: string;
  /** The raw period value, published by selections. */
  x: unknown;
  /** Formatted period (tooltip title). */
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** True extremes of all four prices, so an inconsistent row still spans every value. */
  lo: number;
  hi: number;
  /** Closed at or above its open. */
  up: boolean;
  color: string;
  /** Index of the source row in `spec.data`. */
  sourceIndex: number;
  row: Datum;
  /** Pixel center of the candle (snapped so a 1px wick lands on a whole pixel). */
  cx: number;
  /** Body width in px (the tick span for OHLC bars). */
  width: number;
  /** Wick / OHLC stroke width in px. */
  stroke: number;
  /** Pixel y of the high (top) and low (bottom) extremes. */
  top: number;
  bottom: number;
  /** Pixel y of the open and close. */
  openY: number;
  closeY: number;
}

export interface CandlestickModel {
  spec: CandlestickSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  /** Drawable candles in data order. */
  candles: Candle[];
  /** Source rows that could not be drawn (missing period or a non-finite price). */
  unrepresented: number;
  axis: CandleAxisKind;
  style: CandleStyle;
  increaseColor: string;
  decreaseColor: string;
  /** Price format for tooltips (the spec's `format`, else inferred from the data's decimals). */
  priceFormat?: string;
  /** Snapped body width shared by every candle. */
  bodyWidth: number;
  /** Wick / OHLC stroke width shared by every candle. */
  strokeWidth: number;
  yScale: ContinuousScale;
  /** Period-axis ticks skipped so the remaining labels read cleanly (index axis only). */
  thinnedTicks: number;
  /** Synthetic cartesian model that drives the axis chrome and annotations. */
  base: CartesianModel;
  sketch: ResolvedSketch | null;
}

interface ParsedRow {
  sourceIndex: number;
  row: Datum;
  x: unknown;
  /** Axis position: epoch ms (time), the number (linear), or the slot index (band). */
  pos: number;
  slotKey?: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface Slot {
  key: string;
  raw: unknown;
  label: string;
}

/** A resolved period axis: domain, tick values and labels, before pixels exist. */
interface PeriodAxis {
  kind: CandleAxisKind;
  domain: [number, number];
  /** Smallest spacing between distinct periods, in axis units. */
  gap: number;
  tickValues: number[];
  labels: string[];
  slots: Slot[];
}

function axisKind(spec: CandlestickSpec, data: readonly Datum[]): CandleAxisKind {
  const def = spec.encoding.x;
  const type = def.type ?? (data.length ? inferType(data, def.field) : 'temporal');
  if (type === 'temporal') return 'time';
  if (type === 'quantitative') return 'linear';
  return 'band';
}

function missing(value: unknown): boolean {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

/** A supported CSS color, or the theme fallback (never an unparseable paint). */
function cssColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && parseColor(value) ? value : fallback;
}

function xFormat(spec: CandlestickSpec): string | undefined {
  return spec.encoding.x.format ?? spec.axes?.x?.format;
}

/** Display label for an index-axis slot (dates through the x format, else smart). */
function slotLabel(raw: unknown, format: string | undefined, dateStep: number): string {
  if (raw instanceof Date) return format ? formatValue(raw.getTime(), format) : smartDate(raw, dateStep);
  if (format && (typeof raw === 'number' || typeof raw === 'string')) return formatValue(raw, format);
  return String(raw);
}

function parseRows(
  spec: CandlestickSpec,
  data: readonly Datum[],
  kind: CandleAxisKind,
): { rows: ParsedRow[]; slots: Slot[]; unrepresented: number } {
  const enc = spec.encoding;
  const readX = accessor(enc.x.field);
  const readOpen = accessor(enc.open.field);
  const readHigh = accessor(enc.high.field);
  const readLow = accessor(enc.low.field);
  const readClose = accessor(enc.close.field);
  const rows: ParsedRow[] = [];
  const rawSlots: { key: string; raw: unknown }[] = [];
  let unrepresented = 0;
  data.forEach((row, sourceIndex) => {
    const x = readX(row);
    let pos = NaN;
    let slotKey: string | undefined;
    if (kind === 'time') pos = toDate(x)?.getTime() ?? NaN;
    else if (kind === 'linear') pos = typeof x === 'boolean' || x instanceof Date ? NaN : toNumber(x);
    else if (!missing(x)) {
      // Each row keeps its own slot (repeated periods are not merged); the
      // control-character prefix keeps slot keys apart from any data value.
      pos = rawSlots.length;
      slotKey = `\u0000${sourceIndex}`;
      rawSlots.push({ key: slotKey, raw: x });
    }
    const open = toNumber(readOpen(row));
    const high = toNumber(readHigh(row));
    const low = toNumber(readLow(row));
    const close = toNumber(readClose(row));
    if (!Number.isFinite(pos) || ![open, high, low, close].every(Number.isFinite)) {
      unrepresented++;
      return;
    }
    rows.push({ sourceIndex, row, x, pos, slotKey, open, high, low, close });
  });
  const format = xFormat(spec);
  const step = minDateStep(rawSlots.map((slot) => slot.raw));
  const slots = rawSlots.map(({ key, raw }) => ({ key, raw, label: slotLabel(raw, format, step) }));
  return { rows, slots, unrepresented };
}

function minDateStep(values: readonly unknown[]): number {
  const times = values
    .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()))
    .map((value) => value.getTime())
    .sort((a, b) => a - b);
  let step = Infinity;
  for (let i = 1; i < times.length; i++) {
    const delta = times[i] - times[i - 1];
    if (delta > 0 && delta < step) step = delta;
  }
  return Number.isFinite(step) ? step : DAY;
}

/** Sorted distinct positions and the smallest positive spacing between them. */
function spacing(positions: readonly number[]): { sorted: number[]; gap: number } {
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const delta = sorted[i] - sorted[i - 1];
    if (delta > 0 && delta < gap) gap = delta;
  }
  return { sorted, gap };
}

function explicitDomain(spec: CandlestickSpec, kind: CandleAxisKind): [number, number] | null {
  const domain = spec.encoding.x.scale?.domain;
  if (!Array.isArray(domain) || domain.length !== 2) return null;
  const read = (value: unknown): number =>
    kind === 'time' ? (toDate(value)?.getTime() ?? NaN) : typeof value === 'number' ? value : NaN;
  const lo = read(domain[0]);
  const hi = read(domain[1]);
  return Number.isFinite(lo) && Number.isFinite(hi) && lo !== hi ? [Math.min(lo, hi), Math.max(lo, hi)] : null;
}

/** Desired period-tick count: the explicit `axes.x.ticks` (bounded), else one per ~110px of width. */
function periodTickCount(cfg: AxisConfig, width: number): number {
  if (typeof cfg.ticks === 'number' && Number.isFinite(cfg.ticks) && cfg.ticks > 0) return Math.min(50, Math.ceil(cfg.ticks));
  return Math.max(2, Math.min(7, Math.floor((width - 60) / 110)));
}

/**
 * Calendar ticks for a period axis. Ticks never subdivide below the data's own
 * period (daily candles get day ticks or coarser, never "00:00 / 12:00"), and
 * when the calendar interval nearest the desired density is still far from it
 * (three month starts across a quarter of daily candles), every other tick of
 * the next finer interval is used instead — fortnights, or two-month steps.
 */
function timeTickValues(lo: number, hi: number, gap: number, desired: number, inside: (value: number) => boolean): number[] {
  const most = Math.max(1, Math.floor((hi - lo) / gap));
  const pick = (count: number): number[] => timeTicks(lo, hi, Math.max(1, Math.min(most, count))).filter(inside);
  const score = (values: readonly number[]): number => Math.abs(values.length - desired) + (values.length < 2 ? 100 : 0);
  const coarse = pick(desired);
  let best = coarse;
  for (const factor of [2, 4, 8]) {
    const fine = pick(desired * factor);
    if (fine.length <= coarse.length) continue;
    for (const candidate of [fine.filter((_, i) => i % 2 === 0), fine]) {
      if (score(candidate) < score(best)) best = candidate;
    }
    break;
  }
  return best;
}

function continuousAxis(
  spec: CandlestickSpec,
  kind: 'time' | 'linear',
  rows: readonly ParsedRow[],
  width: number,
): PeriodAxis {
  const cfg = spec.axes?.x ?? {};
  const format = xFormat(spec);
  const { sorted, gap: rawGap } = spacing(rows.map((row) => row.pos));
  const gap = Number.isFinite(rawGap) ? rawGap : kind === 'time' ? DAY : 1;
  const explicit = explicitDomain(spec, kind);
  // Half a period of padding on each side keeps the first and last bodies whole.
  const padded: [number, number] = sorted.length
    ? [sorted[0] - gap / 2, sorted[sorted.length - 1] + gap / 2]
    : [0, kind === 'time' ? DAY : 1];
  const domain = explicit ?? (padded.every(Number.isFinite) ? padded : [sorted[0] ?? 0, (sorted[0] ?? 0) + 1]);
  const lo = Math.min(domain[0], domain[1]);
  const hi = Math.max(domain[0], domain[1]);
  const inside = (value: number): boolean => value >= lo - 1e-9 * Math.abs(lo) && value <= hi + 1e-9 * Math.abs(hi);
  let tickValues: number[];
  let step: number;
  if (sorted.length === 1 && !explicit) {
    // One period: label it, rather than subdividing its own slot into hours.
    tickValues = [sorted[0]];
    step = gap;
  } else if (kind === 'time') {
    tickValues = timeTickValues(lo, hi, gap, periodTickCount(cfg, width), inside);
    step = tickValues.length > 1 ? tickValues[1] - tickValues[0] : gap;
  } else {
    const explicitTicks = cfg.tickValues?.filter((value) => Number.isFinite(value));
    tickValues = (explicitTicks?.length ? explicitTicks : numericTicks(lo, hi, periodTickCount(cfg, width))).filter(inside);
    step = tickValues.length > 1 ? tickValues[1] - tickValues[0] : gap;
  }
  const labels = tickValues.map((value) => {
    if (kind === 'time') {
      if (format) return formatValue(value, format);
      return sorted.length === 1 && !explicit ? prettyDate(value) : smartDate(value, step);
    }
    return format ? formatValue(value, format) : formatNumber(value, ',');
  });
  return { kind, domain, gap, tickValues, labels, slots: [] };
}

function bandAxis(slots: Slot[]): PeriodAxis {
  return {
    kind: 'band',
    domain: [0, Math.max(1, slots.length)],
    gap: 1,
    tickValues: slots.map((_, i) => i),
    labels: slots.map((slot) => slot.label),
    slots,
  };
}

/** Fewest decimals that keep adjacent nice ticks distinct (ticks step by 1/2/5×10ⁿ). */
function stepDecimals(values: readonly number[]): number {
  let step = Infinity;
  for (let i = 1; i < values.length; i++) {
    const delta = Math.abs(values[i] - values[i - 1]);
    if (delta > 0 && delta < step) step = delta;
  }
  if (!Number.isFinite(step)) return 2;
  return Math.max(0, Math.min(20, -Math.floor(Math.log10(step) + 1e-9)));
}

function distinctLabels(labels: readonly string[], values: readonly number[]): boolean {
  const seen = new Map<string, number>();
  return labels.every((label, i) => {
    const previous = seen.get(label);
    seen.set(label, values[i]);
    return previous === undefined || previous === values[i];
  });
}

/**
 * Price-axis labels with consistent decimals (100.0 / 100.5, as price axes read),
 * SI suffixes for very large prices, and a precise fallback whenever rounding
 * would print two different ticks the same.
 */
export function priceTickLabels(values: readonly number[], format?: string): string[] {
  if (format) return values.map((value) => formatValue(value, format));
  const big = values.some((value) => Math.abs(value) >= 1e9);
  const candidates = big ? ['s', '.1s', '.2s', '.3s', ',.0f'] : [`,.${stepDecimals(values)}f`, ',.17g'];
  let labels: string[] = [];
  for (const candidate of candidates) {
    labels = values.map((value) => formatNumber(value, candidate));
    if (distinctLabels(labels, values)) return labels;
  }
  return labels;
}

function decimalsOf(value: number): number {
  if (Number.isInteger(value)) return 0;
  const text = Math.abs(value).toString();
  if (/e/i.test(text)) return 7;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

/** A tooltip price format matching the data's own precision (e.g. 104.20, 99.75). */
function inferPriceFormat(rows: readonly ParsedRow[]): string | undefined {
  let decimals = 0;
  let magnitude = 0;
  for (const row of rows) {
    for (const value of [row.open, row.high, row.low, row.close]) {
      decimals = Math.max(decimals, decimalsOf(value));
      magnitude = Math.max(magnitude, Math.abs(value));
    }
  }
  // Tiny or highly precise prices read best through the smart default.
  if (decimals > 6 || (magnitude > 0 && magnitude < 1e-3)) return undefined;
  return `,.${decimals}f`;
}

function priceAxis(
  spec: CandlestickSpec,
  rows: readonly ParsedRow[],
  height: number,
): { domain: [number, number]; tickValues: number[]; labels: string[] } {
  const cfg = spec.axes?.y ?? {};
  let lo = Infinity;
  let hi = -Infinity;
  for (const row of rows) {
    lo = Math.min(lo, row.open, row.high, row.low, row.close);
    hi = Math.max(hi, row.open, row.high, row.low, row.close);
  }
  if (lo === Infinity) {
    lo = 0;
    hi = 1;
  }
  // The scale hugs the price range plus a little air (never forced to zero), so
  // the candles use the plot's full height; nice gridlines fall inside it.
  let domain: [number, number];
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.05;
    domain = Number.isFinite(lo - pad) && Number.isFinite(hi + pad) ? [lo - pad, hi + pad] : [lo - 1, lo + 1];
  } else {
    const pad = (hi - lo) * PRICE_PAD;
    domain = Number.isFinite(pad) && Number.isFinite(lo - pad) && Number.isFinite(hi + pad) ? [lo - pad, hi + pad] : [lo, hi];
  }
  if (!domain.every(Number.isFinite) || !(domain[1] > domain[0])) domain = [-1, 1];
  const explicitTicks = cfg.tickValues?.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  let tickValues: number[];
  if (explicitTicks?.length) {
    domain = [Math.min(domain[0], explicitTicks[0]), Math.max(domain[1], explicitTicks[explicitTicks.length - 1])];
    tickValues = explicitTicks;
  } else {
    // About one price gridline per 45px of height: a short tile gets a few round
    // levels rather than a crowded scale that the axis would then have to thin.
    const count = typeof cfg.ticks === 'number' && Number.isFinite(cfg.ticks) && cfg.ticks > 0
      ? Math.min(50, Math.ceil(cfg.ticks))
      : Math.max(2, Math.min(6, Math.round((height - 60) / 45)));
    const inside = (value: number): boolean => value >= domain[0] && value <= domain[1];
    tickValues = numericTicks(domain[0], domain[1], count).filter(inside);
    // A tight range can fall between two coarse round levels; step finer until two land inside.
    for (let finer = count + 1; tickValues.length < 2 && finer <= count + 8; finer++) {
      tickValues = numericTicks(domain[0], domain[1], finer).filter(inside);
    }
  }
  return { domain, tickValues, labels: priceTickLabels(tickValues, cfg.format ?? spec.format) };
}

function titleInput(spec: CandlestickSpec): { text?: string; subtitle?: string; align?: 'left' | 'center' | 'right' } | undefined {
  if (typeof spec.title === 'string') return { text: spec.title };
  if (spec.title && typeof spec.title === 'object' && !Array.isArray(spec.title)) {
    return { text: spec.title.text, subtitle: spec.title.subtitle, align: spec.title.align };
  }
  return undefined;
}

/** Candlesticks need no legend by default; `legend: true` or a config object shows Up / Down. */
function legendInput(
  spec: CandlestickSpec,
  increaseColor: string,
  decreaseColor: string,
): { items: LegendItem[]; position: NonNullable<LegendConfig['position']> } | undefined {
  const cfg = spec.legend;
  const show = cfg === true || (typeof cfg === 'object' && cfg !== null && cfg.show !== false);
  if (!show) return undefined;
  const position = (typeof cfg === 'object' && cfg.position) || 'top';
  return {
    items: [
      { label: 'Up', color: increaseColor, symbol: 'square' },
      { label: 'Down', color: decreaseColor, symbol: 'square' },
    ],
    position,
  };
}

/** Snap a center so a stroke of `width` px lands on whole pixels. */
function snapCenter(value: number, width: number): number {
  return width % 2 === 1 ? Math.floor(value) + 0.5 : Math.round(value);
}

/**
 * Snapped body and wick widths from the pixels one body may occupy: at least
 * 1px, at most {@link MAX_BODY_WIDTH}, and with the wick's parity so the body
 * sits exactly centered on it.
 */
export function candleWidths(room: number): { width: number; stroke: number } {
  const capped = Math.min(MAX_BODY_WIDTH, Math.max(1, Number.isFinite(room) ? room : 1));
  const stroke = capped >= WIDE_BODY ? 2 : 1;
  let width = Math.max(stroke, Math.round(capped));
  if ((width - stroke) % 2 !== 0) width = width - 1 >= stroke ? width - 1 : width + 1;
  return { width, stroke };
}

/** The share of each period's slot left open between bodies (`encoding.x.scale.padding`). */
function slotGapShare(spec: CandlestickSpec): number {
  const padding = spec.encoding.x.scale?.padding;
  return typeof padding === 'number' && Number.isFinite(padding) ? Math.min(0.95, Math.max(0, padding)) : DEFAULT_SLOT_GAP;
}

function placeCandles(input: {
  rows: readonly ParsedRow[];
  kind: CandleAxisKind;
  style: CandleStyle;
  centerOf: (row: ParsedRow) => number;
  yScale: ContinuousScale;
  width: number;
  stroke: number;
  increaseColor: string;
  decreaseColor: string;
  labelOf: (row: ParsedRow) => string;
}): Candle[] {
  const { rows, kind, style, centerOf, yScale, width, increaseColor, decreaseColor, labelOf } = input;
  // OHLC bars read as strokes: thicken them once there is room for it.
  const stroke = style === 'ohlc' ? (width >= 9 ? 2 : 1) : input.stroke;
  const snapLine = (y: number): number => (stroke % 2 === 1 ? Math.floor(y) + 0.5 : Math.round(y));
  const out: Candle[] = [];
  for (const row of rows) {
    const center = centerOf(row);
    const lo = Math.min(row.open, row.high, row.low, row.close);
    const hi = Math.max(row.open, row.high, row.low, row.close);
    const pixels = [center, yScale.map(hi), yScale.map(lo), yScale.map(row.open), yScale.map(row.close)];
    if (!pixels.every(Number.isFinite)) continue;
    const [, hiY, loY, openPx, closePx] = pixels;
    const up = row.close >= row.open;
    out.push({
      key: kind === 'band' ? toKey(row.x) : String(row.pos),
      x: row.x,
      label: labelOf(row),
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      lo,
      hi,
      up,
      color: up ? increaseColor : decreaseColor,
      sourceIndex: row.sourceIndex,
      row: row.row,
      cx: snapCenter(center, stroke),
      width,
      stroke,
      top: Math.round(hiY),
      bottom: Math.round(loY),
      openY: style === 'ohlc' ? snapLine(openPx) : Math.round(openPx),
      closeY: style === 'ohlc' ? snapLine(closePx) : Math.round(closePx),
    });
  }
  return out;
}

/**
 * An index axis labels every k-th slot so its labels never collide (the reader
 * still identifies every candle through its neighbours and the tooltip).
 */
function thinIndexTicks(ticks: Tick[], step: number, tokens: ThemeTokens, plotWidth: number): Tick[] {
  if (ticks.length <= 1 || !(step > 0)) return ticks;
  const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  let widest = 0;
  let longest = 0;
  for (const tick of ticks) {
    widest = Math.max(widest, measureText(tick.label, font).width);
    longest = Math.max(longest, tick.label.length);
  }
  // Match the shared axis' own density heuristic so it never thins our subset again.
  const heuristic = longest * tokens.font.size.small * 0.58 + 10;
  let stride = Math.max(1, Math.ceil((widest + 8) / step));
  while (stride < ticks.length && plotWidth / Math.ceil(ticks.length / stride) < heuristic) stride++;
  return stride <= 1 ? ticks : ticks.filter((_, i) => i % stride === 0);
}

function buildBase(input: {
  spec: CandlestickSpec;
  tokens: ThemeTokens;
  data: Datum[];
  frame: Frame;
  plot: Rect;
  x: XModel;
  xTicks: Tick[];
  yScale: ContinuousScale;
  yTicks: Tick[];
  axisFormat?: string;
  empty: boolean;
  increaseColor: string;
  decreaseColor: string;
  legend: boolean;
  sketch: ResolvedSketch | null;
}): CartesianModel {
  const { spec, tokens, data, frame, plot, x, xTicks, yScale, yTicks, axisFormat, empty, sketch } = input;
  const axes = spec.axes ?? {};
  const baseline = Math.min(plot.y + plot.height, Math.max(plot.y, yScale.map(0)));
  return {
    spec: {
      type: x.kind === 'band' ? 'bar' : 'line',
      data,
      encoding: { x: spec.encoding.x, y: { field: spec.encoding.close.field, format: axisFormat } },
      axes: {
        ...axes,
        // An empty chart shows its title and message only — no meaningless scale.
        x: { ...axes.x, show: !empty && axes.x?.show !== false },
        y: { ...axes.y, show: !empty && axes.y?.show !== false },
      },
      title: spec.title,
      legend: input.legend ? spec.legend : false,
      padding: spec.padding,
      annotations: spec.annotations,
      tooltip: spec.tooltip,
    },
    tokens,
    frame,
    plot,
    x,
    y: { field: spec.encoding.close.field, scale: yScale, baseline, pixel: (value) => yScale.map(toNumber(value)) },
    series: input.legend
      ? [
          { key: 'up', label: 'Up', color: input.increaseColor, value: 'up', rows: [] },
          { key: 'down', label: 'Down', color: input.decreaseColor, value: 'down', rows: [] },
        ]
      : [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks: empty ? [] : xTicks,
    yTicks: empty ? [] : yTicks,
    colorOf: (key) => (key === 'down' ? input.decreaseColor : input.increaseColor),
    sketch,
  };
}

function continuousXModel(
  spec: CandlestickSpec,
  kind: 'time' | 'linear',
  scale: ContinuousScale,
): XModel {
  return {
    kind,
    field: spec.encoding.x.field,
    type: kind === 'time' ? 'temporal' : 'quantitative',
    continuous: scale,
    bandwidth: 0,
    pixel: (value) => {
      const n = kind === 'time' ? toDate(value)?.getTime() : toNumber(value);
      if (n == null || !Number.isFinite(n)) return undefined;
      const pixel = scale.map(n);
      return Number.isFinite(pixel) ? pixel : undefined;
    },
  };
}

function bandXModel(spec: CandlestickSpec, band: BandScale, slots: readonly Slot[]): XModel {
  const half = band.bandwidth / 2;
  const byRaw = new Map<string, number>();
  for (const slot of slots) {
    const raw = toKey(slot.raw);
    if (!byRaw.has(raw)) byRaw.set(raw, (band.map(slot.key) ?? 0) + half);
  }
  return {
    kind: 'band',
    field: spec.encoding.x.field,
    type: spec.encoding.x.type ?? 'ordinal',
    categories: slots.map((slot) => slot.key),
    band,
    bandwidth: band.bandwidth,
    // A slot key places a specific row; a raw period value places its first slot.
    pixel: (value) => {
      const direct = typeof value === 'string' ? band.map(value) : undefined;
      if (direct != null) return direct + half;
      return byRaw.get(toKey(value));
    },
  };
}

/**
 * Build a {@link CandlestickModel} from a {@link CandlestickSpec}. Pure: depends
 * only on the spec, theme tokens, and target size.
 */
export function buildCandlestickModel(
  spec: CandlestickSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
): CandlestickModel {
  const data = (Array.isArray(spec.data) ? spec.data : []) as Datum[];
  const sketch = resolveSketch(spec);
  const style: CandleStyle = spec.style === 'ohlc' ? 'ohlc' : 'candle';
  const increaseColor = cssColor(spec.increaseColor, tokens.color.positive);
  const decreaseColor = cssColor(spec.decreaseColor, tokens.color.negative);
  const kind = axisKind(spec, data);
  const { rows, slots, unrepresented } = parseRows(spec, data, kind);
  const empty = rows.length === 0;
  const period = kind === 'band' ? bandAxis(slots) : continuousAxis(spec, kind, rows, opts.width);
  const price = priceAxis(spec, rows, opts.height);
  const axisFormat = spec.axes?.y?.format ?? spec.format;
  const xCfg = spec.axes?.x ?? {};
  const legend = legendInput(spec, increaseColor, decreaseColor);

  const frame = computeFrame({
    width: opts.width,
    height: opts.height,
    originX: opts.originX,
    originY: opts.originY,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: titleInput(spec),
    legend: empty ? undefined : legend,
    xAxis: {
      show: !empty && xCfg.show !== false,
      labels: xCfg.labels === false ? [] : period.labels,
      title: xCfg.title ?? spec.encoding.x.title,
      // Index slots are labelled flat and thinned (below); rotation is opt-in.
      edgeAnchored: kind !== 'band' || xCfg.labelAngle === undefined,
      labelAngle: xCfg.labelAngle,
    },
    yAxis: { show: !empty && spec.axes?.y?.show !== false, labels: price.labels, title: spec.axes?.y?.title },
  });
  const plot = frame.plot;
  const yScale = linearScale({ domain: price.domain, range: [plot.y + plot.height, plot.y] });
  const yTicks = price.tickValues.map((value, i) => ({ value, pos: yScale.map(value), label: price.labels[i] }));

  const gapShare = slotGapShare(spec);
  let x: XModel;
  let xTicks: Tick[];
  /** Pixels one body may occupy: its slot less the gap to its neighbours. */
  let room: number;
  let thinnedTicks = 0;
  let centerOf: (row: ParsedRow) => number;
  if (period.kind === 'band') {
    const band = bandScale({
      domain: period.slots.map((slot) => slot.key),
      range: [plot.x, plot.x + plot.width],
      paddingInner: gapShare,
      paddingOuter: gapShare / 2,
    });
    x = bandXModel(spec, band, period.slots);
    const all = period.slots.map((slot, i) => ({ value: slot.key, pos: (band.map(slot.key) ?? plot.x) + band.bandwidth / 2, label: period.labels[i] }));
    xTicks = xCfg.labelAngle === undefined ? thinIndexTicks(all, band.step, tokens, plot.width) : all;
    thinnedTicks = all.length - xTicks.length;
    room = band.bandwidth;
    centerOf = (row) => (band.map(row.slotKey ?? '') ?? plot.x) + band.bandwidth / 2;
  } else {
    const range: [number, number] = [plot.x, plot.x + plot.width];
    const scale = period.kind === 'time'
      ? timeScale({ domain: period.domain, range })
      : linearScale({ domain: period.domain, range });
    x = continuousXModel(spec, period.kind, scale);
    xTicks = period.tickValues
      .map((value, i) => ({ value, pos: scale.map(value), label: period.labels[i] }))
      .filter((tick) => Number.isFinite(tick.pos));
    room = Math.abs(scale.map(period.domain[0] + period.gap) - scale.map(period.domain[0])) * (1 - gapShare);
    centerOf = (row) => scale.map(row.pos);
  }
  const { width: bodyWidth, stroke: strokeWidth } = candleWidths(room);
  const format = xFormat(spec);
  const labelOf = (row: ParsedRow): string => {
    if (period.kind === 'band') return period.slots[row.pos]?.label ?? String(row.x);
    if (period.kind === 'time') return format ? formatValue(row.pos, format) : prettyDate(row.pos);
    return format ? formatValue(row.pos, format) : formatNumber(row.pos, ',');
  };
  const candles = placeCandles({
    rows, kind: period.kind, style, centerOf, yScale, width: bodyWidth, stroke: strokeWidth,
    increaseColor, decreaseColor, labelOf,
  });
  const base = buildBase({
    spec, tokens, data, frame, plot, x, xTicks, yScale, yTicks, axisFormat, empty,
    increaseColor, decreaseColor, legend: !empty && legend !== undefined, sketch,
  });
  return {
    spec,
    tokens,
    frame,
    plot,
    candles,
    unrepresented: unrepresented + (rows.length - candles.length),
    axis: period.kind,
    style,
    increaseColor,
    decreaseColor,
    priceFormat: spec.format ?? inferPriceFormat(rows),
    bodyWidth,
    strokeWidth: candles[0]?.stroke ?? strokeWidth,
    yScale,
    thinnedTicks,
    base,
    sketch,
  };
}
