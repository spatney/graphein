import { describe, expect, it } from 'vitest';
import { repairSpec } from './repair';
import { validateSpec } from './validate';

const data = [{ region: 'East', sales: 3, costs: 2 }, { region: 'West', sales: 5, costs: 4 }];
const x = { field: 'region' };
const y = { field: 'sales' };
const bar = { type: 'bar', data, encoding: { x, y } };
const gauge = { type: 'gauge', value: 72, max: 100 };

/** Specs written from memory of other libraries, or a little off, with the spec that was meant. */
const GUESSES: [name: string, guess: Record<string, unknown>, meant: Record<string, unknown>][] = [
  ['channels without an encoding', { type: 'bar', data, x: 'region', y: 'sales' }, bar],
  ['a list of measures', { type: 'line', data, x: 'region', y: ['sales', 'costs'] }, {
    type: 'line', data, transform: [{ fold: ['sales', 'costs'], as: ['measure', 'value'] }], encoding: { x, y: { field: 'value' }, series: { field: 'measure' } },
  }],
  ['a list of measures with a format', { ...bar, encoding: { x, y: [{ field: 'sales', format: '$,.0f', title: 'Sales' }, { field: 'costs' }] } }, {
    ...bar, transform: [{ fold: ['sales', 'costs'], as: ['measure', 'value'] }], encoding: { x, y: { field: 'value', format: '$,.0f' }, series: { field: 'measure' } },
  }],
  ['combo layers without an encoding', { type: 'combo', data, encoding: { x }, layers: [{ type: 'column', y: 'sales' }, { mark: 'line', field: 'costs', yAxis: 'right' }, { mark: 'line', y: 'costs', axis: 'y2' }] }, {
    type: 'combo', data, encoding: { x }, layers: [{ mark: 'bar', encoding: { y } }, { mark: 'line', encoding: { y: { field: 'costs' } }, axis: 'right' }, { mark: 'line', encoding: { y: { field: 'costs' } }, axis: 'right' }],
  }],
  ['Plotly Express names', { type: 'pie', data, names: 'region', values: 'sales' }, { type: 'pie', data, encoding: { theta: y, color: x } }],
  ['a radar by angle and radius', { type: 'radar', data, encoding: { angle: x, radius: y } }, { type: 'radar', data, encoding: { category: x, value: y } }],
  ['a unit on a gauge', { ...gauge, unit: '%' }, { ...gauge, format: ',.2~f%' }],
  ['a unit beside a format', { ...gauge, format: '.1f', unit: 'km' }, { ...gauge, format: '.1f km' }],
  ['a value as text', { ...gauge, value: '72%' }, { ...gauge, format: '.0f%' }],
  ['money as text', { type: 'kpi', value: '$1,234.50', delta: '+12%' }, { type: 'kpi', value: 1234.5, delta: 0.12, format: '$,.2f' }],
  ['a color per value', { ...bar, encoding: { x, y, color: x }, colors: { East: 'red', West: 'blue' } }, { ...bar, encoding: { x, y, color: x }, palette: { East: 'red', West: 'blue' } }],
  ['a color range beside its domain', { ...bar, encoding: { x, y, color: { ...x, scale: { domain: ['East', 'West'], range: ['red', 'blue'] } } } }, {
    ...bar, encoding: { x, y, color: { ...x, scale: { domain: ['East', 'West'] } } }, palette: { East: 'red', West: 'blue' },
  }],
  ['a color map for the axis', { ...bar, palette: { East: 'red' } }, { ...bar, encoding: { x, y, color: x }, palette: { East: 'red' } }],
  ['a misspelled value in a color map', { ...bar, encoding: { x, y, color: x }, palette: { East: 'red', Wset: 'blue' } }, { ...bar, encoding: { x, y, color: x }, palette: { East: 'red', West: 'blue' } }],
  ['one color as fill', { ...bar, fill: 'red' }, { ...bar, palette: ['red'] }],
  ['a filled line', { ...bar, type: 'line', fill: true, markers: true }, { ...bar, type: 'line', area: true, points: true }],
  ['axis titles', { ...bar, xLabel: 'Region', yAxisTitle: 'Sales' }, { ...bar, axes: { x: { title: 'Region' }, y: { title: 'Sales' } } }],
  ['axis limits', { ...bar, ylim: [0, 10] }, { ...bar, encoding: { x, y: { ...y, scale: { domain: [0, 10] } } } }],
  ['a sorted channel', { ...bar, encoding: { x: { ...x, sort: '-y' }, y } }, { ...bar, sort: 'descending' }],
  ['categories in order', { ...bar, encoding: { x: { ...x, sort: ['West', 'East'] }, y } }, { ...bar, encoding: { x: { ...x, scale: { domain: ['West', 'East'] } }, y } }],
  ['shares of 100%', { ...bar, encoding: { x, y, series: x }, stacked: '100%' }, { ...bar, encoding: { x, y, series: x }, stack: 'normalize' }],
  ['a subtext', { ...bar, title: { text: 'Sales', subtext: 'By region' } }, { ...bar, title: { text: 'Sales', subtitle: 'By region' } }],
  ['columns by key', { type: 'table', data, columns: [{ key: 'region', label: 'Region' }, { accessorKey: 'sales', header: 'Sales' }] }, { type: 'table', data, columns: [{ field: 'region', title: 'Region' }, { field: 'sales', title: 'Sales' }] }],
];

describe('specs as people guess them', () => {
  it.each(GUESSES)('repairs %s', (_, guess, meant) => {
    const { spec } = repairSpec(guess);
    expect(spec).toEqual(meant);
    const { errors, warnings } = validateSpec(spec);
    expect([...errors, ...warnings].filter(({ severity }) => severity !== 'info')).toEqual([]);
  });

  it('leaves alone what could mean several things', () => {
    // Not a column, so it may just as well be the name of the chart.
    expect(repairSpec({ ...bar, name: 'Sales by region' }).spec).toMatchObject({ name: 'Sales by region', encoding: { x, y } });
    // "72%" is the column here.
    expect(repairSpec({ type: 'kpi', data: [{ '72%': 3 }], value: '72%' }).spec).toMatchObject({ value: { field: '72%' } });
  });
});