import { describe, expect, it } from 'vitest';
import type { Datum } from '../types';
import { toDate, uniqueValues } from './data';
import { dataFields, profileColumns, profileData } from './profile';

describe('dataset profiles', () => {
  it('separates key presence, missingness, and numeric validity without treating missing as zero', () => {
    const rows: Datum[] = [
      {}, { value: undefined }, { value: null }, { value: '' }, { value: '  ' },
      { value: 0 }, { value: '2' }, { value: -3 }, { value: Infinity },
      { value: 'Infinity' }, { value: 'bad' }, { value: true }, { value: new Date('2024-01-01T00:00Z') },
    ];
    const profile = profileData(rows, { fields: [{ field: 'value', type: 'quantitative' }] });
    expect(profile.sampling).toEqual({ mode: 'exact', inspectedRows: 13, totalRows: 13 });
    expect(profile.columns[0]).toMatchObject({
      field: 'value', present: 12, absent: 1, missing: 5, valid: 5, invalid: 3,
      quantitative: { valid: 5, invalid: 3, numbers: 2, numericStrings: 1, booleans: 1, dates: 1, nonFinite: 2, negative: 1, zero: 1, positive: 3 },
    });
    expect(profile.columns[0].cardinality).toBe(uniqueValues(rows, 'value').length);
    expect(profile.findings.some((finding) => finding.code === 'nonfinite-values' && finding.count === 2)).toBe(true);
  });

  it('discovers heterogeneous and nested fields while honoring direct dotted keys', () => {
    const rows = [{}, { metrics: { n: '12' } }, { 'metrics.n': '7', metrics: { n: '99' } }];
    expect(dataFields(rows)).toEqual(['metrics', 'metrics.n']);
    const column = profileColumns(rows).find((p) => p.field === 'metrics.n')!;
    expect(column).toMatchObject({ type: 'quantitative', present: 2, absent: 1, missing: 1, quantitative: { range: [7, 12] } });
  });

  it('flags identifiers/year strings without reinterpreting accepted numeric strings', () => {
    const [amount, id, year] = profileColumns([
      { amount: '10', id: '001', year: '2024' },
      { amount: '20', id: '002', year: '2025' },
    ]);
    expect(amount.type).toBe('quantitative');
    expect(amount.ambiguity).toEqual([]);
    expect(id.type).toBe('quantitative');
    expect(id.ambiguity).toContain('numeric-identifier');
    expect(year.type).toBe('quantitative');
    expect(year.ambiguity).toContain('numeric-date');
    expect(profileColumns([{ zipCode: 90210 }])[0].ambiguity).toContain('numeric-identifier');
  });

  it('uses rendering date parsing and exposes invalid or ambiguous temporal evidence', () => {
    const rows = [
      { date: '2024-02-29' }, { date: '2024-02-30' },
      { date: new Date(NaN) }, { date: '2024-03-01T00:30:00+02:00' },
    ];
    const [column] = profileColumns(rows, { fields: [{ field: 'date', type: 'temporal' }] });
    expect(column.temporal.valid).toBe(2);
    expect(column.temporal.invalid).toBe(2);
    expect(column.invalid).toBe(2);
    expect(column.ambiguity).toContain('invalid-temporal');
    const epochs = [toDate(rows[0].date)!.getTime(), toDate(rows[3].date)!.getTime()];
    expect(column.temporal.range).toEqual([Math.min(...epochs), Math.max(...epochs)]);
    expect(profileColumns([{ date: '01/02/2024' }])[0].ambiguity).toContain('date-order');
  });

  it('distinguishes exact counts, optional row samples, and sampled type inference', () => {
    const rows = Array.from({ length: 300 }, (_, i) => i === 299 ? { value: i, late: 'yes' } : { value: i });
    const full = profileData(rows);
    expect(full.sampling.mode).toBe('exact');
    expect(full.columns[0].inference).toEqual({ inspectedValues: 200, exact: false });
    const sampled = profileData(rows, { sampleSize: 4 });
    expect(sampled.sampling).toEqual({ mode: 'sampled', inspectedRows: 4, totalRows: 300 });
    expect(sampled.columns[0].quantitative.range).toEqual([0, 299]);
    expect(sampled.columns[0].inference.exact).toBe(true);
    expect(sampled.columns.find((column) => column.field === 'late')?.present).toBe(1);
    expect(sampled.findings.some((finding) => finding.code === 'sampled-data')).toBe(true);
  });

  it('only describes sparse combinations when an exact grid is explicitly requested', () => {
    const rows = [
      { x: 'a', group: 'one', y: 1 }, { x: 'a', group: 'two', y: 2 },
      { x: 'b', group: 'one', y: 3 }, { x: 'a', group: 'one', y: 4 },
    ];
    const encoding = { keys: ['x', 'group'], values: [{ field: 'y', type: 'quantitative' as const }] };
    const plain = profileData(rows, { encoding });
    expect(plain.encoding).toMatchObject({ usableRows: 4, distinctKeys: 3, duplicateKeys: 1, duplicateRows: 1 });
    expect(plain.encoding?.missingCombinations).toBeUndefined();
    const complete = profileData(rows, { encoding: { ...encoding, complete: true } });
    expect(complete.encoding).toMatchObject({ possibleCombinations: 4, missingCombinations: 1 });
    expect(complete.findings.some((finding) => finding.code === 'sparse-combinations' && finding.requiresDecision)).toBe(true);
    const sampled = profileData(rows, { sampleSize: 2, encoding: { ...encoding, complete: true } });
    expect(sampled.encoding?.missingCombinations).toBeUndefined();
    expect(profileData(rows).encoding).toBeUndefined();
  });

  it('normalizes encoded numeric/date keys using supported coercions, not delimiter joins', () => {
    const date = toDate('2024-01-01')!;
    const rows = [{ x: '1', t: '2024-01-01', y: 2 }, { x: 1, t: date, y: 3 }];
    const result = profileData(rows, {
      encoding: { keys: [{ field: 'x', type: 'quantitative' }, { field: 't', type: 'temporal' }], values: ['y'] },
    });
    expect(result.encoding?.duplicateRows).toBe(1);
    const keys = profileData([{ x: 'a\u0000b', y: 'c' }, { x: 'a', y: 'b\u0000c' }], { encoding: { keys: ['x', 'y'] } });
    expect(keys.encoding?.duplicateRows).toBe(0);
  });

  it('classifies incomplete and invalid encoded rows separately', () => {
    const result = profileData([
      { x: 'a', y: '3' }, { x: 'b', y: Infinity }, { x: 'c', y: null }, { y: 'bad' },
    ], { encoding: { keys: ['x'], values: [{ field: 'y', type: 'quantitative' }] } });
    expect(result.encoding).toMatchObject({ usableRows: 1, invalidRows: 1, missingRows: 2 });
    expect(result.columns.find((column) => column.field === 'y')?.expectedType).toBe('quantitative');
  });

  it('does not call an observed cell with an invalid measure an absent combination', () => {
    const result = profileData([
      { x: 'A', group: 'one', value: 1 }, { x: 'A', group: 'two', value: 2 },
      { x: 'B', group: 'one', value: Infinity },
    ], {
      encoding: {
        keys: ['x', 'group'], values: [{ field: 'value', type: 'quantitative' }], complete: true,
      },
    });
    expect(result.encoding).toMatchObject({
      keyRows: 3, observedKeys: 3, distinctKeys: 2, usableRows: 2,
      invalidRows: 1, possibleCombinations: 4, missingCombinations: 1,
    });
  });

  it('does not mutate frozen input, invent combinations, or confuse empty and invalid rows', () => {
    const rows = Object.freeze([Object.freeze({ x: 'A', y: '2' }), Object.freeze({ x: 'B', y: null })]);
    const before = JSON.stringify(rows);
    profileData(rows, { encoding: { keys: ['x'], values: ['y'], complete: true } });
    expect(JSON.stringify(rows)).toBe(before);
    expect(profileData([])).toMatchObject({ rowCount: 0, invalidRows: 0, columns: [] });
    expect(profileData([null, 42, {}, { value: 1 }] as unknown as Datum[]).invalidRows).toBe(2);
  });

  it('keeps exact evidence and bounded findings on a 100k-row dataset', () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => ({ group: `Group ${i % 100}`, value: i }));
    const result = profileData(rows, { encoding: { keys: ['group'], values: ['value'] } });
    expect(result.sampling.mode).toBe('exact');
    expect(result.columns[1].quantitative.range).toEqual([0, 99_999]);
    expect(result.encoding).toMatchObject({ usableRows: 100_000, distinctKeys: 100, duplicateRows: 99_900 });
    expect(result.findings.length).toBeLessThan(10);
    expect(rows).toHaveLength(100_000);
  });
});
