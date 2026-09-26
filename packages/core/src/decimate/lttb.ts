/**
 * Largest-Triangle-Three-Buckets (LTTB) downsampling.
 *
 * LTTB reduces a dense series to a target point count while preserving the
 * visual shape far better than naive every-Nth sampling — it keeps peaks,
 * troughs, and the first/last points. We run it draw-side on pixel-projected
 * points so a 100k-point line still strokes in ~plot-width segments.
 *
 * The decimator is generic over the point type (line uses {x,y}; area uses
 * {x,y0,y1}) via x/y accessors, and is gap-aware: runs separated by a
 * non-finite point are decimated independently and rejoined with a gap, so
 * missing-value breaks survive downsampling.
 */

function finite(n: number): boolean {
  return Number.isFinite(n);
}

/** Core LTTB over a fully-finite run. Returns at most `threshold` points. */
export function lttbRun<T>(
  run: readonly T[],
  threshold: number,
  getX: (p: T) => number,
  getY: (p: T) => number,
): T[] {
  const n = run.length;
  if (threshold >= n || threshold < 3) return run.slice();

  const sampled: T[] = [run[0]];
  const bucketSize = (n - 2) / (threshold - 2);
  let a = 0; // index of the last sampled point

  for (let i = 0; i < threshold - 2; i++) {
    // Average point of the *next* bucket (the triangle's far vertex).
    let rangeStart = Math.floor((i + 1) * bucketSize) + 1;
    let rangeEnd = Math.floor((i + 2) * bucketSize) + 1;
    rangeEnd = Math.min(rangeEnd, n);
    rangeStart = Math.min(rangeStart, rangeEnd);
    let avgX = 0;
    let avgY = 0;
    const avgCount = Math.max(1, rangeEnd - rangeStart);
    for (let j = rangeStart; j < rangeEnd; j++) {
      avgX += getX(run[j]);
      avgY += getY(run[j]);
    }
    avgX /= avgCount;
    avgY /= avgCount;

    // Pick the point in the *current* bucket with the largest triangle area.
    const curStart = Math.floor(i * bucketSize) + 1;
    const curEnd = Math.min(Math.floor((i + 1) * bucketSize) + 1, n - 1);
    const ax = getX(run[a]);
    const ay = getY(run[a]);
    let best = curStart;
    let bestArea = -1;
    for (let j = curStart; j < curEnd; j++) {
      const area = Math.abs(
        (ax - avgX) * (getY(run[j]) - ay) - (ax - getX(run[j])) * (avgY - ay),
      );
      if (area > bestArea) {
        bestArea = area;
        best = j;
      }
    }
    sampled.push(run[best]);
    a = best;
  }

  sampled.push(run[n - 1]);
  return sampled;
}

export interface DecimateOptions<T> {
  getX: (p: T) => number;
  getY: (p: T) => number;
  /** Produce a gap marker placed between decimated runs. */
  gap: () => T;
}

function sampleRun<T>(
  run: readonly T[],
  budget: number,
  getX: (p: T) => number,
  getY: (p: T) => number,
): T[] {
  if (budget <= 0) return [];
  if (budget >= run.length) return run.slice();
  if (budget === 1) return [run[0]];
  if (budget === 2) return [run[0], run[run.length - 1]];
  return lttbRun(run, budget, getX, getY);
}

function allocateBudgets<T>(runs: readonly T[][], finiteBudget: number): number[] {
  if (finiteBudget <= 0) return runs.map(() => 0);
  const budgets = runs.map(() => 0);
  const order = runs.map((run, index) => ({ index, length: run.length })).sort((a, b) => b.length - a.length);

  if (finiteBudget < runs.length * 2) {
    for (let i = 0; i < finiteBudget; i++) budgets[order[i % order.length].index]++;
    return budgets.map((budget, index) => Math.min(budget, runs[index].length));
  }

  let remaining = finiteBudget;
  for (let i = 0; i < runs.length; i++) {
    budgets[i] = Math.min(2, runs[i].length);
    remaining -= budgets[i];
  }

  const capacities = runs.map((run, index) => Math.max(0, run.length - budgets[index]));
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
    if (budgets[index] >= runs[index].length) continue;
    budgets[index]++;
    left--;
  }
  return budgets;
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
  const { getX, getY, gap } = opts;
  if (points.length === 0) return [];
  const limit = Math.floor(threshold);
  if (limit <= 0) return [];

  const runs: T[][] = [];
  let cur: T[] = [];
  for (const p of points) {
    if (finite(getX(p)) && finite(getY(p))) {
      cur.push(p);
    } else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length) runs.push(cur);

  if (points.length <= limit || runs.length === 0) {
    return points.slice();
  }

  const gapCount = Math.max(0, runs.length - 1);
  const budgets = allocateBudgets(runs, Math.max(0, limit - gapCount));
  const out: T[] = [];
  for (let r = 0; r < runs.length; r++) {
    if (r > 0 && out.length < limit) out.push(gap());
    const run = runs[r];
    const sampled = sampleRun(run, Math.max(0, Math.min(budgets[r], limit - out.length)), getX, getY);
    for (const p of sampled) out.push(p);
  }
  return out.slice(0, limit);
}
