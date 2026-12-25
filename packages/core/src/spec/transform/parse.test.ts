import { describe, expect, it } from 'vitest';
import { formatNumber } from '../../format';
import { applyParse, readableText } from './parse';
import type { ParseKind } from './types';

const parse = (values: unknown[], kind: ParseKind): unknown[] => applyParse({ parse: { v: kind } }, values.map((v) => ({ v }))).map((row) => row.v);

describe('parse transform', () => {
  it.each<[string, ParseKind, unknown[], unknown[]]>([
    ['currencies and negatives', 'number', ['$1,200', '€980.50', '$ 5'], [1200, '€980.50', 5]],
    ['accounting negatives', 'number', ['($45)', '-$12', '−7'], [-45, -12, -7]],
    ['percentages as fractions', 'number', ['12%', '0.5 %', '0', '7'], [0.12, 0.005, 0, '7']],
    ['abbreviations, exactly', 'number', ['1.15M', '800k', '3bn', '5'], [1_150_000, 800_000, 3_000_000_000, 5]],
    ['one unit per column', 'number', ['900 MB', '5', '2 GB'], [900, 5, '2 GB']],
    ['small letters as units, unless it is money', 'number', ['5 m', '7 m'], [5, 7]],
    ['the decimal comma', 'decimalComma', ['1.234,50 €', '1 000 €', '7,5 €'], [1234.5, 1000, 7.5]],
    ['Indian and Swiss groups', 'number', ['12,34,567', "1'200.5"], [1_234_567, 1200.5]],
    ['placeholders as missing', 'number', ['N/A', '-', '', null, 3], [null, null, null, null, 3]],
    ['nothing out of codes, ranges and words', 'number', ['007', '555-1234', '10-20', 'High', '12345678901234567890'], ['007', '555-1234', '10-20', 'High', '12345678901234567890']],
    ['dates written day first', 'dayFirst', ['05/01/2024', '31-12-24', '2024-03-01'], [new Date(2024, 0, 5), new Date(2024, 11, 31), new Date(2024, 2, 1)]],
    ['Unix seconds and milliseconds', 'date', [1704110400, 1704110400000, '1704110400'], Array(3).fill(new Date(1704110400000))],
    ['years, compact dates and spreadsheet days', 'date', [2024, 20240131, 45322], [new Date(2024, 0, 1), new Date(2024, 0, 31), new Date(2024, 0, 31)]],
  ])('reads %s', (_, kind, values, expected) => {
    expect(parse(values, kind)).toEqual(expected);
  });

  it('works in place on nested columns and leaves the input alone', () => {
    const rows = [{ sale: { price: '$5' }, city: 'Bern' }];
    const [row] = applyParse({ parse: { 'sale.price': 'number', absent: 'number' } }, rows);
    expect(row).toEqual({ sale: { price: '$5' }, city: 'Bern', 'sale.price': 5 });
    expect(rows).toEqual([{ sale: { price: '$5' }, city: 'Bern' }]);
  });
});

describe('readableText', () => {
  it.each<[unknown[], string | undefined, string | undefined]>([
    [['$1,200', '$980', 'N/A'], 'number', '$1,200'],
    [['$1,450.50', '$980'], 'number', '$1,450.50'],
    [['12%', '15.5%'], 'number', '12%'],
    [['$1.2M', '$800K'], 'number', '$1.2M'],
    [['45 kg', '7 kg'], 'number', '45 kg'],
    [['2.5x', '3x'], 'number', '2.5x'],
    [['1.234,50 €', '12,00 €'], 'decimalComma', '€1,234.50'],
    [['12%', '7'], undefined, undefined],
    [['High', 'Low'], undefined, undefined],
    [['N/A', '-'], undefined, undefined],
  ])('reads %j as %s, written %s', (values, kind, written) => {
    const text = readableText(values.map((v) => ({ v })), 'v', 'quantitative');
    expect(text?.kind).toBe(kind);
    if (text) expect(formatNumber(parse(values, text.kind)[0] as number, text.format)).toBe(written);
  });

  it('settles the order of a date by the whole column', () => {
    const of = (...values: string[]) => readableText(values.map((v) => ({ v })), 'v', 'temporal')?.kind;
    expect(of('05/01/2024', '15/01/2024')).toBe('dayFirst');
    expect(of('01/05/2024', '01/15/2024')).toBe('date');
    expect(of('05/13/2024', '15/01/2024')).toBeUndefined();
  });
});
