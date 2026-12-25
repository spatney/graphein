/**
 * How a map turns values into fills, and what its legend says about them: a
 * continuous ramp (sequential or diverging), the same ramp in steps, or — for
 * regions — a palette color per category.
 */

import { ordinalColorScale, rgbaToCss } from '../color';
import { formatNumber, formatValue } from '../format';
import { categoryRecords, paletteFor } from '../runtime/categories';
import { positiveLogDomain } from '../runtime/resolve';
import { valueScale } from '../runtime/valueScale';
import { logScale } from '../scales';
import type { ChoroplethSpec, FieldDef } from '../spec/types';
import type { ThemeTokens } from '../theme';
import { ticks } from '../ticks';
import type { Datum } from '../types';
import { accessor, extentOf, inferType, toKey, toNumber } from '../util/data';
import type { LegendEntry } from './chrome';
import { isDiverging, schemeInterpolator, themedScheme } from './colorRamp';
import type { RampFill } from './morphFrame';

/** What a legend has to explain about a fill. */
export type MapKey =
  | {
      kind: 'ramp';
      /** Color at a fraction of the bar's width. */
      colorAt(fraction: number): string;
      /** Labelled positions along the bar, its two ends first. */
      ticks: { at: number; label: string; compact: string }[];
    }
  | {
      kind: 'steps';
      colors: string[];
      /** The limits between neighbouring steps. */
      limits: { label: string; compact: string }[];
    }
  | { kind: 'categories'; entries: LegendEntry[] };

export interface MapColors {
  /** A row's fill, or null when it has nothing to color by. */
  fillOf(row: Datum): RampFill | null;
  /** The value as a tooltip shows it. */
  textOf(row: Datum): string;
  /** Null when no row has a value. */
  key: MapKey | null;
}

/** What {@link valueColors} reads of a spec. */
export type ValueColorSpec = Pick<ChoroplethSpec, 'scheme' | 'midpoint' | 'bins'> & { encoding: { color?: FieldDef } };

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

/**
 * Regions are colored by category unless the field holds numbers. A few actual
 * numbers settle it: text beside them ("n/a", "suppressed") marks missing values.
 */
export function colorsByCategory(spec: ChoroplethSpec, rows: readonly Datum[]): boolean {
  const { field, type } = spec.encoding.color;
  if (type) return type !== 'quantitative';
  const read = accessor(field);
  return inferType(rows, field) !== 'quantitative' && !rows.some((row) => typeof read(row) === 'number');
}

/**
 * A palette color per category. `rows` are the ones on the map; `source` — the
 * unfiltered rows — keeps colors stable while a cross-filter subsets the data.
 */
export function categoryColors(spec: ChoroplethSpec, tokens: ThemeTokens, rows: readonly Datum[], source: readonly Datum[]): MapColors {
  const { field, format, scale } = spec.encoding.color;
  const read = accessor(field);
  const present = categoryRecords(rows, field, undefined, format).filter((record) => record.key !== '');
  const order = new Set<string>((scale?.domain ?? []).map(toKey));
  for (const row of source) order.add(toKey(read(row)));
  order.delete('');
  for (const { key } of present) order.add(key);
  const palette = ordinalColorScale({ domain: [...order], palette: paletteFor(spec.palette, tokens, [...order]) });
  const colorOf = (key: string): string => rgbaToCss(palette.map(key));
  const labels = new Map(present.map(({ key, label }) => [key, label]));
  const rank = new Map([...order].map((key, i) => [key, i]));
  return {
    fillOf: (row) => {
      const key = toKey(read(row));
      return key === '' ? null : { fill: colorOf(key) };
    },
    textOf: (row) => labels.get(toKey(read(row))) ?? '',
    key: present.length
      ? {
          kind: 'categories',
          entries: [...present].sort((a, b) => rank.get(a.key)! - rank.get(b.key)!).map(({ key, label }) => ({ label, color: colorOf(key) })),
        }
      : null,
  };
}

/** Ramp or step colors for a numeric field, spanning the `rows` on the map unless `scale.domain` pins its ends. */
export function valueColors(spec: ValueColorSpec, tokens: ThemeTokens, rows: readonly Datum[]): MapColors {
  const { field, format, scale } = spec.encoding.color!;
  const read = accessor(field);
  const valueOf = (row: Datum): number => toNumber(read(row));
  const extent = extentOf(rows.map(valueOf));
  const text = (value: number): string => formatValue(value, format ?? ',');
  const textOf = (row: Datum): string => text(valueOf(row));
  const label = (value: number) => ({
    label: text(value),
    compact: format || Math.abs(value) < 1000 ? text(value) : formatNumber(value, 's'),
  });
  if (!extent) return { fillOf: () => null, textOf, key: null };

  const asked = scale?.domain;
  const pinned = asked?.length === 2 && typeof asked[0] === 'number' && typeof asked[1] === 'number' ? (asked as [number, number]) : null;
  let [lo, hi] = pinned ? [Math.min(...pinned), Math.max(...pinned)] : extent;
  const log = scale?.type === 'log';
  if (log && lo !== hi) [lo, hi] = positiveLogDomain([lo, hi], rows, field, scale.base ?? 10);

  const scheme = themedScheme(spec.scheme, tokens);
  const twoSided = isDiverging(scheme);
  const ramp = schemeInterpolator(scheme);
  const colorAt = (t: number): string => rgbaToCss(ramp(t));

  // A diverging ramp reaches equally far on both sides of its midpoint, so equal
  // distances look equally strong — unless the caller pinned its ends.
  const mid = spec.midpoint ?? (lo < 0 && hi > 0 ? 0 : (lo + hi) / 2);
  const reach = Math.max(hi - mid, mid - lo) || 1;
  const [from, to] = pinned ? [lo, hi] : [mid - reach, mid + reach];
  const flip = (scale?.reverse === true) !== (pinned !== null && pinned[0] > pinned[1]);
  const oneSided = lo === hi ? null : valueScale(scale, [lo, hi], [0, 1]);
  const position = (value: number): number => {
    if (!twoSided) return oneSided ? oneSided.map(value) : value === lo ? 0.5 : NaN;
    const t = value <= mid ? 0.5 - 0.5 * ((mid - value) / (mid - from || 1)) : 0.5 + 0.5 * ((value - mid) / (to - mid || 1));
    return flip ? 1 - t : t;
  };

  const limits = stepLimits(spec.bins, lo, hi, log ? scale.base ?? 10 : null);
  if (limits) {
    const shades = stepPositions(limits, twoSided ? mid : null).map((t) => colorAt(flip ? 1 - t : t));
    return {
      fillOf: (row) => {
        const value = valueOf(row);
        return Number.isNaN(value) ? null : { fill: shades[limits.filter((limit) => value >= limit).length] };
      },
      textOf,
      key: { kind: 'steps', colors: shades, limits: limits.map(label) },
    };
  }

  const ends = [{ at: 0, ...label(lo) }, { at: 1, ...label(hi) }];
  const center = (mid - lo) / (hi - lo);
  return {
    fillOf: (row) => {
      const at = position(valueOf(row));
      // Nothing on a log scale stands for zero or a negative value.
      if (Number.isNaN(at)) return null;
      return { fill: colorAt(clamp01(at)), ramp: twoSided ? undefined : { scheme, at: clamp01(at) } };
    },
    textOf,
    key: {
      kind: 'ramp',
      colorAt: twoSided
        ? (fraction) => colorAt(clamp01(position(lo + (hi - lo) * fraction)))
        : (fraction) => colorAt(lo === hi ? 0.5 : flip ? 1 - fraction : fraction),
      ticks: twoSided && center > 0 && center < 1 ? [...ends, { at: center, ...label(mid) }] : ends,
    },
  };
}

/** The limits between steps: the given ones, or round values splitting the domain into about `bins` classes. */
function stepLimits(bins: ChoroplethSpec['bins'], lo: number, hi: number, logBase: number | null): number[] | null {
  if (bins === undefined) return null;
  if (Array.isArray(bins)) return [...new Set(bins.filter(Number.isFinite))].sort((a, b) => a - b);
  if (lo === hi) return [];
  const values = logBase === null ? ticks(lo, hi, bins) : logScale({ domain: [lo, hi], range: [0, 1], base: logBase }).ticks(bins);
  return values.filter((value) => value > lo && value < hi);
}

/**
 * Where each step sits on its ramp. Steps are spaced evenly by rank, not by
 * value, so uneven limits still give colors that are easy to tell apart. On a
 * diverging ramp they count outward from the step holding the midpoint.
 */
function stepPositions(limits: readonly number[], mid: number | null): number[] {
  const count = limits.length + 1;
  if (mid === null) return Array.from({ length: count }, (_, i) => (count === 1 ? 0.5 : i / (count - 1)));
  const below = limits.filter((limit) => limit <= mid).length;
  const above = limits.filter((limit) => limit >= mid).length;
  const furthest = Math.max(below, above, 1);
  return Array.from({ length: count }, (_, i) => {
    if (i < below) return 0.5 - (0.5 * (below - i)) / furthest;
    if (i >= count - above) return 0.5 + (0.5 * (i - (count - above) + 1)) / furthest;
    return 0.5;
  });
}
