/** The `bin` transform: bucket a quantitative field into evenly sized bins. */

import type { Datum } from '../../types';
import type { BinTransform } from './types';
import { accessor, toNumber } from '../../util/data';
import { tickStep } from '../../ticks';

export interface BinLayout {
  /** Lower edge of the first bin. */
  start: number;
  /** Bin width. */
  step: number;
  /** Number of bins. */
  count: number;
  /** Bins the caller asked for, when `limit` widened the step to draw fewer. */
  requested?: number;
}

/** Decimal places in the shortest form of `value`: 12.5 → 1, 1.5e-7 → 8. */
function decimalsOf(value: number): number {
  const [mantissa, exponent = '0'] = String(Math.abs(value)).split('e');
  return Math.max(0, (mantissa.split('.')[1] ?? '').length - Number(exponent));
}

/**
 * The edges of a layout: `edge(i)` is where bin `i` starts and bin `i - 1` ends.
 * Edges keep exactly the decimals of the layout's own start and step, so the
 * third edge of 0.1-wide bins reads 0.3 (not 0.30000000000000004) and that of
 * 12.5-wide bins reads 37.5 (not 38).
 */
export function binEdges(layout: BinLayout): (i: number) => number {
  const { start, step } = layout;
  const places = Math.max(decimalsOf(Number(start.toPrecision(15))), decimalsOf(Number(step.toPrecision(12))));
  if (places > 100) return (i) => start + i * step;
  // Every row asks for the edges around it, and rounding is slow.
  const known: number[] = [];
  return (i) => (known[i] ??= Number((start + i * step).toFixed(places)) + 0);
}

/**
 * The bin holding `value`: the one whose own edges contain it, closed below and
 * open above (the last bin also keeps its upper edge). Comparing with the edges
 * themselves means a selection built from them matches exactly these rows.
 */
export function binIndex(layout: BinLayout, edge: (i: number) => number, value: number): number {
  let i = Math.floor((value - layout.start) / layout.step);
  if (value >= edge(i + 1)) i += 1;
  else if (value < edge(i)) i -= 1;
  return Math.max(0, Math.min(layout.count - 1, i));
}

/**
 * Choose a bin layout for `values`. Honors an explicit `step`, otherwise picks a
 * "nice" step approximating `maxbins` (default 10). `limit` bounds how many bins
 * the layout may have: a step that needs more is widened to a whole multiple of
 * itself. Returns `null` when there is no finite data to bin.
 */
export function computeBins(
  values: ArrayLike<number>,
  opts: { maxbins?: number; step?: number; extent?: [number, number]; nice?: boolean; limit?: number } = {},
): BinLayout | null {
  let min = Infinity;
  let max = -Infinity;
  if (opts.extent) {
    [min, max] = opts.extent;
  } else {
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;

  const explicit = opts.step !== undefined && opts.step > 0;
  if (min === max) {
    const step = explicit ? (opts.step as number) : 1;
    return { start: min, step, count: 1 };
  }

  const nice = opts.nice !== false;
  const layoutOf = (step: number): BinLayout => {
    // Dividing before subtracting keeps opposite extremes (±1e308) finite.
    const lo = nice ? Math.floor(min / step + 1e-9) : min / step;
    const hi = nice ? Math.ceil(max / step - 1e-9) : max / step;
    const start = nice ? binEdges({ start: 0, step, count: 1 })(lo) : min;
    return { start, step, count: Math.max(1, Math.ceil(hi - lo - 1e-9)) };
  };
  let step = explicit ? (opts.step as number) : tickStep(min, max, opts.maxbins ?? 10);
  if (!Number.isFinite(step) || step <= 0) step = max - min || 1;

  const layout = layoutOf(step);
  const limit = opts.limit ?? Infinity;
  if (layout.count <= limit) return layout;
  const requested = Math.min(layout.count, Number.MAX_SAFE_INTEGER);
  // Snapping both ends to the wider grid can add a bin at each, so retry with room for them.
  for (const room of [limit, limit - 2]) {
    const wider = step * Math.ceil(layout.count / room);
    if (!Number.isFinite(wider)) continue;
    const fitted = layoutOf(wider);
    if (fitted.count <= limit) return { ...fitted, requested };
  }
  return { ...layoutOf(tickStep(min, max, limit / 2)), requested };
}
/**
 * Apply a {@link BinTransform}, writing the bin start (and optional end) onto each
 * row. Rows whose value is non-numeric or outside an explicit `extent` get `null`.
 */
export function applyBin(transform: BinTransform, data: Datum[]): Datum[] {
  const read = accessor(transform.bin);
  const finite: number[] = [];
  for (const row of data) {
    const n = toNumber(read(row));
    if (Number.isFinite(n)) finite.push(n);
  }
  const layout = computeBins(finite, {
    maxbins: transform.maxbins,
    step: transform.step,
    extent: transform.extent,
    nice: transform.nice,
  });
  const edge = layout && binEdges(layout);
  const startField = Array.isArray(transform.as) ? transform.as[0] : transform.as;
  const endField = Array.isArray(transform.as) ? transform.as[1] : undefined;

  return data.map((row) => {
    const out: Datum = { ...row };
    const v = toNumber(read(row));
    const outside =
      transform.extent != null && (v < transform.extent[0] || v > transform.extent[1]);
    if (!layout || !edge || !Number.isFinite(v) || outside) {
      out[startField] = null;
      if (endField) out[endField] = null;
      return out;
    }
    const index = binIndex(layout, edge, v);
    out[startField] = edge(index);
    if (endField) out[endField] = edge(index + 1);
    return out;
  });
}
