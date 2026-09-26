// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolveTheme } from '../theme';
import { buildRenderReport } from './report';
import { renderToContext } from './headless';
import { starterSpec } from '../spec/templates';
import type { ChartSpec } from '../spec/types';
import { freezeStressData, stressContext } from './stress.context';
import { consumeExpectedDiagnostic } from './stress.expectations';
import type { StressDiagnosticExpectation } from './stress.coverage';
import type { LabelRecord } from '../render/labelLedger';
import { STRESS_VARIANTS } from './stress.fixtures';

describe('independent quality-contract probes', () => {
  it('preserves slope measure-title overrides and honors an explicit axis opt-out', () => {
    for (const show of [undefined, true, false]) {
      const base = starterSpec('slope');
      if (base.type !== 'slope') throw new Error('Expected slope starter');
      const spec: ChartSpec = {
        ...base,
        encoding: { ...base.encoding, y: { ...base.encoding.y, title: 'Explicit measure units' } },
        ...(show === undefined ? {} : { axes: { y: { show } } }),
      };
      const { ctx } = stressContext(820, 460);
      const drawn = new Set<string>();
      const paint = ctx.fillText.bind(ctx);
      ctx.fillText = (text, x, y, maxWidth) => {
        drawn.add(text);
        if (maxWidth == null) paint(text, x, y);
        else paint(text, x, y, maxWidth);
      };
      renderToContext({ marks: ctx, width: 820, height: 460 }, spec);
      expect(drawn.has('Explicit measure units'), show === undefined ? 'explicit field title' : `explicit show:${show}`).toBe(show !== false);
      expect(spec).toHaveProperty('encoding.y.title', 'Explicit measure units');
    }
  });

  it.each(['line', 'area', 'bar', 'scatter'] as const)('preserves all four compact %s facet captions and explicit columns', (type) => {
    const facet = STRESS_VARIANTS.find(({ id }) => id === 'facet')!;
    for (const [width, height, theme] of [[240, 160, 'dark'], [820, 460, 'light']] as const) {
      const spec = { ...facet.apply(starterSpec(type))!, theme } as ChartSpec;
      const before = JSON.stringify(spec);
      const { ctx } = stressContext(width, height);
      const drawn = new Set<string>();
      const paintText = ctx.fillText.bind(ctx);
      ctx.fillText = (text, x, y, maxWidth) => {
        drawn.add(text);
        if (maxWidth == null) paintText(text, x, y);
        else paintText(text, x, y, maxWidth);
      };
      const report = renderToContext({ marks: ctx, width, height }, spec);
      expect(['North', 'South', 'International', 'Long-tail'].filter((caption) => !drawn.has(caption))).toEqual([]);
      expect(spec).toHaveProperty('facet.columns', 1);
      expect(spec.data).toHaveLength(12);
      expect(JSON.stringify(spec)).toBe(before);
      expect(report.evidence?.marks.visible).toBeGreaterThan(0);
      expect(report.diagnostics.some((diagnostic) => diagnostic.code === 'empty-plot')).toBe(false);
    }
  });

  it('keeps only the known waterfall prefix after an unknown delta', () => {
    const spec: ChartSpec = {
      type: 'waterfall',
      data: [{ stage: 'Start', value: 100 }, { stage: 'Unknown', value: null }, { stage: 'Later', value: 35 }],
      encoding: { stage: { field: 'stage' }, value: { field: 'value' } },
    };
    freezeStressData(spec);
    const { ctx } = stressContext(820, 460);
    const report = renderToContext({ marks: ctx, width: 820, height: 460 }, spec);
    expect(spec.data).toHaveLength(3);
    expect(report.evidence?.data).toMatchObject({ inputRows: 3, representedRows: 1, omittedRows: 2 });
    expect(report.evidence?.marks.byKind.bar?.drawn).toBe(1);
    expect(report.diagnostics.some((diagnostic) => diagnostic.code === 'unrepresented-data')).toBe(true);
  });

  it.each(['kpi', 'gauge', 'bullet'] as const)('does not treat ignored rows as omitted data for literal %s', (type) => {
    for (const data of [[], [{ unused: 7 }]]) {
      const spec = { ...starterSpec(type), value: 0, data } as ChartSpec;
      freezeStressData(spec);
      const { ctx } = stressContext(380, 260);
      const report = renderToContext({ marks: ctx, width: 380, height: 260 }, spec);
      expect(report.evidence?.marks.visible).toBeGreaterThan(0);
      expect(report.evidence?.data).toMatchObject({
        inputRows: data.length, representation: 'literal', representedRows: 0, omittedRows: 0,
      });
      expect(report.diagnostics.some((diagnostic) => ['empty-data', 'unrepresented-data'].includes(diagnostic.code))).toBe(false);
    }
  });

  it('observes collisions above the former 300-label blind spot', () => {
    const labels: LabelRecord[] = Array.from({ length: 400 }, (_, i) => ({
      role: 'data-label',
      text: `Observation ${i}`,
      fullText: `Observation ${i}`,
      truncated: false,
      box: { x: 20, y: 20, width: 80, height: 14 },
      size: 12,
      angle: 0,
    }));
    const report = buildRenderReport({
      type: 'kpi',
      spec: { type: 'kpi', value: 1 },
      data: [],
      size: { width: 820, height: 460 },
      tokens: resolveTheme('light'),
      labels,
    });
    const collision = report.diagnostics.find((diagnostic) => diagnostic.code === 'label-collision');
    expect(collision, '400 collocated drawn labels cannot be reported collision-free').toBeDefined();
    expect(collision!.severity).toBe('warning');
    expect(collision!.details?.collisions).toBe(79_800);
    expect(collision!.details?.exact).toBe(true);
    expect(JSON.stringify(collision).length, 'diagnostic examples stay bounded').toBeLessThan(5000);
  });

  it('does not confuse canvas setup calls with paint or overlook non-finite geometry', () => {
    const probe = stressContext(240, 160);
    probe.ctx.save();
    probe.ctx.beginPath();
    probe.ctx.translate(1, 2);
    probe.ctx.restore();
    expect(probe.paints()).toBe(0);
    probe.ctx.fillRect(10, 20, 30, 40);
    expect(probe.paints()).toBe(1);
    probe.ctx.lineTo(Number.NaN, 3);
    probe.ctx.arc(0, 0, Number.POSITIVE_INFINITY, 0, Math.PI);
    expect(probe.invalidGeometry).toHaveLength(2);
  });

  it('never turns a fixture-specific limitation into a blanket diagnostic waiver', () => {
    const allowances: StressDiagnosticExpectation[] = [{
      code: 'labels-suppressed', max: 1, maxAffected: 4,
      details: { role: 'axis-label', reason: 'collision' },
      reason: 'Four known categorical labels compete for this explicit small fixture.',
    }];
    const diagnostic = {
      code: 'labels-suppressed', severity: 'warning' as const, message: 'Labels omitted.',
      details: { role: 'axis-label', reason: 'collision', count: 4 },
    };
    expect(consumeExpectedDiagnostic(allowances, { ...diagnostic, code: 'marks-clipped' })).toBe(false);
    expect(consumeExpectedDiagnostic(allowances, { ...diagnostic, details: { ...diagnostic.details, role: 'title' } })).toBe(false);
    expect(consumeExpectedDiagnostic(allowances, { ...diagnostic, details: { ...diagnostic.details, count: 5 } })).toBe(false);
    expect(consumeExpectedDiagnostic(allowances, { ...diagnostic, details: { ...diagnostic.details, viewId: 'another-view' } })).toBe(false);
    expect(consumeExpectedDiagnostic(allowances, diagnostic)).toBe(true);
    expect(consumeExpectedDiagnostic(allowances, diagnostic)).toBe(false);
  });
});
