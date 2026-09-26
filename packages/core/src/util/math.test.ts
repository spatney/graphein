import { describe, expect, it } from 'vitest';
import { median, pearsonCorrelation, quantileSorted, tukeyFences } from './math';

describe('statistics helpers', () => {
  it('computes type-7 quantiles and medians deterministically', () => {
    expect(quantileSorted([1, 3, 5, 9], 0.5)).toBe(4);
    expect(median([9, 1, 5])).toBe(5);
    expect(median([9, 1, 5, 3])).toBe(4);
  });

  it('computes Tukey fences and Pearson correlation over finite values', () => {
    expect(tukeyFences([10, 11, 12, 13, 14, 15, 100])).toMatchObject({ lo: 7, hi: 19 });
    expect(pearsonCorrelation([1, 2, NaN, 3], [2, 4, 99, 6])).toBeCloseTo(1, 10);
    expect(pearsonCorrelation([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});
