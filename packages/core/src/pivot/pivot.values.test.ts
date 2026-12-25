import { describe, expect, it } from 'vitest';
import type { Datum } from '../types';
import { aggregateRaw, aggregateValues, pivot, type AggOp, type PivotOptions } from './pivot';
import { getField, toKey } from '../util/data';

function pathMatches(row: Datum, fields: string[], path: string[]): boolean {
  return path.every((key, index) => toKey(getField(row, fields[index])) === key);
}

function naiveValue(data: Datum[], options: PivotOptions, rowPath: string[], colPath: string[], valueIndex: number): number | null {
  const value = options.values[valueIndex];
  if (!value) return null;
  return aggregateValues(
    data
      .filter((row) => pathMatches(row, options.rows ?? [], rowPath) && pathMatches(row, options.columns ?? [], colPath))
      .map((row) => getField(row, value.field)),
    value.op,
  );
}

describe('pivot value identity and aggregation', () => {
  it('uses toKey for groups and excludes missing values from distinct counts', () => {
    expect(aggregateValues([1, 1, null, undefined, '', Number.NaN, 2], 'countDistinct')).toBe(2);
    const result = pivot([
      { g: null, v: 1 },
      { g: undefined, v: 2 },
      { g: '', v: 3 },
      { g: 1, v: 4 },
      { g: '1', v: 5 },
    ], { rows: ['g'], values: [{ field: 'v', op: 'sum' }], sort: 'none' });
    expect(result.rows.map((row) => row.label)).toEqual(['', '1']);
    expect(result.valueAt([''], [], 0)).toBe(6);
    expect(result.valueAt(['1'], [], 0)).toBe(9);
  });

  it.each<[AggOp, number | null]>([
    ['variance', 14 / 3],
    ['stdev', Math.sqrt(14 / 3)],
    ['range', 5],
    ['p25', 1.75],
    ['p75', 3.75],
    ['p90', 5.1],
    ['mode', 1],
  ])('computes %s', (op, expected) => {
    expect(aggregateValues([1, '2', 3, 6, null, ''], op)).toBeCloseTo(expected!, 10);
  });

  it('needs two values for a spread', () => {
    expect(aggregateValues([4], 'stdev')).toBeNull();
    expect(aggregateValues([4], 'variance')).toBeNull();
  });

  it('keeps text and dates in first, last, min, max and mode', () => {
    const names = ['pear', 'apple', 'pear'];
    expect((['first', 'last', 'min', 'max', 'mode'] as const).map((op) => aggregateRaw(names, op))).toEqual(['pear', 'pear', 'apple', 'pear', 'pear']);
    expect(aggregateRaw(['2024-03-01', '2024-01-15'], 'min')).toBe('2024-01-15');
    const days = [new Date(2024, 2, 1), new Date(2024, 0, 15)];
    expect(aggregateRaw(days, 'max')).toEqual(days[0]);
    // A cell or tile shows a number, so there a date is its timestamp.
    expect(aggregateValues(days, 'max')).toBe(days[0].getTime());
  });

  it('matches a naive cell reference across randomized subtotals', () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const data = Array.from({ length: 250 }, (_, i) => ({
      r1: `R${Math.floor(rnd() * 5)}`,
      r2: `r${Math.floor(rnd() * 3)}`,
      c1: `C${Math.floor(rnd() * 4)}`,
      c2: `c${Math.floor(rnd() * 2)}`,
      a: i % 11 === 0 ? null : Math.floor(rnd() * 100),
      b: i % 7 === 0 ? '' : String(Math.floor(rnd() * 10)),
    }));
    const options: PivotOptions = {
      rows: ['r1', 'r2'],
      columns: ['c1', 'c2'],
      values: [{ field: 'a', op: 'sum' }, { field: 'a', op: 'mean' }, { field: 'b', op: 'countDistinct' }],
      includeRowSubtotals: true,
      includeColumnSubtotals: true,
      includeGrandTotals: true,
      sort: 'none',
    };
    const result = pivot(data, options);
    for (const row of result.rows) {
      for (const column of result.columnLeaves) {
        options.values.forEach((_, valueIndex) => {
          expect(result.valueAt(row.path, column.path, valueIndex)).toBe(naiveValue(data, options, row.path, column.path, valueIndex));
          expect(row.cellsByColumnKey.get(column.path.join('\u0000'))?.values[valueIndex]).toBe(naiveValue(
            data,
            options,
            row.path,
            column.path,
            valueIndex,
          ));
        });
      }
    }
  });
});
