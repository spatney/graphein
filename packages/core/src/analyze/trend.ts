/**
 * Curve fits behind the `trendline` overlay.
 *
 * Regressions (linear, polynomial, exponential, logarithmic, power) are one
 * least-squares solve over a transformed x and y, so each of them also yields a
 * confidence interval and can be extended past the data. LOESS and the moving
 * average follow the data instead, so they can do neither. Everything here is
 * pure and deterministic, and linear in the number of rows.
 */

import { sortedFinite } from '../util/math';

export type TrendMethod =
  | 'linear'
  | 'polynomial'
  | 'exponential'
  | 'logarithmic'
  | 'power'
  | 'loess'
  | 'movingAverage';

export interface TrendOptions {
  method: TrendMethod;
  /** Polynomial degree. */
  degree: number;
  /** Share of the rows each LOESS point is fitted to (0..1]. */
  span: number;
  /** Rows a moving average covers. */
  window: number;
  /** Confidence level of the interval around a regression (0..1), or 0 for none. */
  confidence: number;
  /** How far past the last x to extend a regression, in x units. */
  ahead: number;
  /**
   * Where a logarithm of x starts counting, for x values (dates) whose own
   * magnitude means nothing: `origin` becomes 1 and each `step` adds 1.
   */
  scale?: { origin: number; step: number };
}

/** A fitted curve, as points in ascending x. */
export interface TrendCurve {
  x: Float64Array;
  y: Float64Array;
  /** Confidence bounds, when asked for and defined. */
  lo?: Float64Array;
  hi?: Float64Array;
  /** Share of the variance in y the curve explains (0..1). */
  r2: number;
  n: number;
}

/** Points along a fitted curve; enough that its bends look smooth at any chart size. */
const CURVE_POINTS = 97;
/** LOESS averages longer series into this many groups first. */
const LOESS_GROUPS = 1000;

/** Whether `method` is a formula, which can be extrapolated and has an interval. */
export function isRegression(method: TrendMethod): boolean {
  return method !== 'loess' && method !== 'movingAverage';
}

/** Fit a trend to paired samples, or null when there is too little data for the method. */
export function fitTrend(xs: ArrayLike<number>, ys: ArrayLike<number>, options: TrendOptions): TrendCurve | null {
  return isRegression(options.method) ? fitRegression(xs, ys, options) : fitSmoother(xs, ys, options);
}

/* ------------------------------------------------------------------ */
/* Regressions                                                         */
/* ------------------------------------------------------------------ */

/** Usable samples, transformed so the model is linear in its coefficients. */
interface Samples {
  x: number[];
  y: number[];
  /** The original y of each sample, for judging the fit. */
  raw: number[];
}

function fitRegression(xs: ArrayLike<number>, ys: ArrayLike<number>, options: TrendOptions): TrendCurve | null {
  const { method, scale } = options;
  const logX = method === 'logarithmic' || method === 'power';
  const logY = method === 'exponential' || method === 'power';
  const intoX = (x: number): number => (logX ? Math.log(scale ? (x - scale.origin) / scale.step + 1 : x) : x);
  const intoY = (y: number): number => (logY ? Math.log(y) : y);
  const outOfY = (y: number): number => (logY ? Math.exp(y) : y);

  const samples: Samples = { x: [], y: [], raw: [] };
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
    const x = intoX(xs[i]);
    const y = intoY(ys[i]);
    // Rows a logarithm can't take (zero, negatives) are left out of the fit.
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    samples.x.push(x);
    samples.y.push(y);
    samples.raw.push(ys[i]);
    if (xs[i] < min) min = xs[i];
    if (xs[i] > max) max = xs[i];
  }
  const fit = leastSquares(samples, method === 'polynomial' ? options.degree : 1);
  if (!fit) return null;

  const straight = method === 'linear' && !options.confidence;
  const x = spaced(min, max + options.ahead, straight ? 2 : CURVE_POINTS);
  const curve: TrendCurve = {
    x,
    y: x.map((value) => outOfY(fit.predict(intoX(value)))),
    r2: explained(samples.raw, samples.x.map((value) => outOfY(fit.predict(value)))),
    n: samples.x.length,
  };
  const spare = samples.x.length - fit.terms;
  if (options.confidence > 0 && spare > 0) {
    const t = studentQuantile((1 + options.confidence) / 2, spare);
    const margins = x.map((value) => t * fit.error(intoX(value)));
    curve.lo = x.map((value, i) => outOfY(fit.predict(intoX(value)) - margins[i]));
    curve.hi = x.map((value, i) => outOfY(fit.predict(intoX(value)) + margins[i]));
  }
  return curve;
}

function spaced(from: number, to: number, count: number): Float64Array {
  return Float64Array.from({ length: from === to ? 1 : count }, (_, i, last = count - 1) =>
    i === last ? to : from + ((to - from) * i) / last,
  );
}

/** Share of the variance in `actual` that `predicted` accounts for. */
function explained(actual: ArrayLike<number>, predicted: ArrayLike<number>): number {
  let mean = 0;
  for (let i = 0; i < actual.length; i++) mean += actual[i] / actual.length;
  let residual = 0;
  let total = 0;
  for (let i = 0; i < actual.length; i++) {
    residual += (actual[i] - predicted[i]) ** 2;
    total += (actual[i] - mean) ** 2;
  }
  return total > 0 ? Math.min(1, Math.max(0, 1 - residual / total)) : 1;
}

interface LeastSquares {
  terms: number;
  predict(x: number): number;
  /** Standard error of the fitted mean at `x`. */
  error(x: number): number;
}

/**
 * Polynomial least squares. x is centred and scaled first: raw epoch milliseconds
 * to the fourth power would leave no digits for the fit.
 */
function leastSquares({ x, y }: Samples, degree: number): LeastSquares | null {
  const n = x.length;
  const terms = degree + 1;
  if (n < terms) return null;
  let center = 0;
  for (const value of x) center += value / n;
  let reach = 0;
  for (const value of x) reach = Math.max(reach, Math.abs(value - center));
  if (!(reach > 0)) return null;

  // One reused row, so a long series doesn't allocate for every sample.
  const row = new Array<number>(terms).fill(1);
  const powers = (value: number): readonly number[] => {
    const u = (value - center) / reach;
    for (let k = 1; k < terms; k++) row[k] = row[k - 1] * u;
    return row;
  };
  const normal = Array.from({ length: terms }, () => new Array<number>(terms).fill(0));
  const right = new Array<number>(terms).fill(0);
  for (let i = 0; i < n; i++) {
    powers(x[i]);
    for (let a = 0; a < terms; a++) {
      right[a] += row[a] * y[i];
      for (let b = 0; b < terms; b++) normal[a][b] += row[a] * row[b];
    }
  }
  const inverse = invert(normal);
  if (!inverse) return null;
  const dot = (a: readonly number[], b: readonly number[]): number => {
    let total = 0;
    for (let i = 0; i < a.length; i++) total += a[i] * b[i];
    return total;
  };
  const coefficients = inverse.map((line) => dot(line, right));
  const predict = (value: number): number => dot(powers(value), coefficients);

  let residual = 0;
  for (let i = 0; i < n; i++) residual += (y[i] - predict(x[i])) ** 2;
  const variance = n > terms ? residual / (n - terms) : 0;
  return {
    terms,
    predict,
    error: (value) => {
      powers(value);
      return Math.sqrt(Math.max(0, variance * dot(row, inverse.map((line) => dot(line, row)))));
    },
  };
}

/** Invert a small matrix by Gauss–Jordan elimination, or null when it is singular. */
function invert(matrix: readonly (readonly number[])[]): number[][] | null {
  const n = matrix.length;
  const work = matrix.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) if (Math.abs(work[row][column]) > Math.abs(work[pivot][column])) pivot = row;
    if (!(Math.abs(work[pivot][column]) > 1e-12 * matrix[0][0])) return null;
    [work[column], work[pivot]] = [work[pivot], work[column]];
    const lead = work[column][column];
    for (let j = 0; j < n * 2; j++) work[column][j] /= lead;
    for (let row = 0; row < n; row++) {
      const factor = work[row][column];
      if (row === column || factor === 0) continue;
      for (let j = 0; j < n * 2; j++) work[row][j] -= factor * work[column][j];
    }
  }
  return work.map((row) => row.slice(n));
}

/** Inverse of the standard normal distribution (Acklam's rational approximation). */
function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const horner = (terms: readonly number[], x: number): number => terms.reduce((sum, term) => sum * x + term, 0);
  if (p > 0.97575) return -normalQuantile(1 - p);
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return horner(c, q) / (horner(d, q) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (horner(a, r) * q) / (horner(b, r) * r + 1);
}

/** Inverse of Student's t distribution: exact for 1–2 degrees of freedom, else a series around the normal. */
function studentQuantile(p: number, df: number): number {
  if (df === 1) return Math.tan(Math.PI * (p - 0.5));
  if (df === 2) return (2 * p - 1) / Math.sqrt(2 * p * (1 - p));
  const z = normalQuantile(p);
  const z2 = z * z;
  return (
    z *
    (1 +
      (z2 + 1) / (4 * df) +
      ((5 * z2 + 16) * z2 + 3) / (96 * df ** 2) +
      (((3 * z2 + 19) * z2 + 17) * z2 - 15) / (384 * df ** 3) +
      ((((79 * z2 + 776) * z2 + 1482) * z2 - 1920) * z2 - 945) / (92160 * df ** 4))
  );
}

/* ------------------------------------------------------------------ */
/* Smoothers                                                           */
/* ------------------------------------------------------------------ */

function fitSmoother(xs: ArrayLike<number>, ys: ArrayLike<number>, options: TrendOptions): TrendCurve | null {
  const { x, y } = byX(xs, ys);
  const n = x.length;
  if (n < 2 || x[0] === x[n - 1]) return null;
  if (options.method === 'movingAverage') return movingAverage(x, y, options.window);

  const curve = loess(x, y, options.span);
  const predicted = new Float64Array(n);
  for (let i = 0, k = 0; i < n; i++) {
    while (k < curve.x.length - 2 && curve.x[k + 1] < x[i]) k++;
    const t = (x[i] - curve.x[k]) / (curve.x[k + 1] - curve.x[k]);
    predicted[i] = curve.y[k] + (curve.y[k + 1] - curve.y[k]) * t;
  }
  return { ...curve, r2: explained(y, predicted), n };
}

/** Finite pairs in ascending x; ties keep their order. */
function byX(xs: ArrayLike<number>, ys: ArrayLike<number>): { x: Float64Array; y: Float64Array } {
  const order: number[] = [];
  let ascending = true;
  for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
    if (!Number.isFinite(xs[i]) || !Number.isFinite(ys[i])) continue;
    if (order.length && xs[i] < xs[order[order.length - 1]]) ascending = false;
    order.push(i);
  }
  if (!ascending) order.sort((a, b) => xs[a] - xs[b] || a - b);
  return { x: Float64Array.from(order, (i) => xs[i]), y: Float64Array.from(order, (i) => ys[i]) };
}

/** Mean of each row and the `window - 1` before it. */
function movingAverage(x: Float64Array, y: Float64Array, window: number): TrendCurve | null {
  const n = x.length;
  if (n < window) return null;
  const count = n - window + 1;
  const averages = new Float64Array(count);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += y[i];
    if (i >= window) sum -= y[i - window];
    if (i >= window - 1) averages[i - window + 1] = sum / window;
  }
  return { x: x.slice(window - 1), y: averages, r2: explained(y.subarray(window - 1), averages), n };
}

/** Locally weighted linear regression: each point is a line fitted to its nearest `span` of the rows. */
function loess(xs: Float64Array, ys: Float64Array, span: number): { x: Float64Array; y: Float64Array } {
  const { x, y, weight } = grouped(xs, ys);
  const n = x.length;
  const near = Math.min(n, Math.max(2, Math.ceil(span * n)));
  const at = spaced(x[0], x[n - 1], CURVE_POINTS);
  let start = 0;
  const values = at.map((x0) => {
    while (start + near < n && x[start + near] - x0 < x0 - x[start]) start++;
    const reach = Math.max(x0 - x[start], x[start + near - 1] - x0);
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = start; i < start + near; i++) {
      const dx = reach > 0 ? (x[i] - x0) / reach : 0;
      // Tricube weights; the furthest row still counts a little so sparse data stays defined.
      const w = weight[i] * Math.max(1e-6, 1 - Math.abs(dx) ** 3) ** 3;
      sw += w;
      sx += w * dx;
      sy += w * y[i];
      sxx += w * dx * dx;
      sxy += w * dx * y[i];
    }
    const det = sw * sxx - sx * sx;
    return det > 1e-12 * sw * sw ? (sxx * sy - sx * sxy) / det : sy / sw;
  });
  return { x: at, y: values };
}

/** Average a long sorted series into equal-sized groups, so each LOESS fit stays small. */
function grouped(xs: Float64Array, ys: Float64Array): { x: Float64Array; y: Float64Array; weight: Float64Array } {
  const n = xs.length;
  const groups = Math.min(n, LOESS_GROUPS);
  const out = { x: new Float64Array(groups), y: new Float64Array(groups), weight: new Float64Array(groups) };
  for (let i = 0; i < n; i++) {
    const g = Math.floor((i * groups) / n);
    out.x[g] += xs[i];
    out.y[g] += ys[i];
    out.weight[g]++;
  }
  for (let g = 0; g < groups; g++) {
    out.x[g] /= out.weight[g];
    out.y[g] /= out.weight[g];
  }
  return out;
}

/** The typical distance between neighbouring x values: the average gap between distinct ones. */
export function typicalStep(xs: ArrayLike<number>): number {
  const sorted = sortedFinite(xs);
  let distinct = 0;
  for (let i = 0; i < sorted.length; i++) if (i === 0 || sorted[i] !== sorted[i - 1]) distinct++;
  return distinct > 1 ? (sorted[sorted.length - 1] - sorted[0]) / (distinct - 1) : 0;
}
