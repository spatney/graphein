/**
 * Histogram model builder.
 *
 * A `histogram` bins a single quantitative field (reusing the shared `bin`
 * transform's {@link computeBins}) and draws the per-bin frequency as gapless
 * bars on a continuous x-axis. Like the combo builder, it resolves a synthetic
 * `base` {@link CartesianModel} so the existing axis chrome (`drawAxesUnderlay` /
 * `drawOverlay`) renders the gridlines, ticks, labels and titles unchanged — the
 * bars themselves are painted by {@link drawHistogram}.
 */

import type { Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { HistogramSpec } from '../spec/types';
import { accessor, toNumber } from '../util/data';
import { computeBins, type BinLayout } from '../spec/transform';
import { ticks as numericTicks } from '../ticks';
import { linearScale } from '../scales';
import { ordinalColorScale, rgbaToCss } from '../color';
import { formatNumber, formatValue } from '../format';
import { computeFrame, NO_PADDING, type Frame } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { CartesianModel, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';

/** One resolved histogram bin (closed-open `[start, end)`). */
export interface HistogramBinDatum {
  start: number;
  end: number;
  mid: number;
  /** Raw observation count in the bin. */
  count: number;
  /** Plotted height: `count`, or a probability density when `density:true`. */
  value: number;
}

export interface HistogramModel {
  spec: HistogramSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  bins: HistogramBinDatum[];
  layout: BinLayout | null;
  color: string;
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

function firstPaletteColor(tokens: ThemeTokens): string {
  return rgbaToCss(ordinalColorScale({ domain: ['0'], palette: tokens.color.palette }).map('0'));
}

function histogramValues(spec: HistogramSpec): number[] {
  const read = accessor(spec.encoding.x.field);
  const values: number[] = [];
  // Histograms represent only finite quantitative observations. Missing or
  // nonnumeric rows are accounted for by the renderer/report path rather than
  // being coerced into a zero bin.
  for (const row of spec.data ?? []) {
    const n = toNumber(read(row));
    if (!Number.isNaN(n)) values.push(n);
  }
  return values;
}

function histogramBins(spec: HistogramSpec, values: number[]): { layout: BinLayout | null; bins: HistogramBinDatum[] } {
  const binOpts = spec.bin ?? {};
  const layout = computeBins(values, {
    maxbins: binOpts.maxbins,
    step: binOpts.step,
    extent: binOpts.extent,
    nice: binOpts.nice,
  });
  const bins: HistogramBinDatum[] = [];
  if (!layout) return { layout, bins };
  // Bins are closed-open except the final bin, where computeBins' extent and the
  // clamped index keep the maximum observation represented.
  const counts = new Array<number>(layout.count).fill(0);
  let total = 0;
  for (const v of values) {
    if (binOpts.extent && (v < binOpts.extent[0] || v > binOpts.extent[1])) continue;
    let idx = Math.floor((v - layout.start) / layout.step + 1e-9);
    if (idx < 0) idx = 0;
    if (idx > layout.count - 1) idx = layout.count - 1;
    counts[idx]++;
    total++;
  }
  const denom = total || 1;
  // Density mode preserves area (count / total / width); count mode preserves
  // raw frequencies. The raw `count` is retained for reports and tooltips.
  for (let i = 0; i < layout.count; i++) {
    const start = layout.start + i * layout.step;
    const end = start + layout.step;
    const count = counts[i];
    const value = spec.density ? count / (denom * layout.step) : count;
    bins.push({ start, end, mid: (start + end) / 2, count, value });
  }
  return { layout, bins };
}

function histogramDomainsAndTicks(spec: HistogramSpec, layout: BinLayout | null, bins: HistogramBinDatum[]) {
  // The x domain is the full bin extent, not just observed min/max, so empty edge
  // bins keep their reserved bar width and tick labels align with bin boundaries.
  const xDomain: [number, number] = layout ? [layout.start, layout.start + layout.count * layout.step] : [0, 1];
  const yMax = bins.reduce((m, b) => Math.max(m, b.value), 0);
  const yTickValues = numericTicks(0, yMax || 1, spec.axes?.y?.ticks ?? 5);
  const yTop = Math.max(yMax, yTickValues[yTickValues.length - 1] ?? yMax) || 1;
  const yDomain: [number, number] = [0, yTop];
  const xFmt = spec.encoding.x.format ?? spec.axes?.x?.format;
  const xTickValues = numericTicks(xDomain[0], xDomain[1], spec.axes?.x?.ticks ?? 8);
  const xLabels = xTickValues.map((v) => (xFmt ? formatValue(v, xFmt) : formatNumber(v, ',')));
  const yFmt = spec.axes?.y?.format ?? (spec.density ? '.3~f' : undefined);
  const yLabels = yTickValues.map((v) => (yFmt ? formatValue(v, yFmt) : formatNumber(v, ',')));
  return { xDomain, yDomain, xTickValues, yTickValues, xLabels, yLabels, yFmt };
}

function histogramFrame(
  spec: HistogramSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
  xLabels: string[],
  yLabels: string[],
): Frame {
  return computeFrame({
    width: opts.width,
    height: opts.height,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: typeof spec.title === 'string' ? { text: spec.title } : spec.title ? { text: spec.title.text, subtitle: spec.title.subtitle } : undefined,
    xAxis: { show: spec.axes?.x?.show !== false, labels: xLabels, title: spec.axes?.x?.title ?? spec.encoding.x.title, edgeAnchored: true },
    yAxis: { show: spec.axes?.y?.show !== false, labels: yLabels, title: spec.axes?.y?.title ?? (spec.density ? 'Density' : 'Count') },
  });
}

function histogramBase(input: {
  spec: HistogramSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  xScale: ReturnType<typeof linearScale>;
  yScale: ReturnType<typeof linearScale>;
  yBaseline: number;
  xTickValues: number[];
  yTickValues: number[];
  xLabels: string[];
  yLabels: string[];
  color: string;
  yFmt?: string;
  sketch: ResolvedSketch | null;
}): CartesianModel {
  const { spec, tokens, frame, plot, xScale, yScale, yBaseline, xTickValues, yTickValues, xLabels, yLabels, color, yFmt, sketch } = input;
  const field = spec.encoding.x.field;
  const xModel: XModel = {
    kind: 'linear',
    field,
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
    spec: { type: 'bar', data: spec.data ?? [], encoding: { x: spec.encoding.x, y: { field: '__count', title: spec.axes?.y?.title ?? (spec.density ? 'Density' : 'Count'), format: yFmt } },
      axes: { ...spec.axes, x: { grid: false, ...spec.axes?.x } }, title: spec.title, padding: spec.padding },
    tokens,
    frame,
    plot,
    x: xModel,
    y: { field: '__count', scale: yScale, baseline: yBaseline, pixel: (v) => yScale.map(toNumber(v)) },
    series: [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks: xTickValues.map((v, i) => ({ value: v, pos: xScale.map(v), label: xLabels[i] })),
    yTicks: yTickValues.map((v, i) => ({ value: v, pos: yScale.map(v), label: yLabels[i] })),
    colorOf: () => color,
    sketch,
  };
}

export function buildHistogramModel(
  spec: HistogramSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
): HistogramModel {
  const sketch = resolveSketch(spec);
  const { layout, bins } = histogramBins(spec, histogramValues(spec));
  const ticks = histogramDomainsAndTicks(spec, layout, bins);
  const frame = histogramFrame(spec, tokens, opts, ticks.xLabels, ticks.yLabels);
  const plot = frame.plot;
  const xScale = linearScale({ domain: ticks.xDomain, range: [plot.x, plot.x + plot.width] });
  const yScale = linearScale({ domain: ticks.yDomain, range: [plot.y + plot.height, plot.y] });
  const xPixel = (v: number): number => xScale.map(v);
  const yPixel = (v: number): number => yScale.map(v);
  const yBaseline = yScale.map(0);
  const color = spec.color ?? firstPaletteColor(tokens);
  const cornerRadius = Math.max(0, spec.cornerRadius ?? Math.min(3, tokens.radius.sm));
  const base = histogramBase({
    spec,
    tokens,
    frame,
    plot,
    xScale,
    yScale,
    yBaseline,
    xTickValues: ticks.xTickValues,
    yTickValues: ticks.yTickValues,
    xLabels: ticks.xLabels,
    yLabels: ticks.yLabels,
    color,
    yFmt: ticks.yFmt,
    sketch,
  });

  return {
    spec,
    tokens,
    frame,
    plot,
    bins,
    layout,
    color,
    xPixel,
    yPixel,
    yBaseline,
    cornerRadius,
    base,
    sketch,
  };
}
