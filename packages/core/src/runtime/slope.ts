/**
 * Slope chart model builder.
 *
 * A `slope` reads tidy rows of `{ x, y, series }` and resolves one line per
 * series across ordinal x positions. Like waterfall/combo, it builds a synthetic
 * cartesian `base` model so the shared axis chrome can draw the frame, ticks and
 * titles while `drawSlope` owns the connecting lines, points and direct labels.
 */

import type { Datum, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { SlopeSpec } from '../spec/types';
import { accessor, toKey, toNumber, extent } from '../util/data';
import { pointScale, type ContinuousScale } from '../scales';
import { formatMeasure, tickFormat } from '../format';
import { fontString, measureText } from '../render/text';
import { computeFrame, type Frame } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { CartesianChartSpec, CartesianModel, Tick, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';
import { categoryColorOf, categoryRecords } from './categories';
import { resolveContinuousDomain, tickNumbers } from './resolve';
import { valueScale } from './valueScale';

export interface SlopePoint {
  catKey: string;
  label: string;
  value: number;
  x: number;
  y: number;
  /** The row drawn here, so a highlight on any column can match it. */
  row: Datum;
}

export interface SlopeSeries {
  key: string;
  label: string;
  value: unknown;
  color: string;
  points: SlopePoint[];
}

export interface SlopeModel {
  spec: SlopeSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  series: SlopeSeries[];
  categories: string[];
  format?: string;
  showLabels: boolean;
  /** Measured width of the left/right direct end-label boxes (px). */
  leftLabelW: number;
  rightLabelW: number;
  base: CartesianModel;
  sketch: ResolvedSketch | null;
}

function titleInput(spec: SlopeSpec): { text?: string; subtitle?: string } | undefined {
  if (typeof spec.title === 'string') return { text: spec.title };
  if (spec.title) return { text: spec.title.text, subtitle: spec.title.subtitle };
  return undefined;
}

function fmtTick(v: number, f?: string): string {
  return formatMeasure(v, f);
}

interface SlopeGroup {
  key: string;
  label: string;
  value: unknown;
  values: Map<string, { value: number; row: Datum }>;
}

interface SlopeGroups {
  categories: string[];
  categoryLabels: Map<string, string>;
  grouped: Map<string, SlopeGroup>;
}

function resolveSlopeGroups(spec: SlopeSpec, data: Datum[]): SlopeGroups {
  const xField = spec.encoding.x.field;
  // Slopes are ordinal: the x positions are category slots even when the raw
  // values are Dates. Keys drive the point scale; labels stay formatted for axes
  // and endpoint captions.
  const categoryList = categoryRecords(data, xField, Array.isArray(spec.encoding.x.scale?.domain) ? spec.encoding.x.scale.domain : undefined, spec.axes?.x?.format ?? spec.encoding.x.format);
  const categories = categoryList.map((category) => category.key);
  const categoryLabels = new Map(categoryList.map((category) => [category.key, category.label]));
  const readX = accessor(xField);
  const readY = accessor(spec.encoding.y.field);
  const readSeries = accessor(spec.encoding.series.field);
  const grouped = new Map<string, SlopeGroup>();
  for (const { key, label, raw } of categoryRecords(data, spec.encoding.series.field, undefined, spec.encoding.series.format)) {
    grouped.set(key, { key, label, value: raw, values: new Map() });
  }
  // Only the first y value per (series, category) is used. A slope connects the
  // observed endpoints; it does not aggregate duplicate observations silently.
  for (const row of data) {
    const values = grouped.get(toKey(readSeries(row)))!.values;
    const catKey = toKey(readX(row));
    const value = toNumber(readY(row));
    if (!Number.isNaN(value) && !values.has(catKey)) values.set(catKey, { value, row });
  }
  return { categories, categoryLabels, grouped };
}

function resolveSlopeY(spec: SlopeSpec, data: Datum[]): {
  yDomain: [number, number];
  yTickValues: number[];
  yLabels: string[];
  format?: string;
} {
  const [d0, d1] = extent(data, spec.encoding.y.field) ?? [0, 1];
  const { domain: yDomain, tickValues: yTickValues } = resolveContinuousDomain({
    data,
    field: spec.encoding.y.field,
    scale: spec.encoding.y.scale,
    // An unchanged value draws a level line mid-plot, with a unit of air around it.
    rawDomain: d0 === d1 ? [d0 - 1, d1 + 1] : [d0, d1],
    tickCount: spec.axes?.y?.ticks ?? 5,
    explicitTicks: tickNumbers(spec.axes?.y?.tickValues),
  });
  const own = spec.axes?.y?.format;
  const format = spec.format ?? spec.encoding.y.format;
  const ticks = tickFormat(own, format, yTickValues);
  return { yDomain, yTickValues, yLabels: yTickValues.map((v) => fmtTick(v, ticks)), format: format ?? own };
}

function measureEndLabels(
  groups: SlopeGroups['grouped'],
  categories: string[],
  fmt: string | undefined,
  tokens: ThemeTokens,
  width: number,
  showLabels: boolean,
): { leftLabelW: number; rightLabelW: number } {
  if (!showLabels) return { leftLabelW: 0, rightLabelW: 0 };
  // The left end carries the series name + first value, the right end the last
  // value. Measure them so short labels give the lines more width instead of
  // using a fixed decorative margin.
  let leftLabelW = 0;
  let rightLabelW = 0;
  const boldTiny = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.bold);
  const mediumTiny = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.medium);
  const normTiny = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.normal);
  for (const group of groups.values()) {
    const present = categories.filter((c) => group.values.has(c));
    if (present.length === 0) continue;
    const firstV = group.values.get(present[0])!.value;
    const lastV = group.values.get(present[present.length - 1])!.value;
    leftLabelW = Math.max(leftLabelW, measureText(group.label, boldTiny).width, measureText(fmtTick(firstV, fmt), normTiny).width);
    rightLabelW = Math.max(rightLabelW, measureText(fmtTick(lastV, fmt), mediumTiny).width);
  }
  return {
    leftLabelW: Math.max(18, Math.min(Math.max(18, Math.floor(width * 0.28)), Math.ceil(leftLabelW))),
    rightLabelW: Math.max(18, Math.min(Math.max(18, Math.floor(width * 0.18)), Math.ceil(rightLabelW))),
  };
}

function slopeFrame(input: {
  spec: SlopeSpec;
  tokens: ThemeTokens;
  opts: BuildOptions;
  categories: string[];
  categoryLabels: Map<string, string>;
  yLabels: string[];
  showLabels: boolean;
  leftLabelW: number;
  rightLabelW: number;
}): { frame: Frame; xShow: boolean; yAxisVisible: boolean; yTicksVisible: boolean; yTitle?: string } {
  const { spec, tokens, opts, categories, categoryLabels, yLabels, showLabels, leftLabelW, rightLabelW } = input;
  // End-label blocks are placed inside the plot; only marker overhang needs
  // outer space. Slopes hide default axis ticks unless explicitly requested so
  // direct labels remain the primary reading surface.
  const labelBand = 8;
  const gutters = showLabels
    ? { top: labelBand, right: rightLabelW + 8, bottom: labelBand, left: leftLabelW + 8 }
    : { top: 0, right: 0, bottom: 0, left: 0 };
  // The caller's padding insets the whole frame around those gutters; replacing
  // them would push the end labels off the canvas.
  const outer = { top: 0, right: 0, bottom: 0, left: 0, ...spec.padding };
  const xFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const widestXLabel = categories.length ? Math.max(...categories.map((c) => measureText(categoryLabels.get(c) ?? c, xFont).width)) : 0;
  const xShow = spec.axes?.x?.show !== false && categories.length <= Math.max(2, Math.floor(opts.width / 52)) && widestXLabel <= opts.width * 0.35;
  const yAxisVisible = spec.axes?.y?.show !== false;
  // Numeric y ticks are opt-in for slopes; a measure title is independent so a
  // caller can label the scale without crowding every small multiple with ticks.
  const yTicksVisible = yAxisVisible && spec.axes?.y?.labels !== false &&
    (spec.axes?.y?.show === true || spec.axes?.y?.labels === true || !!spec.axes?.y?.tickValues?.length);
  const yTitle = yAxisVisible ? spec.axes?.y?.title ?? spec.encoding.y.title : undefined;
  return {
    frame: computeFrame({
      width: Math.max(1, opts.width - outer.left - outer.right),
      height: Math.max(1, opts.height - outer.top - outer.bottom),
      originX: outer.left,
      originY: outer.top,
      padding: gutters,
      font: tokens.font,
      title: titleInput(spec),
      xAxis: {
        show: xShow,
        labels: categories.map((c) => categoryLabels.get(c) ?? c),
        title: spec.axes?.x?.title ?? spec.encoding.x.title,
        edgeAnchored: categories.length <= 2,
        labelAngle: spec.axes?.x?.labelAngle,
      },
      yAxis: { show: yTicksVisible || !!yTitle, labels: yTicksVisible ? yLabels : [], title: yTitle },
    }),
    xShow,
    yAxisVisible,
    yTicksVisible,
    yTitle,
  };
}

function resolveSlopeSeries(
  spec: SlopeSpec,
  tokens: ThemeTokens,
  groups: SlopeGroups['grouped'],
  categories: string[],
  categoryLabels: Map<string, string>,
  point: ReturnType<typeof pointScale>,
  yScale: ContinuousScale,
  colorOf: (key: string) => string,
): SlopeSeries[] {
  return [...groups.values()].map((group) => {
    // Missing endpoints stay missing, as do values a log axis cannot place. A
    // one-point series draws its point/label but never invents a comparison
    // segment to a fabricated second endpoint.
    const points = categories.map((catKey): SlopePoint | null => {
      const entry = group.values.get(catKey);
      const x = point.map(catKey);
      if (!entry || x == null) return null;
      const y = yScale.map(entry.value);
      return Number.isFinite(y)
        ? { catKey, label: categoryLabels.get(catKey) ?? catKey, value: entry.value, x, y, row: entry.row }
        : null;
    }).filter((p): p is SlopePoint => p !== null);
    let color = colorOf(group.key);
    if (spec.colorByChange && points.length >= 2) {
      const delta = points[points.length - 1].value - points[0].value;
      color = delta > 0 ? tokens.color.positive : delta < 0 ? tokens.color.negative : tokens.color.textMuted;
    } else if (spec.colorByChange) color = tokens.color.textMuted;
    return { key: group.key, label: group.label, value: group.value, color, points };
  });
}

export interface SlopeBuildOptions extends BuildOptions {
  /** Unfiltered rows, so cross-filtering never reassigns series colors. */
  colorSource?: readonly Datum[];
}

export function buildSlopeModel(spec: SlopeSpec, tokens: ThemeTokens, opts: SlopeBuildOptions): SlopeModel {
  const data = (spec.data ?? []) as Datum[];
  const xField = spec.encoding.x.field;
  const yField = spec.encoding.y.field;
  const sketch = resolveSketch(spec);
  const { categories, categoryLabels, grouped } = resolveSlopeGroups(spec, data);
  const { yDomain, yTickValues, yLabels, format: fmt } = resolveSlopeY(spec, data);
  const showLabels = spec.labels !== false;
  const { leftLabelW, rightLabelW } = measureEndLabels(grouped, categories, fmt, tokens, opts.width, showLabels);
  const { frame, xShow, yAxisVisible, yTicksVisible, yTitle } = slopeFrame({
    spec, tokens, opts, categories, categoryLabels, yLabels, showLabels, leftLabelW, rightLabelW,
  });
  const plot = frame.plot;

  const point = pointScale({ domain: categories, range: [plot.x, plot.x + plot.width], padding: 0.5 });
  const yScale = valueScale(spec.encoding.y.scale, yDomain, [plot.y + plot.height, plot.y]);
  const colorOf = categoryColorOf(spec.palette, tokens, spec.encoding.series.field, data, opts.colorSource);
  const series = resolveSlopeSeries(spec, tokens, grouped, categories, categoryLabels, point, yScale, colorOf);

  const baseAxes = {
    ...spec.axes,
    x: { ...spec.axes?.x, show: xShow, labels: xShow ? spec.axes?.x?.labels : false },
    y: { ...spec.axes?.y, grid: spec.axes?.y?.grid ?? false, show: yAxisVisible, labels: yTicksVisible },
  };
  const baseSpec: CartesianChartSpec = {
    type: 'line',
    data,
    encoding: {
      x: spec.encoding.x,
      y: { field: yField, title: yTitle, format: fmt },
    },
    axes: baseAxes,
    title: spec.title,
    padding: spec.padding,
  };

  const xModel: XModel = {
    kind: 'point',
    field: xField,
    type: 'ordinal',
    categories,
    point,
    bandwidth: 0,
    pixel: (v) => point.map(toKey(v)),
  };
  const xTicks: Tick[] = categories
    .map((key): Tick | null => {
      const pos = point.map(key);
      return pos == null ? null : { value: key, pos, label: categoryLabels.get(key) ?? key };
    })
    .filter((t): t is Tick => t !== null);
  const yTicks: Tick[] = yTickValues.map((v, i) => ({ value: v, pos: yScale.map(v), label: yLabels[i] }));

  const base: CartesianModel = {
    spec: baseSpec,
    tokens,
    frame,
    plot,
    x: xModel,
    y: { field: yField, scale: yScale, baseline: yScale.map(0), pixel: (v) => yScale.map(toNumber(v)) },
    series: [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks,
    yTicks,
    colorOf: () => tokens.color.text,
    sketch,
  };

  return {
    spec,
    tokens,
    frame,
    plot,
    series,
    categories,
    format: fmt,
    showLabels,
    leftLabelW,
    rightLabelW,
    base,
    sketch,
  };
}
