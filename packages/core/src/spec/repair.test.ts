import { describe, it, expect } from 'vitest';
import { validateSpec } from './validate';
import { repairSpec } from './repair';

describe('validateSpec — repair annotations', () => {
  it('annotates an unknown chart type with a chartType suggestion and a fix', () => {
    const res = validateSpec({
      type: 'bart',
      data: [{ x: 1, y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    const typeErr = res.errors.find((e) => e.path === 'type');
    expect(typeErr?.suggestion).toEqual({ kind: 'chartType', candidates: expect.arrayContaining(['bar']) });
    expect(typeErr?.fix).toEqual([{ op: 'replace', path: '/type', value: 'bar' }]);
  });

  it('annotates an unknown aggregate op (enum) with a suggestion and a fix', () => {
    const res = validateSpec({
      type: 'matrix',
      data: [{ region: 'W', sales: 1 }],
      rows: ['region'],
      values: [{ field: 'sales', op: 'sume' }],
    });
    const opErr = res.errors.find((e) => e.path === 'values[0].op');
    expect(opErr?.suggestion?.candidates).toContain('sum');
    expect(opErr?.fix).toEqual([{ op: 'replace', path: '/values/0/op', value: 'sum' }]);
  });

  it('annotates an unknown timeUnit on a transform with a fix', () => {
    const res = validateSpec({
      type: 'line',
      data: [{ t: '2024-01-01', v: 1 }],
      transform: [{ timeUnit: 'mont', field: 't', as: 'm' }],
      encoding: { x: { field: 'm' }, y: { field: 'v' } },
    });
    const tuErr = res.errors.find((e) => e.path === 'transform[0].timeUnit');
    expect(tuErr?.suggestion?.candidates).toContain('month');
    expect(tuErr?.fix).toEqual([{ op: 'replace', path: '/transform/0/timeUnit', value: 'month' }]);
  });

  it('suggests a near field name but never auto-fixes it (ambiguous)', () => {
    const res = validateSpec({
      type: 'line',
      data: [{ month: '2024-01', users: 1 }],
      encoding: { x: { field: 'mnth' }, y: { field: 'users' } },
    });
    const fieldWarn = res.warnings.find((w) => w.path === 'encoding.x.field');
    expect(fieldWarn?.suggestion).toEqual({ kind: 'field', candidates: expect.arrayContaining(['month']) });
    expect(fieldWarn?.fix).toBeUndefined();
  });
});

describe('repairSpec', () => {
  it('repairs a misspelled chart type to a valid spec', () => {
    const { spec, applied, remaining } = repairSpec({
      type: 'bart',
      data: [{ x: 1, y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    expect((spec as { type: string }).type).toBe('bar');
    expect(applied).toContainEqual({ op: 'replace', path: '/type', value: 'bar' });
    expect(remaining).toEqual([]);
  });

  it('retypes a temporal-looking field declared as a category (lint fix)', () => {
    const { spec, applied } = repairSpec({
      type: 'line',
      data: [
        { month: '2024-01', users: 10 },
        { month: '2024-02', users: 12 },
      ],
      encoding: { x: { field: 'month', type: 'nominal' }, y: { field: 'users' } },
    });
    expect((spec as { encoding: { x: { type: string } } }).encoding.x.type).toBe('temporal');
    expect(applied).toContainEqual({ op: 'replace', path: '/encoding/x/type', value: 'temporal' });
  });

  it('sums a number, and counts anything else, in a matrix that does not say how to combine it', () => {
    const matrix = (field: string) => ({ type: 'matrix', data: [{ r: 'a', s: 1, t: 'x' }], rows: ['r'], values: [{ field }] });
    expect(repairSpec(matrix('s')).spec).toMatchObject({ values: [{ field: 's', op: 'sum' }] });
    expect(repairSpec(matrix('t')).remaining).toHaveLength(1);
    expect(repairSpec(matrix('t'), { level: 'data' }).spec).toMatchObject({ values: [{ field: 't', op: 'count' }] });
  });

  it('applies several independent fixes in one pass', () => {
    const { spec, remaining } = repairSpec({
      type: 'matrix',
      data: [{ r: 'a', s: 1 }],
      rows: ['r'],
      values: [{ field: 's', op: 'avgg' }],
      density: 'standrd',
    });
    expect((spec as { values: { op: string }[] }).values[0].op).toBe('avg');
    expect((spec as { density: string }).density).toBe('standard');
    expect(remaining).toEqual([]);
  });

  it('chains fixes across passes (type fix unlocks channel checks)', () => {
    // 'scater' → 'scatter', which then requires x & y (both present) → valid.
    const { spec, remaining } = repairSpec({
      type: 'scater',
      data: [{ x: 1, y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    expect((spec as { type: string }).type).toBe('scatter');
    expect(remaining).toEqual([]);
  });

  it('leaves genuinely ambiguous errors in `remaining` and applies nothing', () => {
    const { applied, remaining } = repairSpec({
      type: 'bar',
      data: [{ x: 1 }],
      encoding: { x: { field: 'x' } }, // missing required y — no safe auto-fix
    });
    expect(applied).toEqual([]);
    expect(remaining.some((e) => e.path === 'encoding.y')).toBe(true);
  });

  it('does not mutate the input spec', () => {
    const input = {
      type: 'bart',
      data: [{ x: 1, y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    repairSpec(input);
    expect(input).toEqual(snapshot);
  });

  it('is a no-op for an already valid spec', () => {
    const valid = {
      type: 'bar',
      data: [{ x: 'a', y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    };
    const { applied, remaining } = repairSpec(valid);
    expect(applied).toEqual([]);
    expect(remaining).toEqual([]);
  });

  it('repairs a field typo at the data level when the nearest column is unambiguous', () => {
    const { spec, applied, appliedDetails, remaining } = repairSpec(
      {
        type: 'line',
        data: [
          { month: '2024-01', users: 10 },
          { month: '2024-02', users: 12 },
        ],
        encoding: { x: { field: 'monht' }, y: { field: 'users' } },
      },
      { level: 'data' },
    );
    expect((spec as { encoding: { x: { field: string } } }).encoding.x.field).toBe('month');
    expect(applied).toContainEqual({ op: 'replace', path: '/encoding/x/field', value: 'month' });
    expect(appliedDetails).toHaveLength(applied.length);
    expect(appliedDetails[0].rationale).toContain('nearest column');
    expect(remaining).toEqual([]);
    expect(validateSpec(spec).errors).toEqual([]);
  });

  it('does not repair a field typo at the data level when nearest columns tie', () => {
    const input = {
      type: 'line',
      data: [
        { aa: '2024-01', ab: '2024-01', sales: 10 },
        { aa: '2024-02', ab: '2024-02', sales: 12 },
      ],
      encoding: { x: { field: 'ac' }, y: { field: 'sales' } },
    };
    const { spec, applied, remaining } = repairSpec(input, { level: 'data' });
    expect((spec as { encoding: { x: { field: string } } }).encoding.x.field).toBe('ac');
    expect(applied).toEqual([]);
    expect(remaining).toEqual([]);
  });

  it('scaffolds a missing encoding at the data level and validates', () => {
    const { spec, appliedDetails, remaining } = repairSpec(
      {
        type: 'line',
        data: [
          { month: '2024-01', users: 10 },
          { month: '2024-02', users: 12 },
        ],
      },
      { level: 'data' },
    );
    expect((spec as { encoding: { x: { field: string }; y: { field: string } } }).encoding).toEqual({
      x: { field: 'month', type: 'temporal' },
      y: { field: 'users', type: 'quantitative' },
    });
    expect(appliedDetails.every((detail) => detail.rationale.length > 0)).toBe(true);
    expect(remaining).toEqual([]);
    expect(validateSpec(spec).errors).toEqual([]);
  });

  it('adds a missing required channel at the data level and validates', () => {
    const { spec, applied, remaining } = repairSpec(
      {
        type: 'bar',
        data: [
          { region: 'West', sales: 10 },
          { region: 'East', sales: 12 },
        ],
        encoding: { x: { field: 'region' } },
      },
      { level: 'data' },
    );
    expect((spec as { encoding: { y: { field: string } } }).encoding.y.field).toBe('sales');
    expect(applied).toContainEqual({
      op: 'add',
      path: '/encoding/y',
      value: { field: 'sales', type: 'quantitative' },
    });
    expect(remaining).toEqual([]);
    expect(validateSpec(spec).errors).toEqual([]);
  });

  it('infers a missing type at the data level and validates', () => {
    const { spec, applied, appliedDetails, remaining } = repairSpec(
      {
        data: [
          { month: '2024-01', users: 10 },
          { month: '2024-02', users: 12 },
        ],
        encoding: { x: { field: 'month' }, y: { field: 'users' } },
      },
      { level: 'data' },
    );
    expect((spec as { type: string }).type).toBe('line');
    expect(applied).toContainEqual({ op: 'add', path: '/type', value: 'line' });
    expect(appliedDetails).toHaveLength(applied.length);
    expect(appliedDetails.every((detail) => detail.rationale.length > 0)).toBe(true);
    expect(remaining).toEqual([]);
    expect(validateSpec(spec).errors).toEqual([]);
  });

  it('includes rationales for every validator-provided safe repair', () => {
    const { applied, appliedDetails } = repairSpec({
      type: 'bart',
      data: [{ x: 1, y: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    expect(appliedDetails).toHaveLength(applied.length);
    expect(appliedDetails.every((detail) => detail.rationale.length > 0)).toBe(true);
    expect(appliedDetails.map((detail) => detail.op)).toEqual(applied);
  });
});

describe('validateSpec — log scale domain', () => {
  it('warns on a log y-scale whose explicit domain includes zero, with a remove fix', () => {
    const res = validateSpec({
      type: 'line',
      data: [
        { x: 'a', y: 1 },
        { x: 'b', y: 100 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log', domain: [0, 100] } } },
    });
    const w = res.warnings.find((w) => w.rule === 'log-scale-nonpositive-domain');
    expect(w?.path).toBe('encoding.y.scale.domain');
    expect(w?.severity).toBe('warning');
    expect(w?.fix).toEqual([{ op: 'remove', path: '/encoding/y/scale/domain' }]);
    // The spec is still structurally valid — this is advisory, not an error.
    expect(res.valid).toBe(true);
  });

  it('warns on a negative log x-scale bound', () => {
    const res = validateSpec({
      type: 'scatter',
      data: [
        { x: 1, y: 1 },
        { x: 10, y: 2 },
      ],
      encoding: {
        x: { field: 'x', type: 'quantitative', scale: { type: 'log', domain: [-5, 10] } },
        y: { field: 'y' },
      },
    });
    expect(res.warnings.some((w) => w.rule === 'log-scale-nonpositive-domain')).toBe(true);
  });

  it('does not warn for a strictly positive log domain', () => {
    const res = validateSpec({
      type: 'line',
      data: [
        { x: 'a', y: 1 },
        { x: 'b', y: 100 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log', domain: [1, 100] } } },
    });
    expect(res.warnings.some((w) => w.rule === 'log-scale-nonpositive-domain')).toBe(false);
  });

  it('repairSpec drops a non-positive log domain so the runtime can derive one', () => {
    const { spec, applied } = repairSpec({
      type: 'line',
      data: [
        { x: 'a', y: 1 },
        { x: 'b', y: 100 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log', domain: [0, 100] } } },
    });
    expect(applied).toContainEqual({ op: 'remove', path: '/encoding/y/scale/domain' });
    const enc = (spec as { encoding: { y: { scale: { domain?: unknown; type: string } } } }).encoding;
    expect(enc.y.scale.domain).toBeUndefined();
    expect(enc.y.scale.type).toBe('log');
  });
});
