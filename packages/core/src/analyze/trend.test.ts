import { describe, expect, it } from 'vitest';
import { fitTrend, typicalStep, type TrendOptions } from './trend';

const options = (extra: Partial<TrendOptions>): TrendOptions => ({
  method: 'linear',
  degree: 2,
  span: 0.3,
  window: 3,
  confidence: 0,
  ahead: 0,
  ...extra,
});
const range = (n: number, at: (i: number) => number): number[] => Array.from({ length: n }, (_, i) => at(i));
const last = (values: Float64Array): number => values[values.length - 1];

describe('fitTrend', () => {
  it.each([
    ['linear', (x: number) => 3 * x + 2],
    ['polynomial', (x: number) => 0.5 * x * x - 3 * x + 4],
    ['exponential', (x: number) => 2 * Math.exp(0.3 * x)],
    ['logarithmic', (x: number) => 5 + 2 * Math.log(x)],
    ['power', (x: number) => 1.5 * x ** 1.7],
  ] as const)('recovers an exact %s relationship and extends it', (method, f) => {
    const xs = range(12, (i) => i + 1);
    const curve = fitTrend(xs, xs.map(f), options({ method, ahead: 3 }))!;
    expect(curve.r2).toBeCloseTo(1, 9);
    expect(last(curve.x)).toBe(15);
    curve.x.forEach((x, i) => expect(curve.y[i]).toBeCloseTo(f(x), 6));
  });

  it('stays accurate on epoch milliseconds', () => {
    const start = Date.UTC(2024, 0, 1);
    const day = 86_400_000;
    const xs = range(365, (i) => start + i * day);
    const f = (x: number): number => ((x - start) / day - 100) ** 3 / 1000;
    const curve = fitTrend(xs, xs.map(f), options({ method: 'polynomial', degree: 3 }))!;
    curve.x.forEach((x, i) => expect(curve.y[i]).toBeCloseTo(f(x), 3));
  });

  it('matches the textbook confidence interval of a linear fit', () => {
    // R: predict(lm(y ~ x), data.frame(x = c(1, 10)), interval = "confidence")
    const xs = range(10, (i) => i + 1);
    const ys = [2.1, 3.9, 6.2, 7.8, 10.1, 12.2, 13.8, 16.1, 18.0, 20.2];
    const curve = fitTrend(xs, ys, options({ confidence: 0.95 }))!;
    const slope = 2.0072727;
    const intercept = 0;
    const half = (x: number): number => {
      const sse = ys.reduce((sum, y, i) => sum + (y - (slope * xs[i] + intercept)) ** 2, 0);
      return 2.306004 * Math.sqrt(sse / 8) * Math.sqrt(1 / 10 + (x - 5.5) ** 2 / 82.5);
    };
    expect(last(curve.hi!) - last(curve.y)).toBeCloseTo(half(10), 4);
    expect(curve.y[0] - curve.lo![0]).toBeCloseTo(half(1), 4);
  });

  it('leaves out rows a logarithm cannot take', () => {
    const curve = fitTrend([0, 1, 2, 3, 4], [-5, 2, 4, 8, 16], options({ method: 'exponential' }))!;
    expect(curve.n).toBe(4);
    expect(last(curve.y)).toBeCloseTo(16, 6);
    expect(fitTrend([1, 2, 3], [-1, -2, -3], options({ method: 'exponential' }))).toBeNull();
  });

  it('averages each row with the ones before it, in x order', () => {
    const curve = fitTrend([3, 1, 2, 5, 4], [30, 10, 20, 50, 40], options({ method: 'movingAverage' }))!;
    expect([...curve.x]).toEqual([3, 4, 5]);
    expect([...curve.y]).toEqual([20, 30, 40]);
    expect(fitTrend([1, 2], [1, 2], options({ method: 'movingAverage' }))).toBeNull();
  });

  it('follows a bend with LOESS and bridges sparse data', () => {
    const xs = range(200, (i) => i / 20);
    const curve = fitTrend(xs, xs.map(Math.sin), options({ method: 'loess', span: 0.15 }))!;
    curve.x.forEach((x, i) => expect(Math.abs(curve.y[i] - Math.sin(x))).toBeLessThan(0.06));
    const sparse = fitTrend([0, 1, 100], [0, 1, 100], options({ method: 'loess' }))!;
    expect([...sparse.y].every(Number.isFinite)).toBe(true);
  });

  it('declines data with too few points or no spread', () => {
    expect(fitTrend([1], [1], options({}))).toBeNull();
    expect(fitTrend([2, 2, 2], [1, 2, 3], options({}))).toBeNull();
    expect(fitTrend([1, 2], [1, 2], options({ method: 'polynomial', degree: 2 }))).toBeNull();
  });

  it('handles more rows than a spread argument list can', () => {
    const xs = range(200_000, (i) => i);
    const curve = fitTrend(xs, xs, options({ method: 'loess', span: 0.2 }))!;
    expect(last(curve.y)).toBeCloseTo(199_999, -3);
  });
});

describe('typicalStep', () => {
  it('ignores repeats and gaps in order', () => {
    expect(typicalStep([0, 0, 10, 10, 20, NaN])).toBe(10);
    expect(typicalStep([5])).toBe(0);
  });
});
