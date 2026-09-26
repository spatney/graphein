import { describe, expect, it } from 'vitest';
import { validateSpec } from './validate';
import { repairSpec } from './repair';
import { starterSpec } from './templates';

describe('validation data evidence', () => {
  it('finds fields across heterogeneous rows and reports sparsity as advisory', () => {
    const result = validateSpec({
      type: 'bar', data: [{ category: 'A' }, { category: 'B', value: '2' }],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((finding) => finding.message.includes('not found'))).toBe(false);
    expect(result.warnings.find((finding) => finding.rule === 'data-missing-values')).toMatchObject({
      path: 'encoding.y.field', severity: 'info', evidence: { missing: 1, present: 1, valid: 1, invalid: 0 },
    });
  });

  it('finds nested fields and transform inputs in later rows', () => {
    const result = validateSpec({
      type: 'bar', data: [{ category: 'A' }, { category: 'B', metrics: { value: 2 } }],
      transform: [{ calculate: 'datum.metrics.value', as: 'value' }],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((finding) => finding.message.includes('not found'))).toBe(false);
    const nested = validateSpec({
      type: 'bar', data: [{ category: 'A' }, { category: 'B', metrics: { value: 2 } }],
      encoding: { x: { field: 'category' }, y: { field: 'metrics.value' } },
    });
    expect(nested.warnings.some((finding) => finding.message.includes('not found'))).toBe(false);
  });

  it('preserves typo suggestions using the union of fields, not the first row', () => {
    const result = validateSpec({
      type: 'line', data: [{ users: 1 }, { month: '2024-01', users: 2 }],
      encoding: { x: { field: 'monht' }, y: { field: 'users' } },
    });
    expect(result.warnings.find((finding) => finding.path === 'encoding.x.field')).toMatchObject({
      suggestion: { kind: 'field', candidates: expect.arrayContaining(['month']) },
    });
    expect(result.warnings.find((finding) => finding.path === 'encoding.x.field')?.message).toContain('any data row');
  });

  it('separates invalid measures and dates from missing values without structural errors', () => {
    const result = validateSpec({
      type: 'line',
      data: [
        { date: '2024-02-29', value: '2' }, { date: '2024-02-30', value: Infinity },
        { date: null, value: '' }, { date: '2024-03-01', value: 'Infinity' },
      ],
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value' } },
    });
    expect(result.valid).toBe(true);
    expect(result.warnings.find((finding) => finding.rule === 'data-invalid-values' && finding.path === 'encoding.y.field')).toMatchObject({
      severity: 'warning', requiresDecision: true, evidence: { invalid: 2, missing: 1, valid: 1 },
    });
    expect(result.warnings.find((finding) => finding.rule === 'data-invalid-values' && finding.path === 'encoding.x.field')?.evidence?.invalid).toBe(1);
  });

  it('profiles effective transform output, not removed or renamed raw fields', () => {
    const result = validateSpec({
      type: 'bar', data: [{ group: 'A', raw: '3' }, { group: 'A', raw: '2' }],
      transform: [{ aggregate: [{ field: 'raw', op: 'sum', as: 'total' }], groupby: ['group'] }],
      encoding: { x: { field: 'group' }, y: { field: 'total' } },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((finding) => finding.rule?.startsWith('data-'))).toEqual([]);
  });

  it('distinguishes malformed rows and nonfinite literals from sparse records', () => {
    const spec = { type: 'bar', encoding: { x: { field: 'x' }, y: { field: 'y' } } };
    expect(validateSpec({ ...spec, data: [{}, { x: 'A', y: 2 }] }).valid).toBe(true);
    expect(validateSpec({ ...spec, data: [null, { x: 'A', y: 2 }] }).errors).toContainEqual({
      path: 'data[0]', message: 'Each data row must be a record.',
    });
    expect(validateSpec({ type: 'kpi', value: Infinity }).errors.some((finding) => finding.path === 'value')).toBe(true);
  });

  it.each(['kpi', 'gauge', 'bullet'] as const)('rejects supplied non-array data for %s', (type) => {
    const starter = starterSpec(type);
    for (const data of ['not-an-array', null, {}]) {
      const result = validateSpec({ ...starter, data });
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual({ path: 'data', message: '"data" must be an array of records.' });
    }
    expect(validateSpec({ ...starter, data: undefined, value: 2 }).valid).toBe(true);
    expect(validateSpec({ ...starter, data: [], value: 2 }).valid).toBe(true);
  });

  it('does not infer an ambiguous measure, identifier role, or aggregation during repair', () => {
    const input = { type: 'line', data: [{ date: '2024-01', sales: 2, cost: 1 }, { date: '2024-02', sales: 4, cost: 2 }] };
    expect(repairSpec(input, { level: 'data' }).applied).toEqual([]);
    const identifiers = { type: 'bar', data: [{ id: '001', value: 2 }, { id: '002', value: 3 }] };
    expect(repairSpec(identifiers, { level: 'data' }).applied).toEqual([]);
    const repeated = { type: 'bar', data: [{ category: 'A', value: 1 }, { category: 'A', value: 2 }] };
    expect(repairSpec(repeated, { level: 'data' }).applied).toEqual([]);
    const dates = { type: 'line', data: [{ ordered: '2024-01', shipped: '2024-02', value: 1 }, { ordered: '2024-02', shipped: '2024-03', value: 2 }] };
    expect(repairSpec(dates, { level: 'data' }).applied).toEqual([]);
    const malformed = { data: [null, { date: '2024-01', value: 1 }, { date: '2024-02', value: 2 }] };
    expect(repairSpec(malformed, { level: 'data' }).applied).toEqual([]);
    expect(input).not.toHaveProperty('encoding');
  });

  it('repairs a typo against the transform step context, including produced fields', () => {
    const result = repairSpec({
      type: 'bar', data: [{ category: 'A', value: 1 }, { category: 'A', value: 2 }],
      transform: [{ aggregate: [{ field: 'value', op: 'sum', as: 'total' }], groupby: ['category'] }],
      encoding: { x: { field: 'category' }, y: { field: 'totla' } },
    }, { level: 'data' });
    expect(result.applied).toContainEqual({ op: 'replace', path: '/encoding/y/field', value: 'total' });
    expect(validateSpec(result.spec).errors).toEqual([]);
  });
});
