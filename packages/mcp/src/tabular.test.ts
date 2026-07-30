import { describe, expect, it } from 'vitest';
import { parseInlineData, parseTabularText, TabularParseError } from './tabular.js';

describe('parseTabularText', () => {
  it('parses CSV rows and infers numbers', () => {
    expect(parseTabularText('month,users\n2024-01,42\n2024-02,58')).toEqual([
      { month: '2024-01', users: 42 },
      { month: '2024-02', users: 58 },
    ]);
  });

  it('parses TSV rows', () => {
    expect(parseTabularText('region\tsales\nNorth\t120\nSouth\t95')).toEqual([
      { region: 'North', sales: 120 },
      { region: 'South', sales: 95 },
    ]);
  });

  it('handles quoted commas, quotes, and embedded newlines', () => {
    const rows = parseTabularText('name,note,score\n"Acme, Inc.","said ""hello""\nagain",9.5');
    expect(rows).toEqual([
      { name: 'Acme, Inc.', note: 'said "hello"\nagain', score: 9.5 },
    ]);
  });

  it('rejects malformed quoted fields', () => {
    expect(() => parseTabularText('name,note\nAcme,"unterminated')).toThrow(TabularParseError);
  });
});

describe('parseInlineData', () => {
  it('parses nested spec data strings without mutating other properties', () => {
    expect(
      parseInlineData({
        type: 'dashboard',
        data: 'region,sales\nNorth,120',
        views: [{ spec: { type: 'bar', data: 'region,sales\nSouth,95' } }],
      }),
    ).toEqual({
      type: 'dashboard',
      data: [{ region: 'North', sales: 120 }],
      views: [{ spec: { type: 'bar', data: [{ region: 'South', sales: 95 }] } }],
    });
  });
});
