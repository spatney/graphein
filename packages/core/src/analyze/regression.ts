/**
 * Pure linear-regression helpers — the analytical core behind the `trendline`
 * overlay. Dependency-free and deterministic so the same fit is computed in the
 * browser and headless. Mirrors the covariance math used by `pearson()` in
 * `./insights`, exposed here as a reusable line-of-best-fit.
 */

import { pairedMoments } from '../util/math';

export interface RegressionFit {
  /** Slope (dy/dx) of the fitted line. */
  slope: number;
  /** Y-intercept of the fitted line. */
  intercept: number;
  /** Coefficient of determination (R²), in [0, 1]. */
  r2: number;
  /** Number of finite (x, y) pairs the fit used. */
  n: number;
  /** Predict y for a given x along the fitted line. */
  predict(x: number): number;
}

/**
 * Ordinary-least-squares linear fit over paired numeric samples.
 *
 * Returns `null` when there are fewer than two points or the x values have no
 * spread (a vertical fit has an undefined slope). Non-finite pairs are ignored.
 */
export function linearRegression(
  xs: readonly number[],
  ys: readonly number[],
): RegressionFit | null {
  const moments = pairedMoments(xs, ys);
  if (!moments) return null;
  const { n, meanX, meanY, cov, vx, vy } = moments;
  if (vx <= 0) return null;

  const slope = cov / vx;
  const intercept = meanY - slope * meanX;
  // r² = (cov² / (vx·vy)); when y is constant (vy === 0) the line fits exactly.
  const r2 = vy <= 0 ? 1 : Math.min(1, (cov * cov) / (vx * vy));

  return {
    slope,
    intercept,
    r2,
    n,
    predict: (x: number) => slope * x + intercept,
  };
}
