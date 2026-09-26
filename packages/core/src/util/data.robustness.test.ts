import { describe, expect, it } from 'vitest';
import { extent, extentOf, getField, hasField, inferType, sumField, toDate, toNumber } from './data';

describe('finite data helpers', () => {
  it('rejects numeric/string infinities without changing supported coercions', () => {
    for (const value of [Infinity, -Infinity, NaN, 'Infinity', '-Infinity', '+Infinity', '1e309', '', '  ', null]) {
      expect(toNumber(value), String(value)).toBeNaN();
    }
    expect(toNumber(' 42.5 ')).toBe(42.5);
    expect(toNumber('0012')).toBe(12);
    expect(toNumber('0x10')).toBe(16);
    expect(toNumber(true)).toBe(1);
    expect(toNumber(false)).toBe(0);
    const date = new Date('2024-02-29T12:00:00Z');
    expect(toNumber(date)).toBe(date.getTime());
    expect(toNumber(new Date(NaN))).toBeNaN();
  });

  it('keeps non-finite values out of extents and sums', () => {
    const rows = [Infinity, '-Infinity', NaN, null, '', '3', -2, true].map((value) => ({ value }));
    expect(extent(rows, 'value')).toEqual([-2, 3]);
    expect(sumField(rows, 'value')).toBe(2);
    expect(extentOf([Infinity, NaN, -Infinity, 0, 2])).toEqual([0, 2]);
    expect(extentOf([Infinity, -Infinity, NaN])).toBeNull();
    expect(extent([{ value: Infinity }], 'value')).toBeNull();
  });

  it('recovers representable totals after intermediate overflow and exposes unrepresentable totals', () => {
    expect(sumField([{ n: 1e308 }, { n: 1e308 }, { n: -1e308 }], 'n')).toBe(1e308);
    expect(sumField([{ n: -1e308 }, { n: -1e308 }, { n: 1e308 }], 'n')).toBe(-1e308);
    expect(sumField([{ n: Number.MAX_VALUE }, { n: Number.MAX_VALUE }], 'n')).toBeNaN();
    expect(sumField([], 'n')).toBe(0);
  });

  it('handles large and tiny finite ranges without spread extrema', () => {
    const rows = Array.from({ length: 100_000 }, (_, n) => ({ n }));
    expect(extent(rows, 'n')).toEqual([0, 99_999]);
    expect(sumField(rows, 'n')).toBe(4_999_950_000);
    expect(extentOf([-Number.MAX_VALUE, Number.MAX_VALUE])).toEqual([-Number.MAX_VALUE, Number.MAX_VALUE]);
    expect(extentOf([Number.MIN_VALUE, Number.MIN_VALUE * 2])).toEqual([Number.MIN_VALUE, Number.MIN_VALUE * 2]);
  });

  it('preserves numeric-string and valid date inference, not invalid evidence', () => {
    expect(inferType([{ v: '001' }, { v: '002' }], 'v')).toBe('quantitative');
    expect(inferType([{ v: '2024-02' }, { v: '2024-03-01' }], 'v')).toBe('temporal');
    expect(inferType([{ v: '2024-02-30' }, { v: new Date(NaN) }], 'v')).toBe('nominal');
    expect(inferType([{ v: Infinity }, { v: 'Infinity' }], 'v')).toBe('nominal');
  });

  it('retains local calendar and explicit-offset date semantics', () => {
    const local = toDate('2024-02-29')!;
    expect([local.getFullYear(), local.getMonth(), local.getDate()]).toEqual([2024, 1, 29]);
    expect(toDate('2024-03-10T01:30:00-08:00')!.getTime()).toBe(Date.parse('2024-03-10T01:30:00-08:00'));
    expect(toDate('2024-02-30')).toBeNull();
    expect(toDate('2024-02-30T12:00:00Z')).toBeNull();
  });

  it('honors direct dotted keys before nested access, including explicit undefined', () => {
    const row = { 'a.b': undefined, a: { b: 12 } };
    expect(hasField(row, 'a.b')).toBe(true);
    expect(getField(row, 'a.b')).toBeUndefined();
    expect(getField({ a: { b: '3' } }, 'a.b')).toBe('3');
    expect(extent([{ a: { b: '3' } }, { a: {} }], 'a.b')).toEqual([3, 3]);
  });
});
