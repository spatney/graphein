/**
 * Data insight analysis — the pure analytical core behind self-explaining charts.
 *
 * Given a {@link ChartSpec} (spec + its `data`), {@link analyzeChart} derives a
 * structured, dependency-free set of facts about what the numbers *say*: the
 * trend and net change of a series, the largest/smallest category and its share,
 * outliers, scatter correlation, a value vs. its target. Two consumers build on
 * it without re-deriving anything:
 *   - {@link summarize} turns insights into a deterministic plain-English summary
 *     (doubles as alt-text — no LLM).
 *   - auto-insight annotations turn the same `PointRef`s into on-chart callouts.
 *
 * The analysis is a pure function of the spec and never mutates input. A line is
 * drawn left to right whatever order its rows come in, so first/last follow a
 * continuous x axis; categories keep data order. The runtime analyzes the rows it
 * already prepared via {@link analyzeRows}; the public {@link analyzeChart} first
 * runs the spec's own `transform` and literal `filter`, so both describe what the
 * chart draws.
 */

import type { ChartSpec, ChartType, Encoding, FieldDef, ValueRef } from '../spec/types';
import { CHART_DEFINITIONS, chartTypesWhere } from '../spec/chartDefinitions';
import type { Datum, FieldType } from '../types';
import { accessor, extentOf, toNumber, toKey, toTime, inferType } from '../util/data';
import { prettyDate } from '../format';
import { aggregateValues } from '../pivot';
import { pearsonCorrelation, tukeyFences } from '../util/math';
import { encodingAggregate } from '../spec/encodingAggregate';
import { applyTransforms } from '../spec/transform';
import { filterRows } from '../interaction/predicate';
import { resolveFilterValues } from '../interaction/select';

/** A single salient point in a series: its value, its x-label, and row index. */
export interface PointRef {
  /** The x-axis label for this point (formatted as a string). */
  label: string;
  /** The numeric value at this point. */
  value: number;
  /** Position within its series, in drawing order. */
  index: number;
  /**
   * The raw x-axis domain value (a `Date`, string, or number) for this point,
   * suitable for mapping back to a pixel via a chart's x-scale. Undefined when
   * the analysis had no x channel (e.g. a raw distribution).
   */
  raw?: unknown;
}

/** Trend + spread facts for one ordered numeric series. */
export interface SeriesInsights {
  /** Series name (`''` for a single, unsplit series). */
  key: string;
  /** Number of points. */
  count: number;
  first: PointRef;
  last: PointRef;
  min: PointRef;
  max: PointRef;
  /** Arithmetic mean of the values. */
  mean: number;
  /** Sum of the values. */
  sum: number;
  /** `last - first`. */
  netChange: number;
  /** `(last - first) / |first|`, or `null` when `first` is 0. */
  pctChange: number | null;
  /** Overall direction of travel from first to last. */
  direction: 'up' | 'down' | 'flat';
  /** The largest single step between consecutive points (by absolute delta). */
  biggestJump: { from: PointRef; to: PointRef; delta: number } | null;
  /** Points beyond the 1.5×IQR Tukey fences (empty when none). */
  outliers: PointRef[];
}

/** Part-to-whole facts for a categorical measure. */
export interface CategoryInsights {
  /** Number of categories. */
  count: number;
  /** Sum of the measure across all categories. */
  total: number;
  /** The largest category. */
  top: PointRef;
  /** The smallest category. */
  bottom: PointRef;
  /** `top.value / total` (0..1), or 0 when averages or values of both signs make a share meaningless. */
  topShare: number;
  /** Repeated category labels in row-preserving charts. */
  duplicateCategories?: string[];
  /** Categories beyond the 1.5×IQR Tukey fences, when the caller asked for them. */
  outliers?: PointRef[];
}

/** Relationship facts for an x/y point cloud. */
export interface ScatterInsights {
  count: number;
  xExtent: [number, number];
  yExtent: [number, number];
  /** Pearson correlation coefficient (−1..1), or `null` when undefined. */
  correlation: number | null;
}

/** A single value measured against an optional target. */
export interface ValueInsights {
  value: number;
  target: number | null;
  /** `value - target`, or `null` when there is no target. */
  toTarget: number | null;
  /** `value / target`, or `null` when there is no (non-zero) target. */
  pctOfTarget: number | null;
}

export type InsightFamily = 'series' | 'category' | 'scatter' | 'value' | 'distribution';

/** The structured insight payload for a chart (see {@link analyzeChart}). */
export interface ChartInsights {
  type: ChartType;
  family: InsightFamily;
  /** Rows backing the chart. */
  rowCount: number;
  /** The measure field name (y / value / theta), when there is one. */
  measureField?: string;
  /** The measure's number-format hint (for downstream formatting). */
  measureFormat?: string;
  /** Display title for the measure (field title or field name). */
  measureLabel?: string;
  /** The category / x field name, when there is one. */
  categoryField?: string;
  /** Inferred type of the x / category field. */
  categoryType?: FieldType;
  /** Per-series trend facts (family `series`). */
  series?: SeriesInsights[];
  /** Highest-ending series (multi-series only). */
  leader?: { key: string; value: number };
  /** The series that moved most from first→last (multi-series only). */
  biggestMover?: { key: string; delta: number };
  /** Part-to-whole facts (family `category`). */
  category?: CategoryInsights;
  /** Point-cloud facts (family `scatter`). */
  scatter?: ScatterInsights;
  /** Single value vs. target (family `value`). */
  value?: ValueInsights;
  /** Distribution of one measure (family `distribution`, e.g. histogram). */
  distribution?: SeriesInsights;
}

const FLAT_EPSILON = 1e-9;

function num(v: unknown): number | null {
  const n = toNumber(v);
  return Number.isFinite(n) ? n : null;
}

/** What a caller reads, so facts that need a full sort are only computed for those that do. */
export interface AnalyzeOptions {
  outliers?: boolean;
  /** False when the rows hold averages or the like, whose sum means nothing. */
  additive?: boolean;
}

/** One ordered series. Labels and raw x values are resolved only for its few notable points. */
interface SeriesSource {
  key: string;
  values: readonly number[];
  label(index: number): string;
  raw?(index: number): unknown;
}

function seriesFacts(source: SeriesSource, options: AnalyzeOptions): SeriesInsights | null {
  const { key, values } = source;
  let count = 0;
  let sum = 0;
  let first = -1;
  let last = -1;
  let min = -1;
  let max = -1;
  let jumpFrom = -1;
  let jumpTo = -1;
  let jump = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (count === 0) first = min = max = i;
    else {
      if (v < values[min]) min = i;
      if (v > values[max]) max = i;
      const delta = v - values[last];
      if (jumpTo < 0 || Math.abs(delta) > Math.abs(jump)) {
        jump = delta;
        jumpFrom = last;
        jumpTo = i;
      }
    }
    last = i;
    sum += v;
    count++;
  }
  if (count === 0) return null;

  const point = (index: number): PointRef => ({
    label: source.label(index),
    value: values[index],
    index,
    raw: source.raw?.(index),
  });
  const netChange = values[last] - values[first];
  const range = values[max] - values[min];
  const flatBand = Math.max(Math.abs(range) * 1e-6, FLAT_EPSILON);

  const outliers: PointRef[] = [];
  const fences = options.outliers ? tukeyFences(values) : null;
  if (fences) {
    for (let i = 0; i < values.length; i++) {
      if (Number.isFinite(values[i]) && (values[i] < fences.lo || values[i] > fences.hi)) outliers.push(point(i));
    }
  }

  return {
    key,
    count,
    first: point(first),
    last: point(last),
    min: point(min),
    max: point(max),
    mean: sum / count,
    sum,
    netChange,
    pctChange: values[first] !== 0 ? netChange / Math.abs(values[first]) : null,
    direction: netChange > flatBand ? 'up' : netChange < -flatBand ? 'down' : 'flat',
    biggestJump: jumpTo < 0 ? null : { from: point(jumpFrom), to: point(jumpTo), delta: jump },
    outliers,
  };
}

/**
 * Compute trend + spread insights for a parallel `values`/`labels` series.
 * Returns `null` when there are no finite values.
 */
export function computeSeriesInsights(
  values: readonly number[],
  labels: readonly string[],
  key = '',
  raws?: readonly unknown[],
): SeriesInsights | null {
  return seriesFacts(
    { key, values, label: (i) => labels[i] ?? String(i), raw: (i) => raws?.[i] },
    { outliers: true },
  );
}

function fieldTitle(f: FieldDef | undefined): string | undefined {
  if (!f) return undefined;
  return f.title ?? f.field;
}

/** Resolve a literal-or-aggregated ValueRef over the data (kpi/gauge/bullet). */
function resolveValueRef(ref: ValueRef | undefined, data: readonly Datum[]): number | null {
  if (ref == null) return null;
  if (typeof ref === 'number') return Number.isFinite(ref) ? ref : null;
  return aggregateValues(data.map(accessor(ref.field)), ref.aggregate ?? 'sum');
}

const SERIES_TYPES = chartTypesWhere((definition) => definition.insightFamily === 'series');
const CATEGORY_TYPES = chartTypesWhere((definition) => definition.insightFamily === 'category');
const VALUE_TYPES = chartTypesWhere((definition) => definition.insightFamily === 'value');

/** Read the rows of a spec as a typed array (empty when absent). */
function rowsOf(spec: ChartSpec): Datum[] {
  return Array.isArray(spec.data) ? (spec.data as Datum[]) : [];
}

function encodingOf(spec: ChartSpec): Encoding | undefined {
  return (spec as { encoding?: Encoding }).encoding;
}

function analyzeValueSpec(
  spec: ChartSpec,
  rows: readonly Datum[],
  base: Pick<ChartInsights, 'type' | 'rowCount'>,
): ChartInsights | null {
  const s = spec as { value: ValueRef; target?: ValueRef; format?: string; label?: string };
  const value = resolveValueRef(s.value, rows);
  if (value === null) return null;
  const target = resolveValueRef(s.target, rows);
  const toTarget = target === null ? null : value - target;
  const pctOfTarget = target ? value / target : null;
  return {
    ...base,
    family: 'value',
    measureFormat: s.format,
    measureLabel: s.label,
    value: { value, target, toTarget, pctOfTarget },
  };
}

function analyzeHistogramSpec(
  rows: readonly Datum[],
  enc: Encoding | undefined,
  base: Pick<ChartInsights, 'type' | 'rowCount'>,
  options: AnalyzeOptions,
): ChartInsights | null {
  const xf = enc?.x;
  if (!xf) return null;
  const values: number[] = [];
  const read = accessor(xf.field);
  for (const d of rows) {
    const v = num(read(d));
    if (v !== null) values.push(v);
  }
  const dist = seriesFacts({ key: xf.field, values, label: (i) => String(values[i]) }, options);
  if (!dist) return null;
  return {
    ...base,
    family: 'distribution',
    measureField: xf.field,
    measureFormat: xf.format,
    measureLabel: fieldTitle(xf),
    distribution: dist,
  };
}

function analyzeScatterSpec(
  rows: readonly Datum[],
  enc: Encoding | undefined,
  base: Pick<ChartInsights, 'type' | 'rowCount'>,
): ChartInsights | null {
  const xf = enc?.x;
  const yf = enc?.y;
  if (!xf || !yf) return null;
  const readX = accessor(xf.field);
  const readY = accessor(yf.field);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const d of rows) {
    const x = num(readX(d));
    const y = num(readY(d));
    if (x !== null && y !== null) {
      xs.push(x);
      ys.push(y);
    }
  }
  if (xs.length === 0) return null;
  const xExtent = extentOf(xs)!;
  const yExtent = extentOf(ys)!;
  return {
    ...base,
    family: 'scatter',
    measureField: yf.field,
    measureFormat: yf.format,
    measureLabel: fieldTitle(yf),
    categoryField: xf.field,
    scatter: { count: xs.length, xExtent, yExtent, correlation: pearsonCorrelation(xs, ys) },
  };
}

/** Top, bottom and total of the values a categorical chart draws, in drawing order. */
function categoryFacts(points: readonly PointRef[], options: AnalyzeOptions): CategoryInsights | null {
  if (points.length === 0) return null;
  let total = 0;
  let top = points[0];
  let bottom = points[0];
  for (const point of points) {
    total += point.value;
    if (point.value > top.value) top = point;
    if (point.value < bottom.value) bottom = point;
  }
  const fences = options.outliers ? tukeyFences(points.map((point) => point.value)) : null;
  return {
    count: points.length,
    total,
    top,
    bottom,
    topShare: options.additive !== false && bottom.value >= 0 && total > 0 ? top.value / total : 0,
    ...(options.outliers ? { outliers: fences ? points.filter(({ value }) => value < fences.lo || value > fences.hi) : [] } : {}),
  };
}

/** Build a categorical (top/bottom/total) insight. Aggregating charts sum by category; bars preserve rows. */
function analyzeCategory(
  rows: readonly Datum[],
  categoryField: string,
  measureField: string,
  aggregate: boolean,
  options: AnalyzeOptions,
): CategoryInsights | null {
  const readCat = accessor(categoryField);
  const readVal = accessor(measureField);
  if (!aggregate) {
    const counts = new Map<string, number>();
    const duplicates: string[] = [];
    const points: PointRef[] = [];
    for (const d of rows) {
      const v = num(readVal(d));
      if (v === null) continue;
      const raw = readCat(d);
      const key = toKey(raw);
      const seen = counts.get(key) ?? 0;
      if (seen === 1) duplicates.push(xLabel(raw));
      counts.set(key, seen + 1);
      points.push({ label: xLabel(raw), value: v, index: points.length, raw });
    }
    const facts = categoryFacts(points, options);
    return facts && duplicates.length ? { ...facts, duplicateCategories: duplicates } : facts;
  }

  const totals = new Map<string, PointRef>();
  for (const d of rows) {
    const v = num(readVal(d));
    if (v === null) continue;
    const raw = readCat(d);
    const key = toKey(raw);
    const point = totals.get(key);
    if (point) point.value += v;
    else totals.set(key, { label: xLabel(raw), value: v, index: totals.size, raw });
  }
  return categoryFacts([...totals.values()], options);
}

/** A human-facing x label for a series point. `Date`s become a readable date
 *  (not the raw epoch `toKey` would yield); strings/numbers pass through `toKey`
 *  so categorical and string-temporal (`"2024-01"`) axes are unchanged. */
function xLabel(x: unknown): string {
  return x instanceof Date ? prettyDate(x) : toKey(x);
}

/** Group rows into ordered numeric series. `position` places them on a continuous axis; without it they keep data order. */
function analyzeSeriesFamily(
  rows: readonly Datum[],
  xField: string,
  yField: string,
  seriesField: string | undefined,
  position: ((x: unknown) => number) | null,
  options: AnalyzeOptions,
): SeriesInsights[] {
  const readX = accessor(xField);
  const readY = accessor(yField);
  const readS = seriesField ? accessor(seriesField) : null;
  const groups = new Map<string, { values: number[]; raws: unknown[]; at: number[]; ordered: boolean }>();
  for (const d of rows) {
    const y = num(readY(d));
    if (y === null) continue;
    const x = readX(d);
    const at = position ? position(x) : 0;
    if (Number.isNaN(at)) continue;
    const key = readS ? toKey(readS(d)) : '';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { values: [], raws: [], at: [], ordered: true }));
    if (g.at.length && at < g.at[g.at.length - 1]) g.ordered = false;
    g.values.push(y);
    g.raws.push(x);
    g.at.push(at);
  }
  const out: SeriesInsights[] = [];
  for (const [key, g] of groups) {
    const order = g.ordered ? null : g.at.map((_, i) => i).sort((a, b) => g.at[a] - g.at[b]);
    const values = order ? order.map((i) => g.values[i]) : g.values;
    const raws = order ? order.map((i) => g.raws[i]) : g.raws;
    const si = seriesFacts({ key, values, label: (i) => xLabel(raws[i]), raw: (i) => raws[i] }, options);
    if (si) out.push(si);
  }
  return out;
}

function analyzeCategorySpec(
  spec: ChartSpec,
  rows: readonly Datum[],
  enc: Encoding | undefined,
  base: Pick<ChartInsights, 'type' | 'rowCount'>,
  options: AnalyzeOptions,
): ChartInsights | null {
  const categoryDefinition = CHART_DEFINITIONS[spec.type].categoryInsight;
  const barIsCategory = spec.type === 'bar' && !enc?.series;
  const cfg = categoryDefinition
    ? {
        cat: (enc as Record<string, FieldDef | undefined> | undefined)?.[categoryDefinition.category],
        measure: (enc as Record<string, FieldDef | undefined> | undefined)?.[categoryDefinition.measure],
      }
    : { cat: enc?.x, measure: enc?.y };
  if (!cfg.cat || !cfg.measure) return null;
  const category = analyzeCategory(rows, cfg.cat.field, cfg.measure.field, !barIsCategory, options);
  if (!category) return null;
  return {
    ...base,
    family: 'category',
    categoryField: cfg.cat.field,
    categoryType: inferType(rows, cfg.cat.field),
    measureField: cfg.measure.field,
    measureFormat: cfg.measure.format,
    measureLabel: fieldTitle(cfg.measure),
    category,
  };
}

function analyzeSeriesSpec(
  spec: ChartSpec,
  rows: readonly Datum[],
  enc: Encoding | undefined,
  base: Pick<ChartInsights, 'type' | 'rowCount'>,
  options: AnalyzeOptions,
): ChartInsights | null {
  const xf = spec.type === 'waterfall' ? enc?.stage : enc?.x;
  const yf = spec.type === 'waterfall' ? enc?.value : enc?.y;
  if (!xf || !yf) return null;
  const xType = xf.type ?? inferType(rows, xf.field);
  const continuous = spec.type === 'line' || spec.type === 'area';
  const position = !continuous ? null : xType === 'temporal' ? toTime : xType === 'quantitative' ? toNumber : null;
  const series = analyzeSeriesFamily(rows, xf.field, yf.field, enc?.series?.field, position, options);
  if (series.length === 0) return null;
  const result: ChartInsights = {
    ...base,
    family: 'series',
    categoryField: xf.field,
    categoryType: inferType(rows, xf.field),
    measureField: yf.field,
    measureFormat: yf.format,
    measureLabel: fieldTitle(yf),
    series,
  };
  if (series.length > 1) {
    let leader = series[0];
    let mover = series[0];
    for (const s of series) {
      if (s.last.value > leader.last.value) leader = s;
      if (Math.abs(s.netChange) > Math.abs(mover.netChange)) mover = s;
    }
    result.leader = { key: leader.key, value: leader.last.value };
    result.biggestMover = { key: mover.key, delta: mover.netChange };
  }
  return result;
}

/** What a chart draws on its own: its rows after transforms, literal filters (a param has no selection yet) and aggregates, with the spec that reads them. */
export function drawnRows(spec: ChartSpec): { spec: ChartSpec; rows: Datum[]; additive: boolean } {
  const rows = filterRows(applyTransforms(spec.transform, rowsOf(spec)), resolveFilterValues(spec.filter, undefined));
  const grouping = encodingAggregate(spec);
  if (!grouping) return { spec, rows, additive: true };
  return { spec: grouping.spec, rows: applyTransforms(grouping.steps, rows), additive: grouping.additive };
}

/**
 * Derive structured insights from a chart spec, or `null` when the chart type
 * carries no summarizable trend (e.g. table, matrix, sankey, maps).
 */
export function analyzeChart(spec: ChartSpec): ChartInsights | null {
  const drawn = drawnRows(spec);
  return analyzeRows(drawn.spec, drawn.rows, { outliers: true, additive: drawn.additive });
}

/** {@link analyzeChart} for rows that already went through the spec's transforms and filters. */
export function analyzeRows(
  spec: ChartSpec,
  rows: readonly Datum[],
  options: AnalyzeOptions = {},
): ChartInsights | null {
  const type = spec.type;
  const base: Pick<ChartInsights, 'type' | 'rowCount'> = { type, rowCount: rows.length };
  if (rows.length === 0 && !VALUE_TYPES.has(type)) return null;

  // --- value family: kpi / gauge / bullet ---
  if (VALUE_TYPES.has(type)) {
    return analyzeValueSpec(spec, rows, base);
  }

  const enc = encodingOf(spec);

  // --- distribution: histogram (raw values binned by the chart) ---
  if (type === 'histogram') {
    return analyzeHistogramSpec(rows, enc, base, options);
  }

  // --- scatter ---
  if (type === 'scatter') {
    return analyzeScatterSpec(rows, enc, base);
  }

  // --- category family: pie / funnel / treemap, or bar without a series split ---
  const barIsCategory = type === 'bar' && !enc?.series;
  if (CATEGORY_TYPES.has(type) || barIsCategory) {
    return analyzeCategorySpec(spec, rows, enc, base, options);
  }

  // --- series family: line / area / slope / waterfall, and grouped bar ---
  if (SERIES_TYPES.has(type) || type === 'bar') {
    return analyzeSeriesSpec(spec, rows, enc, base, options);
  }

  return null;
}
