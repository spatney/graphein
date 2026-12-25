import { describe, expect, it } from 'vitest';
import { logScale } from './index';

describe('logScale', () => {
  it('maps logarithmically and inverts pixels', () => {
    const scale = logScale({ domain: [1, 1000], range: [0, 300] });

    expect(scale.map(10)).toBeCloseTo(100, 12);
    expect(scale.map(100)).toBeCloseTo(200, 12);
    expect(scale.invert(100)).toBeCloseTo(10, 12);
  });

  it('returns powers of base as ticks', () => {
    const scale = logScale({ domain: [1, 16], range: [0, 100], base: 2 });

    expect(scale.ticks()).toEqual([1, 2, 4, 8, 16]);
  });

  it('returns finite ticks inside a single decade', () => {
    const scale = logScale({ domain: [2, 8], range: [0, 1] });

    expect(scale.ticks(5)).toEqual([2, 4, 6, 8]);
    expect(scale.tickFormat()(scale.ticks(5)[0])).toBe('2');
    expect(scale.nice().domain).toEqual([1, 10]);
  });

  it('labels a short span around a power of ten evenly', () => {
    expect(logScale({ domain: [92, 140], range: [0, 1] }).ticks(6)).toEqual([100, 110, 120, 130, 140]);
    expect(logScale({ domain: [340, 95], range: [0, 1] }).ticks(6)).toEqual([300, 250, 200, 150, 100]);
  });

  it('uses log multiples for sparse cross-decade domains and respects count/order', () => {
    expect(logScale({ domain: [2, 50], range: [0, 1] }).ticks(5)).toEqual([2, 5, 10, 20, 50]);
    expect(logScale({ domain: [50, 2], range: [0, 1] }).ticks(5)).toEqual([50, 20, 10, 5, 2]);
    expect(logScale({ domain: [-50, -2], range: [0, 1] }).ticks(5)).toEqual([-50, -20, -10, -5, -2]);
  });

  it('fills in a few decades when there is room for the labels', () => {
    const scale = logScale({ domain: [2.4, 106], range: [0, 1] });
    expect(scale.ticks(8)).toEqual([5, 10, 20, 50, 100]);
    expect(scale.ticks(4)).toEqual([3, 10, 30, 100]);
    expect(scale.ticks(3)).toEqual([10, 100]);
  });

  it('supports reversed and negative domains', () => {
    const reversed = logScale({ domain: [1000, 1], range: [0, 300] });
    const negative = logScale({ domain: [-1000, -1], range: [0, 300] });

    expect(reversed.ticks()).toEqual([1000, 100, 10, 1]);
    expect(negative.ticks()).toEqual([-1000, -100, -10, -1]);
    expect(negative.map(-10)).toBeCloseTo(200, 12);
  });

  it('rejects domains crossing zero', () => {
    expect(() => logScale({ domain: [-1, 1], range: [0, 1] })).toThrow();
    expect(() => logScale({ domain: [0, 1], range: [0, 1] })).toThrow();
  });

  it('returns NaN for zero and wrong-sign values (B7)', () => {
    const positive = logScale({ domain: [1, 100], range: [0, 100] });
    // Previously Math.abs() let a negative value masquerade as its magnitude
    // (e.g. map(-10) === map(10) === 50). It must now be undefined → NaN.
    expect(Number.isNaN(positive.map(-10))).toBe(true);
    expect(Number.isNaN(positive.map(0))).toBe(true);
    expect(Number.isNaN(positive.map(NaN))).toBe(true);
    expect(Number.isNaN(positive.map(Infinity))).toBe(true);
    // Correct-sign values still map normally.
    expect(positive.map(10)).toBeCloseTo(50, 12);

    const negative = logScale({ domain: [-100, -1], range: [0, 100] });
    expect(Number.isNaN(negative.map(10))).toBe(true);
    expect(negative.map(-10)).toBeCloseTo(50, 12);
  });

  it('maps a degenerate domain to the range start instead of NaN (B8)', () => {
    const scale = logScale({ domain: [1, 1], range: [0, 100] });
    expect(scale.map(1)).toBe(0);
    expect(scale.invert(50)).toBe(1);
  });

  it('accepts tiny same-sign domains even when their product underflows', () => {
    const scale = logScale({ domain: [1e-200, 1e-100], range: [0, 100] });
    expect(scale.map(1e-150)).toBeCloseTo(50, 10);
    expect(scale.ticks().every((value) => Number.isFinite(value) && value > 0)).toBe(true);
  });

  it('rejects non-finite domains explicitly', () => {
    expect(() => logScale({ domain: [1, Infinity], range: [0, 100] })).toThrow('finite');
    expect(() => logScale({ domain: [NaN, 100], range: [0, 100] })).toThrow('finite');
  });

  it('supports fractional bases and bounds dense power ticks by the requested count', () => {
    expect(logScale({ domain: [1, 16], range: [0, 100], base: 0.5 }).ticks()).toEqual([
      1, 2, 4, 8, 16,
    ]);
    const dense = logScale({ domain: [1, 100], range: [0, 100], base: 1.000000001 });
    const ticks = dense.ticks(6);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(7);
    expect(new Set(ticks).size).toBe(ticks.length);
  });

  it('keeps nice bounds within the representable finite log domain', () => {
    const scale = logScale({ domain: [Number.MIN_VALUE, Number.MAX_VALUE], range: [0, 100] });
    expect(scale.nice().domain.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
  });
});
