/** The `density` transform: a smooth (kernel density) estimate of a distribution. */

import type { Datum } from '../../types';
import type { DensityTransform } from './types';
import { aggregateValues } from '../../pivot';
import { accessor, extentOf, toNumber } from '../../util/data';
import { quantileSorted, sortedFinite } from '../../util/math';
import { groupKeyRow, groupRows } from './group';

const DEFAULT_STEPS = 100;
/** Kernel widths drawn past the data, where the curve has settled to zero. */
const TAIL = 3;

/** Silverman's rule of thumb; the IQR keeps outliers from oversmoothing. Falls back when all values are equal. */
export function densityBandwidth(sorted: ArrayLike<number>): number {
  const deviation = aggregateValues(Array.from(sorted), 'stdev') ?? 0;
  const iqr = (quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25)) / 1.34;
  const spread = iqr > 0 ? Math.min(deviation, iqr) : deviation;
  return spread > 0 ? 0.9 * spread * sorted.length ** -0.2 : Math.abs(sorted[0]) * 0.05 || 1;
}

/** Gaussian kernel density of ascending `sorted` values at `x`; the curve integrates to 1. */
export function densityAt(sorted: ArrayLike<number>, bandwidth: number, x: number): number {
  let total = 0;
  for (let i = 0; i < sorted.length; i++) {
    const z = (x - sorted[i]) / bandwidth;
    if (Math.abs(z) < 6) total += Math.exp(-0.5 * z * z);
  }
  return total / (sorted.length * bandwidth * Math.sqrt(2 * Math.PI));
}

/**
 * Apply a {@link DensityTransform}. All groups are sampled at the same positions,
 * so their curves stack and compare point by point.
 */
export function applyDensity(transform: DensityTransform, data: Datum[]): Datum[] {
  const { groupby = [], steps = DEFAULT_STEPS, as: [valueName, densityName] = ['value', 'density'] } = transform;
  const read = accessor(transform.density);
  const groups = groupRows(data, groupby)
    .map(({ keys, rows }) => ({ keys, values: sortedFinite(rows.map((row) => toNumber(read(row)))) }))
    .filter((group) => group.values.length > 0)
    .map((group) => ({ ...group, bandwidth: transform.bandwidth ?? densityBandwidth(group.values) }));
  const extent = transform.extent ?? extentOf(
    groups.flatMap(({ values, bandwidth }) => [values[0] - TAIL * bandwidth, values[values.length - 1] + TAIL * bandwidth]),
  );
  if (!extent) return [];
  const [lo, hi] = extent;
  const last = Math.max(1, Math.floor(steps) - 1);
  return groups.flatMap(({ keys, values, bandwidth }) =>
    Array.from({ length: last + 1 }, (_, i) => {
      const x = lo + ((hi - lo) * i) / last;
      return { ...groupKeyRow(groupby, keys), [valueName]: x, [densityName]: densityAt(values, bandwidth, x) };
    }),
  );
}
