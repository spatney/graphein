import { describe, expect, it } from 'vitest';
import { draft } from '../../runtime/draft';
import { renderToSVG } from '../../runtime/export';
import type { AnySpec } from '../dashboard';
import { repairSpec } from '../repair';
import { listChartTypes } from '../templates';
import { validateSpec } from '../validate';
import { corpus } from './corpus.fixtures';
import { foreignLibrary } from './detect';
import { translateSpec } from './index';

const all = Object.entries(corpus).flatMap(([library, specs]) => Object.entries(specs).map(([name, spec]) => ({ library, name, spec })));

const freeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
};

describe('specs for other libraries', () => {
  it.each(all)('$library: $name becomes a valid spec that draws cleanly', ({ library, spec }) => {
    const translation = translateSpec(freeze(structuredClone(spec)));
    expect(translation?.from).toBe(library);
    expect(validateSpec(translation!.spec).errors).toEqual([]);
    const { report } = renderToSVG(translation!.spec as AnySpec);
    expect(report.diagnostics.filter(({ severity }) => severity !== 'info')).toEqual([]);
    expect(report.ok).toBe(true);
    for (const { evidence } of 'views' in report ? report.views.map((view) => view.report) : [report]) expect(evidence?.marks.drawn).toBeGreaterThan(0);
  });

  it('are left alone when they are malformed, however badly', () => {
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * below);
    };
    const junk = [null, 0, -1, NaN, 1e308, '', 'x', true, [], {}, [null], [[1]], [{ x: 1 }], '__proto__', { type: 'bar' }, new Date(NaN)];
    const paths = (value: unknown, at: string[] = []): string[][] =>
      typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([key, one]) => [[...at, key], ...paths(one, [...at, key])]) : [];
    for (const { library, name, spec } of all) {
      for (let round = 0; round < 12; round++) {
        const broken = structuredClone(spec) as Record<string, unknown>;
        const places = paths(broken);
        const [last, ...way] = places[random(places.length)].reverse();
        const owner = way.reduceRight<Record<string, unknown>>((value, key) => value[key] as Record<string, unknown>, broken);
        owner[last] = structuredClone(junk[random(junk.length)]);
        const context = `${library}: ${name} with ${[...way.reverse(), last].join('.')} = ${JSON.stringify(owner[last])}`;
        const before = structuredClone(broken);
        expect(() => translateSpec(broken), context).not.toThrow();
        expect(broken, context).toEqual(before);
      }
    }
    for (const value of [undefined, ...junk, () => 1, Symbol('x'), new Map()]) expect(translateSpec(value)).toBeNull();
  });
});

describe('specs of ours', () => {
  const rows = [{ type: 'bar', mark: 'x', x: [1, 2], series: 'a' }, { type: 'pie', mark: 'y', x: [3], series: 'b' }];
  const nearly: [string, unknown][] = [
    ...listChartTypes().map(({ type, starter }): [string, unknown] => [type, starter]),
    ['a dashboard', { type: 'dashboard', data: rows, views: [{ id: 'a', spec: { type: 'bar', encoding: { x: { field: 'mark' }, y: { field: 'x' } } } }], layout: { columns: 12 } }],
    ['columns called like the options of others', { type: 'bar', data: rows, encoding: { x: { field: 'mark' }, y: { field: 'x' } } }],
    ['`mark` where `type` belongs', { mark: 'bar', data: rows, encoding: { x: { field: 'mark' }, y: { field: 'x' }, series: { field: 'series' } } }],
    ['a misspelled type', { type: 'barr', data: rows, encoding: { x: { field: 'mark' } } }],
    ['no type at all', { data: rows, encoding: { x: { field: 'mark' }, y: { field: 'x' } } }],
    ['rows that look like traces', { type: 'table', data: rows }],
    ['rows that hold lists, without a type', { data: [{ name: 'A', values: [1, 2] }] }],
    ['no encoding', { type: 'line', data: [{ x: 1, y: 2 }] }],
    ['rows as text', { type: 'line', data: 'a,b\n1,2', encoding: { x: { field: 'a' }, y: { field: 'b' } } }],
    ['rows in a file', { type: 'line', data: { path: 'sales.csv' }, encoding: { x: { field: 'a' }, y: { field: 'b' } } }],
    ['an unknown channel option', { type: 'bar', data: rows, encoding: { x: { field: 'mark', axis: { title: 'M' } }, y: { field: 'x' } } }],
    ['ApexCharts, which is neither ECharts nor Highcharts', { chart: { type: 'bar' }, series: [{ name: 'a', data: [1, 2] }], xaxis: { categories: ['a', 'b'] } }],
  ];

  it.each(nearly)('are not taken for another library: %s', (_name, spec) => {
    expect(foreignLibrary(spec)).toBeUndefined();
    expect(translateSpec(spec)).toBeNull();
  });
});

describe('repair, draft and validation', () => {
  const values = [{ region: 'North', sales: 3 }, { region: 'South', sales: 5 }];
  const bars = { mark: 'bar', data: { values }, encoding: { x: { field: 'region', type: 'nominal' }, y: { field: 'sales', type: 'quantitative' }, tooltip: [{ field: 'sales' }] } };
  const ours = { type: 'bar', data: values, encoding: { x: { field: 'region' }, y: { field: 'sales' } } };

  it('says once what kind of spec it is', () => {
    expect(validateSpec(bars)).toEqual({ valid: false, warnings: [], errors: [{ path: '', message: 'This is a Vega-Lite spec. repairSpec() (or translateSpec()) turns it into a Graphein spec.' }] });
  });

  it('repairs it in one step that names what was lost', () => {
    const { spec, applied, appliedDetails, remaining } = repairSpec(bars);
    expect(spec).toEqual(ours);
    expect(applied).toEqual([{ op: 'replace', path: '', value: ours }]);
    expect(appliedDetails[0].rationale).toBe('Translated from Vega-Lite. Not carried over: encoding.tooltip.');
    expect(remaining).toEqual([]);
  });

  it('translates views of a dashboard, which may leave their rows to it', () => {
    const { tooltip: _tooltip, ...encoding } = bars.encoding;
    const dashboard = { type: 'dashboard', data: values, views: [{ id: 'a', spec: { mark: 'arc', encoding: { theta: { field: 'sales' }, color: { field: 'region' } } } }, { id: 'b', spec: { ...bars, encoding } }, { id: 'c', spec: { type: 'bar', encoding: ours.encoding } }] };
    expect(validateSpec(dashboard).errors.map(({ path }) => path)).toEqual(['views[0].spec', 'views[1].spec']);
    const { spec, applied, remaining } = repairSpec(dashboard);
    expect(applied.map(({ path }) => path)).toEqual(['/views/0/spec', '/views/1/spec']);
    expect(remaining).toEqual([]);
    expect(spec).toEqual({
      ...dashboard, views: [{ id: 'a', spec: { type: 'pie', encoding: { theta: { field: 'sales' }, color: { field: 'region' } } } }, { id: 'b', spec: { type: 'bar', encoding: ours.encoding } }, dashboard.views[2]],
    });
  });

  it('drafts it end to end, and explains it when repairs are off', () => {
    const drafted = draft(bars);
    expect(drafted).toMatchObject({ valid: true, spec: ours, errors: [] });
    expect(drafted.summary).toContain('South');
    expect(draft(bars, { repair: false })).toMatchObject({ valid: false, spec: bars, repairs: [], errors: [{ path: '', message: expect.stringContaining('Vega-Lite spec. repairSpec()') }] });
  });

  it('asks for a new spec where there is nothing to translate', () => {
    const surface = { data: [{ type: 'surface', z: [[1, 2], [3, 4]] }] };
    const message = expect.stringContaining('Plotly spec that has no equivalent here');
    expect(repairSpec(surface)).toMatchObject({ spec: surface, applied: [], remaining: [{ path: '', message }] });
    expect(draft(surface).errors).toMatchObject([{ message }]);
  });

  it('takes `mark` for `type` in a spec that is otherwise ours', () => {
    const { mark: _mark, ...rest } = bars;
    const { spec, remaining } = repairSpec({ ...rest, mark: 'line', data: values, encoding: ours.encoding });
    expect(spec).toEqual({ ...ours, type: 'line' });
    expect(remaining).toEqual([]);
  });
});
