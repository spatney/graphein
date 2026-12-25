/**
 * Radar (spider) model builder.
 *
 * Pure: resolves tidy rows into spokes (distinct categories in first-seen
 * order), one value slot per spoke for every series, the shared radial domain
 * with its ring values, and formatting/sketch settings. The renderer owns the
 * polar pixel layout (radius fitting, label placement) and painting.
 *
 * Semantics follow the radar's declared aggregation contract: the first finite
 * value at each series/spoke is used, repeated keys are never summed, and a
 * missing or unusable observation stays missing (it is never drawn as zero).
 */

import type { RadarSpec } from '../spec/types';
import type { Datum } from '../types';
import type { ThemeTokens } from '../theme';
import { accessor, toKey, toNumber } from '../util/data';
import { formatNumber, formatValue, word } from '../format';
import { parseColor, rgbaToCss } from '../color';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { categoryColorOf, categoryRecords, isColorMap, resolvePalette } from './categories';

export interface RadarSpoke {
  key: string;
  label: string;
  /** The raw category value (for selections and emphasis probes). */
  raw: unknown;
}

export interface RadarSeries {
  key: string;
  label: string;
  /** Raw series value (undefined without a series channel). */
  raw: unknown;
  color: string;
  /** One value per spoke — NaN where the series has no usable observation. */
  values: number[];
  /** The source row behind each value (undefined where missing). */
  rows: (Datum | undefined)[];
  /** Number of spokes with a usable value. */
  observed: number;
}

export interface RadarModel {
  spokes: RadarSpoke[];
  series: RadarSeries[];
  /** Whether the spec encodes a series channel. */
  hasSeries: boolean;
  /** Value at the center and at the rim. */
  domain: [number, number];
  /** Concentric gridline rings (≥ 1). */
  levels: number;
  /** Ring values from the innermost ring out to the rim (length = levels). */
  ringValues: number[];
  grid: 'polygon' | 'circle';
  fill: boolean;
  points: boolean;
  format?: string;
  /** Source rows drawn as a vertex. */
  representedRows: number;
  /** Usable observations across every series. */
  finiteCount: number;
  sketch: ResolvedSketch | null;
}

/** Multipliers of a power of ten that make readable ring steps. */
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const DEFAULT_LEVELS = 4;
const MAX_LEVELS = 12;

/** Display labels by key for a category column; blanks read as "(blank)". */
function labelsOf(data: readonly Datum[], field: string, format: string | undefined): Map<string, string> {
  return new Map(categoryRecords(data, field, undefined, format).map(({ key, label }) => [key, label || word('(blank)')]));
}

/** Clean binary noise from a computed ring value (0.30000000000000004 → 0.3). */
function tidy(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value === 0 ? 0 : value;
  const out = Number(value.toPrecision(12));
  return Object.is(out, -0) ? 0 : out;
}

/** The smallest readable step that is at least `raw`. */
export function niceStepAtLeast(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const power = Math.floor(Math.log10(raw));
  const base = 10 ** power;
  for (const m of NICE_STEPS) {
    const step = tidy(m * base);
    if (step >= raw * (1 - 1e-9)) return step;
  }
  return tidy(10 * base);
}

/** The next readable step strictly above `step`. */
function nextNiceStep(step: number): number {
  return niceStepAtLeast(step * (1 + 1e-6));
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Ring count: the spec's `levels` rounded into 1..12 (default 4). */
export function radarLevels(levels: unknown): number {
  const n = finiteNumber(levels);
  if (n === undefined) return DEFAULT_LEVELS;
  return Math.max(1, Math.min(MAX_LEVELS, Math.round(n)));
}

/**
 * The radial domain [center, rim]. The center defaults to 0 (or a readable
 * floor of the data when values go negative) and the rim to a readable ceiling,
 * chosen so the `levels` rings land on round values. Explicit `min`/`max` win.
 */
export function radarDomain(
  values: readonly number[],
  levels: number,
  specMin?: number,
  specMax?: number,
): { domain: [number, number]; ringValues: number[] } {
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < dataMin) dataMin = v;
    if (v > dataMax) dataMax = v;
  }
  if (dataMin === Infinity) {
    dataMin = 0;
    dataMax = 0;
  }
  const rings = (min: number, max: number): number[] =>
    Array.from({ length: levels }, (_, i) => tidy(i === levels - 1 ? max : min + ((max - min) * (i + 1)) / levels));

  if (specMin !== undefined && specMax !== undefined && specMax > specMin) {
    return { domain: [specMin, specMax], ringValues: rings(specMin, specMax) };
  }
  if (specMin !== undefined) {
    const high = Math.max(dataMax, specMin);
    const span = high - specMin;
    let step = niceStepAtLeast((span > 0 ? span : Math.abs(specMin) || 1) / levels);
    let max = tidy(specMin + levels * step);
    while (Number.isFinite(max) && max < high) {
      step = nextNiceStep(step);
      max = tidy(specMin + levels * step);
    }
    if (!(max > specMin) || !Number.isFinite(max)) max = specMin + (Math.abs(specMin) || 1);
    return { domain: [specMin, max], ringValues: rings(specMin, max) };
  }
  if (specMax !== undefined) {
    let min = 0;
    if (dataMin < 0) {
      const step = niceStepAtLeast((specMax - dataMin) / levels);
      min = Number.isFinite(step) && step > 0 ? tidy(Math.floor(dataMin / step) * step) : dataMin;
    }
    if (!(min < specMax)) min = specMax - (Math.abs(specMax) || 1);
    return { domain: [min, specMax], ringValues: rings(min, specMax) };
  }

  const low = Math.min(0, dataMin);
  let high = Math.max(0, dataMax);
  if (high <= low) high = low + 1;
  const span = high - low;
  if (!Number.isFinite(span)) {
    // Opposite extremes near the float limit: keep the raw range rather than overflow.
    return { domain: [low, high], ringValues: rings(low, high) };
  }
  let step = niceStepAtLeast(span / levels);
  const floorTo = (s: number): number => (low < 0 ? tidy(Math.floor(low / s) * s) : 0);
  let min = floorTo(step);
  let max = tidy(min + levels * step);
  for (let guard = 0; guard < 24 && max < high - Math.abs(high) * 1e-12; guard++) {
    step = nextNiceStep(step);
    min = floorTo(step);
    max = tidy(min + levels * step);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return { domain: [low, high], ringValues: rings(low, high) };
  return { domain: [min, max], ringValues: rings(min, max) };
}

/** Format a radar value: an explicit format wins, huge magnitudes go SI. */
export function formatRadarValue(value: number, format?: string): string {
  if (!Number.isFinite(value)) return '—';
  if (format) return formatValue(value, format);
  if (Math.abs(value) >= 1e9) return formatNumber(value, 's');
  return formatNumber(value, ',');
}

/** Valid series colors: the spec palette (or a named one), else the theme's. */
function seriesPalette(spec: RadarSpec, tokens: ThemeTokens): string[] {
  const valid = (colors: readonly unknown[]): string[] =>
    colors.filter((c): c is string => typeof c === 'string' && parseColor(c) !== null);
  const own = valid(resolvePalette(spec.palette, tokens));
  if (own.length) return own;
  const theme = valid(tokens.color.palette);
  return theme.length ? theme : ['#3b82f6'];
}

/** `colorRows` — the unfiltered rows — keep series colors stable while a cross-filter subsets `spec.data`. */
export function buildRadarModel(spec: RadarSpec, tokens: ThemeTokens, colorRows?: readonly Datum[]): RadarModel {
  const data: Datum[] = Array.isArray(spec.data) ? spec.data : [];
  const encoding = spec.encoding ?? ({} as RadarSpec['encoding']);
  const categoryField = typeof encoding.category?.field === 'string' ? encoding.category.field : '';
  const valueField = typeof encoding.value?.field === 'string' ? encoding.value.field : '';
  const seriesField = typeof encoding.series?.field === 'string' && encoding.series.field ? encoding.series.field : undefined;
  const readCategory = categoryField ? accessor(categoryField) : () => undefined;
  const readValue = valueField ? accessor(valueField) : () => undefined;
  const readSeries = seriesField ? accessor(seriesField) : () => undefined;
  const palette = seriesPalette(spec, tokens);
  // Rows without a category are never drawn, so their series takes no color either.
  const placed = (rows: readonly Datum[]) => rows.filter((row) => row && typeof row === 'object' && toKey(readCategory(row)) !== '');
  const colorOf = seriesField
    ? categoryColorOf(isColorMap(spec.palette) ? spec.palette : palette, tokens, seriesField, placed(data), colorRows && placed(colorRows))
    : () => rgbaToCss(parseColor(palette[0])!);
  const spokeLabels = labelsOf(data, categoryField, encoding.category?.format);
  const seriesLabels = seriesField ? labelsOf(data, seriesField, encoding.series?.format) : null;

  const spokes: RadarSpoke[] = [];
  const spokeIndex = new Map<string, number>();
  const seriesOrder: { key: string; raw: unknown }[] = [];
  const seriesSeen = new Set<string>();
  const slots = new Map<string, Map<number, { value: number; row: Datum }>>();
  let representedRows = 0;

  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const rawCategory = readCategory(row);
    const categoryKey = toKey(rawCategory);
    // A row with no category has no spoke to sit on.
    if (categoryKey === '') continue;
    let spoke = spokeIndex.get(categoryKey);
    if (spoke === undefined) {
      spoke = spokes.length;
      spokeIndex.set(categoryKey, spoke);
      spokes.push({ key: categoryKey, label: spokeLabels.get(categoryKey)!, raw: rawCategory });
    }
    const rawSeries = readSeries(row);
    const seriesKey = seriesField ? toKey(rawSeries) : '';
    if (!seriesSeen.has(seriesKey)) {
      seriesSeen.add(seriesKey);
      seriesOrder.push({ key: seriesKey, raw: rawSeries });
    }
    const value = toNumber(readValue(row));
    if (!Number.isFinite(value)) continue;
    let byspoke = slots.get(seriesKey);
    if (!byspoke) slots.set(seriesKey, (byspoke = new Map()));
    // First usable value wins: repeated keys are disclosed as omitted, never summed.
    if (byspoke.has(spoke)) continue;
    byspoke.set(spoke, { value, row });
    representedRows++;
  }

  const series: RadarSeries[] = [];
  for (const { key, raw } of seriesOrder) {
    const byspoke = slots.get(key);
    if (!byspoke || byspoke.size === 0) continue;
    const values = spokes.map((_, i) => byspoke.get(i)?.value ?? NaN);
    const rows = spokes.map((_, i) => byspoke.get(i)?.row);
    series.push({
      key,
      label: seriesLabels ? seriesLabels.get(key)! : (encoding.value?.title ?? valueField) || 'value',
      raw,
      color: colorOf(key),
      values,
      rows,
      observed: byspoke.size,
    });
  }

  const levels = radarLevels(spec.levels);
  const finite = series.flatMap((s) => s.values.filter(Number.isFinite));
  const { domain, ringValues } = radarDomain(finite, levels, finiteNumber(spec.min), finiteNumber(spec.max));

  return {
    spokes,
    series,
    hasSeries: seriesField !== undefined,
    domain,
    levels,
    ringValues,
    grid: spec.grid === 'circle' ? 'circle' : 'polygon',
    fill: spec.fill !== false,
    points: spec.points !== false,
    format: typeof spec.format === 'string' ? spec.format : encoding.value?.format,
    representedRows,
    finiteCount: finite.length,
    sketch: resolveSketch(spec),
  };
}

/** Fraction of the radius a value sits at, clamped into the rim (raw values stay in tooltips). */
export function radarFraction(value: number, domain: readonly [number, number]): number {
  const [min, max] = domain;
  if (!Number.isFinite(value) || !(max > min)) return 0;
  const span = max - min;
  const f = Number.isFinite(span) ? (value - min) / span : (value / 2 - min / 2) / (max / 2 - min / 2);
  return Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : 0;
}
