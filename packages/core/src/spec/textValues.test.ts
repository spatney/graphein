import { describe, expect, it } from 'vitest';
import type { Datum } from '../types';
import { repairSpec } from './repair';
import { validateSpec } from './validate';

const prices = [{ m: 'Jan', v: '$1,200' }, { m: 'Feb', v: '$1,450.50' }, { m: 'Mar', v: '$980' }];
const bar = (data: Datum[], over: object = {}) => ({ type: 'bar', data, encoding: { x: { field: 'm' }, y: { field: 'v' } }, ...over });

function repaired(spec: unknown): Record<string, any> {
  const before = JSON.stringify(spec);
  const result = repairSpec(spec, { level: 'data' });
  expect(JSON.stringify(spec)).toBe(before);
  // The repair leaves nothing to say about these columns.
  expect(validateSpec(result.spec)).toMatchObject({ valid: true, warnings: [] });
  return result.spec as Record<string, any>;
}

describe('numbers and dates written as text', () => {
  it('are reported with the step that reads them, which only a data repair applies', () => {
    const { valid, warnings } = validateSpec(bar(prices));
    expect(valid).toBe(true);
    expect(warnings).toEqual([expect.objectContaining({
      path: 'encoding.y.field', rule: 'data-text-values', fixLevel: 'data', message: expect.stringContaining('"$1,200"'),
      fix: [{ op: 'add', path: '/transform', value: [{ parse: { v: 'number' } }] }, { op: 'add', path: '/encoding/y/format', value: '$,.2f' }],
    })]);
    expect(repairSpec(bar(prices)).applied).toEqual([]);
    expect(repaired(bar(prices))).toMatchObject({ transform: [{ parse: { v: 'number' } }], encoding: { y: { format: '$,.2f' } } });
  });

  it('are read before anything calculates with them, once', () => {
    const total = { aggregate: [{ op: 'sum', field: 'v', as: 'total' }], groupby: ['m'] };
    const summed = repaired(bar(prices, { transform: [total], encoding: { x: { field: 'm' }, y: { field: 'total' } } }));
    expect(summed.transform).toEqual([{ parse: { v: 'number' } }, total]);
    const filtered = repaired(bar(prices, { transform: [{ filter: { field: 'v', gt: 1000 } }] }));
    expect(filtered.transform[0]).toEqual({ parse: { v: 'number' } });
    const two = repaired({ type: 'scatter', data: [{ a: '$1', b: '5%' }, { a: '$2', b: '8%' }], encoding: { x: { field: 'a' }, y: { field: 'b' } } });
    expect(two.transform).toEqual([{ parse: { a: 'number', b: 'number' } }]);
    const joined = repaired(bar(prices, { transform: [{ parse: { m: 'date' } }], encoding: { x: { field: 'm', type: 'nominal' }, y: { field: 'v' } } }));
    expect(joined.transform).toEqual([{ parse: { m: 'date', v: 'number' } }]);
  });

  it('are read by the page when views share its rows', () => {
    const page = repaired({
      type: 'dashboard', data: [{ d: '15/01/2024', v: '$5' }, { d: '16/01/2024', v: '$7' }],
      views: [
        { id: 'a', spec: { type: 'line', encoding: { x: { field: 'd', type: 'temporal' }, y: { field: 'v' } } } },
        { id: 'b', spec: { type: 'kpi', value: { field: 'v' } } },
        { id: 'c', spec: bar(prices) },
      ],
    });
    expect(page.transform).toEqual([{ parse: { d: 'dayFirst', v: 'number' } }]);
    expect(page.views[0].spec).not.toHaveProperty('transform');
    expect(page.views[1].spec.format).toBe('$,.0f');
    expect(page.views[2].spec.transform).toEqual([{ parse: { v: 'number' } }]);
  });

  it('includes Unix time', () => {
    const line = (data: Datum[]) => ({ type: 'line', data, encoding: { x: { field: 'created_at' }, y: { field: 'v' } } });
    const seconds = repaired(line([{ created_at: 1704067200, v: 1 }, { created_at: 1704153600, v: 2 }]));
    expect(seconds).toMatchObject({ transform: [{ parse: { created_at: 'date' } }], encoding: { x: { type: 'temporal' } } });
    expect(repaired(line([{ created_at: 1704067200000, v: 1 }, { created_at: 1704153600000, v: 2 }]))).not.toHaveProperty('transform');
  });

  it('are left to the caller when part of a column stays text', () => {
    const { warnings } = validateSpec(bar([{ m: 'a', v: '900 MB' }, { m: 'b', v: '2 GB' }], { transform: [{ parse: { v: 'number' } }] }));
    expect(warnings).toEqual([expect.objectContaining({ rule: 'data-invalid-values', requiresDecision: true, message: expect.stringContaining('("2 GB")') })]);
    expect(warnings[0]).not.toHaveProperty('fix');
    // Names on a line chart are names.
    expect(validateSpec({ type: 'line', data: [{ m: 'North', v: 1 }, { m: 'South', v: 2 }], encoding: { x: { field: 'm' }, y: { field: 'v' } } }).warnings).toEqual([]);
  });
});

describe('parse steps', () => {
  it('correct a kind or a column that is close to a real one', () => {
    const spec = repaired(bar(prices, { transform: [{ parse: { V: 'currency' } }], encoding: { x: { field: 'm' }, y: { field: 'v', format: '$,.0f' } } }));
    expect(spec.transform).toEqual([{ parse: { v: 'number' } }]);
    expect(validateSpec(bar(prices, { transform: [{ parse: ['v'] }] })).errors[0].path).toBe('transform[0].parse');
  });
});

it('says when a transform leaves nothing to draw', () => {
  const { warnings } = validateSpec(bar([{ m: 'a', v: 1 }], { transform: [{ filter: { field: 'v', gt: 5 } }] }));
  expect(warnings).toEqual([expect.objectContaining({ path: 'transform', rule: 'transform-leaves-nothing' })]);
});
