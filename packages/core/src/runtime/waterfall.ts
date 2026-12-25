/**
 * Waterfall model builder.
 *
 * A `waterfall` reads tidy rows of `{ stage, value }` where each `value` is the
 * **signed change** at that stage, and draws one floating bar per stage that
 * spans from the running total to its new level. Stages named in `spec.totals`
 * (and an optional appended grand total) draw as absolute bars from the baseline.
 * Like the combo / histogram builders, it resolves a synthetic `base`
 * {@link CartesianModel} so the shared axis chrome (`drawAxesUnderlay` /
 * `drawOverlay`) renders gridlines, ticks, labels and titles unchanged — the bars
 * and connector lines themselves are painted by `drawWaterfall`.
 */

import type { Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { WaterfallSpec } from '../spec/types';
import { accessor, toKey, toNumber } from '../util/data';
import { bandScale, linearScale } from '../scales';
import { formatMeasure, formatValue, tickFormat, word } from '../format';
import { computeFrame, NO_PADDING, type Frame } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { CartesianModel, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';
import { resolveContinuousDomain, tickNumbers } from './resolve';
import { choosesTicks, fitAxis, fitsUpright, type TicksFit } from '../axes/tickFit';

/** Whether a bar is an upward step, a downward step, or an absolute total. */
export type WaterfallKind = 'increase' | 'decrease' | 'total';

/** One resolved waterfall bar (a step or an absolute total). */
export interface WaterfallBar {
  /** Stable key for the stage (used for hit-testing / band lookup). */
  key: string;
  /** Display label for the stage. */
  label: string;
  /** Signed step delta (0 for total bars). */
  delta: number;
  /** Running total after this bar. */
  cumulative: number;
  kind: WaterfallKind;
  /** Data-space lower edge of the bar. */
  base: number;
  /** Data-space upper edge of the bar. */
  top: number;
  /** The value shown in the bar's label (delta for steps, cumulative for totals). */
  displayValue: number;
  /** Raw stage value for click-selection (undefined for the synthetic total). */
  stageValue?: unknown;
  /** Input observation represented by this bar; absent on the appended total. */
  sourceIndex?: number;
  /** Fill color resolved from kind. */
  color: string;
  /** Pixel rect, clipped to the plot (filled after scales are built); flat when an explicit domain leaves the bar out. */
  rect: Rect;
}

/** A connector line joining the top of one bar to the start of the next. */
export interface WaterfallConnector {
  x1: number;
  x2: number;
  y: number;
}

export interface WaterfallModel {
  spec: WaterfallSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  bars: WaterfallBar[];
  connectors: WaterfallConnector[];
  /** Number format for value labels and the y-axis. */
  format?: string;
  cornerRadius: number;
  showLabels: boolean;
  /** Band-domain slot keys in draw order, including repeated stage labels. */
  slotKeys: string[];
  /** Synthetic cartesian model that drives the axis chrome. */
  base: CartesianModel;
  sketch: ResolvedSketch | null;
}

function stageLabel(spec: WaterfallSpec, value: unknown): string {
  return formatValue(value, spec.axes?.x?.format ?? spec.encoding.stage.format);
}

function titleInput(spec: WaterfallSpec): { text?: string; subtitle?: string } | undefined {
  if (typeof spec.title === 'string') return { text: spec.title };
  if (spec.title) return { text: spec.title.text, subtitle: spec.title.subtitle };
  return undefined;
}

interface WaterfallBarsResolution {
  bars: WaterfallBar[];
  complete: boolean;
  minLevel: number;
  maxLevel: number;
}

function resolveWaterfallBars(
  data: Record<string, unknown>[],
  spec: WaterfallSpec,
  tokens: ThemeTokens,
): WaterfallBarsResolution {
  const readStage = accessor(spec.encoding.stage.field);
  const readValue = accessor(spec.encoding.value.field);
  const incColor = spec.increaseColor ?? tokens.color.positive;
  const decColor = spec.decreaseColor ?? tokens.color.negative;
  const totColor = spec.totalColor ?? tokens.color.accent;
  const totalsSet = new Set((spec.totals ?? []).map((s) => toKey(s)));
  const bars: WaterfallBar[] = [];
  let running = 0;
  let minLevel = 0;
  let maxLevel = 0;
  let complete = true;
  const note = (lo: number, hi: number) => {
    minLevel = Math.min(minLevel, lo);
    maxLevel = Math.max(maxLevel, hi);
  };
  // Walk source rows in order; waterfalls are sequential, so sorting or
  // aggregating repeated stage names would change the story. The band key is
  // prefixed with the source index to keep repeated labels in distinct slots.
  for (const [sourceIndex, row] of data.entries()) {
    const raw = readStage(row);
    const key = toKey(raw);
    const rawValue = readValue(row);
    const num = toNumber(rawValue);
    const isTotal = totalsSet.has(key);
    if (raw == null && rawValue == null && !isTotal) continue;
    // A missing change makes subsequent cumulative levels unknown. Keep the
    // source stages in the axis, but never invent a zero change or partial total.
    if (!complete || (!isTotal && !Number.isFinite(num)) || !Number.isFinite(running + (isTotal ? 0 : num))) {
      complete = false;
      continue;
    }
    // A total before any step has only its own value to stand for: the opening balance.
    if (isTotal && bars.length === 0 && Number.isFinite(num)) running = num;
    const base = isTotal ? 0 : running;
    const top = isTotal ? running : running + num;
    const kind: WaterfallKind = isTotal ? 'total' : num < 0 ? 'decrease' : 'increase';
    if (!isTotal) running = top;
    // Totals are absolute bars from zero to the current running level; ordinary
    // steps float between their previous and next cumulative levels.
    bars.push({
      key: `${sourceIndex}:${key}`,
      label: stageLabel(spec, raw),
      delta: isTotal ? 0 : num,
      cumulative: top,
      kind,
      base,
      top,
      displayValue: isTotal ? top : num,
      stageValue: raw,
      sourceIndex,
      color: kind === 'total' ? totColor : kind === 'decrease' ? decColor : incColor,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    });
    note(Math.min(base, top), Math.max(base, top));
  }
  // The optional grand total is synthetic: it draws and labels the final level,
  // but has no source row and therefore cannot publish a stage selection.
  if (spec.showTotal && complete && data.length > 0) {
    bars.push({
      key: '__total__',
      label: spec.totalLabel ?? word('Total'),
      delta: 0,
      cumulative: running,
      kind: 'total',
      base: 0,
      top: running,
      displayValue: running,
      color: totColor,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    });
    note(Math.min(0, running), Math.max(0, running));
  }
  return { bars, complete, minLevel, maxLevel };
}

function resolveWaterfallDomain(
  data: Record<string, unknown>[],
  spec: WaterfallSpec,
  minLevel: number,
  maxLevel: number,
  fits?: TicksFit,
): { domain: [number, number]; tickValues: number[]; places: number[]; labels: string[]; format?: string } {
  const { value } = spec.encoding;
  const axis = spec.axes?.y;
  // The y domain covers every intermediate level plus the zero baseline, then
  // snaps to tick endpoints so gridlines and labels meet the plot boundaries.
  // Bars float from a running total, which a log scale has no baseline for.
  const { domain, tickValues: ticks, places, explicit } = resolveContinuousDomain({
    data,
    field: value.field,
    scale: { ...value.scale, type: 'linear' },
    rawDomain: [Math.min(0, minLevel), Math.max(0, maxLevel)],
    zeroDefault: true,
    tickCount: axis?.ticks ?? 6,
    explicitTicks: tickNumbers(axis?.tickValues),
    fits: fits && ((at) => fits(at, [])),
  });
  // With no level but zero there is no scale to read, just the baseline.
  const flat = minLevel === maxLevel && !explicit && !axis?.tickValues?.length;
  const tickValues = flat ? [0] : ticks;
  const ticksAs = tickFormat(axis?.format, value.format, tickValues);
  return { domain, tickValues, places, labels: tickValues.map((v) => formatMeasure(v, ticksAs)), format: value.format ?? axis?.format };
}

function waterfallCategories(
  data: Record<string, unknown>[],
  spec: WaterfallSpec,
  complete: boolean,
): { categories: string[]; categoryKeys: string[] } {
  const readStage = accessor(spec.encoding.stage.field);
  // Labels intentionally preserve repeated stage names while category keys remain
  // unique. Axis text tells the user the stage; the key tells the band scale the
  // exact slot to use.
  const categories = data.map((row) => stageLabel(spec, readStage(row)));
  const categoryKeys = data.map((row, index) => `${index}:${toKey(readStage(row))}`);
  if (spec.showTotal && complete && data.length > 0) {
    categories.push(spec.totalLabel ?? word('Total'));
    categoryKeys.push('__total__');
  }
  return { categories, categoryKeys };
}

function resolveWaterfallFrame(
  spec: WaterfallSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
  categories: string[],
  yLabels: string[],
): Frame {
  return computeFrame({
    width: opts.width,
    height: opts.height,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: titleInput(spec),
    xAxis: {
      show: spec.axes?.x?.show !== false,
      labels: categories,
      title: spec.axes?.x?.title ?? spec.encoding.stage.title,
      edgeAnchored: false,
      labelAngle: spec.axes?.x?.labelAngle,
    },
    yAxis: {
      show: spec.axes?.y?.show !== false,
      labels: yLabels,
      title: spec.axes?.y?.title ?? spec.encoding.value.title,
    },
  });
}

function placeWaterfallBars(
  bars: WaterfallBar[],
  band: ReturnType<typeof bandScale>,
  yPixel: (v: number) => number,
  plot: Rect,
): void {
  const bottom = plot.y + plot.height;
  // Rects are resolved once in the model so connectors, hit-testing, evidence,
  // and labels all share identical geometry.
  for (const bar of bars) {
    const left = band.map(bar.key);
    if (left == null) continue;
    const topPx = yPixel(Math.max(bar.base, bar.top));
    const botPx = yPixel(Math.min(bar.base, bar.top));
    const top = Math.min(bottom, Math.max(plot.y, topPx));
    const outside = botPx < plot.y - 1e-6 || topPx > bottom + 1e-6;
    bar.rect = { x: left, y: top, width: band.bandwidth, height: outside ? 0 : Math.max(1, Math.min(bottom, botPx) - top) };
  }
}

function waterfallConnectors(bars: WaterfallBar[], yPixel: (v: number) => number, plot: Rect): WaterfallConnector[] {
  const connectors: WaterfallConnector[] = [];
  // Connectors join the ending cumulative level of bar i to the start of bar i+1.
  // Invisible bars are skipped so we never draw misleading connector fragments.
  for (let i = 0; i < bars.length - 1; i++) {
    const a = bars[i];
    const b = bars[i + 1];
    const y = yPixel(a.cumulative);
    if (a.rect.width === 0 || b.rect.width === 0 || y < plot.y - 1e-6 || y > plot.y + plot.height + 1e-6) continue;
    connectors.push({ x1: a.rect.x + a.rect.width, x2: b.rect.x, y });
  }
  return connectors;
}

function buildWaterfallBase(input: {
  spec: WaterfallSpec;
  tokens: ThemeTokens;
  data: Record<string, unknown>[];
  frame: Frame;
  plot: Rect;
  categories: string[];
  categoryKeys: string[];
  band: ReturnType<typeof bandScale>;
  yScale: ReturnType<typeof linearScale>;
  yTickValues: number[];
  yLabels: string[];
  format?: string;
  sketch: ResolvedSketch | null;
}): CartesianModel {
  const { spec, tokens, data, frame, plot, categories, categoryKeys, band, yScale, yTickValues, yLabels, format, sketch } = input;
  const readStage = accessor(spec.encoding.stage.field);
  const firstSlot = new Map<string, string>();
  data.forEach((row, i) => {
    const key = toKey(readStage(row));
    if (!firstSlot.has(key)) firstSlot.set(key, categoryKeys[i]);
  });
  const xModel: XModel = {
    kind: 'band',
    field: spec.encoding.stage.field,
    type: 'nominal',
    categories,
    band,
    bandwidth: band.bandwidth,
    pixel: (value) => {
      // First accept an explicit slot key (used by annotations/reporting for
      // duplicate stages), then fall back to the first matching raw stage value
      // for legacy tooltip/axis consumers.
      const key = toKey(value);
      const p = band.map(key) ?? band.map(firstSlot.get(key) ?? '');
      return p == null ? undefined : p + band.bandwidth / 2;
    },
  };
  const yTitle = spec.axes?.y?.title ?? spec.encoding.value.title;
  return {
    spec: { type: 'bar', data, encoding: { x: spec.encoding.stage, y: { field: spec.encoding.value.field, title: yTitle, format } },
      axes: { ...spec.axes, x: { ...spec.axes?.x, grid: false, show: spec.axes?.x?.show !== false, labels: spec.axes?.x?.show !== false ? spec.axes?.x?.labels : false } },
      title: spec.title, padding: spec.padding },
    tokens,
    frame,
    plot,
    x: xModel,
    y: { field: spec.encoding.value.field, scale: yScale, baseline: yScale.map(0), pixel: (v) => yScale.map(toNumber(v)) },
    series: [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks: categories.map((label, index) => ({ value: label, pos: (band.map(categoryKeys[index]) ?? plot.x) + band.bandwidth / 2, label })),
    yTicks: yTickValues.map((v, i) => ({ value: v, pos: yScale.map(v), label: yLabels[i] })),
    colorOf: () => spec.increaseColor ?? tokens.color.positive,
    sketch,
  };
}

/**
 * Build a {@link WaterfallModel} from a {@link WaterfallSpec}. Pure: depends only on
 * the spec, theme tokens, and target size.
 */
export function buildWaterfallModel(
  spec: WaterfallSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
): WaterfallModel {
  const data = (spec.data ?? []) as Record<string, unknown>[];
  const sketch = resolveSketch(spec);
  const resolvedBars = resolveWaterfallBars(data, spec, tokens);
  const { bars } = resolvedBars;
  const { categories, categoryKeys } = waterfallCategories(data, spec, resolvedBars.complete);
  const { axis, frame } = fitAxis(
    (fits) => resolveWaterfallDomain(data, spec, resolvedBars.minLevel, resolvedBars.maxLevel, fits),
    ({ labels }) => resolveWaterfallFrame(spec, tokens, opts, categories, labels),
    ({ plot }) => (choosesTicks(spec.axes?.y) ? fitsUpright(plot.height, tokens) : undefined),
  );
  const { format } = axis;
  const plot = frame.plot;
  const band = bandScale({
    domain: categoryKeys,
    range: [plot.x, plot.x + plot.width],
    paddingInner: spec.encoding.stage.scale?.padding ?? 0.3,
    paddingOuter: (spec.encoding.stage.scale?.padding ?? 0.3) / 2,
  });
  const yScale = linearScale({ domain: axis.domain, range: [plot.y + plot.height, plot.y] });
  const yPixel = (v: number): number => yScale.map(v);
  placeWaterfallBars(bars, band, yPixel, plot);
  const base = buildWaterfallBase({
    spec,
    tokens,
    data,
    frame,
    plot,
    categories,
    categoryKeys,
    band,
    yScale,
    yTickValues: axis.tickValues,
    yLabels: axis.labels,
    format,
    sketch,
  });
  return {
    spec,
    tokens,
    frame,
    plot,
    bars,
    connectors: waterfallConnectors(bars, yPixel, plot),
    format,
    cornerRadius: Math.max(0, spec.cornerRadius ?? Math.min(2, tokens.radius.sm)),
    showLabels: spec.labels !== false,
    slotKeys: categoryKeys,
    base,
    sketch,
  };
}
