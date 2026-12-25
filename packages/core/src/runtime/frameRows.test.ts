import { describe, expect, it } from 'vitest';
import type { ChartSpec } from '../spec/types';
import type { SelectionValue } from '../spec/selection';
import { createSelectionStore } from '../interaction/store';
import { RowPipeline } from './frameRows';

const rows = [
  { date: '2024-01-05', month: 'Jan', region: 'West', sales: 10 },
  { date: '2024-01-20', month: 'Jan', region: 'East', sales: 5 },
  { date: '2024-02-10', month: 'Feb', region: 'East', sales: 7 },
  { date: '2024-03-01', month: 'Mar', region: 'East', sales: 2 },
  { date: '2024-03-02', month: 'Mar', region: 'West', sales: 4 },
];
const totals = [{ aggregate: [{ op: 'sum' as const, field: 'sales', as: 'total' }], groupby: ['month'] }];
const bar = (over: Partial<ChartSpec> = {}): ChartSpec => ({
  type: 'bar', data: rows, transform: totals, encoding: { x: { field: 'month' }, y: { field: 'total' } }, ...over,
} as ChartSpec);

function resolve(spec: ChartSpec, params: Record<string, SelectionValue> = {}) {
  return new RowPipeline().resolve(spec, createSelectionStore(params));
}
const west: SelectionValue = { kind: 'set', field: 'region', values: ['West'] };

describe('RowPipeline', () => {
  it('re-aggregates the rows a selection leaves, keeping the unfiltered group order', () => {
    const { rows: drawn, base } = resolve(bar({ filter: [{ param: 'region' }] }), { region: west });
    expect(drawn).toEqual([{ month: 'Jan', total: 10 }, { month: 'Mar', total: 4 }]);
    // Colors keep coming from every group.
    expect(base.map((row) => row.month)).toEqual(['Jan', 'Feb', 'Mar']);
    const shuffled = bar({ data: [rows[0], rows[2], rows[4], rows[1], rows[3]], filter: [{ param: 'region' }] });
    const early: SelectionValue = { kind: 'set', field: 'date', values: ['2024-03-01', '2024-01-20'] };
    expect(resolve(shuffled, { region: early }).rows.map((row) => row.month)).toEqual(['Jan', 'Mar']);
  });

  it('applies literals, and params on derived columns, to the transformed rows', () => {
    const big: SelectionValue = { kind: 'range', field: 'total', min: 7 };
    expect(resolve(bar({ filter: [{ param: 'big' }] }), { big }).rows.map((row) => row.month)).toEqual(['Jan', 'Feb']);
    expect(resolve(bar({ filter: [{ field: 'total', range: [0, 7] }] })).rows.map((row) => row.month)).toEqual(['Feb', 'Mar']);
  });

  it('matches a clicked mark against the value the transform wrote, not the raw one', () => {
    const spec = bar({
      transform: [{ timeUnit: 'month', field: 'date', as: 'date' }, { ...totals[0], groupby: ['date'] }],
      filter: [{ param: 'pick' }],
    });
    const pick: SelectionValue = { kind: 'point', fields: ['date'], tuples: [[new Date(2024, 0, 1)]] };
    expect(resolve(spec, { pick }).rows).toEqual([{ date: new Date(2024, 0, 1), total: 15 }]);
  });

  it('lets selections see the numbers and dates a leading parse step reads', () => {
    const data = [{ day: '05/01/2024', price: '$900' }, { day: '15/01/2024', price: '$1,200' }, { day: '25/01/2024', price: '$1,500' }];
    const spec = bar({
      data, transform: [{ parse: { price: 'number', day: 'dayFirst' } }, { aggregate: [{ op: 'sum', field: 'price', as: 'total' }] }],
      filter: [{ param: 'price' }, { param: 'day' }],
    });
    expect(resolve(spec, { price: { kind: 'range', field: 'price', min: 1000 } }).rows).toEqual([{ total: 2700 }]);
    expect(resolve(spec, { day: { kind: 'range', field: 'day', min: '2024-01-02', max: '2024-01-15' } }).rows).toEqual([{ total: 2100 }]);
  });

  it('never filters a chart by its own legend, or a slicer by its own value', () => {
    const legend = bar({
      transform: undefined, legend: { interactive: true }, filter: [{ param: 'region' }],
      encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } },
    } as Partial<ChartSpec>);
    expect(resolve(legend, { region: west }).rows).toHaveLength(rows.length);
    const slicer: ChartSpec = { type: 'dropdown', field: 'region', data: rows, cascade: true, filter: [{ param: 'region' }, { param: 'month' }] };
    const month: SelectionValue = { kind: 'set', field: 'month', values: ['Jan'] };
    expect(resolve(slicer, { region: west, month }).rows.map((row) => row.region)).toEqual(['West', 'East']);
  });

  it('returns the same rows until the selection changes or an update invalidates them', () => {
    const store = createSelectionStore({ region: west });
    const pipeline = new RowPipeline();
    const spec = bar({ transform: undefined, filter: [{ param: 'region' }, { field: 'sales', range: [0, 100] }] });
    const first = pipeline.resolve(spec, store).rows;
    expect(pipeline.resolve(spec, store).rows).toBe(first);
    store.set('region', null);
    expect(pipeline.resolve(spec, store).rows).toHaveLength(rows.length);
    store.set('region', west);
    const again = pipeline.resolve(spec, store).rows;
    pipeline.invalidate();
    expect(pipeline.resolve(spec, store).rows).not.toBe(again);
  });

  it('draws no rows while a param declared empty: none is empty', () => {
    const store = createSelectionStore();
    store.define!('region', { type: 'point', empty: 'none' });
    const spec = bar({ transform: undefined, filter: [{ param: 'region' }] });
    expect(new RowPipeline().resolve(spec, store).rows).toEqual([]);
    store.set('region', west);
    expect(new RowPipeline().resolve(spec, store).rows).toHaveLength(2);
  });
});
