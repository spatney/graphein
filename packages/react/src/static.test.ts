import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChartSpec } from 'graphein';
import { sameSpec } from './sameSpec';
import { StaticChart } from './static';

const spec: ChartSpec = {
  type: 'area',
  title: 'Sales <2024>',
  data: [{ m: 1, v: 3 }, { m: 2, v: 5 }],
  encoding: { x: { field: 'm' }, y: { field: 'v' } },
};

describe('<StaticChart>', () => {
  it('renders to markup on a server, with ids of its own', () => {
    const html = renderToStaticMarkup(
      createElement('main', null,
        createElement(StaticChart, { spec, width: 320, height: 200, className: 'chart' }),
        createElement(StaticChart, { spec, width: 320, height: 200 })),
    );
    expect(html).toContain('<div class="chart"><svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"');
    expect(html).toContain('Sales &lt;2024&gt;');
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('sameSpec', () => {
  it('compares what specs say, not which objects say it', () => {
    const copy = structuredClone(spec);
    expect(sameSpec(spec, copy)).toBe(true);
    expect(sameSpec(spec, { ...copy, title: 'Other' })).toBe(false);
    expect(sameSpec(spec, { ...copy, legend: undefined })).toBe(false);
    copy.data![1].v = 6;
    expect(sameSpec(spec, copy)).toBe(false);
    expect(sameSpec({ d: new Date(5) }, { d: new Date(5) })).toBe(true);
    expect(sameSpec({ d: new Date(5) }, { d: new Date(6) })).toBe(false);
    expect(sameSpec([1], { 0: 1 })).toBe(false);
  });
});
