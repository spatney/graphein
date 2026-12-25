import { describe, expect, it } from 'vitest';
import { parseInlineData } from './tabular.js';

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

  it('parses lookup tables but never the rows themselves', () => {
    const rows = [{ data: 'a,b', when: new Date(0) }];
    const spec = parseInlineData({ data: rows, transform: [{ lookup: 'data', from: { data: 'key,name\na,Ada', key: 'key', fields: ['name'] } }] }) as {
      data: unknown; transform: { from: { data: unknown } }[];
    };
    expect(spec.data).toBe(rows);
    expect(spec.transform[0].from.data).toEqual([{ key: 'a', name: 'Ada' }]);
  });
});
