import { describe, expect, it } from 'vitest';
import type { ChartSpec, Encoding } from './types';
import { encodingAggregate } from './encodingAggregate';
import { applyTransforms } from './transform';

const bar = (encoding: object, extra: object = {}): ChartSpec => ({ type: 'bar', data: [], encoding, ...extra }) as unknown as ChartSpec;
const encodingOf = (spec: ChartSpec): Encoding => (spec as { encoding: Encoding }).encoding;

describe('encodingAggregate', () => {
  it('groups by every channel that does not aggregate, and by the facet', () => {
    const spec = bar(
      { x: { field: 'region' }, y: { field: 'sales', aggregate: 'sum' }, series: { field: 'channel' } },
      { facet: { field: 'year' } },
    );
    const { steps, spec: grouped } = encodingAggregate(spec)!;
    expect(steps).toEqual([{ groupby: ['region', 'channel', 'year'], aggregate: [{ op: 'sum', field: 'sales', as: 'sales' }] }]);
    expect(encodingOf(grouped).y).toEqual({ field: 'sales', type: 'quantitative' });
    expect(encodingOf(spec).y).toHaveProperty('aggregate');
  });

  it('counts a column it also groups by', () => {
    const { steps, spec } = encodingAggregate(bar({ x: { field: 'region' }, y: { field: 'region', aggregate: 'count' } }))!;
    const rows = applyTransforms(steps, [{ region: 'N' }, { region: 'S' }, { region: 'N' }]);
    const { field, title } = encodingOf(spec).y!;
    expect(rows.map((row) => [row.region, row[field]])).toEqual([['N', 2], ['S', 1]]);
    expect(title).toBe('Count');
  });

  it('keeps measures of one column apart and shares equal ones', () => {
    const encoding = { x: { field: 't' }, y: { field: 'v', aggregate: 'mean' }, yMin: { field: 'v', aggregate: 'min' }, yMax: { field: 'v', aggregate: 'max' }, label: { field: 'v', aggregate: 'max' } };
    const { steps, spec } = encodingAggregate(bar(encoding))!;
    expect(steps[0]).toHaveProperty('aggregate', [{ op: 'mean', field: 'v', as: 'v' }, { op: 'min', field: 'v', as: 'min_v' }, { op: 'max', field: 'v', as: 'max_v' }]);
    expect(encodingOf(spec).label!.field).toBe('max_v');
    expect(encodingOf(spec).y!.title).toBe('Average v');
  });

  it('groups combo layers together only when all of them aggregate', () => {
    const layer = (mark: string, y: object) => ({ mark, encoding: { y } });
    const combo = (layers: object[]) => ({ type: 'combo', data: [], encoding: { x: { field: 'm' } }, layers }) as unknown as ChartSpec;
    const both = encodingAggregate(combo([layer('bar', { field: 'sales', aggregate: 'sum' }), layer('line', { field: 'price', aggregate: 'mean' })]))!;
    expect(both.steps).toEqual([{ groupby: ['m'], aggregate: [{ op: 'sum', field: 'sales', as: 'sales' }, { op: 'mean', field: 'price', as: 'price' }] }]);
    expect(encodingAggregate(combo([layer('bar', { field: 'sales', aggregate: 'sum' }), layer('line', { field: 'price' })]))).toBeNull();
  });

  it('averages a calendar by day and a hierarchy by leaf', () => {
    const rows = ['T08:00', 'T20:00'].map((time, i) => ({ at: `2024-03-01${time}`, v: 10 + i * 4, a: 'x', b: 'y' }));
    const calendar = encodingAggregate({ type: 'calendarHeatmap', data: rows, encoding: { date: { field: 'at' }, color: { field: 'v', aggregate: 'mean' } } })!;
    expect(applyTransforms(calendar.steps, rows)).toEqual([{ at: new Date(2024, 2, 1), v: 12 }]);
    const rings = encodingAggregate({ type: 'sunburst', data: rows, levels: ['a', 'b'], encoding: { value: { field: 'v', aggregate: 'max' } } })!;
    expect(applyTransforms(rings.steps, rows)).toEqual([{ a: 'x', b: 'y', v: 14 }]);
  });

  it('leaves alone specs that do not ask, and charts that need every row', () => {
    expect(encodingAggregate(bar({ x: { field: 'a' }, y: { field: 'b' } }))).toBeNull();
    expect(encodingAggregate({ type: 'pie', encoding: { theta: { field: 'v', aggregate: 'sum' }, color: { field: 'c' } } } as ChartSpec)).toBeNull();
    expect(encodingAggregate({ type: 'box', encoding: { x: { field: 'c' }, y: { field: 'v', aggregate: 'mean' } } } as ChartSpec)).toBeNull();
  });
});
