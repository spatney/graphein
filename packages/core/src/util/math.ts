/** Small numeric helpers used across layout and charts. */

/** Clamp `v` into [min, max]. */
export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Linear interpolation. */
export function lerp(a: number, b: number, t: number): number {
  const span = b - a;
  return Number.isFinite(span) ? a + span * t : a * (1 - t) + b * t;
}

/** Relative position in a domain, avoiding overflow for finite opposite extremes. */
export function unlerp(a: number, b: number, value: number): number {
  if (a === b) return 0;
  const span = b - a;
  const offset = value - a;
  if (Number.isFinite(span) && Number.isFinite(offset)) return offset / span;
  return (value / 2 - a / 2) / (b / 2 - a / 2);
}

/** Round to `dpr`-aligned device pixels for crisp 1px strokes. */
export function crisp(v: number, strokeWidth = 1): number {
  const offset = strokeWidth % 2 === 0 ? 0 : 0.5;
  return Math.round(v) + offset;
}

/** Sum of an array. */
export function sum(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

/** Finite values in ascending order. Typed arrays sort numerically without a comparator call per pair. */
export function sortedFinite(values: ArrayLike<number>): Float64Array {
  const out = new Float64Array(values.length);
  let n = 0;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) out[n++] = values[i];
  return out.subarray(0, n).sort();
}

/** Type-7 quantile over a pre-sorted ascending numeric array. */
export function quantileSorted(sorted: ArrayLike<number>, p: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const clamped = clamp(p, 0, 1);
  const idx = (sorted.length - 1) * clamped;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return lerp(sorted[lo], sorted[hi], idx - lo);
}

/** Median of finite numeric values, or NaN when there are none. */
export function median(values: readonly number[]): number {
  return quantileSorted(sortedFinite(values), 0.5);
}

/** Median over a pre-sorted ascending numeric array, or NaN when empty. */
export function medianSorted(sorted: ArrayLike<number>): number {
  return quantileSorted(sorted, 0.5);
}

/** Sum finite values with an overflow fallback; returns null if the result is unrepresentable. */
export function stableSum(values: readonly number[], divisor = 1): number | null {
  let total = 0;
  for (const value of values) total += value;
  if (Number.isFinite(total)) return total / divisor;

  let scale = 0;
  for (const value of values) scale = Math.max(scale, Math.abs(value));
  let scaled = 0;
  let correction = 0;
  for (const value of values) {
    const unit = value / scale;
    const next = scaled + unit;
    correction += Math.abs(scaled) >= Math.abs(unit) ? scaled - next + unit : unit - next + scaled;
    scaled = next;
  }
  const result = ((scaled + correction) / divisor) * scale;
  return Number.isFinite(result) ? result : null;
}

/** Tukey 1.5×IQR outlier fences for finite values, or null when not meaningful. */
export function tukeyFences(values: readonly number[]): { q1: number; q3: number; iqr: number; lo: number; hi: number } | null {
  const sorted = sortedFinite(values);
  if (sorted.length < 4) return null;
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  if (!(iqr > 0)) return null;
  return { q1, q3, iqr, lo: q1 - 1.5 * iqr, hi: q3 + 1.5 * iqr };
}

/** Pearson correlation over finite paired samples, or null when undefined. */
export function pairedMoments(xs: readonly number[], ys: readonly number[]): {
  n: number;
  meanX: number;
  meanY: number;
  cov: number;
  vx: number;
  vy: number;
} | null {
  const len = Math.min(xs.length, ys.length);
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < len; i++) {
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    n++;
    sx += x;
    sy += y;
  }
  if (n < 2) return null;
  const meanX = sx / n;
  const meanY = sy / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < len; i++) {
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const dx = x - meanX;
    const dy = y - meanY;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  return { n, meanX, meanY, cov, vx, vy };
}

/** Pearson correlation over finite paired samples, or null when undefined. */
export function pearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const moments = pairedMoments(xs, ys);
  if (!moments || moments.vx <= 0 || moments.vy <= 0) return null;
  return moments.cov / Math.sqrt(moments.vx * moments.vy);
}

/** Integer range [0, n). */
export function range(n: number): number[] {
  const out: number[] = new Array(Math.max(0, n));
  for (let i = 0; i < n; i++) out[i] = i;
  return out;
}
