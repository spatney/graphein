import { describe, expect, it } from 'vitest';
import { niceDomain, tickIncrement, tickStep, ticks } from './index';

describe('numeric ticks', () => {
  it('chooses 1/2/5 times powers of ten as nice steps', () => {
    expect(tickStep(0, 9, 5)).toBe(2);
    expect(tickStep(0, 1, 5)).toBe(0.2);
    expect(tickStep(10, 0, 5)).toBe(-2);
    expect(tickIncrement(0, 100, 4)).toBe(20);
  });

  it('expands domains outward to nice bounds', () => {
    expect(niceDomain(0.2, 9.6, 5)).toEqual([0, 10]);
    expect(niceDomain(9.6, 0.2, 5)).toEqual([10, 0]);
    expect(niceDomain(-0.7, 0.7, 4)).toEqual([-1, 1]);
  });

  it('returns ticks that cover the requested domain', () => {
    expect(ticks(0.2, 9.6, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(ticks(9.6, 0.2, 5)).toEqual([10, 8, 6, 4, 2, 0]);
    expect(ticks(-0.7, 0.7, 4)).toEqual([-1, -0.5, 0, 0.5, 1]);
  });

  it('handles degenerate and invalid inputs', () => {
    expect(ticks(3, 3, 5)).toEqual([3]);
    expect(niceDomain(3, 3, 5)).toEqual([3, 3]);
    expect(ticks(Number.NaN, 1, 5)).toEqual([]);
  });

  it('never steps below the smallest difference the labels can show', () => {
    expect(ticks(0, 3, 6, 1)).toEqual([0, 1, 2, 3]);
    expect(ticks(0, 300, 6, 1)).toEqual(ticks(0, 300, 6));
  });

  it('retains distinct nonzero ticks at tiny magnitudes', () => {
    const values = ticks(1e-20, 5e-20, 4);
    expect(niceDomain(1e-20, 5e-20, 4)).toEqual([1e-20, 5e-20]);
    expect(values).toHaveLength(5);
    expect(values[0]).toBe(1e-20);
    expect(values[4]).toBe(5e-20);
    expect(new Set(values).size).toBe(values.length);
  });

  it('terminates when the absolute step index exceeds safe integers', () => {
    const values = ticks(1e16, 1e16 + 2, 6);
    expect(values.length).toBeGreaterThanOrEqual(2);
    expect(values.length).toBeLessThan(12);
    expect(new Set(values).size).toBe(values.length);
    expect(values.every(Number.isFinite)).toBe(true);
  });

  it('keeps opposite finite extremes and subnormal ranges finite', () => {
    for (const [start, stop] of [
      [-1e308, 1e308],
      [Number.MIN_VALUE, Number.MIN_VALUE * 4],
    ]) {
      const values = ticks(start, stop, 5);
      expect(values.length).toBeGreaterThanOrEqual(2);
      expect(values.every(Number.isFinite)).toBe(true);
      expect(new Set(values).size).toBe(values.length);
    }
  });
});
