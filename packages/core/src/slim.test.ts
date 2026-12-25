// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHART_TYPES } from './spec/types';
import { starterSpec } from './spec/templates';
import { installCanvasStub, restoreCanvasStub } from './test/canvasStub';
import * as slim from './slim';

beforeAll(() => { installCanvasStub({ measure: (text) => text.length * 6 }); });
afterAll(() => { restoreCanvasStub(); });
const still = { synchronous: true, inspect: false } as const;

describe('graphein/slim', () => {
  it('offers a renderer for every chart type', () => {
    const { createRender: _render, createRenderDashboard: _dashboard, ...renderers } = slim;
    expect(Object.entries(renderers).map(([name, { type }]) => [name, type]).sort()).toEqual(CHART_TYPES.map((type) => [type, type]).sort());
  });

  it('draws the types it was given, facets and exports included, and says what it lacks', () => {
    const render = slim.createRender([slim.bar]);
    const chart = render(document.createElement('div'), { ...starterSpec('bar'), animation: false }, still);
    expect(chart.report()).toMatchObject({ ok: true, type: 'bar' });
    expect(chart.toSVG()).toContain('<svg');
    chart.update({
      type: 'bar', data: [{ g: 'a', x: 'p', v: 1 }, { g: 'b', x: 'p', v: 2 }], animation: false,
      encoding: { x: { field: 'x' }, y: { field: 'v' } }, facet: { field: 'g' },
    });
    expect(chart.report()).toMatchObject({ ok: true, markCount: 2 });
    for (const type of ['pie', 'line'] as const) {
      chart.update({ ...starterSpec(type), animation: false });
      expect(chart.report().diagnostics).toMatchObject([{ code: 'chart-type-unavailable', message: `“${type}” is not among the chart types this page loads.` }]);
    }
    chart.destroy();
  });

  it('draws dashboards of the types it was given', () => {
    const dashboard = slim.createRenderDashboard([slim.kpi, slim.dropdown])(document.createElement('div'), {
      type: 'dashboard', data: [{ region: 'West', sales: 3 }],
      views: [
        { id: 'region', spec: { type: 'dropdown', field: 'region' } },
        { id: 'total', spec: { type: 'kpi', value: { field: 'sales' } } },
      ],
    }, still);
    expect(dashboard.report().views.map(({ report }) => report?.markCount)).toEqual([expect.any(Number), 1]);
    dashboard.destroy();
  });
});
