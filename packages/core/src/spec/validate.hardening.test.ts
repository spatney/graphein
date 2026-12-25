import { describe, expect, it } from 'vitest';
import { repairSpec } from './repair';
import { listChartTypes } from './templates';
import { validateSpec } from './validate';

const rows = [
  { x: 'A', y: 1, z: 2, date: '2024-01-01', nested: { v: 4 } },
  { x: 'B', y: 3, z: 4, date: '2024-01-02', nested: { v: 6 } },
];

const errorPaths = (spec: unknown) => validateSpec(spec).errors.map((e) => e.path);
const warningPaths = (spec: unknown) => validateSpec(spec).warnings.map((e) => e.path);

describe('validateSpec hardening', () => {
  it('validates optional encoding field definitions and scale shapes', () => {
    const result = validateSpec({
      type: 'scatter',
      data: rows,
      encoding: {
        x: { field: 'x' },
        y: { field: 'y' },
        size: { field: 123, type: 'quant', aggregate: 'summ', title: 7, format: false, scale: { type: 'ln', padding: 2 } },
        color: { field: 'z', mystery: true },
      },
    });
    expect(result.errors.map((e) => e.path)).toEqual(
      expect.arrayContaining([
        'encoding.size.field',
        'encoding.size.type',
        'encoding.size.aggregate',
        'encoding.size.title',
        'encoding.size.format',
        'encoding.size.scale.type',
        'encoding.size.scale.padding',
      ]),
    );
    expect(result.warnings.map((e) => e.path)).toContain('encoding.color.mystery');
  });

  it('validates combo layer field definitions and ValueRef aggregate ops with fixes', () => {
    const combo = errorPaths({
      type: 'combo',
      data: rows,
      encoding: { x: { field: 'x' } },
      layers: [{ mark: 'line', encoding: { y: { field: 1 } } }],
    });
    expect(combo).toContain('layers[0].encoding.y.field');

    const kpi = validateSpec({ type: 'kpi', data: rows, value: { field: 'y', aggregate: 'summ' } });
    expect(kpi.errors[0].path).toBe('value.aggregate');
    expect(kpi.errors[0].fix?.[0]).toEqual({ op: 'replace', path: '/value/aggregate', value: 'sum' });
  });

  it('rejects ambiguous transform filters and invalid bin parameters', () => {
    expect(
      errorPaths({
        type: 'bar',
        data: rows,
        transform: [{ filter: { field: 'y', gt: 1, lt: 3 } }],
        encoding: { x: { field: 'x' }, y: { field: 'y' } },
      }),
    ).toContain('transform[0].filter');

    expect(
      errorPaths({
        type: 'histogram',
        data: rows,
        encoding: { x: { field: 'y' } },
        bin: { maxbins: 1.5, step: -1, extent: [0, Infinity] },
      }),
    ).toEqual(expect.arrayContaining(['bin.maxbins', 'bin.step', 'bin.extent']));

    expect(
      errorPaths({
        type: 'bar',
        data: rows,
        transform: [{ bin: 'y', as: 'b', maxbins: 0, step: -1, extent: [1, Infinity] }],
        encoding: { x: { field: 'b' }, y: { field: 'y' } },
      }),
    ).toEqual(expect.arrayContaining(['transform[0].maxbins', 'transform[0].step', 'transform[0].extent']));
  });

  it('turns hostile calculate expressions into validation errors', () => {
    expect(
      errorPaths({
        type: 'bar',
        data: rows,
        transform: [{ calculate: 'notAFunction(y)', as: 'bad' }],
        encoding: { x: { field: 'x' }, y: { field: 'bad' } },
      }),
    ).toContain('transform[0].calculate');

    expect(
      errorPaths({
        type: 'bar',
        data: rows,
        transform: [{ calculate: `${'('.repeat(101)}1${')'.repeat(101)}`, as: 'bad' }],
        encoding: { x: { field: 'x' }, y: { field: 'bad' } },
      }),
    ).toContain('transform[0].calculate');
  });

  it('reports a malformed channel once', () => {
    expect(errorPaths({ type: 'bar', data: rows, encoding: { x: 'x', y: { field: 'y' } } })).toEqual(['encoding.x']);
  });

  it('keeps log domain compatibility as a repairable warning', () => {
    expect(
      warningPaths({
        type: 'scatter',
        data: rows,
        encoding: { x: { field: 'y', scale: { type: 'log', domain: [0, 10] } }, y: { field: 'z' } },
      }),
    ).toContain('encoding.x.scale.domain');
  });
});

describe('names and values from other libraries', () => {
  const encoding = { x: { field: 'x' }, y: { field: 'y' } };
  const bar = { type: 'bar', data: rows, encoding };
  const line = { ...bar, type: 'line' };

  it.each<[string, Record<string, unknown>, string, Record<string, unknown>]>([
    ['horizontal', { ...bar, horizontal: true }, 'horizontal', { ...bar, orientation: 'horizontal' }],
    ['stacked', { ...bar, stacked: true }, 'stacked', { ...bar, stack: true }],
    ['smooth', { ...line, smooth: true }, 'smooth', { ...line, curve: 'monotone' }],
    ['width', { ...bar, width: '400px' }, 'width', { ...bar, dimensions: { width: 400 } }],
    ['subtitle', { ...bar, title: 'A', subtitle: 'B' }, 'subtitle', { ...bar, title: { text: 'A', subtitle: 'B' } }],
    ['xAxis', { ...bar, xAxis: { title: 'Name' } }, 'xAxis', { ...bar, axes: { x: { title: 'Name' } } }],
    ['axis limits', { ...bar, axes: { y: { min: 0, max: 9 } } }, 'axes.y.min', { ...bar, axes: { y: {} }, encoding: { x: encoding.x, y: { field: 'y', scale: { domain: [0, 9] } } } }],
    ['a channel spelling', { ...bar, type: 'scatter', encoding: { ...encoding, colour: { field: 'z' } } }, 'encoding.colour', { ...bar, type: 'scatter', encoding: { ...encoding, color: { field: 'z' } } }],
    ['a transform option', { ...bar, transform: [{ aggregate: [{ op: 'sum', field: 'y', as: 'y' }], groupBy: ['x'] }] }, 'transform[0].groupBy', { ...bar, transform: [{ aggregate: [{ op: 'sum', field: 'y', as: 'y' }], groupby: ['x'] }] }],
  ])('warns about %s and repairs it', (_, spec, path, repaired) => {
    const { valid, warnings } = validateSpec(spec);
    expect(valid).toBe(true);
    expect(warnings.find((w) => w.path === path)?.suggestion?.candidates.length).toBeGreaterThan(0);
    expect(repairSpec(spec).spec).toEqual(repaired);
    expect(warningPaths(repaired)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string, Record<string, unknown>]>([
    ['a curve name', { ...line, curve: 'smooth' }, 'curve', { ...line, curve: 'monotone' }],
    ['a chart type with options', { ...bar, type: 'stacked-column' }, 'type', { ...bar, stack: true }],
    ['pie channels and donut', { type: 'donut', data: rows, encoding: { category: { field: 'x' }, value: { field: 'y' } } }, 'type', { type: 'pie', donut: true, data: rows, encoding: { theta: { field: 'y' }, color: { field: 'x' } } }],
    ['a sort order', { ...bar, transform: [{ sort: { field: 'y', order: 'desc' } }] }, 'transform[0].sort.order', { ...bar, transform: [{ sort: { field: 'y', order: 'descending' } }] }],
    ['channels at the top level', { type: 'bar', data: rows, x: 'x', y: 'y' }, 'encoding', bar],
    ['a bare field name', { ...bar, encoding: { x: 'x', y: encoding.y } }, 'encoding.x', bar],
    ['a bare position', { ...bar, legend: 'bottom' }, 'legend', { ...bar, legend: { position: 'bottom' } }],
    ['null', { ...bar, title: null }, 'title', bar],
  ])('rejects %s and repairs it', (_, spec, path, repaired) => {
    expect(errorPaths(spec)).toContain(path);
    const result = repairSpec(spec);
    expect(result.remaining).toEqual([]);
    expect(result.spec).toEqual(repaired);
  });

  it('reads "map" as points when the encoding has coordinates and as regions otherwise', () => {
    const typeFix = (encodingOf: object) => validateSpec({ type: 'map', data: rows, encoding: encodingOf }).errors[0].fix?.[0];
    expect(typeFix({ longitude: { field: 'y' }, latitude: { field: 'z' } })).toMatchObject({ value: 'bubbleMap' });
    expect(typeFix({ key: { field: 'x' } })).toMatchObject({ value: 'choropleth' });
  });

  it('never picks a similar spelling over a known meaning, or guesses at all when unsure', () => {
    const opFix = (op: string) => validateSpec({ ...bar, transform: [{ aggregate: [{ op, field: 'y', as: 'y' }] }] }).errors[0].fix?.[0];
    expect(opFix('std')).toMatchObject({ value: 'stdev' });
    expect(opFix('q3')).toMatchObject({ value: 'p75' });
    expect(opFix('entropy')).toBeUndefined();
    const { warnings } = validateSpec({ ...bar, frobnicate: 1 });
    expect(warnings).toEqual([expect.objectContaining({ path: 'frobnicate' })]);
    expect(warnings[0].fix).toBeUndefined();
  });

  it('checks options of dashboard views and points fixes into the dashboard', () => {
    const { warnings } = validateSpec({ type: 'dashboard', data: rows, views: [{ id: 'a', spec: { type: 'bar', encoding, stacked: true } }] });
    expect(warnings).toEqual([expect.objectContaining({
      path: 'views[0].spec.stacked',
      fix: [{ op: 'add', path: '/views/0/spec/stack', value: true }, { op: 'remove', path: '/views/0/spec/stacked' }],
    })]);
  });

  it('warns about formats, palettes, themes and colors it cannot read', () => {
    expect(warningPaths({ ...bar, encoding: { x: encoding.x, y: { field: 'y', format: '$x' } }, palette: 'vibrant', theme: 'solarized', background: 'bleu' }).sort())
      .toEqual(['background', 'encoding.y.format', 'palette', 'theme']);
    expect(warningPaths({ ...bar, encoding: { x: encoding.x, y: { field: 'y', format: '$,.2f' } }, palette: ['oklch(0.7 0.15 30)', 'tomato'], background: 'hsl(210 50% 40%)' })).toEqual([]);
  });

  it('accepts every option in the examples of the chart catalog', () => {
    const unknown = listChartTypes().flatMap(({ example }) => validateSpec(example).warnings.filter((w) => w.suggestion?.kind === 'property' || /ignored/.test(w.message)));
    expect(unknown).toEqual([]);
  });
});

describe('columns through a pipeline', () => {
  it('knows which columns each step leaves', () => {
    const aggregate = { aggregate: [{ op: 'sum', field: 'y', as: 'total' }], groupby: ['x'] };
    const dropped = validateSpec({ type: 'bar', data: rows, transform: [aggregate], encoding: { x: { field: 'x' }, y: { field: 'y' } } });
    expect(dropped.warnings[0]).toMatchObject({ path: 'encoding.y.field', message: expect.stringContaining('have: x, total') });
    expect(warningPaths({ type: 'bar', data: rows, transform: [{ filter: { field: 'z', gt: 0 } }, aggregate, { filter: { field: 'z', gt: 0 } }], encoding: { x: { field: 'x' }, y: { field: 'total' } } }))
      .toEqual(['transform[2].filter.field']);
    expect(warningPaths({ type: 'bar', data: rows, transform: [{ calculate: 'datum.why + 1', as: 'w' }], encoding: { x: { field: 'x' }, y: { field: 'y' } } }))
      .toEqual(['transform[0].calculate']);
  });
});

describe('year numbers typed as dates', () => {
  it('warns that they are milliseconds and repairs the type', () => {
    const spec = { type: 'line', data: [{ year: 2020, v: 1 }, { year: 2021, v: 2 }], encoding: { x: { field: 'year', type: 'temporal' }, y: { field: 'v' } } };
    expect(validateSpec(spec).warnings[0]).toMatchObject({ path: 'encoding.x.type', rule: 'year-typed-as-temporal' });
    expect(repairSpec(spec).spec).toMatchObject({ encoding: { x: { field: 'year', type: 'quantitative' } } });
  });
});
