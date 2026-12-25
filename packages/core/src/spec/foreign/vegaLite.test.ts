import { describe, expect, it } from 'vitest';
import { translateSpec } from './index';

const sales = [
  { date: '2024-01-15', region: 'North', product: 'A', sales: 40, cost: 20 },
  { date: '2024-01-20', region: 'South', product: 'B', sales: 70, cost: 30 },
  { date: '2024-02-10', region: 'North', product: 'B', sales: 55, cost: 25 },
  { date: '2024-02-11', region: 'South', product: 'A', sales: 30, cost: 10 },
];
const data = { values: sales };
const nominal = (field: string, more: object = {}): object => ({ field, type: 'nominal', ...more });
const amount = (field: string, more: object = {}): object => ({ field, type: 'quantitative', ...more });
const day = { field: 'date', type: 'temporal' };

/** Input, the whole expected spec, and what is reported as lost. */
type Case = [name: string, input: object, expected: object, dropped?: string[]];

const marks: Case[] = [
  ['a bar chart of totals, in the order of their names', {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json', data: { values: [{ a: 'B', v: 2 }, { a: 'A', v: 1 }] }, mark: 'bar', encoding: { x: nominal('a'), y: amount('v', { aggregate: 'sum', title: 'Total' }) },
  }, {
    type: 'bar', data: [{ a: 'B', v: 2 }, { a: 'A', v: 1 }], transform: [{ sort: { field: 'a' } }], encoding: { x: { field: 'a' }, y: { field: 'v', aggregate: 'sum', title: 'Total' } },
  }],
  ['bars on their side, by value', {
    data, mark: { type: 'bar', color: '#4c78a8', cornerRadius: 3 }, encoding: { y: nominal('region', { sort: '-x', title: null }), x: amount('sales', { aggregate: 'mean', axis: { format: '$,.0f', grid: false } }) },
  }, {
    type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales', aggregate: 'mean', format: '$,.0f' } }, orientation: 'horizontal', sort: 'descending', palette: ['#4c78a8'], cornerRadius: 3, axes: { y: { grid: false } },
  }],
  ['colored bars, which stack there by default', {
    data, mark: 'bar', encoding: { x: { field: 'date', timeUnit: 'yearmonth' }, y: amount('sales', { aggregate: 'sum' }), color: nominal('region', { scale: { range: ['#111111', '#222222'] }, legend: { title: 'Region', orient: 'bottom' } }) },
  }, {
    type: 'bar', data: sales, transform: [{ timeUnit: 'month', field: 'date', as: 'month' }], encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales', aggregate: 'sum' }, series: { field: 'region' } }, stack: true,
    palette: ['#111111', '#222222'], legend: { position: 'bottom', title: 'Region' },
  }],
  ['shares of a whole', {
    data, mark: 'bar', encoding: { x: nominal('region'), y: amount('sales', { aggregate: 'sum', stack: 'normalize' }), color: nominal('product') },
  }, {
    type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales', aggregate: 'sum' }, series: { field: 'product' } }, stack: 'normalize',
  }],
  ['bars side by side', {
    data, mark: 'bar', encoding: { x: nominal('region'), xOffset: { field: 'product' }, y: amount('sales'), color: nominal('product') },
  }, { type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales' }, series: { field: 'product' } } }],
  ['a count, over a column that is always filled in', {
    data, mark: 'bar', encoding: { x: nominal('region', { sort: ['South'] }), y: { aggregate: 'count' } },
  }, { type: 'bar', data: sales, encoding: { x: { field: 'region', scale: { domain: ['South', 'North'] } }, y: { field: 'region', aggregate: 'count' } } }],
  ['a histogram', {
    data, mark: 'bar', encoding: { x: amount('sales', { bin: { maxbins: 20 } }), y: { aggregate: 'count', title: 'Orders' } },
  }, { type: 'histogram', data: sales, encoding: { x: { field: 'sales', title: 'sales' } }, bin: { maxbins: 20 }, axes: { y: { title: 'Orders' } } }],
  ['a unit that comes around again, unlike one along a time axis', {
    data, mark: 'line', encoding: { x: { field: 'date', timeUnit: 'month' }, y: amount('sales', { aggregate: 'average' }), color: nominal('region') },
  }, {
    type: 'line', data: sales, transform: [{ timeUnit: 'monthName', field: 'date', as: 'month' }], encoding: { x: { field: 'month' }, y: { field: 'sales', aggregate: 'mean' }, series: { field: 'region' } },
  }],
  ['lines with points, limits and a tooltip', {
    data, title: { text: 'Sales', subtitle: 'by region' }, width: 400, height: 200, mark: { type: 'line', point: true, interpolate: 'monotone' },
    encoding: { x: { ...day, axis: { format: '%b %d', tickCount: 3 } }, y: amount('sales', { scale: { domain: [0, 100] } }), color: nominal('region'), tooltip: [day] },
  }, {
    type: 'line', title: { text: 'Sales', subtitle: 'by region' }, data: sales, encoding: { x: { field: 'date', type: 'temporal', format: '%b %d' }, y: { field: 'sales', scale: { domain: [0, 100] } }, series: { field: 'region' } },
    curve: 'monotone', points: true, axes: { x: { ticks: 3 } }, dimensions: { width: 400, height: 200 },
  }, ['encoding.tooltip']],
  ['areas laid over each other', {
    data, mark: 'area', encoding: { x: day, y: amount('sales', { stack: null }), color: nominal('region') },
  }, { type: 'area', data: sales, encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'sales' }, series: { field: 'region' } } }],
  ['a bubble chart, whose axes keep the names they have there', {
    data, mark: 'circle', encoding: { x: amount('cost', { scale: { type: 'log' } }), y: amount('sales', { scale: { zero: false } }), size: amount('sales'), color: nominal('region'), shape: nominal('region') },
  }, {
    type: 'scatter', data: sales, encoding: { x: { field: 'cost', title: 'cost', scale: { type: 'log' } }, y: { field: 'sales', title: 'sales' }, size: { field: 'sales' }, color: { field: 'region' } },
  }, ['encoding.shape']],
  ['a heatmap', {
    data, mark: 'rect', encoding: { x: { field: 'date', timeUnit: 'month' }, y: nominal('region'), color: amount('sales', { aggregate: 'max', scale: { scheme: 'blues' } }) },
  }, {
    type: 'heatmap', data: sales, transform: [{ timeUnit: 'monthName', field: 'date', as: 'month' }], encoding: { x: { field: 'month' }, y: { field: 'region' }, color: { field: 'sales', aggregate: 'max' } }, scheme: 'blues',
  }],
  ['a donut', {
    data, mark: { type: 'arc', innerRadius: 40, outerRadius: 80 }, encoding: { theta: amount('sales'), color: nominal('product') },
  }, { type: 'pie', data: sales, encoding: { theta: { field: 'sales' }, color: { field: 'product' } }, donut: 0.5 }],
  ['a timeline', {
    data: { values: [{ task: 'Design', from: '2024-01-01', to: '2024-01-20' }] }, mark: 'bar', encoding: { y: nominal('task'), x: { field: 'from', type: 'temporal' }, x2: { field: 'to' } },
  }, {
    type: 'gantt', data: [{ task: 'Design', from: '2024-01-01', to: '2024-01-20' }], encoding: { task: { field: 'task' }, start: { field: 'from', type: 'temporal' }, end: { field: 'to', type: 'temporal' } },
  }],
  ['bars that pass a test in another color', {
    data, mark: 'bar', encoding: { x: nominal('region'), y: amount('sales'), color: { condition: { test: 'datum.sales > 60', value: 'red' }, value: 'grey' } },
  }, {
    type: 'bar', data: sales, transform: [{ calculate: 'datum.sales > 60', as: 'highlight' }], encoding: { x: { field: 'region' }, y: { field: 'sales' }, series: { field: 'highlight' } }, palette: ['grey', 'red'], legend: false,
  }],
  ['data that lies elsewhere', {
    data: { url: 'data/cars.json' }, mark: 'boxplot', encoding: { x: nominal('Origin'), y: amount('Horsepower') },
  }, { type: 'box', data: [], encoding: { x: { field: 'Origin' }, y: { field: 'Horsepower' } } }, ['data.url']],
  ['a chart type of ours around their data', {
    type: 'bar', data: { values: sales }, encoding: { x: { field: 'region' }, y: { field: 'sales' } }, stack: true,
  }, { type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales' } }, stack: true }],
];

const transforms: Case[] = [
  ['filters as comparisons and calculations as they are', {
    data, transform: [{ filter: "datum.sales >= 40 && datum.region != 'East'" }, { calculate: 'datum.sales - datum.cost', as: 'profit' }, { filter: { field: 'product', oneOf: ['A', 'B'] } }], mark: 'point', encoding: { x: day, y: amount('profit') },
  }, {
    type: 'scatter', data: sales, transform: [{ filter: { and: [{ field: 'sales', gte: 40 }, { field: 'region', ne: 'East' }] } }, { calculate: 'datum.sales - datum.cost', as: 'profit' }, { filter: { field: 'product', oneOf: ['A', 'B'] } }],
    encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'profit' } },
  }],
  ['an expression no comparison can hold, through a column', {
    data, transform: [{ filter: 'datum.sales / datum.cost > 2 || month(datum.date) == 1' }], mark: 'point', encoding: { x: day, y: amount('sales') },
  }, {
    type: 'scatter', data: sales, transform: [{ calculate: '((datum.sales / datum.cost) > 2) || ((month(datum.date) - 1) == 1)', as: 'keep' }, { filter: { field: 'keep', equals: true } }], encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'sales' } },
  }],
  ['aggregates, running totals and shares', {
    data, transform: [
      { aggregate: [{ op: 'sum', field: 'sales', as: 'total' }], groupby: ['region'] }, { window: [{ op: 'sum', field: 'total', as: 'running' }], sort: [{ field: 'region' }] },
      { joinaggregate: [{ op: 'sum', field: 'total', as: 'all' }] }, { calculate: 'datum.total / datum.all', as: 'share' },
    ], mark: 'bar', encoding: { x: nominal('region'), y: amount('share', { axis: { format: '.0%' } }) },
  }, {
    type: 'bar', data: sales, transform: [
      { aggregate: [{ op: 'sum', field: 'sales', as: 'total' }], groupby: ['region'] }, { window: [{ op: 'cumsum', field: 'total', as: 'running' }], sort: [{ field: 'region' }] }, { window: [{ op: 'share', field: 'total', as: 'share' }] },
    ], encoding: { x: { field: 'region' }, y: { field: 'share', format: '.0%' } },
  }],
  ['columns folded into one, and a step without a counterpart', {
    data, transform: [{ fold: ['sales', 'cost'], as: ['measure', 'amount'] }, { sample: 100 }], mark: 'line', encoding: { x: day, y: amount('amount'), color: nominal('measure') },
  }, {
    type: 'line', data: sales, transform: [{ fold: ['sales', 'cost'], as: ['measure', 'amount'] }], encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'amount' }, series: { field: 'measure' } },
  }, ['transform[1]']],
];

const layered: Case[] = [
  ['labels, and a target with its name', {
    data, encoding: { x: nominal('region'), y: amount('sales', { aggregate: 'sum' }) },
    layer: [{ mark: 'bar' }, { mark: { type: 'text', dy: -5 }, encoding: { text: { aggregate: 'sum', field: 'sales', format: ',.0f' } } }, { mark: { type: 'rule', color: 'red' }, encoding: { x: null, y: { datum: 90 } } }, { mark: 'text', encoding: { x: null, y: { datum: 90 }, text: { value: 'Target' } } }],
  }, {
    type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales', aggregate: 'sum' } }, labels: { format: ',.0f' }, annotations: [{ value: 90, label: 'Target', color: 'red' }],
  }],
  ['two measures with an axis each', {
    data, encoding: { x: nominal('region') }, resolve: { scale: { y: 'independent' } },
    layer: [{ mark: 'bar', encoding: { y: amount('sales', { aggregate: 'sum', title: 'Sales' }) } }, { mark: { type: 'line', color: 'black' }, encoding: { y: amount('cost', { aggregate: 'mean', title: 'Cost', axis: { format: '$.0f' } }) } }],
  }, {
    type: 'combo', data: sales, encoding: { x: { field: 'region' } },
    layers: [{ mark: 'bar', encoding: { y: { field: 'sales', aggregate: 'sum', title: 'Sales' } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'cost', aggregate: 'mean', title: 'Cost', format: '$.0f' } }, color: 'black' }],
  }],
  ['a band around a line, and the points it was fitted to', {
    data, layer: [{ mark: 'errorband', encoding: { x: day, y: amount('cost'), y2: { field: 'sales' } } }, { mark: 'line', encoding: { x: day, y: amount('sales') } }, { mark: 'point', encoding: { x: day, y: amount('sales') } }],
  }, {
    type: 'line', data: sales, encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'sales' }, yMin: { field: 'cost' }, yMax: { field: 'sales' } }, points: true,
  }],
  ['a fit through a cloud', {
    data, layer: [{ mark: 'point', encoding: { x: amount('cost'), y: amount('sales') } }, { transform: [{ regression: 'sales', on: 'cost', method: 'quad' }], mark: 'line', encoding: { x: amount('cost'), y: amount('sales') } }],
  }, {
    type: 'scatter', data: sales, encoding: { x: { field: 'cost', title: 'cost' }, y: { field: 'sales', title: 'sales' } }, trendline: { method: 'polynomial' },
  }],
];

const pages: Case[] = [
  ['panels', {
    data, facet: { field: 'region', type: 'nominal' }, columns: 2, spec: { mark: 'line', encoding: { x: day, y: amount('sales') } }, resolve: { scale: { y: 'independent' } },
  }, {
    type: 'line', data: sales, encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'sales' } }, facet: { field: 'region', columns: 2, yScale: 'independent' },
  }],
  ['views next to each other that filter one another', {
    title: 'Overview', data, hconcat: [
      { params: [{ name: 'brush', select: 'interval' }], mark: 'point', encoding: { x: amount('cost'), y: amount('sales'), color: { condition: { param: 'brush', field: 'region' }, value: 'grey' } } },
      { title: 'By region', transform: [{ filter: { param: 'brush' } }], mark: 'bar', encoding: { x: nominal('region'), y: { aggregate: 'count' } } },
    ],
  }, {
    type: 'dashboard', title: 'Overview', data: sales, views: [
      { id: 'scatter', w: 6, h: 4, spec: { type: 'scatter', encoding: { x: { field: 'cost', title: 'cost' }, y: { field: 'sales', title: 'sales' }, color: { field: 'region' } }, highlight: { param: 'brush' }, params: [{ name: 'brush', select: { type: 'interval' } }] } },
      { id: 'by-region', title: 'By region', w: 6, h: 4, spec: { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'region', aggregate: 'count' } }, filter: [{ param: 'brush' }] } },
    ],
  }],
  ['a view for each of several columns, two abreast', {
    data, repeat: ['sales', 'cost'], columns: 2, spec: { mark: 'bar', encoding: { x: { field: { repeat: 'repeat' }, bin: true }, y: { aggregate: 'count' } } },
  }, {
    type: 'dashboard', data: sales, interactions: 'none', views: [
      { id: 'histogram', w: 6, h: 4, spec: { type: 'histogram', encoding: { x: { field: 'sales', title: 'sales' } } } },
      { id: 'histogram-2', w: 6, h: 4, spec: { type: 'histogram', encoding: { x: { field: 'cost', title: 'cost' } } } },
    ],
  }],
];

describe('Vega-Lite specs', () => {
  describe.each([['marks', marks], ['transforms', transforms], ['layers', layered], ['pages', pages]])('%s', (_, cases) => {
    it.each(cases)('%s', (_name, input, spec, dropped = []) => {
      expect(translateSpec(input)).toEqual({ from: 'Vega-Lite', spec, dropped });
    });
  });

  it('has nothing to draw for shapes that lie elsewhere', () => {
    expect(translateSpec({ data: { url: 'us.json', format: { type: 'topojson', feature: 'states' } }, mark: 'geoshape' })).toBeNull();
  });
});
