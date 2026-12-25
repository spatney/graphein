// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { summarize } from '../analyze/summarize';
import { createSelectionStore } from '../interaction/store';
import type { ChartSpec } from '../spec/types';
import { repairSpec, validateSpec } from '../spec';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { renderToSVG } from './export';
import { render, type ChartInstance, type RenderOptions } from './render';

beforeAll(() => { installCanvasStub({ measure: (text) => text.length * 6 }); });
afterAll(() => { restoreCanvasStub(); });
const charts: ChartInstance[] = [];
afterEach(() => { charts.splice(0).forEach((chart) => chart.destroy()); });

/** Three orders a month in each region: 10, 20, 30 in the North and ten times that in the South. */
const orders = ['North', 'South'].flatMap((region, r) => ['Jan', 'Feb'].flatMap((month) =>
  [10, 20, 30].map((sales, i) => ({ region, month, sales: sales * (r ? 10 : 1), rep: ['Ada', 'Bo', 'Cy'][i] }))));
const bars = (y: object, extra: object = {}): ChartSpec => ({
  type: 'bar', data: orders, dimensions: { width: 600, height: 300 }, animation: false, encoding: { x: { field: 'region' }, y }, ...extra,
}) as ChartSpec;

function mount(spec: ChartSpec, options?: RenderOptions): ChartInstance {
  const chart = render(document.createElement('div'), spec, { synchronous: true, ...options });
  charts.push(chart);
  return chart;
}
const csv = (chart: ChartInstance): string[] => chart.toCSV().trim().split(/\r?\n/);

describe('aggregate on an encoding', () => {
  it('draws one mark per group, live and headless, and says so', () => {
    const spec = bars({ field: 'sales', aggregate: 'sum' }, { labels: true });
    const chart = mount(spec);
    expect(csv(chart)).toEqual(['region,sales', 'North,120', 'South,1200']);
    expect(chart.report().markCount).toBe(2);
    expect(chart.report().summary).toContain('1,200');
    expect(summarize(spec)).toBe(chart.report().summary);
    const { svg, report } = renderToSVG(spec);
    expect(report.markCount).toBe(2);
    expect(svg).toContain('1,200');
  });

  it('does not add up averages in its summary', () => {
    const spec = bars({ field: 'sales', aggregate: 'mean' });
    const text = 'South is the largest at 200, North the smallest at 20.';
    expect([summarize(spec), mount(spec).report().summary, renderToSVG(spec).report.summary]).toEqual([text, text, text]);
  });

  it('combines what filters leave, whichever column they read', () => {
    const store = createSelectionStore();
    const chart = mount(bars({ field: 'sales', aggregate: 'mean' }, { filter: [{ param: 'rep' }, { field: 'month', equals: 'Jan' }] }), { store });
    expect(csv(chart).slice(1)).toEqual(['North,20', 'South,200']);
    store.set('rep', { kind: 'set', field: 'rep', values: ['Cy'] });
    expect(csv(chart).slice(1)).toEqual(['North,30', 'South,300']);
  });

  it('lets a click select by a column only the rows behind the mark have', () => {
    const chart = mount(bars({ field: 'sales', aggregate: 'max' }, { params: [{ name: 'who', select: { type: 'point', fields: ['rep'] } }] }));
    chart.surface.root.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 450, clientY: 200 }));
    expect(chart.getSelection('who')).toEqual({ kind: 'point', fields: ['rep'], tuples: [['Ada'], ['Bo'], ['Cy']] });
  });

  it('regroups when the spec asks for something else, or its rows were edited in place', () => {
    const data = orders.map((row) => ({ ...row }));
    const chart = mount(bars({ field: 'sales', aggregate: 'sum' }, { data }));
    chart.update(bars({ field: 'sales', aggregate: 'count' }, { data }));
    expect(csv(chart).slice(1)).toEqual(['North,6', 'South,6']);
    data.pop();
    chart.update(bars({ field: 'sales', aggregate: 'count' }, { data }));
    expect(csv(chart).slice(1)).toEqual(['North,6', 'South,5']);
  });

  it('fixes a bare count and says when an aggregate cannot apply', () => {
    const { spec, remaining } = repairSpec(bars({ aggregate: 'count' }));
    expect(remaining).toEqual([]);
    expect((spec as { encoding: object }).encoding).toMatchObject({ y: { field: 'region', aggregate: 'count' } });
    expect(csv(mount(spec as ChartSpec))).toEqual(['region,count_region', 'North,6', 'South,6']);
    const rules = (s: ChartSpec): Array<string | undefined> => validateSpec(s).warnings.map(({ rule }) => rule);
    expect(rules(bars({ field: 'sales', aggregate: 'sum' }))).not.toContain('aggregate-ignored');
    expect(rules({ ...bars({ field: 'sales', aggregate: 'sum' }), type: 'box' } as ChartSpec)).toContain('aggregate-ignored');
    const layers = [{ mark: 'bar', encoding: { y: { field: 'sales', aggregate: 'sum' } } }, { mark: 'line', encoding: { y: { field: 'sales' } } }];
    expect(rules({ type: 'combo', data: orders, encoding: { x: { field: 'month' } }, layers } as ChartSpec)).toContain('aggregate-ignored');
  });
});
