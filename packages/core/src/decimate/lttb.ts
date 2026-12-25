/**
 * Largest-Triangle-Three-Buckets (LTTB) downsampling.
 *
 * LTTB reduces a dense series to a target point count while preserving the
 * visual shape far better than naive every-Nth sampling — it keeps peaks,
 * troughs, and the first/last points. We run it draw-side on pixel-projected
 * points so a 100k-point line still strokes in ~plot-width segments.
 *
 * The core works on parallel x/y columns and returns the indices to keep, so a
 * long series is reduced before any per-point object exists. It is gap-aware:
 * runs separated by a non-finite point are decimated independently and rejoined
 * with a gap, so missing-value breaks survive downsampling. The generic
 * {@link lttbRun} / {@link decimate} wrap it for arrays of any point type.
 */

/** Marks a break between runs in {@link decimateIndices}' result. */
export const GAP_INDEX = -1;

/** Append the indices LTTB keeps from the finite run [start, end) to `out`. */
function lttbInto(
  out: number[],
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  start: number,
  end: number,
  threshold: number,
): void {
  const n = end - start;
  const bucketSize = (n - 2) / (threshold - 2);
  let ax = xs[start]; // the last sampled point
  let ay = ys[start];
  out.push(start);

  for (let i = 0; i < threshold - 2; i++) {
    // Average point of the *next* bucket (the triangle's far vertex).
    const rangeEnd = Math.min(Math.floor((i + 2) * bucketSize) + 1, n);
    const rangeStart = Math.min(Math.floor((i + 1) * bucketSize) + 1, rangeEnd);
    let avgX = 0;
    let avgY = 0;
    for (let j = start + rangeStart; j < start + rangeEnd; j++) {
      avgX += xs[j];
      avgY += ys[j];
    }
    const avgCount = Math.max(1, rangeEnd - rangeStart);
    avgX /= avgCount;
    avgY /= avgCount;

    // Pick the point in the *current* bucket with the largest triangle area.
    const curStart = start + Math.floor(i * bucketSize) + 1;
    const curEnd = start + Math.min(Math.floor((i + 1) * bucketSize) + 1, n - 1);
    const dx = ax - avgX;
    const dy = avgY - ay;
    let best = curStart;
    let bestArea = -1;
    for (let j = curStart; j < curEnd; j++) {
      const area = Math.abs(dx * (ys[j] - ay) - (ax - xs[j]) * dy);
      if (area > bestArea) {
        bestArea = area;
        best = j;
      }
    }
    out.push(best);
    ax = xs[best];
    ay = ys[best];
  }

  out.push(end - 1);
}

function sampleInto(
  out: number[],
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  start: number,
  end: number,
  budget: number,
): void {
  if (budget <= 0) return;
  if (budget >= end - start) for (let i = start; i < end; i++) out.push(i);
  else if (budget < 3) {
    out.push(start);
    if (budget === 2) out.push(end - 1);
  } else lttbInto(out, xs, ys, start, end, budget);
}

/** Core LTTB over a fully-finite run. Returns at most `threshold` points. */
export function lttbRun<T>(
  run: readonly T[],
  threshold: number,
  getX: (p: T) => number,
  getY: (p: T) => number,
): T[] {
  if (threshold >= run.length || threshold < 3) return run.slice();
  const kept: number[] = [];
  lttbInto(kept, columnOf(run, getX), columnOf(run, getY), 0, run.length, threshold);
  return kept.map((i) => run[i]);
}

function columnOf<T>(points: readonly T[], read: (p: T) => number): Float64Array {
  const column = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) column[i] = read(points[i]);
  return column;
}

export interface DecimateOptions<T> {
  getX: (p: T) => number;
  getY: (p: T) => number;
  /** Produce a gap marker placed between decimated runs. */
  gap: () => T;
}

/** Share `finiteBudget` points across runs in proportion to their lengths. */
function allocateBudgets(lengths: readonly number[], finiteBudget: number): number[] {
  const budgets = lengths.map(() => 0);
  if (finiteBudget <= 0) return budgets;

  if (finiteBudget < lengths.length * 2) {
    const order = lengths.map((length, index) => ({ index, length })).sort((a, b) => b.length - a.length);
    for (let i = 0; i < finiteBudget; i++) budgets[order[i % order.length].index]++;
    return budgets.map((budget, index) => Math.min(budget, lengths[index]));
  }

  let remaining = finiteBudget;
  for (let i = 0; i < lengths.length; i++) {
    budgets[i] = Math.min(2, lengths[i]);
    remaining -= budgets[i];
  }

  const capacities = lengths.map((length, index) => Math.max(0, length - budgets[index]));
  const totalCapacity = capacities.reduce((sum, value) => sum + value, 0);
  if (remaining <= 0 || totalCapacity === 0) return budgets;

  const shares = capacities.map((capacity, index) => {
    const exact = (remaining * capacity) / totalCapacity;
    const extra = Math.min(capacity, Math.floor(exact));
    budgets[index] += extra;
    return { index, remainder: exact - extra };
  });
  let left = finiteBudget - budgets.reduce((sum, value) => sum + value, 0);
  shares.sort((a, b) => b.remainder - a.remainder);
  for (const { index } of shares) {
    if (left <= 0) break;
    if (budgets[index] >= lengths[index]) continue;
    budgets[index]++;
    left--;
  }
  return budgets;
}

/**
 * Gap-aware LTTB over parallel columns: the indices to keep (at most
 * `threshold`, with {@link GAP_INDEX} between runs), or null when every point
 * already fits and nothing should be dropped.
 */
export function decimateIndices(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  count: number,
  threshold: number,
): number[] | null {
  const limit = Math.floor(threshold);
  if (count <= limit) return null;

  const starts: number[] = [];
  const lengths: number[] = [];
  let runStart = -1;
  for (let i = 0; i <= count; i++) {
    if (i < count && Number.isFinite(xs[i]) && Number.isFinite(ys[i])) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      starts.push(runStart);
      lengths.push(i - runStart);
      runStart = -1;
    }
  }
  if (starts.length === 0) return null;

  const budgets = allocateBudgets(lengths, Math.max(0, limit - (starts.length - 1)));
  const out: number[] = [];
  for (let r = 0; r < starts.length && out.length < limit; r++) {
    if (r > 0) out.push(GAP_INDEX);
    sampleInto(out, xs, ys, starts[r], starts[r] + lengths[r], Math.min(budgets[r], limit - out.length));
  }
  return out;
}

/**
 * Gap-aware LTTB. Splits `points` on non-finite (x or y) markers, decimates each
 * finite run to a share of `threshold` proportional to its length, and rejoins
 * the runs with a single gap marker. When the finite total already fits within
 * `threshold`, the input is returned unchanged (gaps preserved).
 */
export function decimate<T>(
  points: readonly T[],
  threshold: number,
  opts: DecimateOptions<T>,
): T[] {
  if (points.length === 0 || Math.floor(threshold) <= 0) return [];
  const kept = decimateIndices(columnOf(points, opts.getX), columnOf(points, opts.getY), points.length, threshold);
  return kept ? kept.map((i) => (i === GAP_INDEX ? opts.gap() : points[i])) : points.slice();
}
