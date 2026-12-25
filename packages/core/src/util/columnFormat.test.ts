import { describe, expect, it } from 'vitest';
import type { ChartSpec } from '../spec/types';
import { stressContext } from '../runtime/stress.context';
import { renderToContext } from '../runtime/headless';
import { alignedFormat, columnFormat } from './columnFormat';

function drawn(spec: ChartSpec): string[] {
  const { ctx } = stressContext(640, 400);
  const text: string[] = [];
  const fillText = ctx.fillText.bind(ctx);
  ctx.fillText = (value, x, y) => { text.push(value); fillText(value, x, y); };
  renderToContext({ marks: ctx, width: 640, height: 400 }, spec);
  return text;
}

describe('column formats', () => {
  it('groups quantities, but not years or identifiers', () => {
    const rows = [{ year: 2023, order_id: 10234, sales: 12345 }, { year: 2024, order_id: 10235, sales: 1000 }];
    expect(columnFormat(rows, 'sales')).toBe(',');
    expect(columnFormat(rows, 'sales', '$,.0f')).toBe('$,.0f');
    expect([columnFormat(rows, 'year'), columnFormat(rows, 'order_id')]).toEqual([undefined, undefined]);
    // Neither do their columns have a total.
    expect(drawn({ type: 'table', data: rows, totals: true })).toEqual(expect.arrayContaining(['2023', '10234', '12,345', 'Total', '13,345']));
    expect(drawn({ type: 'table', data: rows, totals: true })).not.toContain('4,047');
  });

  it.each<[string, number[], string]>([
    ['money', [914.7, 910, 906.47], ',.2f'],
    ['averages', [27.345678, 4.5], ',.2f'],
    ['exchange rates', [1.0845, 1.0851], ',.4f'],
    ['whole numbers', [1, 2000], ','],
    ['tiny numbers', [1e-7, 2e-7], ','],
  ])('gives %s the decimals they are worth', (_, values, format) => {
    expect(alignedFormat(values)).toBe(format);
  });

  it('lines up the decimals of table and matrix columns, but not those of a count', () => {
    const rows = [{ team: 'A', hours: 1234.5 }, { team: 'B', hours: 2 }];
    expect(drawn({ type: 'table', data: rows, columns: [{ field: 'team' }, { field: 'hours', total: 'count' }], totals: true }))
      .toEqual(['team', 'hours', 'A', '1,234.5', 'B', '2.0', 'Total', '2']);
    expect(drawn({ type: 'matrix', data: rows, rows: ['team'], values: [{ field: 'hours', op: 'mean' }] })).toEqual(expect.arrayContaining(['1,234.5', '2.0']));
  });

  it('rounds a total read at a glance, but not a number the spec states', () => {
    const rows = [{ v: 260000.04 }, { v: 750.03 }];
    expect(drawn({ type: 'kpi', data: rows, value: { field: 'v' } })).toContain('260,750');
    expect(drawn({ type: 'gauge', data: rows, value: { field: 'v' }, max: 300000 })).toContain('260,750');
    expect(drawn({ type: 'kpi', value: 260750.07 })).toContain('260,750.07');
  });

  it.each<[string, ChartSpec]>([
    ['kpi', { type: 'kpi', value: 1234567 }],
    ['gauge', { type: 'gauge', value: 1234567, max: 2000000 }],
    ['bullet', { type: 'bullet', value: 1234567, max: 2000000 }],
    ['sankey', { type: 'sankey', data: [{ a: 'x', b: 'y', v: 1234567 }], encoding: { source: { field: 'a' }, target: { field: 'b' }, value: { field: 'v' } } }],
    ['treemap', { type: 'treemap', data: [{ s: 'a', v: 1234567 }], encoding: { category: { field: 's' }, value: { field: 'v' } } }],
    ['matrix', { type: 'matrix', data: [{ s: 'a', v: 1234567 }], rows: ['s'], values: [{ field: 'v', op: 'sum' }] }],
    ['range', { type: 'range', data: [{ v: 5 }, { v: 1234567 }], field: 'v' }],
  ])('groups the numbers of a %s', (_, spec) => {
    expect(drawn(spec).join(' ')).toContain('1,234,567');
  });
});
