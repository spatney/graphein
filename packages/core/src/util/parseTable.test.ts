import { describe, expect, it } from 'vitest';
import { parseTable, TabularParseError } from './parseTable';

const rowsOf = (text: string): object[] => parseTable(text).rows;

describe('parseTable', () => {
  it('parses CSV rows and infers numbers', () => {
    expect(rowsOf('month,users\n2024-01,42\n2024-02,58')).toEqual([
      { month: '2024-01', users: 42 },
      { month: '2024-02', users: 58 },
    ]);
  });

  it('parses TSV rows', () => {
    expect(rowsOf('region\tsales\nNorth\t120\nSouth\t95')).toEqual([
      { region: 'North', sales: 120 },
      { region: 'South', sales: 95 },
    ]);
  });

  it('handles quoted commas, quotes, and embedded newlines', () => {
    const rows = rowsOf('name,note,score\n"Acme, Inc.","said ""hello""\nagain",9.5');
    expect(rows).toEqual([
      { name: 'Acme, Inc.', note: 'said "hello"\nagain', score: 9.5 },
    ]);
  });

  it('preserves identifier-like values with leading zeroes', () => {
    expect(rowsOf('id,value\n00123,5\n00456,7')).toEqual([
      { id: '00123', value: 5 },
      { id: '00456', value: 7 },
    ]);
  });

  it('keeps mixed or non-lossless columns as strings while coercing consistent numeric columns', () => {
    expect(rowsOf('id,ratio,count\n1,0.5,2\n002,0.75,3')).toEqual([
      { id: '1', ratio: 0.5, count: 2 },
      { id: '002', ratio: 0.75, count: 3 },
    ]);
  });

  it('rejects malformed quoted fields', () => {
    expect(() => rowsOf('name,note\nAcme,"unterminated')).toThrow(TabularParseError);
  });

  it('reads gaps as null without turning the numbers around them into text', () => {
    expect(rowsOf('region,sales,country\nEast,,NA\nWest,NA,\nNorth,12,US')).toEqual([
      { region: 'East', sales: null, country: 'NA' },
      { region: 'West', sales: null, country: null },
      { region: 'North', sales: 12, country: 'US' },
    ]);
  });

  it('reads numbers the way spreadsheets write them', () => {
    expect(rowsOf('sales,price,rate,tiny,change\n"1,234",$1200.50,12%,1e-5,+3\n"12,000",($50),7.5%,.5,-1')).toEqual([
      { sales: 1234, price: 1200.5, rate: 0.12, tiny: 0.00001, change: 3 },
      { sales: 12000, price: -50, rate: 0.075, tiny: 0.5, change: -1 },
    ]);
  });

  it('keeps integers too long to be exact as text', () => {
    expect(rowsOf('id\n12345678901234567890')).toEqual([{ id: '12345678901234567890' }]);
  });

  it.each([
    ['semicolons with decimal commas', 'region;sales\nEast;1.234,5\nWest;900,25', [1234.5, 900.25]],
    ['a Markdown table', '| region | sales |\n|---|---:|\n| East | 1,200 |\n| West | 900 |', [1200, 900]],
    ['a byte-order mark and CRLF', '\uFEFFregion,sales\r\nEast,1\r\nWest,2\r\n', [1, 2]],
  ])('parses %s', (_, text, [east, west]) => {
    expect(rowsOf(text)).toEqual([{ region: 'East', sales: east }, { region: 'West', sales: west }]);
  });

  it('opens a quoted field only at its start', () => {
    expect(rowsOf('item, "size, mm"\n5" pipe, "12"')).toEqual([{ item: '5" pipe', 'size, mm': 12 }]);
  });

  it('names columns the header leaves blank or repeats, and says so', () => {
    const { rows, notes } = parseTable(',sales,sales\n0,5,6');
    expect(rows).toEqual([{ index: 0, sales: 5, sales_2: 6 }]);
    expect(notes).toHaveLength(2);
  });

  it('explains why a mostly numeric column is text', () => {
    expect(parseTable('sales\n1\n2\n3\nabout 5').notes[0]).toMatch(/"sales" is text because of "about 5"/);
    // A column of a few words has no numbers to speak of.
    expect(parseTable(`region\n${'North\nSouth\n'.repeat(30)}`).notes).toEqual([]);
  });

  it('points at the row whose cells do not line up with the header', () => {
    expect(() => rowsOf('city,sales\nParis,1\nWashington, DC,2')).toThrow(/Row 3 has 3 cells but the header has 2/);
  });

  it.each([
    ['records', '[{"a":1},{"a":2}]'],
    ['an object of columns', '{"a":[1,2]}'],
    ['a header row and value rows', '[["a"],[1],[2]]'],
    ['newline-delimited records', '{"a":1}\n{"a":2}'],
  ])('accepts JSON text holding %s', (_, text) => {
    expect(rowsOf(text)).toEqual([{ a: 1 }, { a: 2 }]);
  });
});
