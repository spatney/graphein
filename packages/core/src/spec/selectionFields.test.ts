// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartSpec } from './types';
import { CHART_TYPES } from './types';
import { listChartTypes, starterSpec } from './templates';
import { isSelectable, isSlicerType, keyFields, publishedParams } from './selectionFields';
import type { SelectionValue } from './selection';
import { render } from '../runtime/render';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  restoreCanvasStub();
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

/** Everything clicking around a chart publishes. */
function clickedValues(spec: ChartSpec): SelectionValue[] {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const chart = render(host, {
    ...spec, dimensions: { width: 640, height: 400 }, params: [{ name: 'sel', select: { type: 'point', toggle: false } }],
  } as ChartSpec, { inspect: false, synchronous: true });
  const values: SelectionValue[] = [];
  chart.on('selectionchange', (_, value) => value && values.push(value));
  for (let x = 5; x < 640; x += 15) {
    for (let y = 5; y < 400; y += 15) chart.surface.root.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
  }
  for (const row of host.querySelectorAll('tbody tr')) row.lastElementChild?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  chart.destroy();
  host.remove();
  return values;
}

describe('selectionFields', () => {
  it.each(listChartTypes().map(({ type }) => type).filter((type) => !isSlicerType(type)))(
    '%s: clicks publish exactly the fields declared for the type', (type) => {
      const spec = starterSpec(type);
      const values = clickedValues(spec);
      const published = [...new Set(values.flatMap((value) => (value.kind === 'point' ? value.fields : [value.field])))];
      expect(values.length > 0).toBe(isSelectable({ type }));
      // A table's own default is every category column; wiring picks the first of them.
      if (type !== 'table') expect(keyFields(spec)).toEqual(expect.arrayContaining(published));
      else expect(published).toEqual(expect.arrayContaining(keyFields(spec)));
    },
  );

  const rows = Array.from({ length: 40 }, (_, i) => ({ day: new Date(2024, 0, 1 + i), n: i, g: 'abcd'[i % 4], v: (i * 7) % 11 }));
  const split = { x: { field: 'g' }, y: { field: 'v' } };
  const plain = { x: { field: 'n' }, y: { field: 'v' } };
  it.each<[string, object, string[]?]>([
    ['line over dates', { type: 'line', encoding: { x: { field: 'day' }, y: { field: 'v' } } }],
    ['line over categories', { type: 'line', encoding: split }],
    ['area along y', { type: 'area', encoding: plain }, ['v']],
    ['bar over numbers', { type: 'bar', encoding: plain }],
    ['bar along y', { type: 'bar', encoding: split }, ['v']],
    ['scatter', { type: 'scatter', encoding: plain }],
    ['box', { type: 'box', encoding: split }],
    ['combo with bars', { type: 'combo', encoding: { x: { field: 'n' } }, layers: [{ mark: 'bar', encoding: { y: { field: 'v' } } }, { mark: 'line', encoding: { y: { field: 'v' } } }] }],
    ['combo of lines', { type: 'combo', encoding: { x: { field: 'n' } }, layers: [{ mark: 'line', encoding: { y: { field: 'v' } } }] }],
    ['histogram', { type: 'histogram', encoding: { x: { field: 'v' } } }],
  ])('%s: a brush publishes the field and the shape declared for it', (_, spec, fields) => {
    const brushed = {
      ...spec, data: rows, dimensions: { width: 640, height: 400 }, animation: false, params: [{ name: 'brush', select: { type: 'interval', fields } }],
    } as ChartSpec;
    const host = document.createElement('div');
    const chart = render(host, brushed, { inspect: false, synchronous: true });
    const fire = (type: string, x: number, y: number): boolean =>
      chart.surface.root.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    fire('pointerdown', 120, 60);
    fire('pointermove', 300, 150);
    fire('pointermove', 460, 260);
    fire('pointerup', 460, 260);
    const value = chart.getSelection('brush') as { kind: string; field: string };
    expect(publishedParams(brushed)).toEqual([{ name: 'brush', fields: [value.field], partial: false, via: 'brush', kind: value.kind }]);
    chart.destroy();
  });

  it('covers every chart type except single values and slicers', () => {
    expect(CHART_TYPES.filter((type) => !isSelectable({ type }) && !isSlicerType(type)).sort()).toEqual(['bullet', 'gauge', 'kpi']);
  });

  it('keys a table by selectBy, else by its first category or date column', () => {
    const data = [{ id: 7, date: '2024-01-01', region: 'West', sales: 3 }];
    expect(keyFields({ type: 'table', data })).toEqual(['date']);
    expect(keyFields({ type: 'table', data, columns: [{ field: 'sales' }, { field: 'region' }, { field: 'date' }] })).toEqual(['region']);
    expect(keyFields({ type: 'table', data, selectBy: 'id' })).toEqual(['id']);
    // Only the transformed rows tell a measure from a category.
    const transform = [{ aggregate: [{ op: 'sum' as const, field: 'sales', as: 'total' }], groupby: ['region'] }];
    expect(keyFields({ type: 'table', transform, columns: [{ field: 'total' }, { field: 'region' }] }, data)).toEqual(['region']);
  });

  it('lists what slicers, clicks and interactive legends publish', () => {
    expect(publishedParams({ type: 'range', data: [], field: 'sales', param: 's' })).toMatchObject([{ name: 's', fields: ['sales'], via: 'slicer', kind: 'range' }]);
    const chart: ChartSpec = {
      type: 'line', data: [], legend: { interactive: true }, params: [{ name: 'pick', select: { type: 'point' } }],
      encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } },
    };
    expect(publishedParams(chart)).toMatchObject([
      { name: 'pick', fields: ['month', 'region'], via: 'click' }, { name: 'region', fields: ['region'], via: 'legend' },
    ]);
  });

  it('adds the panel to what a click in small multiples selects, which have no brush', () => {
    const rows = ['a', 'b'].flatMap((g) => ['x', 'y'].map((kind, i) => ({ g, kind, v: i + 2 })));
    const bars: ChartSpec = { type: 'bar', data: rows, encoding: { x: { field: 'kind' }, y: { field: 'v' } }, facet: { field: 'g' } };
    const values = clickedValues(bars);
    expect(keyFields(bars)).toEqual(['kind', 'g']);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) expect(value).toMatchObject({ kind: 'point', fields: ['kind', 'g'] });
    const brush = [{ name: 'range', select: { type: 'interval' as const } }];
    expect(publishedParams({ ...bars, params: brush })).toMatchObject([{ name: 'range', via: 'click' }]);
    expect(publishedParams({ ...bars, facet: undefined, params: brush })).toMatchObject([{ name: 'range', via: 'brush' }]);
  });
});
