import { describe, expect, it } from 'vitest';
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
