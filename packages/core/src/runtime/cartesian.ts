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
  ScatterSpec,
} from '../spec/types';
import {
  accessor,
  extent,
  groupBySeries,
  inferType,
  toDate,
  toKey,
  toNumber,
  type Series,
} from '../util/data';
import { niceDomain, ticks as numericTicks } from '../ticks';
import { timeTicks } from '../ticks';
import {
  bandScale,
  linearScale,
  logScale,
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
import { formatNumber, formatValue, smartDate } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { maxScatterRadius } from '../charts/scatter';
import { measureText, fontString } from '../render/text';
import { autoInsightAnnotations } from '../analyze/autoInsights';
import type { Annotation, ChartSpec } from '../spec/types';
import type { Emphasis, LegendHitRegion } from '../interaction/types';
import type { CartesianGeometry } from '../charts/geometry';
import { categoryRecords, resolvePalette, type CategoryRecord } from './categories';
import { resolveContinuousDomain } from './resolve';

export type CartesianChartSpec = LineSpec | AreaSpec | BarSpec | ScatterSpec | BoxSpec;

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
  if (spec.type === 'bar' || spec.type === 'box') return 'band';
  if (xType === 'quantitative') return 'linear';
  if (xType === 'temporal') return 'time';
  return 'point';
}

function wantsZeroBaseline(spec: CartesianChartSpec): boolean {
  return spec.type === 'bar' || spec.type === 'area';
}

function isStacked(spec: CartesianChartSpec, seriesCount: number): boolean {
  if (seriesCount < 2) return false;
  if (spec.type === 'area') return spec.stack === true;
  if (spec.type === 'bar') return spec.stack === true;
  return false;
}

/** Stacked y extent: max of per-category cumulative sums (and min with 0). */
function stackedYExtent(rows: readonly Datum[], xField: string, yField: string): [number, number] {
  const readX = accessor(xField);
  const readY = accessor(yField);
  const pos = new Map<string, number>();
  const neg = new Map<string, number>();
  for (const d of rows) {
    const k = toKey(readX(d));
    const v = toNumber(readY(d));
    if (Number.isNaN(v)) continue;
    if (v >= 0) pos.set(k, (pos.get(k) ?? 0) + v);
    else neg.set(k, (neg.get(k) ?? 0) + v);
  }
  let max = 0;
  let min = 0;
  for (const v of pos.values()) if (v > max) max = v;
  for (const v of neg.values()) if (v < min) min = v;
  return [min, max];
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

/** Retain category color identity without retaining or changing source rows. */
export function seriesColorDomain(
  spec: CartesianChartSpec,
  previous: readonly string[] = [],
): string[] {
  const field = resolveSeriesField(spec);
  if (!field) return [''];
  const def = spec.encoding.series ?? spec.encoding.color;
  const explicit = def?.scale?.domain;
  const domain =
    Array.isArray(explicit) && explicit.every((value) => typeof value === 'string')
      ? explicit
      : previous;
  const keys = new Set<string>(domain);
  for (const key of previous) keys.add(key);
  const read = accessor(field);
  for (const row of spec.data ?? []) keys.add(toKey(read(row)));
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
          : seriesCount > 1;
  const position =
    (typeof cfg === 'object' && (cfg as LegendConfig).position) ||
    (seriesCount > 8 ? 'right' : 'top');
  return { show, position };
}

function axisCfg(spec: CartesianChartSpec, axis: 'x' | 'y'): AxisConfig {
  return spec.axes?.[axis] ?? {};
}

function numericTickValues(d0: number, d1: number, count: number): number[] {
  return numericTicks(d0, d1, count);
}

function formatNumericTick(value: number, userFormat: string | undefined): string {
  if (userFormat) return formatValue(value, userFormat);
  if (Math.abs(value) >= 1e9) return formatNumber(value, 's');
  return formatNumber(value, ',');
}

function numericTickLabels(values: readonly number[], userFormat?: string): string[] {
  const labels = values.map((value) => formatNumericTick(value, userFormat));
  if (userFormat) return labels;
  const seen = new Map<string, number>();
  const ambiguous = labels.some((label, index) => {
    const previous = seen.get(label);
    seen.set(label, values[index]);
    return previous !== undefined && previous !== values[index];
  });
  return ambiguous ? values.map((value) => formatNumber(value, ',.17g')) : labels;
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

/**
 * Point annotations — explicit `type:'point'` marks plus the auto-insight ▲/▼
 * callouts (`insights:true`) — draw a haloed marker with a label centered above
 * it. At the data extremes those artifacts extend past the plot rect and clip
 * (worse now that the decorative padding is zero). Reserve per-edge pixel room by
 * insetting the scale ranges (mirroring `scatterInset`), so a peak's label near
 * the top edge or a marker at the last x still fits. Vertical reservations are
 * gated by each annotation's fractional height in the y-domain so an edge with
 * nothing near it keeps its full extent.
 */
function annotationEdgeInsets(
  spec: CartesianChartSpec,
  yDomain: [number, number],
  fontFamily: string,
  fontSize: number,
  fontWeight: number,
): EdgeInsets {
  const explicit = (spec as { annotations?: Annotation[] }).annotations;
  const points: Annotation[] = Array.isArray(explicit)
    ? explicit.filter((a) => a.type === 'point')
    : [];
  for (const a of autoInsightAnnotations(spec as ChartSpec)) points.push(a);
  if (points.length === 0) return ZERO_INSETS;

  const span = yDomain[1] - yDomain[0] || 1;
  const font = fontString(fontSize, fontFamily, fontWeight);
  let maxR = 0;
  let maxLabelHalf = 0;
  let anyLabel = false;
  let maxFy = -Infinity;
  let minFy = Infinity;
  for (const ann of points) {
    const r = ann.markerRadius ?? 3.5;
    if (r > maxR) maxR = r;
    if (ann.label) {
      anyLabel = true;
      const half = (measureText(ann.label, font).width + 6) / 2; // +pill padding
      if (half > maxLabelHalf) maxLabelHalf = half;
    }
    const yv = toNumber(ann.y);
    if (!Number.isNaN(yv)) {
      const fy = (yv - yDomain[0]) / span;
      if (fy > maxFy) maxFy = fy;
      if (fy < minFy) minFy = fy;
    }
  }
  const halo = maxR + 1.6;
  const gap = maxR + 4;
  // Horizontal: label is centered on the point, so reserve half its width (or the
  // marker halo) on BOTH sides — an extreme point can sit at either edge.
  const hReserve = Math.ceil(Math.max(maxLabelHalf, halo)) + 2;
  // Top: a high point's label sits above it → reserve the gap + one text line.
  const top = maxFy >= 0.5 ? Math.ceil(anyLabel ? gap + fontSize : halo) + 2 : 0;
  // Bottom: a low point's label stays above the marker, so only its halo clips.
  const bottom = minFy <= 0.5 ? Math.ceil(halo) + 2 : 0;
  return { top, right: hReserve, bottom, left: hReserve };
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
  /** Caption/mark budgets for compact small-multiple panels. */
  titleGap?: number;
  minimumPlotSize?: number;
}

/** Scale state shared across a facet grid so every panel is comparable. */
export interface SharedScales {
  /** Band/point category domain (the full ordered category list). */
  categories?: string[];
  /** Continuous (linear) or temporal (epoch ms) x-domain. */
  xDomain?: [number, number];
  /** Linear y-domain (already accounting for any zero baseline). */
  yDomain?: [number, number];
  /** Series-key → color, so the same series keeps its color in every panel. */
  colorOf?: (key: string) => string;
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
  const rawSeries: Series[] = groupBySeries(data, seriesField);
  const seriesKeys = rawSeries.map((s) => s.key);
  const palette = resolvePalette(spec.palette, tokens);
  const colorDomain = seriesColorDomain(spec, opts.colorDomain ?? seriesKeys);
  const colorScale = ordinalColorScale({ domain: colorDomain, palette });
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

interface XDomainResolution {
  categoryList?: CategoryRecord[];
  categories?: string[];
  xDomainNum: [number, number] | null;
}

function resolveXDomain(
  spec: CartesianChartSpec,
  data: readonly Datum[],
  xField: string,
  xKind: XKind,
  xAxisCfg: AxisConfig,
  opts: BuildOptions,
): XDomainResolution {
  if (xKind === 'band' || xKind === 'point') {
    const cfgDomain = spec.encoding.x.scale?.domain;
    // Band/point scales use canonical category keys for lookup, but retain the
    // formatted display label separately. This prevents Date categories from
    // drawing at "Date.toString()" labels while pixels lookup epoch keys.
    const categoryList = opts.shared?.categories
      ? opts.shared.categories.map((key) => ({ key, label: key, raw: key }))
      : categoryRecords(
          data,
          xField,
          Array.isArray(cfgDomain) ? cfgDomain : undefined,
          spec.encoding.x.format ?? xAxisCfg?.format,
        );
    return { categoryList, categories: categoryList.map((category) => category.key), xDomainNum: null };
  }
  if (xKind === 'time') {
    if (opts.shared?.xDomain) return { xDomainNum: opts.shared.xDomain };
    const domain = spec.encoding.x.scale?.domain;
    const start = domain?.length === 2 ? toDate(domain[0]) : null;
    const stop = domain?.length === 2 ? toDate(domain[1]) : null;
    // Explicit temporal domains are coerced with the same `toDate` path as row
    // values, so Date objects, epoch numbers, and supported strings behave alike.
    if (start && stop) return { xDomainNum: [start.getTime(), stop.getTime()] };
    const read = accessor(xField);
    let lo = Infinity;
    let hi = -Infinity;
    for (const row of data) {
      const ms = toDate(read(row))?.getTime();
      if (ms === undefined) continue;
      lo = Math.min(lo, ms);
      hi = Math.max(hi, ms);
    }
    return { xDomainNum: lo === Infinity ? [0, 1] : [lo, hi] };
  }
  if (opts.shared?.xDomain) return { xDomainNum: opts.shared.xDomain };
  // A linear x axis is niced on a finer grid (10 steps) than its tick count, so
  // the data fills the plot instead of stretching the domain to the next
  // labelled tick — e.g. [-25, 104] → [-30, 110] rather than [-40, 120].
  const resolved = resolveContinuousDomain({
    data,
    field: xField,
    scale: spec.encoding.x.scale,
    tickCount: xAxisCfg.ticks ?? 8,
    niceDefault: false,
  });
  let xDomainNum = resolved.domain;
  if (!resolved.explicit && !resolved.log && spec.encoding.x.scale?.nice !== false) {
    xDomainNum = niceDomain(xDomainNum[0], xDomainNum[1], 10);
  }
  return { xDomainNum };
}

function resolveYDomainAndTicks(
  spec: CartesianChartSpec,
  data: readonly Datum[],
  xField: string,
  yField: string,
  stacked: boolean,
  yAxisCfg: AxisConfig,
  sharedY?: [number, number],
): { yDomain: [number, number]; yTickValues: number[]; yLabels: string[] } {
  const rawDomain = sharedY
    ? sharedY
    : stacked
      ? stackedYExtent(data, xField, yField)
      : (extent(data, yField) ?? [0, 1]);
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
    explicitTicks: yAxisCfg.tickValues,
    sharedDomain: sharedY,
  });
  return {
    yDomain: resolved.domain,
    yTickValues: resolved.tickValues,
    yLabels: numericTickLabels(resolved.tickValues, spec.encoding.y.format ?? yAxisCfg.format),
  };
}

function resolveXTicksAndLabels(
  spec: CartesianChartSpec,
  xKind: XKind,
  xAxisCfg: AxisConfig,
  categories: string[] | undefined,
  categoryList: CategoryRecord[] | undefined,
  xDomainNum: [number, number] | null,
): { xTickValues: Array<number | string>; xLabels: string[] } {
  if (categories) {
    // Category ticks already carry the exact scale keys. Labels come from the
    // category records so domain overrides, Dates, and missing values remain
    // readable without changing how marks locate their pixels.
    return {
      xTickValues: categories,
      xLabels: categoryList?.map((c) => c.label) ?? categories.map((c) => c),
    };
  }
  if (xKind === 'time') {
    const xt = timeTicks(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 7);
    const stepMs = xt.length > 1 ? xt[1] - xt[0] : 0;
    return {
      xTickValues: xt,
      xLabels: xt.map((v) => (spec.encoding.x.format ? formatValue(v, spec.encoding.x.format) : smartDate(v, stepMs))),
    };
  }
  const xLo = Math.min(xDomainNum![0], xDomainNum![1]);
  const xHi = Math.max(xDomainNum![0], xDomainNum![1]);
  const explicitTicks = xAxisCfg.tickValues && xAxisCfg.tickValues.length ? xAxisCfg.tickValues.slice() : null;
  const xt = explicitTicks
    ? explicitTicks.filter((v) => v >= xLo - 1e-9 && v <= xHi + 1e-9)
    : spec.encoding.x.scale?.type === 'log'
      ? logScale({ domain: xDomainNum!, range: [0, 1], base: spec.encoding.x.scale.base ?? 10 })
          .ticks(xAxisCfg.ticks ?? 8)
          .filter((v) => v > 0 && v >= xLo - 1e-9 && v <= xHi + 1e-9)
      : numericTickValues(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 8).filter(
          (v) => v >= xLo - 1e-9 && v <= xHi + 1e-9,
        );
  return { xTickValues: xt, xLabels: numericTickLabels(xt, spec.encoding.x.format ?? xAxisCfg.format) };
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
}): { frame: Frame; legendHits?: LegendHitRegion[] } {
  const { spec, tokens, opts, series, seriesField, categories, xLabels, yLabels, horizontal, xAxisCfg, yAxisCfg } = input;
  const legend = legendDefaults(spec, series.length);
  const legendItems: LegendItem[] = series.map((s) => ({
    label: s.label,
    color: s.color,
    symbol: spec.type === 'scatter' ? 'circle' : spec.type === 'line' ? 'line' : 'square',
  }));
  const categoryAxisInput = {
    show: xAxisCfg.show !== false,
    labels: xLabels,
    title: resolveAxisTitle(spec.encoding.x, xAxisCfg),
    edgeAnchored: !categories,
    labelAngle: xAxisCfg.labelAngle,
  };
  const valueAxisInput = {
    show: yAxisCfg.show !== false,
    labels: yLabels,
    title: resolveAxisTitle(spec.encoding.y, yAxisCfg),
    edgeAnchored: true,
  };
  const frame = computeFrame({
    width: opts.width,
    height: opts.height,
    originX: opts.originX,
    originY: opts.originY,
    titleGap: opts.titleGap,
    minimumPlotSize: opts.minimumPlotSize,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: resolveTitle(spec),
    legend: legend.show && legendItems.length > 1 ? { items: legendItems, position: legend.position } : undefined,
    xAxis: horizontal ? valueAxisInput : categoryAxisInput,
    yAxis: horizontal ? categoryAxisInput : valueAxisInput,
  });
  // Cover the whole legend item — swatch *and* label — so clicking the text
  // toggles the series, not just the small color chip.
  const legendHits = legendInteractive(spec) && seriesField && frame.legendItems
    ? frame.legendItems.map((item, i): LegendHitRegion => {
        const rowH = Math.max(LEGEND_SWATCH, Math.round(tokens.font.size.small * 1.35));
        const midY = item.y + LEGEND_SWATCH / 2;
        return {
          rect: { x: item.x, y: midY - rowH / 2, width: item.width, height: rowH },
          key: series[i]?.key ?? item.label,
          value: series[i]?.value ?? item.label,
          label: item.label,
        };
      })
    : undefined;
  return { frame, legendHits };
}

function scaleInsets(
  spec: CartesianChartSpec,
  plot: Rect,
  yDomain: [number, number],
  tokens: ThemeTokens,
  horizontal: boolean,
): EdgeInsets {
  // Scatter bubbles are drawn with a pixel radius around each point, but scale
  // domains end at data extremes. Reserve the largest possible bubble radius on
  // every edge so extreme bubbles remain visible without changing the data
  // domain or the axis labels.
  const scatterInset = spec.type === 'scatter'
    ? Math.min(
        maxScatterRadius(spec as ScatterSpec, plot.width, plot.height) + SCATTER_EDGE_MARGIN,
        Math.min(plot.width, plot.height) * 0.4,
      )
    : 0;
  const annIns = horizontal
    ? ZERO_INSETS
    : annotationEdgeInsets(spec, yDomain, tokens.font.family, tokens.font.size.small, tokens.font.weight.medium);
  return {
    top: Math.min(Math.max(scatterInset, annIns.top), plot.height * 0.4),
    right: Math.min(Math.max(scatterInset, annIns.right), plot.width * 0.4),
    bottom: Math.min(Math.max(scatterInset, annIns.bottom), plot.height * 0.4),
    left: Math.min(Math.max(scatterInset, annIns.left), plot.width * 0.4),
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
  horizontal: boolean;
  tokens: ThemeTokens;
}): { x: XModel; y: YModel; xTicks: Tick[]; yTicks: Tick[] } {
  const { spec, plot, yDomain, yTickValues, yLabels, xTickValues, xLabels, xKind, xField, xType, categories, xDomainNum, horizontal, tokens } = input;
  const ins = scaleInsets(spec, plot, yDomain, tokens, horizontal);
  // Horizontal bars swap the axes' pixel directions: the category band runs down
  // the y-axis and the value scale runs across the x-axis. Every other chart uses
  // the normal vertical value range.
  const valueRange: [number, number] = horizontal
    ? [plot.x + ins.left, plot.x + plot.width - ins.right]
    : [plot.y + plot.height - ins.bottom, plot.y + ins.top];
  const yCfg = spec.encoding.y.scale;
  const yScale = yCfg?.type === 'log'
    ? logScale({ domain: yDomain, range: valueRange, base: yCfg.base ?? 10, clamp: yCfg.clamp === true })
    : linearScale({ domain: yDomain, range: valueRange, clamp: yCfg?.clamp === true });
  const valueMin = horizontal ? plot.x : plot.y;
  const valueMax = horizontal ? plot.x + plot.width : plot.y + plot.height;
  const baseline = yCfg?.type === 'log'
    ? horizontal ? plot.x : plot.y + plot.height
    : clampPx(yScale.map(0), valueMin, valueMax);
  // The category scale takes the opposite direction from the value scale in
  // horizontal bar mode. Consumers map the pair through `project`, so draw code
  // can stay generic across orientations.
  const x = buildXModel(xKind, {
    field: xField,
    type: xType,
    categories,
    domainNum: xDomainNum,
    range: horizontal
      ? [plot.y + ins.top, plot.y + plot.height - ins.bottom]
      : [plot.x + ins.left, plot.x + plot.width - ins.right],
    paddingInner: spec.type === 'bar' ? 0.2 : spec.type === 'box' ? 0.32 : 0.5,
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
  const stacked = isStacked(spec, series.length);
  const xAxisCfg = axisCfg(spec, 'x');
  const yAxisCfg = axisCfg(spec, 'y');
  const xDomain = resolveXDomain(spec, data, xField, xKind, xAxisCfg, opts);
  const { yDomain, yTickValues, yLabels } = resolveYDomainAndTicks(
    spec,
    data,
    xField,
    yField,
    stacked,
    yAxisCfg,
    opts.shared?.yDomain,
  );
  const { xTickValues, xLabels } = resolveXTicksAndLabels(
    spec,
    xKind,
    xAxisCfg,
    xDomain.categories,
    xDomain.categoryList,
    xDomain.xDomainNum,
  );
  const { frame, legendHits } = buildFrameAndLegend({
    spec,
    tokens,
    opts,
    series,
    seriesField,
    categories: xDomain.categories,
    xLabels,
    yLabels,
    horizontal,
    xAxisCfg,
    yAxisCfg,
  });
  const { x, y, xTicks, yTicks } = buildScaleModels({
    spec,
    tokens,
    plot: frame.plot,
    yDomain,
    yTickValues,
    yLabels,
    xTickValues,
    xLabels,
    xKind,
    xField,
    xType,
    categories: xDomain.categories,
    xDomainNum: xDomain.xDomainNum,
    horizontal,
  });
  return {
    spec,
    tokens,
    frame,
    plot: frame.plot,
    x,
    y,
    series,
    seriesField,
    stacked,
    orientation: horizontal ? 'horizontal' : 'vertical',
    project: horizontal
      ? (catPixel: number, valPixel: number) => ({ x: valPixel, y: catPixel })
      : (catPixel: number, valPixel: number) => ({ x: catPixel, y: valPixel }),
    xTicks,
    yTicks,
    colorOf,
    colorDomain,
    legendHits,
    sketch: resolveSketch(spec),
  };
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
  const clamp = args.scaleCfg?.clamp === true;
  const continuous =
    kind === 'time'
      ? timeScale({ domain, range, clamp })
      : args.scaleCfg?.type === 'log'
        ? logScale({ domain, range, base: args.scaleCfg.base ?? 10, clamp })
        : linearScale({ domain, range, clamp });
  return {
    kind,
    field: args.field,
    type: args.type,
    continuous,
    bandwidth: 0,
    pixel: (value) => {
      const n = kind === 'time' ? toDate(value)?.getTime() : toNumber(value);
      if (n == null || !Number.isFinite(n)) return undefined;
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
