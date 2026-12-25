// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listChartTypes, starterSpec } from '../spec/templates';
import type { ChartSpec } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { renderToSVG, toCSV } from './export';
import { renderDashboard } from './dashboard';
import { render } from './render';

beforeAll(() => { installCanvasStub({ measure: (text) => text.length * 6 }); });
afterAll(() => { restoreCanvasStub(); });

const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');

describe('renderToSVG', () => {
  it.each(listChartTypes().map(({ type }) => type))('writes a well-formed %s', (type) => {
    const { svg, report } = renderToSVG(starterSpec(type), { width: 480, height: 300 });
    const root = parse(svg).documentElement;
    expect(root.nodeName).toBe('svg');
    expect(root.getAttribute('viewBox')).toBe('0 0 480 300');
    expect(svg).not.toMatch(/NaN|undefined|Infinity/);
    expect(root.querySelectorAll('text, rect, path, circle').length).toBeGreaterThan(1);
    expect(report.type).toBe(type);
  });

  it('names and describes itself for assistive technology', () => {
    const root = parse(renderToSVG({ ...starterSpec('bar'), title: 'Sales & costs' } as ChartSpec).svg).documentElement;
    expect(root.querySelector('title')?.textContent).toBe('Sales & costs');
    expect(root.querySelector('desc')?.textContent).toMatch(/\w{3}/);
  });

  it('has a name without a title, which is not shown as a tooltip', () => {
    const { title: _title, ...untitled } = starterSpec('bar') as ChartSpec & { title?: string };
    const root = parse(renderToSVG(untitled as ChartSpec).svg).documentElement;
    expect(root.getAttribute('aria-label')).toMatch(/^Bar chart/);
    expect(root.querySelector('title')).toBeNull();
  });

  it.each(['pie', 'dumbbell', 'radar', 'gantt', 'sunburst', 'candlestick', 'radialBar', 'network', 'choropleth', 'heatmap'] as const)('titles the legend of a %s', (type) => {
    const spec = { ...starterSpec(type), legend: { show: true, title: 'What it is' } } as ChartSpec;
    expect(renderToSVG(spec, { width: 640, height: 420 }).svg).toContain('>What it is<');
  });

  it('sizes itself from the spec and keeps ids apart on request', () => {
    const spec = { ...starterSpec('area'), dimensions: { width: 320, height: 200 } } as ChartSpec;
    const { svg } = renderToSVG(spec, { idPrefix: 'first' });
    expect(parse(svg).documentElement.getAttribute('width')).toBe('320');
    expect(svg).toContain('id="first-1"');
    expect(() => renderToSVG(spec, { width: 0 })).toThrow(RangeError);
  });

  it('gives a page the room its views need', () => {
    const kpi = (id: string) => ({ id, w: 12, h: 4, spec: { type: 'kpi', value: 1 } });
    const page = { type: 'dashboard', views: ['a', 'b', 'c'].map(kpi) } as never;
    const { report } = renderToSVG(page);
    expect(report.size.width).toBe(1200);
    expect(report.diagnostics).toEqual([]);
    expect(renderToSVG(page, { height: 300 }).report.diagnostics.map(({ code }) => code)).toContain('view-clipped');
  });

  it('draws a dashboard as one document', () => {
    const view = (id: string) => ({ id, spec: starterSpec('bar'), w: 6, h: 2 });
    const { svg, report } = renderToSVG({ type: 'dashboard', views: [view('a'), view('b')] } as never, { width: 800, height: 400 });
    expect(parse(svg).documentElement.nodeName).toBe('svg');
    expect(Object.keys(report.views)).toHaveLength(2);
  });
});

describe('a live chart', () => {
  const spec: ChartSpec = {
    type: 'bar',
    dimensions: { width: 400, height: 260 },
    data: [{ region: 'North', v: 5 }, { region: 'South', v: 8 }],
    encoding: { x: { field: 'region' }, y: { field: 'v' } },
    params: [{ name: 'pick', select: { type: 'point' }, value: { kind: 'set', field: 'region', values: ['North'] } }],
    filter: [{ param: 'pick' }],
    animation: false,
  };

  it('exports what is on screen without disturbing it', () => {
    const host = document.createElement('div');
    const chart = render(host, spec);
    expect(chart.toCSV()).toBe('region,v\r\nNorth,5\r\n');
    expect(chart.toSVG()).not.toContain('>South<');
    // Clearing the initial selection sticks: exporting must not seed it again.
    chart.clearSelection();
    expect(chart.toSVG()).toContain('>South<');
    expect(chart.getSelection('pick')).toBeNull();
    expect(chart.toCSV()).toContain('South,8');
    expect(parse(chart.toSVG({ width: 200 })).documentElement.getAttribute('width')).toBe('200');
    chart.destroy();
  });
});

describe('toCSV', () => {
  it('quotes only what needs it and covers every field', () => {
    const rows = [
      { name: 'Plain', note: 'a, b' },
      { name: 'Quote "x"', when: new Date(Date.UTC(2024, 0, 2)), note: null },
      { name: ' padded', tags: ['a', 1], note: 'two\nlines' },
    ];
    expect(toCSV(rows)).toBe(
      'name,note,when,tags\r\n' +
      'Plain,"a, b",,\r\n' +
      '"Quote ""x""",,2024-01-02T00:00:00.000Z,\r\n' +
      '" padded","two\nlines",,"[""a"",1]"\r\n',
    );
    expect(toCSV(rows, ['name']).split('\r\n')).toHaveLength(5);
    expect(toCSV([])).toBe('\r\n');
  });
});

describe('a live dashboard as a picture', () => {
  const rows = [{ region: 'West', sales: 30 }, { region: 'East', sales: 12 }];
  const mount = () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 700 });
    return renderDashboard(host, {
      type: 'dashboard', title: 'Sales', data: rows, layout: { cols: 12, rowHeight: 90 },
      params: [{ name: 'region', select: { type: 'point' }, value: { kind: 'set', field: 'region', values: ['East'] } }],
      views: [
        { id: 'total', w: 12, h: 3, title: 'Total', spec: { type: 'kpi', value: { field: 'sales' }, filter: [{ param: 'region' }] } },
        { id: 'bars', w: 12, h: 4, title: 'By region', spec: { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' } } } },
      ],
    }, { synchronous: true, inspect: false });
  };

  it('shows every view with the current selections, not the initial ones', () => {
    const dashboard = mount();
    const height = (svg: string): number => Number(parse(svg).documentElement.getAttribute('height'));
    const seeded = dashboard.toSVG();
    // Two views of 90px rows, a header and gaps: taller than the default picture.
    expect(height(seeded)).toBeGreaterThan(660);
    for (const text of ['>Sales<', '>Total<', '>By region<', '>12<']) expect(seeded).toContain(text);
    dashboard.clearSelection('region');
    expect(dashboard.toSVG()).toContain('>42<');
    expect(height(dashboard.toSVG({ width: 500, height: 300 }))).toBe(300);
    dashboard.destroy();
  });
});
