/**
 * The trendlines of a cartesian chart, fitted once per model.
 *
 * The model fits them before it settles its domains, so a forecast or a
 * confidence band gets the room it needs; the renderer then draws the same
 * curves. Toggling series off refits what is left.
 */

import { fitTrend, isRegression, typicalStep, type TrendCurve, type TrendMethod } from '../analyze/trend';
import type { TrendlineConfig } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { CartesianChartSpec, CartesianModel, ResolvedSeries, XKind } from './cartesian';
import { columnsExtent, columnsOf, type SeriesColumns } from './columns';

export interface ResolvedTrendline {
  method: TrendMethod;
  /** undefined = auto (per group when the chart splits into series). */
  groupBy: boolean | undefined;
  color: string | undefined;
  degree: number;
  span: number;
  window: number;
  /** Confidence level of the shaded interval, or 0 for none. */
  confidence: number;
  /** Steps to extend the fit past the data. */
  forecast: number;
}

/** One fitted curve, in data coordinates. */
export interface Trend {
  /** The group it was fitted to: a series key, or 'all' for a single overall fit. */
  key: string;
  color: string;
  curve: TrendCurve;
}

/** Curves may stretch the value axis by this share of the data's own range. */
const CURVE_ROOM = 2;
const BAND_ROOM = 0.25;
/** A curve this little past the data still reads fine, and isn't worth another axis step. */
const OVERSHOOT = 0.02;

/** The settled `trendline` option, or null when the chart has none. */
export function resolveTrendline(spec: CartesianChartSpec): ResolvedTrendline | null {
  const value = (spec as { trendline?: boolean | TrendlineConfig }).trendline;
  if (!value) return null;
  const config = typeof value === 'object' ? value : {};
  const method = config.method ?? 'linear';
  const confidence = config.confidence === true ? 0.95 : config.confidence || 0;
  return {
    method,
    groupBy: config.groupBy,
    color: config.color,
    degree: config.degree ?? 2,
    span: config.span ?? 0.3,
    window: config.window ?? 7,
    confidence: isRegression(method) ? confidence : 0,
    forecast: isRegression(method) ? (config.forecast ?? 0) : 0,
  };
}

/** Fit one curve per group, or a single overall one. */
export function fitTrends(
  spec: CartesianChartSpec,
  tokens: ThemeTokens,
  xKind: XKind,
  series: readonly ResolvedSeries[],
  columns: readonly SeriesColumns[],
): Trend[] {
  const config = resolveTrendline(spec);
  // A line of best fit needs distances along x, which categories don't have.
  if (!config || (xKind !== 'linear' && xKind !== 'time')) return [];
  const step = config.forecast || xKind === 'time' ? Math.max(0, ...columns.map(({ x }) => typicalStep(x ?? []))) : 0;
  const origin = columnsExtent(columns.map(({ x }) => x))?.[0] ?? 0;
  const fit = (key: string, color: string, x: Float64Array, y: Float64Array): Trend[] => {
    const curve = fitTrend(x, y, {
      ...config,
      ahead: config.forecast * step,
      scale: xKind === 'time' && step > 0 ? { origin, step } : undefined,
    });
    return curve ? [{ key, color, curve }] : [];
  };
  if (config.groupBy ?? series.length > 1) {
    return series.flatMap((s, i) => fit(s.key, config.color ?? s.color, columns[i].x!, columns[i].y));
  }
  return fit('all', config.color ?? tokens.color.textMuted, joined(columns.map(({ x }) => x!)), joined(columns.map(({ y }) => y)));
}

function joined(parts: readonly Float64Array[]): Float64Array {
  if (parts.length === 1) return parts[0];
  const out = new Float64Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const FITTED = new WeakMap<CartesianModel, { series: readonly ResolvedSeries[]; trends: Trend[] }>();

/** Keep the curves the model was built around, so drawing doesn't fit them again. */
export function rememberTrends(model: CartesianModel, trends: Trend[]): void {
  FITTED.set(model, { series: model.series, trends });
}

/** The curves for what the model shows now. */
export function trendsOf(model: CartesianModel): Trend[] {
  const known = FITTED.get(model);
  if (known?.series === model.series) return known.trends;
  const trends = fitTrends(model.spec, model.tokens, model.x.kind, model.series, model.series.map((s) => columnsOf(model, s)));
  rememberTrends(model, trends);
  return trends;
}

/** The furthest x any curve reaches, or null when none goes past the data. */
export function trendReach(trends: readonly Trend[]): number | null {
  let reach = -Infinity;
  for (const { curve } of trends) reach = Math.max(reach, curve.x[curve.x.length - 1]);
  return reach === -Infinity ? null : reach;
}

/**
 * Widen a value extent so the curves fit, but never let one that shoots off (an
 * exponential forecast, a band flaring at its ends) flatten the data itself.
 */
export function withTrends(extent: [number, number] | null, trends: readonly Trend[]): [number, number] | null {
  if (!extent || trends.length === 0) return extent;
  const [min, max] = extent;
  const span = max - min;
  let [lo, hi] = extent;
  const widen = (values: ReadonlyArray<Float64Array | undefined>, room: number): void => {
    const reach = columnsExtent(values);
    if (!reach) return;
    if (reach[0] < min - span * OVERSHOOT) lo = Math.min(lo, Math.max(reach[0], min - span * room));
    if (reach[1] > max + span * OVERSHOOT) hi = Math.max(hi, Math.min(reach[1], max + span * room));
  };
  widen(trends.map(({ curve }) => curve.y), CURVE_ROOM);
  widen(trends.flatMap(({ curve }) => [curve.lo, curve.hi]), BAND_ROOM);
  return [lo, hi];
}
