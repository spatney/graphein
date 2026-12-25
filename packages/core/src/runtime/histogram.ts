/**
 * Histogram model builder.
 *
 * A `histogram` bins a single quantitative field (reusing the shared `bin`
 * transform's {@link computeBins}) and draws the per-bin frequency as gapless
 * bars on a continuous x-axis, optionally split into overlaid or stacked series.
 * Like the combo builder, it resolves a synthetic `base` {@link CartesianModel} so
 * the existing axis chrome (`drawAxesUnderlay` / `drawOverlay`) renders the
 * gridlines, ticks, labels, legend and titles unchanged — the bars themselves are
 * painted by {@link drawHistogram}.
 */

import type { Datum, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { HistogramSpec } from '../spec/types';
import type { Emphasis } from '../interaction/types';
import { columnFormat } from '../util/columnFormat';
import { accessor, toKey, toNumber } from '../util/data';
import { binEdges, binIndex, computeBins, type BinLayout } from '../spec/transform/bin';
import { ticks as numericTicks } from '../ticks';
import { linearScale, type ContinuousScale } from '../scales';
import { ordinalColorScale, rgbaToCss } from '../color';
import { formatMeasure, formatValue, tickFormat, word } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { categoryColorOf, categoryLabel, resolvePalette } from './categories';
import { resolveContinuousDomain, tickNumbers } from './resolve';
import { choosesTicks, fitsAcross, fitsUpright, type TicksFit } from '../axes/tickFit';
import type { CartesianModel, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';

/**
 * Most bars a histogram draws. A `step` that needs more is widened: past this,
 * bars are thinner than a pixel, and a stray step would exhaust memory.
 */
export const MAX_HISTOGRAM_BINS = 2000;
/** Most bins whose edges are all worth a tick. */
const MAX_EDGE_TICKS = 12;

/** One resolved bin: `[start, end)`, and `[start, end]` for the last. */
export interface HistogramBinDatum {
  start: number;
  end: number;
  mid: number;
  /** Observations in the bin, over every series. */
  count: number;
  /** Height the bin reaches: its stack's total, or its tallest overlaid series. */
  value: number;
}

/** One distribution over the shared bins; a histogram without `encoding.series` has exactly one. */
export interface HistogramSeries {
  key: string;
  label: string;
  color: string;
  value: unknown;
  /** Observations per bin. */
  counts: number[];
  /** Each bar's span on the value axis. */
  base: number[];
  top: number[];
  /** Where the highlighted share of each bar ends, while a highlight is active. */
  lit?: number[];
}

export interface HistogramModel {
  spec: HistogramSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  bins: HistogramBinDatum[];
  series: HistogramSeries[];
  /** Several series share each bin's full width, so their bars are translucent. */
  overlaid: boolean;
  layout: BinLayout | null;
  /** What bar heights measure, and how to format them. */
  measure: { label: string; format?: string };
  /** Map a quantitative x value to a pixel. */
  xPixel: (v: number) => number;
  /** Map a bar height (count/density) to a pixel. */
  yPixel: (v: number) => number;
  /** Pixel of the y=0 baseline. */
  yBaseline: number;
  cornerRadius: number;
  /** Drives the shared axis underlay / overlay chrome. */
  base: CartesianModel;
  sketch: ResolvedSketch | null;
}

/** Frame facts the runtime knows but the spec doesn't. */
export interface HistogramContext {
  emphasis?: Emphasis | null;
  /** Unfiltered rows, so filtering a series away never recolors the others. */
  sourceData?: readonly Datum[];
}

/** The binned value per row. NaN where a row has none: missing values must not become a zero bin. */
function histogramValues(spec: HistogramSpec): Float64Array {
  const rows = spec.data ?? [];
  const read = accessor(spec.encoding.x.field);
  const values = new Float64Array(rows.length);
  for (let i = 0; i < rows.length; i++) values[i] = toNumber(read(rows[i]));
  return values;
}

interface Tally {
  key: string;
  value: unknown;
  counts: number[];
  lit?: number[];
}

/** Count rows per series and bin in one pass, keeping series in first-seen order. */
function tallyBins(
  spec: HistogramSpec,
  values: Float64Array,
  layout: BinLayout,
  edges: readonly number[],
  emphasis: Emphasis | null | undefined,
): Tally[] {
  const rows = spec.data ?? [];
  const extent = spec.bin?.extent;
  const field = spec.encoding.series?.field;
  const readSeries = field ? accessor(field) : () => undefined;
  const edge = (i: number): number => edges[i];
  const zeros = (): number[] => new Array<number>(layout.count).fill(0);
  const tallies = new Map<string, Tally>();
  for (let i = 0; i < rows.length; i++) {
    const v = values[i];
    if (Number.isNaN(v) || (extent && (v < extent[0] || v > extent[1]))) continue;
    const value = readSeries(rows[i]);
    const key = toKey(value);
    let tally = tallies.get(key);
    if (!tally) tallies.set(key, (tally = { key, value, counts: zeros(), lit: emphasis ? zeros() : undefined }));
    const bin = binIndex(layout, edge, v);
    tally.counts[bin]++;
    if (emphasis?.match(rows[i])) tally.lit![bin]++;
  }
  return [...tallies.values()];
}

/** Bar heights for per-bin counts: the counts, their running total, or either as a share of `total`. */
function barHeights(spec: HistogramSpec, counts: readonly number[], total: number, step: number): number[] {
  let running = 0;
  return counts.map((count) => {
    running += count;
    if (spec.cumulative) return spec.density ? running / total : running;
    return spec.density ? count / (total * step) : count;
  });
}

function measureOf(spec: HistogramSpec): { label: string; format?: string } {
  if (spec.cumulative) return spec.density ? { label: 'Cumulative share', format: '.0%' } : { label: 'Cumulative count' };
  return spec.density ? { label: word('Density'), format: '.3g' } : { label: word('Count') };
}

function resolveBins(
  spec: HistogramSpec,
  tokens: ThemeTokens,
  context: HistogramContext,
): { layout: BinLayout | null; bins: HistogramBinDatum[]; series: HistogramSeries[] } {
  const values = histogramValues(spec);
  const layout = computeBins(values, { ...spec.bin, limit: MAX_HISTOGRAM_BINS });
  if (!layout) return { layout, bins: [], series: [] };
  const edges = Array.from({ length: layout.count + 1 }, (_, i) => i).map(binEdges(layout));
  const tallies = tallyBins(spec, values, layout, edges, context.emphasis);

  const field = spec.encoding.series?.field;
  const colorOf = field
    ? categoryColorOf(spec.palette, tokens, field, spec.data ?? [], context.sourceData)
    : () => spec.color ?? rgbaToCss(ordinalColorScale({ domain: [''], palette: resolvePalette(spec.palette, tokens) }).map(''));
  const sizeOf = (tally: Tally): number => tally.counts.reduce((sum, n) => sum + n, 0);
  const everyRow = tallies.reduce((sum, tally) => sum + sizeOf(tally), 0);
  const stacked = field !== undefined && spec.stack === true;

  const levels = new Array<number>(layout.count).fill(0);
  const reached = new Array<number>(layout.count).fill(0);
  const series = tallies.map((tally): HistogramSeries => {
    // A stack is one distribution, so its parts share a denominator; overlaid
    // series are compared by shape, so each is normalized on its own.
    const total = stacked ? everyRow : sizeOf(tally);
    const base = levels.slice();
    const top = barHeights(spec, tally.counts, total, layout.step).map((height, i) => base[i] + height);
    const lit = tally.lit && barHeights(spec, tally.lit, total, layout.step).map((height, i) => base[i] + height);
    top.forEach((level, i) => {
      if (stacked) levels[i] = level;
      reached[i] = Math.max(reached[i], level);
    });
    return {
      key: tally.key,
      label: tally.key === '' ? word('(blank)') : categoryLabel(tally.value, spec.encoding.series?.format),
      color: colorOf(tally.key),
      value: tally.value,
      counts: tally.counts,
      base,
      top,
      lit,
    };
  });
  const bins = reached.map((value, i): HistogramBinDatum => ({
    start: edges[i],
    end: edges[i + 1],
    mid: (edges[i] + edges[i + 1]) / 2,
    count: series.reduce((sum, s) => sum + s.counts[i], 0),
    value,
  }));
  return { layout, bins, series };
}

/** Room for the ticks of each axis, once the plot's size is known. */
interface HistogramRoom {
  x?: TicksFit;
  y?: TicksFit;
}

function histogramAxes(spec: HistogramSpec, bins: HistogramBinDatum[], measure: { format?: string }, room: HistogramRoom = {}) {
  // The x domain is the full bin extent, not just observed min/max, so empty edge
  // bins keep their reserved bar width and tick labels align with bin boundaries.
  const xDomain: [number, number] = bins.length ? [bins[0].start, bins[bins.length - 1].end] : [0, 1];
  const xAxis = spec.axes?.x ?? {};
  const xFmt = columnFormat(spec.data ?? [], spec.encoding.x.field, spec.encoding.x.format ?? xAxis.format);
  // A chosen bin width is read off the axis, so its edges are the ticks while they fit.
  const byEdge = spec.bin?.step !== undefined && xAxis.ticks === undefined && bins.length > 0 && bins.length <= MAX_EDGE_TICKS;
  const edges = byEdge ? [...bins.map((bin) => bin.start), xDomain[1]] : undefined;
  // Nice ticks can reach past the bins; label placement would pull those onto the plot edge.
  const slack = (xDomain[1] - xDomain[0]) * 1e-9;
  const inside = (values: readonly number[]): number[] => values.filter((v) => v >= xDomain[0] - slack && v <= xDomain[1] + slack);
  const labelsOf = (values: readonly number[]): string[] => {
    const format = tickFormat(xAxis.format, xFmt, values);
    return values.map((v) => formatValue(v, format));
  };
  let count = xAxis.ticks ?? 8;
  let xTickValues = inside(tickNumbers(xAxis.tickValues) ?? edges ?? numericTicks(xDomain[0], xDomain[1], count));
  const placesOf = (values: readonly number[]): number[] => values.map((v) => (v - xDomain[0]) / (xDomain[1] - xDomain[0]));
  while (room.x && count > 1 && !room.x(placesOf(xTickValues), labelsOf(xTickValues))) {
    const fewer = inside(numericTicks(xDomain[0], xDomain[1], --count));
    if (fewer.length < 2) break;
    xTickValues = fewer;
  }
  const xLabels = labelsOf(xTickValues);

  const yAxis = spec.axes?.y ?? {};
  const yFmt = yAxis.format ?? measure.format;
  const peak = bins.reduce((max, bin) => Math.max(max, bin.value), 0);
  // Counts are whole numbers, so a small one never gets fractional ticks.
  const yTickCount = spec.density ? yAxis.ticks ?? 5 : Math.min(yAxis.ticks ?? 5, Math.max(1, Math.ceil(peak)));
  const y = resolveContinuousDomain({
    data: [], field: '', rawDomain: [0, peak || 1], zeroDefault: true, tickCount: yTickCount, explicitTicks: tickNumbers(yAxis.tickValues), format: yFmt,
    fits: room.y && ((places) => room.y!(places, [])),
  });
  const yTicks = tickFormat(yAxis.format, measure.format, y.tickValues);
  const yLabels = y.tickValues.map((v) => formatMeasure(v, yTicks));
  return { xDomain, xTickValues, xPlaces: placesOf(xTickValues), yPlaces: y.places, xLabels, yDomain: y.domain, yTickValues: y.tickValues, yLabels, yFmt };
}

type HistogramAxes = ReturnType<typeof histogramAxes>;

function histogramFrame(
  spec: HistogramSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
  axes: HistogramAxes,
  series: readonly HistogramSeries[],
  yTitle: string,
): Frame {
  const legend = typeof spec.legend === 'object' ? spec.legend : {};
  const showLegend = typeof spec.legend === 'boolean' ? spec.legend : legend.show ?? true;
  const items: LegendItem[] = series.map((s) => ({ label: s.label, color: s.color, symbol: 'square' }));
  return computeFrame({
    width: opts.width,
    height: opts.height,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: typeof spec.title === 'string' ? { text: spec.title } : spec.title ? { text: spec.title.text, subtitle: spec.title.subtitle } : undefined,
    legend: showLegend && items.length > 1 ? { items, position: legend.position ?? (items.length > 8 ? 'right' : 'top'), title: legend.title } : undefined,
    xAxis: { show: spec.axes?.x?.show !== false, labels: axes.xLabels, title: spec.axes?.x?.title ?? spec.encoding.x.title, edgeAnchored: true },
    yAxis: { show: spec.axes?.y?.show !== false, labels: axes.yLabels, title: yTitle },
  });
}

function histogramBase(input: {
  spec: HistogramSpec;
  tokens: ThemeTokens;
  frame: Frame;
  xScale: ContinuousScale;
  yScale: ContinuousScale;
  axes: HistogramAxes;
  series: readonly HistogramSeries[];
  yTitle: string;
  sketch: ResolvedSketch | null;
}): CartesianModel {
  const { spec, tokens, frame, xScale, yScale, axes, series, yTitle, sketch } = input;
  const xModel: XModel = {
    kind: 'linear',
    field: spec.encoding.x.field,
    type: 'quantitative',
    continuous: xScale,
    bandwidth: 0,
    pixel: (value) => {
      const n = toNumber(value);
      return Number.isNaN(n) ? undefined : xScale.map(n);
    },
  };
  // Default vertical (x) gridlines off — histograms read on horizontal count /
  // density gridlines, while the custom renderer paints the actual bins.
  return {
    spec: {
      type: 'bar', data: spec.data ?? [],
      encoding: { x: spec.encoding.x, y: { field: '__count', title: yTitle, format: axes.yFmt } },
      axes: { ...spec.axes, x: { grid: false, ...spec.axes?.x } },
      title: spec.title, padding: spec.padding, legend: spec.legend, annotations: spec.annotations,
    },
    tokens,
    frame,
    plot: frame.plot,
    x: xModel,
    y: { field: '__count', scale: yScale, baseline: yScale.map(0), pixel: (v) => yScale.map(toNumber(v)) },
    series: series.length > 1 ? series.map((s) => ({ key: s.key, label: s.label, color: s.color, value: s.value, rows: [] })) : [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks: axes.xTickValues.map((v, i) => ({ value: v, pos: xScale.map(v), label: axes.xLabels[i] })),
    yTicks: axes.yTickValues.map((v, i) => ({ value: v, pos: yScale.map(v), label: axes.yLabels[i] })),
    colorOf: (key) => series.find((s) => s.key === key)?.color ?? '',
    sketch,
  };
}

export function buildHistogramModel(
  spec: HistogramSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
  context: HistogramContext = {},
): HistogramModel {
  const sketch = resolveSketch(spec);
  const { layout, bins, series } = resolveBins(spec, tokens, context);
  const measure = measureOf(spec);
  const yTitle = spec.axes?.y?.title ?? measure.label;
  const frameWith = (labelled: HistogramAxes): Frame => histogramFrame(spec, tokens, opts, labelled, series, yTitle);
  let axes = histogramAxes(spec, bins, measure);
  let frame = frameWith(axes);
  const room = {
    x: choosesTicks(spec.axes?.x) ? fitsAcross(frame.plot.width, tokens) : undefined,
    y: choosesTicks(spec.axes?.y) ? fitsUpright(frame.plot.height, tokens) : undefined,
  };
  if (room.x?.(axes.xPlaces, axes.xLabels) === false || room.y?.(axes.yPlaces, axes.yLabels) === false) {
    axes = histogramAxes(spec, bins, measure, room);
    frame = frameWith(axes);
  }
  const { plot } = frame;
  const xScale = linearScale({ domain: axes.xDomain, range: [plot.x, plot.x + plot.width] });
  const yScale = linearScale({ domain: axes.yDomain, range: [plot.y + plot.height, plot.y] });
  return {
    spec,
    tokens,
    frame,
    plot,
    bins,
    series,
    overlaid: series.length > 1 && spec.stack !== true,
    layout,
    measure,
    xPixel: (v) => xScale.map(v),
    yPixel: (v) => yScale.map(v),
    yBaseline: yScale.map(0),
    cornerRadius: Math.max(0, spec.cornerRadius ?? Math.min(3, tokens.radius.sm)),
    base: histogramBase({ spec, tokens, frame, xScale, yScale, axes, series, yTitle, sketch }),
    sketch,
  };
}
