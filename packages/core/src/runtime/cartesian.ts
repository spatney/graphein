/**
 * Cartesian model builder.
 *
 * Turns a line / area / bar / scatter spec + resolved theme + pixel size into a
 * fully-resolved drawing model: x/y scales, the plot rect, series split, color
 * mapping, and positioned axis ticks. Charts consume this model and only worry
 * about drawing marks. Heatmap, pie, kpi, table, and matrix are non-cartesian
 * and build their own models.
 */

import type { Datum, FieldType, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type {
  AreaSpec,
  AxisConfig,
  BarSpec,
  BoxSpec,
  CurveType,
  FieldDef,
  LegendConfig,
  LineSpec,
  ScaleConfig,
  ScatterSpec,
  ViolinSpec,
} from '../spec/types';
import {
  accessor,
  groupBySeries,
  inferType,
  toDate,
  toKey,
  toNumber,
  toTime,
  type Series,
} from '../util/data';
import { niceDomain, timeTicks } from '../ticks';
import {
  bandScale,
  continuousScale,
  pointScale,
  timeScale,
  type BandScale,
  type ContinuousScale,
  type PointScale,
} from '../scales';
import {
  curveCatmullRom,
  curveLinear,
  curveMonotoneX,
  curveStep,
  curveStepAfter,
  curveStepBefore,
  type Curve,
} from '../shape';
import { ordinalColorScale } from '../color';
import { rgbaToCss } from '../color';
import { formatNumber, formatValue, isNumberFormat, smartDate, tickFormat } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { labelRoom, labelsNameSeries } from '../charts/dataLabels';
import { maxScatterRadius } from '../charts/scatter';
import { hidesOutliers, whiskerExtent } from '../charts/distribution';
import { rampLegendHeight } from '../charts/colorRamp';
import { resolveMeasureColors, type MeasureColors } from '../charts/measureColors';
import { measureText, fontString } from '../render/text';
import { autoInsightAnnotations } from '../analyze/autoInsights';
import type { Annotation, ChartSpec } from '../spec/types';
import type { Emphasis, LegendHitRegion } from '../interaction/types';
import type { CartesianGeometry } from '../charts/geometry';
import { categoryOrder, categoryRecords, paletteFor, type CategoryRecord } from './categories';
import { columnsExtent, normalizeStacks, parseColumns, stackExtent, type ColumnCache, type PlottedFields, type SeriesColumns } from './columns';
import { resolveContinuousDomain } from './resolve';
import { choosesTicks, fitAxis, fitsAcross, fitsUpright, type TicksFit } from '../axes/tickFit';
import { fitTrends, rememberTrends, trendReach, withTrends } from './trends';
import { clampView, zoomOptions } from './viewport';
import { yearRange } from '../util/years';

export type CartesianChartSpec = LineSpec | AreaSpec | BarSpec | ScatterSpec | BoxSpec | ViolinSpec;

export type XKind = 'linear' | 'time' | 'band' | 'point';

export interface Tick {
  value: number | string;
  /** Pixel position along the axis. */
  pos: number;
  label: string;
}

export interface XModel {
  kind: XKind;
  field: string;
  type: FieldType;
  /** Band/point category domain. */
  categories?: string[];
  band?: BandScale;
  point?: PointScale;
  /** Continuous (linear/time) scale; domain in numbers or epoch ms. */
  continuous?: ContinuousScale;
  /** The whole domain a zoomed axis shows part of. */
  full?: [number, number];
  /** The largest x in the data, which a live view of it follows. */
  latest?: number;
  /** Category width for band scales (0 otherwise). */
  bandwidth: number;
  /** Project a data value to its center pixel, or undefined if unmappable. */
  pixel(value: unknown): number | undefined;
}

export interface YModel {
  field?: string;
  scale: ContinuousScale;
  /** Pixel of the zero baseline, clamped into the plot. */
  baseline: number;
  pixel(value: unknown): number;
}

export interface ResolvedSeries {
  key: string;
  label: string;
  color: string;
  value: unknown;
  rows: Datum[];
}

export interface CartesianModel {
  spec: CartesianChartSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  x: XModel;
  y: YModel;
  series: ResolvedSeries[];
  seriesField?: string;
  stacked: boolean;
  /** Whether stacks show shares of 100% rather than values. */
  normalized?: boolean;
  /** Whether marks span from `y` to `y2` instead of rising from the baseline. */
  ranged?: boolean;
  /**
   * Bar orientation. Only `bar` ever sets `'horizontal'`; every other chart is
   * `'vertical'`. In horizontal mode the `x` (category/band) axis runs vertically
   * and the `y` (value) axis runs horizontally — so `x.pixel`/`x.bandwidth` are
   * vertical extents and `y.pixel`/`y.baseline` are horizontal ones. Consumers map
   * an (category-axis, value-axis) pixel pair to screen coords via {@link project}.
   */
  orientation: 'vertical' | 'horizontal';
  /**
   * Map a (category-axis pixel, value-axis pixel) pair to screen `{x, y}`,
   * accounting for orientation. Vertical is the identity; horizontal swaps the
   * pair (value → screen x, category → screen y).
   */
  project(catPixel: number, valPixel: number): { x: number; y: number };
  xTicks: Tick[];
  yTicks: Tick[];
  colorOf(key: string): string;
  /** Stable first-seen series keys used for palette assignment. */
  colorDomain?: string[];
  /** Hand-drawn render settings, or null for the default clean rendering. */
  sketch: ResolvedSketch | null;
  /**
   * Active highlight for this frame (matching rows full strength, the rest dimmed),
   * or null when nothing is selected. Set externally by the runtime from the spec's
   * `highlight` param + the shared store; `buildCartesianModel` leaves it null.
   */
  emphasis?: Emphasis | null;
  /**
   * Entrance animation progress (0..1) for mark-aware entrances: bars grow from
   * the value baseline and scatter points pop in. Absent or 1 means fully drawn
   * (the static, pixel-identical state). With {@link entranceStagger} set, this
   * is the raw (linear) clock and each mark eases on its own staggered schedule.
   */
  entranceProgress?: number;
  /** Fraction (0..1) of the entrance spread across marks as a wave. */
  entranceStagger?: number;
  /** Per-mark easing for staggered entrances. */
  entranceEase?: (t: number) => number;
  /**
   * Pixel geometry from the last draw, stashed by the cartesian renderers so the
   * runtime can morph updates and repaint focused marks for hover emphasis.
   */
  geometry?: CartesianGeometry;
  /** Interactive legend swatch hit targets; only present when legend.interactive is true. */
  legendHits?: LegendHitRegion[];
  /** Set when points or bars are colored by a measure instead of by series. */
  measureColors?: MeasureColors;
  /** Rows in the fullest panel of a facet grid, so every panel sizes its points alike. */
  densityRows?: number;
  /** The dates ticked on a temporal axis, when the data has only a few. */
  dates?: number[];
  /** Size-channel extent across a facet grid, so equal values get equal bubbles in every panel. */
  sizeDomain?: [number, number];
  /** Draw-side mark counts for render diagnostics; semantic markCount stays data-based. */
  markStats?: { drawn: number; original: number };
}

const CURVES: Record<CurveType, Curve> = {
  linear: curveLinear,
  monotone: curveMonotoneX,
  step: curveStep,
  stepBefore: curveStepBefore,
  stepAfter: curveStepAfter,
  catmullRom: curveCatmullRom,
};

export function resolveCurve(curve?: CurveType): Curve {
  return curve ? (CURVES[curve] ?? curveLinear) : curveLinear;
}

function fieldType(
  spec: CartesianChartSpec,
  def: FieldDef | undefined,
  fallback: FieldType,
): FieldType {
  if (def?.type) return def.type;
  if (def && spec.data?.length) return inferType(spec.data, def.field);
  return fallback;
}

/** Decide the x scale kind from the chart type and field type. */
function xKindFor(spec: CartesianChartSpec, xType: FieldType): XKind {
  if (spec.type === 'bar' || spec.type === 'box' || spec.type === 'violin') return 'band';
  if (xType === 'quantitative') return 'linear';
  if (xType === 'temporal') return 'time';
  return 'point';
}

/** Marks that run from `y` to `y2` rather than from the zero baseline. */
function isRanged(spec: CartesianChartSpec): boolean {
  return (spec.type === 'bar' || spec.type === 'area') && !!spec.encoding.y2?.field;
}

function wantsZeroBaseline(spec: CartesianChartSpec): boolean {
  return (spec.type === 'bar' || spec.type === 'area') && !isRanged(spec);
}

function isStacked(spec: CartesianChartSpec, seriesCount: number): boolean {
  if (spec.type !== 'area' && spec.type !== 'bar') return false;
  return (spec.stack === true || spec.stack === 'normalize') && seriesCount > 1 && !isRanged(spec);
}

function isNormalized(spec: CartesianChartSpec): boolean {
  return 'stack' in spec && spec.stack === 'normalize';
}

/** The value columns this chart draws, so parsing and domains cover each one. */
function plottedFields(spec: CartesianChartSpec): PlottedFields {
  const enc = spec.encoding;
  const spread = spec.type === 'box' ? undefined : enc;
  return {
    x: enc.x.field,
    y: enc.y.field,
    y2: isRanged(spec) ? enc.y2?.field : undefined,
    lo: spread?.yMin?.field,
    hi: spread?.yMax?.field,
  };
}

function resolveSeriesField(spec: CartesianChartSpec): string | undefined {
  const enc = spec.encoding;
  if (enc.series?.field) return enc.series.field;
  if (enc.color?.field) {
    const t = fieldType(spec, enc.color, 'nominal');
    if (t !== 'quantitative') return enc.color.field;
  }
  return undefined;
}

/** The measure `encoding.color` shades points or bars by, when it holds numbers rather than groups. */
function colorMeasure(spec: CartesianChartSpec): FieldDef | undefined {
  const { series, color } = spec.encoding;
  if ((spec.type !== 'scatter' && spec.type !== 'bar') || series?.field || !color?.field) return undefined;
  return fieldType(spec, color, 'nominal') === 'quantitative' ? color : undefined;
}

/** Retain category color identity without retaining or changing source rows. */
export function seriesColorDomain(
  spec: CartesianChartSpec,
  previous: readonly string[] = [],
): string[] {
  const field = resolveSeriesField(spec);
  if (!field) return [''];
  const read = accessor(field);
  const present = new Set<string>();
  for (const row of spec.data ?? []) present.add(toKey(read(row)));
  return mergeColorDomain(spec, previous, present);
}

/** Palette order: an explicit domain first, then keys seen before, then those `present` now. */
function mergeColorDomain(spec: CartesianChartSpec, previous: readonly string[], present: Iterable<string>): string[] {
  const def = spec.encoding.series ?? spec.encoding.color;
  const explicit = def?.scale?.domain;
  const domain =
    Array.isArray(explicit) && explicit.every((value) => typeof value === 'string')
      ? explicit
      : previous;
  const keys = new Set<string>(domain);
  for (const key of previous) keys.add(key);
  for (const key of present) keys.add(key);
  return [...keys];
}

function legendDefaults(
  spec: CartesianChartSpec,
  seriesCount: number,
): { show: boolean; position: 'top' | 'right' | 'bottom' | 'left' } {
  const cfg = spec.legend;
  const show =
    cfg === true
      ? true
      : cfg === false
        ? false
        : typeof cfg === 'object' && cfg.show !== undefined
          ? cfg.show
          : seriesCount > 1 && !labelsNameSeries(spec) && resolveSeriesField(spec) !== spec.encoding.x.field;
  const position =
    (typeof cfg === 'object' && (cfg as LegendConfig).position) ||
    (seriesCount > 8 ? 'right' : 'top');
  return { show, position };
}

function axisCfg(spec: CartesianChartSpec, axis: 'x' | 'y'): AxisConfig {
  return spec.axes?.[axis] ?? {};
}

function formatNumericTick(value: number, userFormat: string | undefined): string {
  if (userFormat) return formatValue(value, userFormat);
  if (Math.abs(value) >= 1e9) return formatNumber(value, 's');
  return formatNumber(value, ',');
}

interface LabelledTicks<T> {
  values: T[];
  labels: string[];
}

/**
 * Label numeric ticks so no two read alike. Without a format the labels gain
 * digits; an explicit format is authoritative, so instead the ticks it can't
 * tell apart (0, 0.5, 1 as `.0f`) thin to the one each label states exactly.
 */
function labelNumericTicks(values: number[], own?: string, channel?: string): LabelledTicks<number> {
  const userFormat = tickFormat(own, channel, values);
  const labels = values.map((value) => formatNumericTick(value, userFormat));
  if (new Set(labels).size === labels.length) return { values, labels };
  if (!userFormat) return { values, labels: values.map((value) => formatNumber(value, ',.17g')) };
  const roundest = new Map<string, number>();
  values.forEach((value, index) => {
    const other = roundest.get(labels[index]);
    if (other === undefined || String(value).length < String(values[other]).length) roundest.set(labels[index], index);
  });
  const kept = [...roundest.values()].sort((a, b) => a - b);
  return { values: kept.map((i) => values[i]), labels: kept.map((i) => labels[i]) };
}

/**
 * Time ticks inside the domain. {@link timeTicks} rounds outward to whole
 * intervals, but a tick past the data would sit at the plot edge and misdate the
 * last point, so a span too short for two of them uses a finer interval.
 */
function timeTicksWithin(d0: number, d1: number, count: number): number[] {
  const lo = Math.min(d0, d1);
  const hi = Math.max(d0, d1);
  for (let density = 1; density <= 8; density *= 2) {
    const inside = timeTicks(d0, d1, count * density).filter((t) => t >= lo && t <= hi);
    if (inside.length >= 2 || lo === hi) return inside;
  }
  return [d0, d1];
}

/**
 * The dates themselves, when there are few enough to label each one: a tick per
 * month of a three-month series says more than one per week between its points.
 */
function fewDates(columns: ReadonlyArray<Float64Array | undefined>, limit: number): number[] | null {
  const dates = new Set<number>();
  for (const column of columns) {
    for (const time of column ?? []) {
      if (Number.isFinite(time)) dates.add(time);
      if (dates.size > limit) return null;
    }
  }
  return dates.size > 1 ? [...dates].sort((a, b) => a - b) : null;
}

/** Whether every x value reads as a calendar year, so ticks should be whole and ungrouped. */
function areYears(field: string, columns: ReadonlyArray<Float64Array | undefined>, extent: [number, number] | null): boolean {
  const [earliest, latest] = yearRange(field);
  if (!extent || extent[0] < earliest || extent[1] > latest) return false;
  return columns.every((column) => column?.every((value) => Number.isNaN(value) || Number.isInteger(value)));
}

const LEGEND_SWATCH = 11;
/** Extra px beyond the bubble radius reserved at scatter plot edges (1px stroke + breathing room). */
const SCATTER_EDGE_MARGIN = 2;

interface EdgeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const ZERO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Where a point is within the plot: 0 to 1 from the left, and from the bottom. */
interface PlotShare {
  across: number;
  up: number;
}

/**
 * Point annotations — explicit `type:'point'` marks plus the auto-insight ▲/▼
 * callouts (`insights:true`) — draw a haloed marker with a label centered above or
 * below it, which reaches past the plot from a point near its edge. Insetting the
 * scale ranges (as `scatterInset` does) by exactly what is missing makes them fit.
 */
function annotationEdgeInsets(spec: CartesianChartSpec, plot: Rect, { font }: ThemeTokens, shareOf: (ann: Annotation) => PlotShare): EdgeInsets {
  const explicit = (spec as { annotations?: Annotation[] }).annotations;
  const points = [
    ...(Array.isArray(explicit) ? explicit.filter((a) => a.type === 'point') : []),
    ...autoInsightAnnotations(spec as ChartSpec),
  ];
  const insets = { ...ZERO_INSETS };
  const labelFont = fontString(font.size.small, font.family, font.weight.medium);
  // The inset that leaves `need` px beside a point `share` of the way in from that edge.
  const reserve = (edge: keyof EdgeInsets, need: number, share: number, size: number): void => {
    if (share < 1) insets[edge] = Math.max(insets[edge], Math.ceil((need + 2 - share * size) / (1 - share)));
  };
  for (const ann of points) {
    const { across, up } = shareOf(ann);
    if (!(across >= 0 && across <= 1 && up >= 0 && up <= 1)) continue;
    const radius = ann.markerRadius ?? 3.5;
    const halo = radius + 1.6;
    const labelled = radius + 4 + font.size.small;
    const below = ann.labelPosition === 'start';
    const beside = ann.label ? Math.max(halo, measureText(ann.label, labelFont).width / 2 + 3) : halo;
    reserve('left', beside, across, plot.width);
    reserve('right', beside, 1 - across, plot.width);
    reserve('top', ann.label && !below ? labelled : halo, 1 - up, plot.height);
    reserve('bottom', ann.label && below ? labelled : halo, up, plot.height);
  }
  return insets;
}

function legendInteractive(spec: CartesianChartSpec): boolean {
  return typeof spec.legend === 'object' && spec.legend.interactive === true;
}

export interface BuildOptions {
  width: number;
  height: number;
  /** Origin offset, so the model lays out within a sub-region (a facet cell). */
  originX?: number;
  originY?: number;
  /** Shared scale domains/colors, so faceted panels stay directly comparable. */
  shared?: SharedScales;
  /** Previous/unfiltered series keys; explicit color-channel domains take priority. */
  colorDomain?: readonly string[];
  /** The part of a continuous x-axis to show, when the reader has zoomed in. */
  view?: readonly [number, number] | null;
  /** The rows before filtering, so the categories a filter leaves keep their order. */
  source?: readonly Datum[];
  /** Parsed rows carried over from the previous frame. */
  cache?: ColumnCache;
  /** Space under the caption of a small-multiple panel. */
  titleGap?: number;
  /** Where the plot goes, when a facet grid has laid it out already. */
  plot?: Rect;
}

/** Scale state shared across a facet grid so every panel is comparable. */
export interface SharedScales {
  /** Band/point category domain (the full ordered category list, with display labels). */
  categories?: CategoryRecord[];
  /** Continuous (linear) or temporal (epoch ms) x-domain. */
  xDomain?: [number, number];
  /** Linear y-domain (already accounting for any zero baseline). */
  yDomain?: [number, number];
  /** Series-key → color, so the same series keeps its color in every panel. */
  colorOf?: (key: string) => string;
  /** Rows in the fullest panel, for density-aware mark sizing. */
  densityRows?: number;
  /** The dates to tick on a temporal axis, when the whole grid has only a few. */
  dates?: number[];
  /** The values a color ramp spans. */
  colorSpan?: [number, number];
}

interface SeriesResolution {
  series: ResolvedSeries[];
  seriesField?: string;
  colorOf: (key: string) => string;
  colorDomain: string[];
}

function resolveSeries(
  spec: CartesianChartSpec,
  tokens: ThemeTokens,
  data: readonly Datum[],
  yField: string,
  opts: BuildOptions,
): SeriesResolution {
  const enc = spec.encoding;
  // Series can come from either `series` or nominal `color`. Keep that decision
  // centralized so palette identity, legend contents, and interactive legend
  // filtering all see the same split.
  const seriesField = resolveSeriesField(spec);
  const rawSeries: Series[] = opts.cache?.series(data, seriesField) ?? groupBySeries(data, seriesField);
  const seriesKeys = rawSeries.map((s) => s.key);
  const colorDomain = seriesField ? mergeColorDomain(spec, opts.colorDomain ?? seriesKeys, seriesKeys) : [''];
  const colorScale = ordinalColorScale({ domain: colorDomain, palette: paletteFor(spec.palette, tokens, colorDomain) });
  const colorCache = new Map<string, string>();
  const sharedColor = opts.shared?.colorOf;
  const colorOf = (key: string): string => {
    if (sharedColor) return sharedColor(key);
    let c = colorCache.get(key);
    if (!c) {
      c = rgbaToCss(colorScale.map(key));
      colorCache.set(key, c);
    }
    return c;
  };
  const singleSeries = rawSeries.length <= 1 && !seriesField;
  // For a single implicit series, the legend label should describe the measure
  // instead of the empty grouping key. Multi-series labels remain their keys so
  // selections and legend hits round-trip through the canonical series identity.
  const series: ResolvedSeries[] = rawSeries.map((s) => ({
    key: s.key,
    label: s.key === '' ? (enc.y.title ?? yField) : s.key,
    color: sharedColor
      ? sharedColor(s.key)
      : singleSeries
        ? rgbaToCss(colorScale.map(s.key))
        : colorOf(s.key),
    value: s.value,
    rows: s.rows,
  }));
  return { series, seriesField, colorOf, colorDomain };
}

/**
 * Widen a data extent to take in the chart's reference marks: a target nobody has
 * reached yet is the point of drawing it. A band only needs to be seen starting,
 * so one that runs far past the data ("anything over 80") adds just a glimpse.
 */
function withReferences(
  spec: CartesianChartSpec,
  axis: 'x' | 'y',
  extent: [number, number] | null,
  parse: (value: unknown) => number,
): [number, number] | null {
  if (!extent || !Array.isArray(spec.annotations)) return extent;
  let [lo, hi] = extent;
  const include = (value: number): void => {
    if (!Number.isFinite(value) || (spec.encoding[axis].scale?.type === 'log' && value <= 0)) return;
    if (value < lo) lo = value;
    if (value > hi) hi = value;
  };
  const glimpse = Math.max(extent[1] - extent[0], axis === 'y' ? Math.abs(extent[0]) : 0, axis === 'y' ? Math.abs(extent[1]) : 0) / 2;
  for (const ann of spec.annotations) {
    if (ann.type === 'point') include(parse(ann[axis]));
    else if ((ann.axis ?? 'y') !== axis) continue;
    else if (ann.value !== undefined && ann.type !== 'band' && ann.type !== 'zone') include(parse(ann.value));
    else {
      const from = parse(ann.from);
      const to = parse(ann.to);
      const [low, high] = [Math.min(from, to), Math.max(from, to)];
      if (low > extent[1]) include(Math.min(high, low + glimpse));
      else if (high < extent[0]) include(Math.max(low, high - glimpse));
    }
  }
  return [lo, hi];
}

interface XDomainResolution {
  categoryList?: CategoryRecord[];
  categories?: string[];
  /** Ascending, whichever way the axis runs. */
  xDomainNum: [number, number] | null;
  reverse: boolean;
}

/**
 * Categories in the order to draw them: by their total for a sorted bar chart
 * (those without a value go last), else as they first appear in the data. That is
 * the unfiltered data, so filtering never moves the categories that remain.
 */
function orderedCategories(
  spec: CartesianChartSpec,
  categories: CategoryRecord[],
  xField: string,
  series: readonly ResolvedSeries[],
  columns: readonly SeriesColumns[],
  source: readonly Datum[] | undefined,
): CategoryRecord[] {
  const order = spec.type === 'bar' ? spec.sort : undefined;
  if (order !== 'ascending' && order !== 'descending') {
    if (!source || source === spec.data) return categories;
    const place = categoryOrder(source, xField);
    return [...categories].sort((a, b) => (place.get(a.key) ?? Infinity) - (place.get(b.key) ?? Infinity) || 0);
  }
  const readX = accessor(xField);
  const totals = new Map<string, number>();
  series.forEach(({ rows }, i) => {
    const values = columns[i].raw ?? columns[i].y;
    for (let row = 0; row < rows.length; row++) {
      if (Number.isNaN(values[row])) continue;
      const key = toKey(readX(rows[row]));
      totals.set(key, (totals.get(key) ?? 0) + values[row]);
    }
  });
  const sign = order === 'ascending' ? 1 : -1;
  const last = sign * Infinity;
  return [...categories].sort((a, b) => {
    const x = totals.get(a.key) ?? last;
    const y = totals.get(b.key) ?? last;
    return x === y ? 0 : sign * (x - y);
  });
}

function resolveXDomain(
  spec: CartesianChartSpec,
  data: readonly Datum[],
  xField: string,
  xKind: XKind,
  xExtent: [number, number] | null,
  xAxisCfg: AxisConfig,
  opts: BuildOptions,
  sort: (categories: CategoryRecord[]) => CategoryRecord[],
): XDomainResolution {
  const reverse = spec.encoding.x.scale?.reverse === true;
  if (xKind === 'band' || xKind === 'point') {
    const cfgDomain = spec.encoding.x.scale?.domain;
    // Band/point scales use canonical category keys for lookup, but retain the
    // formatted display label separately. This prevents Date categories from
    // drawing at "Date.toString()" labels while pixels lookup epoch keys.
    const listed = opts.shared?.categories ??
      categoryRecords(
        data,
        xField,
        Array.isArray(cfgDomain) ? cfgDomain : undefined,
        xAxisCfg?.format ?? spec.encoding.x.format,
        spec.encoding.x.type === 'temporal',
      );
    const categoryList = opts.shared?.categories || Array.isArray(cfgDomain) ? listed : sort(listed);
    return { categoryList, categories: categoryList.map((category) => category.key), xDomainNum: null, reverse };
  }
  if (xKind === 'time') {
    if (opts.shared?.xDomain) return { xDomainNum: opts.shared.xDomain, reverse };
    const domain = spec.encoding.x.scale?.domain;
    const start = domain?.length === 2 ? toDate(domain[0])?.getTime() : undefined;
    const stop = domain?.length === 2 ? toDate(domain[1])?.getTime() : undefined;
    // Explicit temporal domains are coerced with the same `toDate` path as row
    // values, so Date objects, epoch numbers, and supported strings behave alike.
    if (start === undefined || stop === undefined) return { xDomainNum: xExtent ?? [0, 1], reverse };
    return start <= stop ? { xDomainNum: [start, stop], reverse } : { xDomainNum: [stop, start], reverse: !reverse };
  }
  if (opts.shared?.xDomain) return { xDomainNum: opts.shared.xDomain, reverse };
  // A linear x axis is niced on a finer grid (10 steps) than its tick count, so
  // the data fills the plot instead of stretching the domain to the next
  // labelled tick — e.g. [-25, 104] → [-30, 110] rather than [-40, 120].
  const resolved = resolveContinuousDomain({
    data,
    field: xField,
    scale: spec.encoding.x.scale,
    rawDomain: xExtent,
    tickCount: xAxisCfg.ticks ?? 8,
    niceDefault: false,
  });
  let xDomainNum = resolved.domain;
  if (!resolved.explicit && !resolved.log && spec.encoding.x.scale?.nice !== false) {
    xDomainNum = niceDomain(xDomainNum[0], xDomainNum[1], 10);
  }
  return { xDomainNum, reverse: resolved.reverse };
}

function resolveYDomainAndTicks(
  spec: CartesianChartSpec,
  data: readonly Datum[],
  yField: string,
  rawDomain: [number, number],
  yAxisCfg: AxisConfig,
  format: { own?: string; channel?: string },
  sharedY?: [number, number],
  fits?: TicksFit,
): { domain: [number, number]; reverse: boolean; tickValues: number[]; places: number[]; labels: string[] } {
  // Tick values and the y-domain must be derived together so that the first and
  // last tick sit exactly on the plot edges. A shared facet domain is treated as
  // explicit: panels must keep identical scales and never re-expand themselves.
  const resolved = resolveContinuousDomain({
    data,
    field: yField,
    scale: spec.encoding.y.scale,
    rawDomain,
    zeroDefault: wantsZeroBaseline(spec),
    tickCount: yAxisCfg.ticks ?? 6,
    explicitTicks: yAxisCfg.tickValues?.map(toNumber).filter(Number.isFinite),
    sharedDomain: sharedY,
    format: yAxisCfg.format ?? spec.encoding.y.format,
    fits: fits && ((places, values) => fits(places, labelNumericTicks([...values], format.own, format.channel).labels)),
  });
  const ticks = labelNumericTicks(resolved.tickValues, format.own, format.channel);
  return { domain: resolved.domain, reverse: resolved.reverse, tickValues: ticks.values, places: resolved.places, labels: ticks.labels };
}

function resolveXTicksAndLabels(
  spec: CartesianChartSpec,
  xKind: XKind,
  xAxisCfg: AxisConfig,
  categories: string[] | undefined,
  categoryList: CategoryRecord[] | undefined,
  xDomainNum: [number, number] | null,
  xExtent: [number, number] | null,
  dates: number[] | null,
  years: boolean,
  fits?: TicksFit,
): { xTickValues: Array<number | string>; xLabels: string[] } {
  if (categories) {
    // Category ticks already carry the exact scale keys. Labels come from the
    // category records so domain overrides, Dates, and missing values remain
    // readable without changing how marks locate their pixels.
    const wanted = xAxisCfg.tickValues?.length ? new Set(xAxisCfg.tickValues.map(toKey)) : null;
    const shown = (categoryList ?? categories.map((key) => ({ key, label: key }))).filter(({ key }) => !wanted || wanted.has(key));
    return { xTickValues: shown.map(({ key }) => key), xLabels: shown.map(({ label }) => label) };
  }
  const xLo = Math.min(xDomainNum![0], xDomainNum![1]);
  const xHi = Math.max(xDomainNum![0], xDomainNum![1]);
  const format = xAxisCfg.format ?? spec.encoding.x.format;
  // Without dates to show there is no period to label; the placeholder domain means 1970.
  if (xKind === 'time' && !xExtent && !spec.encoding.x.scale?.domain) return { xTickValues: [], xLabels: [] };
  if (xKind === 'time') {
    const inside = (times: number[]): number[] => times.filter((t) => t >= xLo && t <= xHi);
    const own = dates ? inside(dates) : [];
    const xt = xAxisCfg.tickValues?.length
      ? inside(xAxisCfg.tickValues.map(toTime))
      : own.length > 1 ? own : timeTicksWithin(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 7);
    // Labels must tell the two closest ticks apart.
    let stepMs = xt.length > 1 ? Infinity : 0;
    for (let i = 1; i < xt.length; i++) stepMs = Math.min(stepMs, Math.abs(xt[i] - xt[i - 1]));
    return { xTickValues: xt, xLabels: xt.map((v) => (format ? formatValue(v, format) : smartDate(v, stepMs))) };
  }
  const slack = (xHi - xLo) * 1e-9;
  const scale = axisScale(spec.encoding.x.scale, xDomainNum!, [0, 1]);
  const ticksOf = (count: number): { values: number[]; labels: string[] } => {
    const xt = (xAxisCfg.tickValues?.length ? xAxisCfg.tickValues.map(toNumber) : scale.ticks(count)).filter((v) => v >= xLo - slack && v <= xHi + slack);
    if (!years || format) return labelNumericTicks(xt, xAxisCfg.format, spec.encoding.x.format);
    const whole = xt.filter(Number.isInteger);
    return { values: whole, labels: whole.map(String) };
  };
  let count = xAxisCfg.ticks ?? 8;
  let ticks = ticksOf(count);
  while (fits && count > 1 && !fits(ticks.values.map((value) => scale.map(value)), ticks.labels)) {
    const fewer = ticksOf(--count);
    if (fewer.values.length < 2) break;
    ticks = fewer;
  }
  return { xTickValues: ticks.values, xLabels: ticks.labels };
}

/** Room for a color ramp. It is drawn lengthwise, so it goes above the plot or below it. */
export function rampLegend(spec: CartesianChartSpec, tokens: ThemeTokens): Parameters<typeof computeFrame>[0]['legend'] {
  const config = typeof spec.legend === 'object' ? spec.legend : {};
  if (spec.legend === false || config.show === false) return undefined;
  return { items: [], position: config.position === 'bottom' ? 'bottom' : 'top', rampHeight: rampLegendHeight(tokens) };
}

function buildFrameAndLegend(input: {
  spec: CartesianChartSpec;
  tokens: ThemeTokens;
  opts: BuildOptions;
  series: ResolvedSeries[];
  seriesField?: string;
  categories?: string[];
  xLabels: string[];
  yLabels: string[];
  horizontal: boolean;
  xAxisCfg: AxisConfig;
  yAxisCfg: AxisConfig;
  measureColors: MeasureColors | undefined;
}): { frame: Frame; legendHits?: LegendHitRegion[] } {
  const { spec, tokens, opts, series, seriesField, categories, xLabels, yLabels, horizontal, xAxisCfg, yAxisCfg, measureColors } = input;
  const legend = legendDefaults(spec, series.length);
  const legendItems: LegendItem[] = series.map((s) => ({
    label: s.label,
    color: s.color,
    symbol: spec.type === 'scatter' ? 'circle' : spec.type === 'line' ? 'line' : 'square',
  }));
  const categoryAxisInput = {
    show: xAxisCfg.show !== false,
    labels: xAxisCfg.labels === false ? [] : xLabels,
    title: resolveAxisTitle(spec.encoding.x, xAxisCfg),
    edgeAnchored: !categories,
    labelAngle: xAxisCfg.labelAngle,
  };
  const valueAxisInput = {
    show: yAxisCfg.show !== false,
    labels: yAxisCfg.labels === false ? [] : yLabels,
    title: resolveAxisTitle(spec.encoding.y, yAxisCfg),
    edgeAnchored: true,
  };
  const frame = computeFrame({
    width: opts.width,
    height: opts.height,
    originX: opts.originX,
    originY: opts.originY,
    titleGap: opts.titleGap,
    plot: opts.plot,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: resolveTitle(spec),
    legend: measureColors
      ? rampLegend(spec, tokens)
      : legend.show && legendItems.length > 1
        ? { items: legendItems, position: legend.position, title: typeof spec.legend === 'object' ? spec.legend.title : undefined }
        : undefined,
    xAxis: horizontal ? valueAxisInput : categoryAxisInput,
    yAxis: horizontal ? categoryAxisInput : valueAxisInput,
  });
  return { frame, legendHits: seriesField ? legendHitRegions(spec, frame, series, tokens) : undefined };
}

/**
 * Click targets of an interactive legend. They cover the whole item — swatch
 * *and* label — so clicking the text toggles the series, not just the small chip.
 */
export function legendHitRegions(
  spec: CartesianChartSpec,
  frame: Frame,
  series: readonly ResolvedSeries[],
  tokens: ThemeTokens,
): LegendHitRegion[] | undefined {
  if (!legendInteractive(spec)) return undefined;
  const rowH = Math.max(LEGEND_SWATCH, Math.round(tokens.font.size.small * 1.35));
  return frame.legendItems?.map((item, i) => ({
    rect: { x: item.x, y: item.y + LEGEND_SWATCH / 2 - rowH / 2, width: item.width, height: rowH },
    key: series[i]?.key ?? item.label,
    value: series[i]?.value ?? item.label,
    label: item.label,
  }));
}

/**
 * Scatter bubbles are drawn with a pixel radius around each point, but scale domains
 * end at data extremes. Reserve the largest possible bubble radius on every edge so
 * extreme bubbles remain visible without changing the data domain or the axis labels.
 */
function bubbleInset(spec: CartesianChartSpec, plot: Rect): number {
  if (spec.type !== 'scatter') return 0;
  return Math.min(maxScatterRadius(spec as ScatterSpec, plot.width, plot.height) + SCATTER_EDGE_MARGIN, Math.min(plot.width, plot.height) * 0.4);
}

function scaleInsets(
  spec: CartesianChartSpec,
  plot: Rect,
  tokens: ThemeTokens,
  labels: EdgeInsets,
  shareOf: ((ann: Annotation) => PlotShare) | null,
): EdgeInsets {
  const scatterInset = bubbleInset(spec, plot);
  const annIns = shareOf ? annotationEdgeInsets(spec, plot, tokens, shareOf) : ZERO_INSETS;
  return {
    top: Math.min(Math.max(scatterInset, annIns.top, labels.top), plot.height * 0.4),
    right: Math.min(Math.max(scatterInset, annIns.right, labels.right), plot.width * 0.4),
    bottom: Math.min(Math.max(scatterInset, annIns.bottom, labels.bottom), plot.height * 0.4),
    left: Math.min(Math.max(scatterInset, annIns.left, labels.left), plot.width * 0.4),
  };
}

function buildScaleModels(input: {
  spec: CartesianChartSpec;
  plot: Rect;
  yDomain: [number, number];
  yTickValues: number[];
  yLabels: string[];
  xTickValues: Array<number | string>;
  xLabels: string[];
  xKind: XKind;
  xField: string;
  xType: FieldType;
  categories?: string[];
  xDomainNum: [number, number] | null;
  xReverse: boolean;
  yReverse: boolean;
  horizontal: boolean;
  tokens: ThemeTokens;
  series: ResolvedSeries[];
  stacked: boolean;
  normalized: boolean;
}): { x: XModel; y: YModel; xTicks: Tick[]; yTicks: Tick[] } {
  const { spec, plot, yDomain, yTickValues, yLabels, xTickValues, xLabels, xKind, xField, xType, categories, xDomainNum, horizontal, tokens } = input;
  const unit = axisScale(spec.encoding.y.scale, yDomain, [0, 1]);
  const room = labelRoom(
    { ...input, orientation: horizontal ? 'horizontal' : 'vertical', x: { field: xField, kind: xKind }, y: { field: spec.encoding.y.field } },
    plot,
    (value) => unit.map(value),
  );
  // Labels past the high end of an axis that runs backwards need their room on the other side.
  const labels = !input.yReverse ? room
    : horizontal ? { ...room, left: room.right, right: room.left } : { ...room, top: room.bottom, bottom: room.top };
  const along = xDomainNum && axisScale(spec.encoding.x.scale, xDomainNum, [0, 1]);
  const shareOf = ({ x, y }: Annotation): PlotShare => {
    const across = along
      ? along.map(xKind === 'time' ? toTime(x) : toNumber(x))
      : ((categories?.indexOf(toKey(x)) ?? -1) + 0.5) / (categories?.length || 1);
    const up = unit.map(toNumber(y));
    return { across: input.xReverse ? 1 - across : across, up: input.yReverse ? 1 - up : up };
  };
  const ins = scaleInsets(spec, plot, tokens, labels, horizontal ? null : shareOf);
  // Horizontal bars swap the axes' pixel directions: the category band runs down
  // the y-axis and the value scale runs across the x-axis. Every other chart uses
  // the normal vertical value range.
  const yCfg = spec.encoding.y.scale;
  const valueRange = orient(input.yReverse, horizontal
    ? [plot.x + ins.left, plot.x + plot.width - ins.right]
    : [plot.y + plot.height - ins.bottom, plot.y + ins.top]);
  const yScale = axisScale(yCfg, yDomain, valueRange);
  const valueMin = horizontal ? plot.x : plot.y;
  const valueMax = horizontal ? plot.x + plot.width : plot.y + plot.height;
  // A log axis has no zero to grow from, so its marks stand on the end it starts at.
  const baseline = yCfg?.type === 'log'
    ? orient(input.yReverse, horizontal ? [valueMin, valueMax] : [valueMax, valueMin])[0]
    : clampPx(yScale.map(0), valueMin, valueMax);
  // The category scale takes the opposite direction from the value scale in
  // horizontal bar mode. Consumers map the pair through `project`, so draw code
  // can stay generic across orientations.
  const x = buildXModel(xKind, {
    field: xField,
    type: xType,
    categories,
    domainNum: xDomainNum,
    range: orient(input.xReverse, horizontal
      ? [plot.y + ins.top, plot.y + plot.height - ins.bottom]
      : [plot.x + ins.left, plot.x + plot.width - ins.right]),
    paddingInner: spec.type === 'bar' || spec.type === 'violin' ? 0.2 : spec.type === 'box' ? 0.32 : 0.5,
    scaleCfg: spec.encoding.x.scale,
  });
  const yTicks = yTickValues.map((v, i) => ({ value: v, pos: yScale.map(v), label: yLabels[i] }));
  const xTicks = xTickValues
    .map((v, i) => {
      const pos = categories ? x.pixel(v) : x.pixel(toTickNumber(v));
      return pos == null ? null : { value: v, pos, label: xLabels[i] };
    })
    .filter((t): t is Tick => t !== null);
  return { x, y: { field: spec.encoding.y.field, scale: yScale, baseline, pixel: (v) => yScale.map(toNumber(v)) }, xTicks, yTicks };
}

/** The scale a numeric axis is configured with. Its direction is in `range` already. */
function axisScale(config: ScaleConfig | undefined, domain: [number, number], range: [number, number]): ContinuousScale {
  const type = config?.type === 'time' ? 'linear' : config?.type;
  return continuousScale({ ...config, type, reverse: false, domain, range });
}

/** A pixel range, flipped for an axis that runs backwards. */
function orient(reverse: boolean, range: [number, number]): [number, number] {
  return reverse ? [range[1], range[0]] : range;
}

export function buildCartesianModel(
  spec: CartesianChartSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
): CartesianModel {
  const data = spec.data ?? [];
  const enc = spec.encoding;
  const xField = enc.x.field;
  const yField = enc.y.field;
  const xType = fieldType(spec, enc.x, 'nominal');
  const xKind = xKindFor(spec, xType);
  // Horizontal orientation is intentionally gated to bars; lines, areas,
  // scatters, and boxes keep their established x/y meanings even if a caller
  // supplies an orientation-like field.
  const horizontal = spec.type === 'bar' && spec.orientation === 'horizontal';
  const seriesResolution = resolveSeries(spec, tokens, data, yField, opts);
  const { series, seriesField, colorOf, colorDomain } = seriesResolution;
  const fields = plottedFields(spec);
  const columns = series.map((s) => opts.cache?.columns(s, fields, xKind) ?? parseColumns(s, fields, xKind));
  const xExtent = columnsExtent(columns.map((c) => c.x));
  const stacked = isStacked(spec, series.length);
  const normalized = stacked && isNormalized(spec);
  if (normalized) normalizeStacks(xField, series, columns);
  const trends = fitTrends(spec, tokens, xKind, series, columns);
  const xAxisCfg = axisCfg(spec, 'x');
  const yAxisCfg = axisCfg(spec, 'y');
  const xReach = withReferences(
    spec,
    'x',
    xExtent && [xExtent[0], Math.max(xExtent[1], trendReach(trends) ?? -Infinity)],
    xKind === 'time' ? toTime : toNumber,
  );
  const xDomain = resolveXDomain(spec, data, xField, xKind, xReach, xAxisCfg, opts, (list) =>
    orderedCategories(spec, list, xField, series, columns, opts.source),
  );
  const fullX = xDomain.xDomainNum;
  const view = fullX && opts.view ? clampView(opts.view, fullX) : null;
  if (view) xDomain.xDomainNum = view;
  // Rows out of view still count toward the y-axis unless asked otherwise, so it holds still while panning.
  const seen = view && zoomOptions(spec)?.fitY ? columns.map((column) => within(column, view)) : columns;
  const drawn = drawnExtent(spec, series, seen, stacked);
  const yExtent = withReferences(spec, 'y', stacked ? drawn : withTrends(drawn, trends), toNumber);
  const percent = (format: string | undefined): string | undefined => (format?.includes('%') && isNumberFormat(format) ? format : undefined);
  const resolveY = (fits?: TicksFit): ReturnType<typeof resolveYDomainAndTicks> => resolveYDomainAndTicks(
    spec,
    data,
    yField,
    opts.shared?.yDomain ?? yExtent ?? [0, 1],
    yAxisCfg,
    normalized ? { own: percent(yAxisCfg.format), channel: percent(enc.y.format) ?? '.0%' } : { own: yAxisCfg.format, channel: enc.y.format },
    opts.shared?.yDomain,
    fits,
  );
  // A forecast runs past the last date, where the calendar's own ticks have to take over.
  const pastData = xExtent && xReach && (xReach[0] < xExtent[0] || xReach[1] > xExtent[1]);
  const dates = xKind === 'time' && !pastData ? fewDates(columns.map((c) => c.x), xAxisCfg.ticks ?? 7) : null;
  const resolveXTicks = (fits?: TicksFit): ReturnType<typeof resolveXTicksAndLabels> => resolveXTicksAndLabels(
    spec,
    xKind,
    xAxisCfg,
    xDomain.categories,
    xDomain.categoryList,
    xDomain.xDomainNum,
    xExtent ?? opts.shared?.xDomain ?? null,
    opts.shared ? (opts.shared.dates ?? null) : dates,
    xKind === 'linear' && areYears(xField, columns.map((c) => c.x), xExtent),
    fits,
  );
  let { xTickValues, xLabels } = resolveXTicks();
  const colorDef = colorMeasure(spec);
  const measureColors = colorDef && resolveMeasureColors(colorDef, data, {
    scheme: (spec as ScatterSpec | BarSpec).scheme,
    midpoint: (spec as ScatterSpec | BarSpec).midpoint,
    tokens,
    background: spec.background ?? tokens.color.background,
    domain: opts.shared?.colorSpan,
  });
  const frameWith = (labels: string[]): ReturnType<typeof buildFrameAndLegend> => buildFrameAndLegend({
    spec,
    tokens,
    opts,
    series,
    seriesField,
    categories: xDomain.categories,
    xLabels,
    yLabels: labels,
    horizontal,
    xAxisCfg,
    yAxisCfg,
    measureColors,
  });
  const { axis: yAxis, frame: { frame, legendHits } } = fitAxis(resolveY, ({ labels }) => frameWith(labels), ({ frame: { plot } }) =>
    choosesTicks(yAxisCfg) ? (horizontal ? fitsAcross(plot.width, tokens) : fitsUpright(plot.height, tokens)) : undefined);
  // The labels below a plot don't change its width, so its frame stands.
  if (xKind === 'linear' && choosesTicks(xAxisCfg)) {
    ({ xTickValues, xLabels } = resolveXTicks(fitsAcross(frame.plot.width - 2 * bubbleInset(spec, frame.plot), tokens)));
  }
  const { x, y, xTicks, yTicks } = buildScaleModels({
    spec,
    tokens,
    plot: frame.plot,
    yDomain: yAxis.domain,
    yTickValues: yAxis.tickValues,
    yLabels: yAxis.labels,
    xTickValues,
    xLabels,
    xKind,
    xField,
    xType,
    categories: xDomain.categories,
    xDomainNum: xDomain.xDomainNum,
    xReverse: xDomain.reverse,
    yReverse: yAxis.reverse,
    horizontal,
    series,
    stacked,
    normalized,
  });
  const model: CartesianModel = {
    spec,
    tokens,
    frame,
    plot: frame.plot,
    x,
    y,
    series,
    seriesField,
    stacked,
    normalized,
    ranged: isRanged(spec),
    orientation: horizontal ? 'horizontal' : 'vertical',
    project: horizontal
      ? (catPixel: number, valPixel: number) => ({ x: valPixel, y: catPixel })
      : (catPixel: number, valPixel: number) => ({ x: catPixel, y: valPixel }),
    xTicks,
    yTicks,
    colorOf,
    colorDomain,
    legendHits,
    densityRows: opts.shared?.densityRows,
    ...(measureColors ? { measureColors } : {}),
    ...(dates ? { dates } : {}),
    sketch: resolveSketch(spec),
  };
  if (view && fullX) model.x.full = fullX;
  if (xExtent) model.x.latest = xExtent[1];
  rememberTrends(model, trends);
  return model;
}

/** The span of values a chart draws from its rows: stack totals, ranges and bounds included, hidden outliers not. */
export function drawnExtent(
  spec: ChartSpec,
  series: ResolvedSeries[],
  columns: SeriesColumns[],
  stacked: boolean,
): [number, number] | null {
  const { x, y } = (spec as CartesianChartSpec).encoding;
  if (stacked) return stackExtent(x.field, series, columns);
  if (hidesOutliers(spec)) return whiskerExtent(series, x.field, y.field);
  return columnsExtent(columns.flatMap((column) => [column.y, column.y2, column.lo, column.hi]));
}


/** A series' columns with the values out of view left out. */
export function within(columns: SeriesColumns, [a, b]: readonly [number, number]): SeriesColumns {
  const { x } = columns;
  if (!x) return columns;
  const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
  const keep = (column: Float64Array | undefined): Float64Array | undefined => column?.map((value, i) => (x[i] >= lo && x[i] <= hi ? value : NaN));
  return { ...columns, y: keep(columns.y)!, y2: keep(columns.y2), lo: keep(columns.lo), hi: keep(columns.hi) };
}

function toTickNumber(v: number | string): number {
  return typeof v === 'number' ? v : Number(v);
}

interface XBuildArgs {
  field: string;
  type: FieldType;
  categories?: string[];
  domainNum: [number, number] | null;
  range: [number, number];
  paddingInner: number;
  scaleCfg?: FieldDef['scale'];
}

function buildXModel(kind: XKind, args: XBuildArgs): XModel {
  if (kind === 'band') {
    const band = bandScale({
      domain: args.categories ?? [],
      range: args.range,
      paddingInner: args.scaleCfg?.padding ?? args.paddingInner,
      paddingOuter: (args.scaleCfg?.padding ?? args.paddingInner) / 2,
    });
    return {
      kind,
      field: args.field,
      type: args.type,
      categories: args.categories,
      band,
      bandwidth: band.bandwidth,
      pixel: (value) => {
        const p = band.map(toKey(value));
        return p == null ? undefined : p + band.bandwidth / 2;
      },
    };
  }
  if (kind === 'point') {
    const point = pointScale({
      domain: args.categories ?? [],
      range: args.range,
      padding: args.scaleCfg?.padding ?? 0.5,
    });
    return {
      kind,
      field: args.field,
      type: args.type,
      categories: args.categories,
      point,
      bandwidth: 0,
      pixel: (value) => point.map(toKey(value)),
    };
  }
  const domain = args.domainNum ?? [0, 1];
  const midpoint = (args.range[0] + args.range[1]) / 2;
  const range: [number, number] = domain[0] === domain[1] ? [midpoint, midpoint] : args.range;
  const continuous = kind === 'time' ? timeScale({ domain, range, clamp: args.scaleCfg?.clamp === true }) : axisScale(args.scaleCfg, domain, range);
  return {
    kind,
    field: args.field,
    type: args.type,
    continuous,
    bandwidth: 0,
    pixel: (value) => {
      const n = kind === 'time' ? toTime(value) : toNumber(value);
      if (!Number.isFinite(n)) return undefined;
      const pixel = continuous.map(n);
      return Number.isFinite(pixel) ? pixel : undefined;
    },
  };
}

function resolveTitle(spec: CartesianChartSpec): { text?: string; subtitle?: string } | undefined {
  if (!spec.title) return undefined;
  if (typeof spec.title === 'string') return { text: spec.title };
  return { text: spec.title.text, subtitle: spec.title.subtitle };
}

function resolveAxisTitle(def: FieldDef, cfg: AxisConfig): string | undefined {
  if (cfg.title !== undefined) return cfg.title;
  return def.title;
}

function clampPx(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
