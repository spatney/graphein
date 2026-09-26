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
  uniqueStrings,
  type Series,
} from '../util/data';
import { ticks as numericTicks } from '../ticks';
import { timeTicks } from '../ticks';
import { niceDomain } from '../ticks';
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
import { categorical, ordinalColorScale } from '../color';
import { rgbaToCss } from '../color';
import { formatNumber, formatValue, smartDate } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { maxScatterRadius } from '../charts/scatter';
import { measureText, fontString } from '../render/text';
import { autoInsightAnnotations } from '../analyze/autoInsights';
import type { Annotation, ChartSpec } from '../spec/types';
import type { Emphasis, LegendHitRegion } from '../interaction/types';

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
   * Entrance animation progress (0..1) for mark-aware entrances. Only `bar`
   * consumes it — bars grow from the value baseline. Absent or 1 means fully
   * drawn (the static, pixel-identical state).
   */
  entranceProgress?: number;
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

/**
 * Coerce a domain to be strictly positive for a log scale, deriving sane bounds
 * from the data's positive values when the requested domain is missing or
 * invalid (log has no image at or below zero). Keeps charts robust instead of
 * silently emitting NaN geometry; `validateSpec` warns on a non-positive domain.
 */
function positiveLogDomain(
  requested: [number, number],
  data: readonly Datum[],
  field: string,
  base: number,
): [number, number] {
  let lo = requested[0];
  let hi = requested[1];
  if (!(lo > 0) || !(hi > 0)) {
    const read = accessor(field);
    let pmin = Infinity;
    let pmax = -Infinity;
    for (const row of data) {
      const value = toNumber(read(row));
      if (!Number.isFinite(value) || value <= 0) continue;
      pmin = Math.min(pmin, value);
      pmax = Math.max(pmax, value);
    }
    if (pmin === Infinity) pmin = 1;
    if (pmax === -Infinity) pmax = base;
    if (!(lo > 0)) lo = pmin;
    if (!(hi > 0)) hi = pmax;
  }
  if (hi < lo) [lo, hi] = [hi, lo];
  if (lo === hi) {
    const factor = base < 1 ? 1 / base : base;
    const upper = lo * factor;
    if (Number.isFinite(upper)) hi = upper;
    else lo = hi / factor;
  }
  return [lo, hi];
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

function constantDomain(value: number): [number, number] {
  if (value === 0) return [-1, 1];
  const pad = Math.max(Number.MIN_VALUE, Math.abs(value) * 0.05);
  const lo = value - pad;
  const hi = value + pad;
  return [Number.isFinite(lo) ? lo : value, Number.isFinite(hi) ? hi : value];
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
  // Horizontal bars swap the axes' pixel directions: the category band runs down
  // the y-axis and the value scale runs across the x-axis. Gated to `bar` so every
  // other chart (and vertical bars) build exactly as before.
  const horizontal = spec.type === 'bar' && spec.orientation === 'horizontal';

  // --- Series split + colors ---
  const seriesField = resolveSeriesField(spec);
  const rawSeries: Series[] = groupBySeries(data, seriesField);
  const seriesKeys = rawSeries.map((s) => s.key);
  const palette = Array.isArray(spec.palette)
    ? spec.palette
    : typeof spec.palette === 'string'
      ? categorical(spec.palette)
      : tokens.color.palette;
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

  const stacked = isStacked(spec, series.length);

  // --- Domains (pixel-independent) ---
  let categories: string[] | undefined;
  let xDomainNum: [number, number] | null = null;
  if (xKind === 'band' || xKind === 'point') {
    const cfgDomain = enc.x.scale?.domain;
    categories =
      opts.shared?.categories ??
      (Array.isArray(cfgDomain) && typeof cfgDomain[0] === 'string'
        ? (cfgDomain as string[])
        : uniqueStrings(data, xField));
  } else if (xKind === 'time') {
    if (opts.shared?.xDomain) {
      xDomainNum = opts.shared.xDomain;
    } else {
      const domain = enc.x.scale?.domain;
      const start = domain?.length === 2 ? toDate(domain[0]) : null;
      const stop = domain?.length === 2 ? toDate(domain[1]) : null;
      if (start && stop) {
        xDomainNum = [start.getTime(), stop.getTime()];
      } else {
        const read = accessor(xField);
        let lo = Infinity;
        let hi = -Infinity;
        for (const row of data) {
          const ms = toDate(read(row))?.getTime();
          if (ms === undefined) continue;
          lo = Math.min(lo, ms);
          hi = Math.max(hi, ms);
        }
        xDomainNum = lo === Infinity ? [0, 1] : [lo, hi];
      }
    }
  } else if (opts.shared?.xDomain) {
    xDomainNum = opts.shared.xDomain;
  } else {
    xDomainNum = extent(data, xField) ?? [0, 1];
    const xScaleCfg = enc.x.scale;
    if (xScaleCfg?.type === 'log') {
      xDomainNum = positiveLogDomain(
        xScaleCfg.domain && typeof xScaleCfg.domain[0] === 'number'
          ? [xScaleCfg.domain[0], xScaleCfg.domain[1] as number]
          : xDomainNum,
        data,
        xField,
        xScaleCfg.base ?? 10,
      );
    } else if (xScaleCfg?.domain && typeof xScaleCfg.domain[0] === 'number') {
      xDomainNum = [xScaleCfg.domain[0], xScaleCfg.domain[1] as number];
    } else {
      if (xDomainNum[0] === xDomainNum[1]) xDomainNum = constantDomain(xDomainNum[0]);
      if (xScaleCfg?.nice !== false) xDomainNum = niceDomain(xDomainNum[0], xDomainNum[1], 10);
    }
  }

  const yScaleCfg = enc.y.scale;
  const yIsLog = yScaleCfg?.type === 'log';
  const yBase = yScaleCfg?.base ?? 10;
  const yClamp = yScaleCfg?.clamp === true;
  const sharedY = opts.shared?.yDomain;
  let yDomain: [number, number];
  if (sharedY) {
    yDomain = sharedY;
  } else if (stacked) {
    yDomain = stackedYExtent(data, xField, yField);
  } else {
    const ext = extent(data, yField) ?? [0, 1];
    yDomain = [ext[0], ext[1]];
  }
  // An explicit `scale.zero` overrides the per-chart-type default; a log scale
  // never includes zero (zero has no logarithm).
  const forceZero = yIsLog ? false : (yScaleCfg?.zero ?? wantsZeroBaseline(spec));
  if (forceZero && !sharedY) {
    yDomain = [Math.min(0, yDomain[0]), Math.max(0, yDomain[1])];
  }
  if (!sharedY && !yScaleCfg?.domain && !yIsLog && yDomain[0] === yDomain[1]) {
    yDomain = forceZero ? [0, 1] : constantDomain(yDomain[0]);
  }
  const xAxisCfg = axisCfg(spec, 'x');
  const yAxisCfg = axisCfg(spec, 'y');
  const yTickCount = yAxisCfg.ticks ?? 6;

  // Tick values and the y-domain must be derived together so that the first and
  // last tick sit exactly on the plot edges (otherwise labels spill past the axis).
  // A shared (facet) domain is treated like an explicit domain — never re-expanded,
  // so every panel keeps identical scales.
  const yExplicitTicks =
    yAxisCfg.tickValues && yAxisCfg.tickValues.length ? yAxisCfg.tickValues.slice() : null;
  const yExplicit = (yScaleCfg?.domain && typeof yScaleCfg.domain[0] === 'number') || !!sharedY;
  let yTickValues: number[];
  if (yIsLog) {
    if (yScaleCfg?.domain && typeof yScaleCfg.domain[0] === 'number') {
      yDomain = positiveLogDomain(
        [yScaleCfg.domain[0], yScaleCfg.domain[1] as number],
        data,
        yField,
        yBase,
      );
    } else if (!sharedY) {
      yDomain = positiveLogDomain(yDomain, data, yField, yBase);
    }
    const lo = Math.min(yDomain[0], yDomain[1]);
    const hi = Math.max(yDomain[0], yDomain[1]);
    yTickValues = (
      yExplicitTicks ?? logScale({ domain: yDomain, range: [0, 1], base: yBase }).ticks(yTickCount)
    ).filter((v) => v > 0 && v >= lo - 1e-9 && v <= hi + 1e-9);
  } else if (yExplicit) {
    if (yScaleCfg?.domain && typeof yScaleCfg.domain[0] === 'number') {
      yDomain = [yScaleCfg.domain[0], yScaleCfg.domain[1] as number];
    }
    const lo = Math.min(yDomain[0], yDomain[1]);
    const hi = Math.max(yDomain[0], yDomain[1]);
    yTickValues = (yExplicitTicks ?? numericTickValues(yDomain[0], yDomain[1], yTickCount)).filter(
      (v) => v >= lo - 1e-9 && v <= hi + 1e-9,
    );
  } else if (yExplicitTicks) {
    yTickValues = yExplicitTicks;
    yDomain = [Math.min(yDomain[0], ...yExplicitTicks), Math.max(yDomain[1], ...yExplicitTicks)];
  } else if (yScaleCfg?.nice !== false) {
    yTickValues = numericTickValues(yDomain[0], yDomain[1], yTickCount);
    if (yTickValues.length >= 2) {
      yDomain = [
        Math.min(yTickValues[0], yDomain[0]),
        Math.max(yTickValues[yTickValues.length - 1], yDomain[1]),
      ];
    }
  } else {
    yTickValues = numericTickValues(yDomain[0], yDomain[1], yTickCount).filter(
      (v) => v >= yDomain[0] - 1e-9 && v <= yDomain[1] + 1e-9,
    );
  }
  if (yDomain[0] === yDomain[1]) yDomain = [yDomain[0], yDomain[0] + 1];

  // --- Tick labels (pixel-independent) ---
  const yLabels = numericTickLabels(yTickValues, enc.y.format ?? yAxisCfg.format);

  let xTickValues: Array<number | string>;
  let xLabels: string[];
  let xStepMs = 0;
  if (categories) {
    xTickValues = categories;
    xLabels = categories.map((c) => c);
  } else if (xKind === 'time') {
    const xt = timeTicks(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 7);
    xTickValues = xt;
    xStepMs = xt.length > 1 ? xt[1] - xt[0] : 0;
    xLabels = xt.map((v) => (enc.x.format ? formatValue(v, enc.x.format) : smartDate(v, xStepMs)));
  } else {
    const xLo = Math.min(xDomainNum![0], xDomainNum![1]);
    const xHi = Math.max(xDomainNum![0], xDomainNum![1]);
    const xExplicitTicks =
      xAxisCfg.tickValues && xAxisCfg.tickValues.length ? xAxisCfg.tickValues.slice() : null;
    let xt: number[];
    if (xExplicitTicks) {
      xt = xExplicitTicks.filter((v) => v >= xLo - 1e-9 && v <= xHi + 1e-9);
    } else if (enc.x.scale?.type === 'log') {
      xt = logScale({ domain: xDomainNum!, range: [0, 1], base: enc.x.scale.base ?? 10 })
        .ticks(xAxisCfg.ticks ?? 8)
        .filter((v) => v > 0 && v >= xLo - 1e-9 && v <= xHi + 1e-9);
    } else {
      xt = numericTickValues(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 8).filter(
        (v) => v >= xLo - 1e-9 && v <= xHi + 1e-9,
      );
    }
    xTickValues = xt;
    xLabels = numericTickLabels(xt, enc.x.format ?? xAxisCfg.format);
  }

  // --- Frame (reserve title/legend/axis space) ---
  const xShow = xAxisCfg.show !== false;
  const yShow = yAxisCfg.show !== false;
  const legend = legendDefaults(spec, series.length);
  const legendItems: LegendItem[] = series.map((s) => ({
    label: s.label,
    color: s.color,
    symbol: spec.type === 'scatter' ? 'circle' : spec.type === 'line' ? 'line' : 'square',
  }));
  const padding = { ...NO_PADDING, ...spec.padding };
  const titleInput = resolveTitle(spec);

  // The category axis carries the (possibly rotated) band labels; the value axis
  // carries edge-anchored numeric labels. `computeFrame` reserves the bottom gutter
  // from its `xAxis` and the left gutter from its `yAxis`, so for horizontal bars we
  // simply feed the category labels as the left axis and the value labels as the
  // bottom — reserving a wide left gutter for long category names, no frame changes.
  const categoryAxisInput = {
    show: xShow,
    labels: xLabels,
    title: resolveAxisTitle(enc.x, xAxisCfg),
    edgeAnchored: !categories,
    labelAngle: xAxisCfg.labelAngle,
  };
  const valueAxisInput = {
    show: yShow,
    labels: yLabels,
    title: resolveAxisTitle(enc.y, yAxisCfg),
    edgeAnchored: true,
  };
  const frame = computeFrame({
    width: opts.width,
    height: opts.height,
    originX: opts.originX,
    originY: opts.originY,
    titleGap: opts.titleGap,
    minimumPlotSize: opts.minimumPlotSize,
    padding,
    font: tokens.font,
    title: titleInput,
    legend:
      legend.show && legendItems.length > 1
        ? { items: legendItems, position: legend.position }
        : undefined,
    xAxis: horizontal ? valueAxisInput : categoryAxisInput,
    yAxis: horizontal ? categoryAxisInput : valueAxisInput,
  });
  const legendHits =
    legendInteractive(spec) && seriesField && frame.legendItems
      ? frame.legendItems.map((item, i): LegendHitRegion => {
          // Cover the whole legend item — swatch *and* label — so clicking the
          // text toggles the series, not just the small color chip.
          const rowH = Math.max(LEGEND_SWATCH, Math.round(tokens.font.size.small * 1.35));
          const midY = item.y + LEGEND_SWATCH / 2;
          return {
            rect: {
              x: item.x,
              y: midY - rowH / 2,
              width: item.width,
              height: rowH,
            },
            key: series[i]?.key ?? item.label,
            value: series[i]?.value ?? item.label,
            label: item.label,
          };
        })
      : undefined;
  const plot = frame.plot;

  // Scatter bubbles are drawn with a pixel radius around each point, but the
  // scale domains end exactly at the data extremes — so a mark at an extreme
  // extends past the plot rect and is clipped. Reserve the largest possible
  // bubble radius on every edge (in pixel space, so it works for linear/log/time
  // x alike) by insetting the scale ranges; the clip + axis frame stay at the
  // full plot rect. `maxScatterRadius` mirrors the renderer's sizing so the inset
  // always matches the biggest bubble drawn. Capped so tiny facet cells never
  // invert their range.
  const scatterInset =
    spec.type === 'scatter'
      ? Math.min(
          maxScatterRadius(spec as ScatterSpec, plot.width, plot.height) + SCATTER_EDGE_MARGIN,
          Math.min(plot.width, plot.height) * 0.4,
        )
      : 0;

  // Point annotations / auto-insight callouts can overflow the extremes too; fold
  // their per-edge reservation together with the scatter inset. (Horizontal bars
  // swap axes and annotate rarely, so keep them on the symmetric scatter inset.)
  const annIns = horizontal
    ? ZERO_INSETS
    : annotationEdgeInsets(
        spec,
        yDomain,
        tokens.font.family,
        tokens.font.size.small,
        tokens.font.weight.medium,
      );
  const capV = plot.height * 0.4;
  const capH = plot.width * 0.4;
  const insTop = Math.min(Math.max(scatterInset, annIns.top), capV);
  const insBottom = Math.min(Math.max(scatterInset, annIns.bottom), capV);
  const insLeft = Math.min(Math.max(scatterInset, annIns.left), capH);
  const insRight = Math.min(Math.max(scatterInset, annIns.right), capH);

  // --- Build scales with final ranges ---
  // The value scale runs vertically for vertical bars (and every other chart) and
  // horizontally for horizontal bars; the band scale takes the opposite direction.
  const valueRange: [number, number] = horizontal
    ? [plot.x + insLeft, plot.x + plot.width - insRight]
    : [plot.y + plot.height - insBottom, plot.y + insTop];
  const yScale = yIsLog
    ? logScale({ domain: yDomain, range: valueRange, base: yBase, clamp: yClamp })
    : linearScale({ domain: yDomain, range: valueRange, clamp: yClamp });
  const yPixel = (value: unknown): number => yScale.map(toNumber(value));
  const valueMin = horizontal ? plot.x : plot.y;
  const valueMax = horizontal ? plot.x + plot.width : plot.y + plot.height;
  const baseline = yIsLog
    ? horizontal
      ? plot.x
      : plot.y + plot.height
    : clampPx(yScale.map(0), valueMin, valueMax);

  const xModel = buildXModel(xKind, {
    field: xField,
    type: xType,
    categories,
    domainNum: xDomainNum,
    range: horizontal
      ? [plot.y + insTop, plot.y + plot.height - insBottom]
      : [plot.x + insLeft, plot.x + plot.width - insRight],
    paddingInner: spec.type === 'bar' ? 0.2 : spec.type === 'box' ? 0.32 : 0.5,
    scaleCfg: enc.x.scale,
  });

  // --- Positioned ticks ---
  const yTicks: Tick[] = yTickValues.map((v, i) => ({
    value: v,
    pos: yScale.map(v),
    label: yLabels[i],
  }));
  const xTicks: Tick[] = xTickValues
    .map((v, i) => {
      const pos = categories ? xModel.pixel(v) : xModel.pixel(toTickNumber(v));
      return pos == null ? null : { value: v, pos, label: xLabels[i] };
    })
    .filter((t): t is Tick => t !== null);

  return {
    spec,
    tokens,
    frame,
    plot,
    x: xModel,
    y: { field: yField, scale: yScale, baseline, pixel: yPixel },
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
