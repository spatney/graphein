import { describe, expect, it } from 'vitest';
import type { Datum } from '../types';
import { categoryRecords } from './categories';
import { resolveContinuousDomain, type ContinuousDomainArgs } from './resolve';

const values = (...v: unknown[]): Datum[] => v.map((value) => ({ v: value }));
const resolve = (data: Datum[], args: Partial<ContinuousDomainArgs> = {}) => resolveContinuousDomain({ data, field: 'v', ...args });
const increasing = (ticks: readonly number[]): boolean => ticks.every((tick, i) => i === 0 || tick > ticks[i - 1]);

describe('resolveContinuousDomain', () => {
  it('reads a descending domain, or scale.reverse, as a reversed axis over the same range', () => {
    const plain = resolve(values(5), { scale: { domain: [0, 100] } });
    const descending = resolve(values(5), { scale: { domain: [100, 0] } });
    expect(plain.reverse).toBe(false);
    expect(descending).toEqual({ ...plain, reverse: true });
    expect(resolve(values(5), { scale: { domain: [0, 100], reverse: true } })).toEqual(descending);
    expect(resolve(values(5), { scale: { domain: [100, 0], reverse: true } }).reverse).toBe(false);
  });

  it('keeps ticks as far apart as the format can show', () => {
    expect(resolve(values(0, 3), { format: 'd' }).tickValues).toEqual([0, 1, 2, 3]);
    expect(resolve(values(0, 0.02), { format: '.0%' }).tickValues).toEqual([0, 0.01, 0.02]);
    // Finer data than the format shows is not squashed into one step.
    expect(resolve(values(0, 0.0004), { format: '.0%' }).domain[1]).toBeLessThan(0.001);
  });

  it('leaves room below the smallest bar on a log axis', () => {
    const { domain, tickValues } = resolve(values(10, 1000), { scale: { type: 'log' }, zeroDefault: true });
    expect(domain[0]).toBeGreaterThan(0);
    expect(domain[0]).toBeLessThan(10);
    expect(tickValues).toEqual([10, 30, 100, 300, 1000]);
    expect(resolve(values(12, 900), { scale: { type: 'log', nice: true } }).domain).toEqual([10, 1000]);
  });

  it('spreads a symlog axis over both signs', () => {
    const { domain, tickValues } = resolve(values(-500, 2000), { scale: { type: 'symlog' } });
    expect(domain[0]).toBeLessThanOrEqual(-500);
    expect(domain[1]).toBeGreaterThanOrEqual(2000);
    expect(tickValues).toEqual(expect.arrayContaining([-100, 0, 10, 1000]));
    expect(increasing(tickValues)).toBe(true);
  });

  it('spans dates in any form without rounding them like numbers', () => {
    const first = new Date(2024, 0, 3).getTime();
    const last = new Date(2024, 0, 29).getTime();
    expect(resolve(values('2024-01-03', new Date(2024, 0, 29)), { temporal: true }).domain).toEqual([first, last]);
    expect(resolve(values('2024-01-10'), { temporal: true, scale: { domain: ['2024-01-03', '2024-01-29'] } }).domain).toEqual([first, last]);
    const [start, stop] = resolve(values('2024-01-03'), { temporal: true }).domain;
    expect(stop - start).toBe(86_400_000);
  });
});

describe('category labels', () => {
  it('apply the format to dates written as text and to numbers', () => {
    const labels = (data: Datum[], format: string): string[] => categoryRecords(data, 'v', undefined, format).map((category) => category.label);
    expect(labels(values('2024-01', '2024-02'), '%b %Y')).toEqual(['Jan 2024', 'Feb 2024']);
    expect(labels(values(1200, 3400), ',')).toEqual(['1,200', '3,400']);
    expect(labels(values('North'), '%b %Y')).toEqual(['North']);
  });
});
