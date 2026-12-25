import { describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { Datum } from '../types';
import { profileColumns, profileData, recommendChart } from './recommend';

describe('conservative recommendation guidance', () => {
  it('keeps the array API and exposes profiles through the existing authoring barrel', () => {
    const rows = [{ category: 'A', value: '10' }, { category: 'B', value: '20' }];
    expect(Array.isArray(recommendChart(rows))).toBe(true);
    expect(profileColumns(rows)[1]).toMatchObject({ type: 'quantitative', quantitative: { numericStrings: 2 } });
    expect(profileData(rows).sampling.mode).toBe('exact');
    const detailed = recommendChart(rows, { detailed: true });
    expect(detailed.recommendations.some((candidate) => candidate.spec.type === 'bar')).toBe(true);
    expect(detailed.profile.rowCount).toBe(2);
  });

  it('returns explicit no-candidate findings for empty and entirely unusable data', () => {
    expect(recommendChart([])).toEqual([]);
    expect(recommendChart([], { detailed: true })).toMatchObject({
      status: 'no-candidate', recommendations: [], findings: expect.arrayContaining([expect.objectContaining({ code: 'empty-data' })]),
    });
    const invalid = recommendChart([{ value: Infinity }, { value: -Infinity }], { detailed: true });
    expect(invalid.status).toBe('no-candidate');
    expect(invalid.recommendations).toEqual([]);
    expect(invalid.findings.some((finding) => finding.code === 'nonfinite-values')).toBe(true);
  });

  it('never proposes signed or zero-only pie/treemap compositions', () => {
    for (const values of [[-1, 2, 3], [0, 0, 0], [1, Infinity, 3]]) {
      const rows = values.map((value, i) => ({ category: `Category ${i}`, value }));
      const result = recommendChart(rows, { detailed: true, intent: 'composition', maxResults: 30 });
      expect(result.recommendations.some((candidate) => candidate.spec.type === 'pie' || candidate.spec.type === 'treemap')).toBe(false);
      if (values.some((value) => value < 0)) {
        expect(result.findings.some((finding) => finding.code === 'signed-composition' && finding.requiresDecision)).toBe(true);
      }
    }
    const positive = recommendChart([{ category: 'A', value: 0 }, { category: 'B', value: 2 }], { maxResults: 30 });
    expect(positive.some((candidate) => candidate.spec.type === 'pie')).toBe(true);
  });

  it('keeps identifier coercion evidence while requiring a role decision', () => {
    const result = recommendChart([{ id: '001', amount: 10 }, { id: '002', amount: 20 }], { detailed: true });
    expect(result.profile.columns.find((column) => column.field === 'id')?.type).toBe('quantitative');
    expect(result.findings.some((finding) => finding.code === 'ambiguous-type' && finding.requiresDecision)).toBe(true);
    expect(result.status).toBe('needs-decision');
  });

  it('discloses multiple plausible measures rather than treating column order as intent', () => {
    const result = recommendChart([
      { month: '2024-01', sales: 10, costs: 6 },
      { month: '2024-02', sales: 20, costs: 8 },
    ], { detailed: true, intent: 'trend' });
    const lines = result.recommendations.filter((candidate) => candidate.spec.type === 'line');
    // Drawing both assumes they share a unit; drawing one, that it is the one that matters.
    expect(lines.map(({ status }) => status)).toEqual(['needs-decision', 'needs-decision']);
    expect(lines[0].findings?.map(({ code }) => code)).toContain('shared-unit');
    const line = lines[1];
    expect(line.findings?.some((finding) => finding.code === 'measure-choice')).toBe(true);
    expect(line.evidence?.intent).toBe('trend');
  });

  it('uses nested field access and never emits a chart with no complete encoded observations', () => {
    const nested = [
      { info: { month: '2024-01' }, metrics: { sales: '10' } },
      { info: { month: '2024-02' }, metrics: { sales: '20' } },
    ];
    const line = recommendChart(nested, { maxResults: 20 }).find((candidate) => candidate.spec.type === 'line');
    expect(line?.spec).toMatchObject({ encoding: { x: { field: 'info.month' }, y: { field: 'metrics.sales' } } });
    expect(recommendChart(nested, { detailed: true }).status).toBe('ready');
    const disjoint = recommendChart([{ month: '2024-01' }, { value: 2 }], { maxResults: 20 });
    expect(disjoint.some((candidate) => candidate.spec.type === 'line')).toBe(false);
    expect(disjoint.some((candidate) => candidate.spec.type === 'table')).toBe(true);
  });

  it('makes duplicate-key and aggregate decisions explicit without changing any input rows', () => {
    const rows = [{ category: 'A', value: 1 }, { category: 'A', value: 2 }];
    const result = recommendChart(rows, { maxResults: 20 });
    const bar = result.find((candidate) => candidate.spec.type === 'bar')!;
    expect(bar.status).toBe('needs-decision');
    expect(bar.findings?.some((finding) => finding.code === 'duplicate-keys' && finding.count === 1)).toBe(true);
    expect(bar.spec.data).toBe(rows);
    expect(bar.spec.transform).toBeUndefined();
    const pie = result.find((candidate) => candidate.spec.type === 'pie')!;
    expect(pie.findings?.some((finding) => finding.code === 'aggregation-choice')).toBe(true);
    expect(pie.spec.data).toBe(rows);
  });

  it('uses target size as evidence, not permission for top-N filtering', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ category: `Category ${i}`, value: i + 1 }));
    const result = recommendChart(rows, { detailed: true, maxResults: 30, targetSize: { width: 240, height: 160 } });
    const bar = result.recommendations.find((candidate) => candidate.spec.type === 'bar')!;
    expect(bar.findings?.some((finding) => finding.code === 'size-cardinality')).toBe(true);
    expect(bar.evidence?.targetSize).toEqual({ width: 240, height: 160 });
    for (const candidate of result.recommendations) {
      expect(candidate.spec.data).toBe(rows);
      expect(candidate.spec.transform).toBeUndefined();
    }
  });

  it('does not invent a gauge maximum or silently drop cyclic flow links', () => {
    const target = recommendChart([{ actual: 82, target: 90 }], { detailed: true, maxResults: 30 });
    expect(target.recommendations.some((candidate) => candidate.spec.type === 'gauge')).toBe(false);
    expect(target.findings.some((finding) => finding.code === 'missing-maximum')).toBe(true);
    const flow = recommendChart([
      { source: 'A', target: 'B', value: 3 },
      { source: 'B', target: 'A', value: 4 },
    ], { detailed: true, maxResults: 30 });
    expect(flow.recommendations.some((candidate) => candidate.spec.type === 'sankey')).toBe(false);
    expect(flow.findings.some((finding) => finding.code === 'flow-cycle')).toBe(true);
    expect(flow.recommendations.find((candidate) => candidate.spec.type === 'network')?.spec).toMatchObject({ directed: true });
  });

  it('returns valid usable candidates or an explicit decision without mutating inputs', () => {
    const fixtures: Datum[][] = [
      [{ label: 'A' }, { label: 'B' }],
      [{ group: 'A', value: null }, { group: 'B', value: '2' }],
      [{ date: '2024-02-29', value: 1 }, { date: '2024-02-30', value: 2 }],
      [{ group: 'A', value: 1e-12 }, { group: 'B', value: 2e-12 }],
      [{ group: 'A', value: 1e100 }, { group: 'B', value: 2e100 }],
    ];
    for (const rows of fixtures) {
      rows.forEach(Object.freeze);
      Object.freeze(rows);
      const before = JSON.stringify(rows);
      const result = recommendChart(rows, { detailed: true, maxResults: 30 });
      expect(result.recommendations.length > 0 || result.status === 'no-candidate').toBe(true);
      for (const candidate of result.recommendations) {
        expect(validateSpec(candidate.spec).errors).toEqual([]);
        if (candidate.evidence?.encoding) expect(candidate.evidence.encoding.usableRows).toBeGreaterThan(0);
      }
      expect(JSON.stringify(rows)).toBe(before);
    }
  });
});
