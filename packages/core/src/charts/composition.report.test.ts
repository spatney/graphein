// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ChartSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import { EvidenceLedger } from '../render/evidence';
import { LabelLedger } from '../render/labelLedger';
import { resolveTheme } from '../theme';
import { buildRenderReport } from '../runtime/report';
import { customRenderers } from './index';
import { drawCategoricalLegend } from './chrome';

function draw(spec: ChartSpec, width = 240, height = 160) {
  const strokes: Array<{ color: unknown; opacity: unknown; width: unknown }> = [];
  const styles: Record<string, unknown> = { globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const methods: Record<string, unknown> = {
    save: () => stack.push({ ...styles }),
    restore: () => Object.assign(styles, stack.pop() ?? {}),
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    stroke: () => strokes.push({ color: styles.strokeStyle, opacity: styles.globalAlpha, width: styles.lineWidth }),
  };
  const ctx = new Proxy(styles, {
    get(target, name: string) { return name in target ? target[name] : methods[name] ?? (() => {}); },
    set(target, name: string, value) { target[name] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const tokens = resolveTheme(spec.theme);
  const evidence = new EvidenceLedger();
  evidence.reset({ width, height }, spec.data?.length ?? 0, spec.background ?? tokens.color.background);
  const labels = new LabelLedger();
  const surface = { headless: true, width, height, marks: { ctx }, labels, evidence } as unknown as Surface;
  const original = JSON.stringify(spec);
  customRenderers[spec.type]!(surface, spec, tokens, { width, height });
  expect(JSON.stringify(spec)).toBe(original);
  const report = buildRenderReport({ type: spec.type, spec, tokens, size: { width, height }, data: spec.data ?? [],
    labels: labels.records, suppressedLabels: labels.suppressed, evidence: evidence.snapshot() });
  return { report, labels, surface, tokens, strokes };
}

describe('compact composition allocation', () => {
  it('keeps combo axis titles rather than deleting them solely for compact density', () => {
    const result = draw({ type: 'combo', title: 'Revenue and margin',
      data: [{ month: 'Jan', revenue: 120, margin: 0.31 }, { month: 'Feb', revenue: 150, margin: 0.35 }, { month: 'Mar', revenue: 135, margin: 0.33 }],
      encoding: { x: { field: 'month' } },
      layers: [{ mark: 'bar', encoding: { y: { field: 'revenue' } } },
        { mark: 'line', axis: 'right', encoding: { y: { field: 'margin', format: '.0%' } } }] });
    expect(result.labels.byRole('axis-title').map((label) => label.fullText)).toEqual(expect.arrayContaining(['revenue', 'margin']));
    expect(result.labels.suppressed.some((label) => label.role === 'axis-title')).toBe(false);
  });

  it('preserves explicit combo rotation despite native bar mark preparation', () => {
    const { labels } = draw({ type: 'combo', axes: { x: { labelAngle: 45 } }, legend: false,
      data: [{ month: 'Jan', revenue: 120 }, { month: 'Feb', revenue: 150 }],
      encoding: { x: { field: 'month' } },
      layers: [{ mark: 'bar', encoding: { y: { field: 'revenue' } } }] }, 380, 260);
    expect(labels.records.filter((label) => label.role === 'axis-label' && label.axis === 'x')
      .every((label) => label.angle === -45)).toBe(true);
  });

  it('wraps long combo categories when a full-sized chart has room instead of dropping them', () => {
    const categories = ['Jan', 'Feb', 'Mar'].map((month) =>
      `Enterprise Customer Success Operations Western Region Division ${month}`);
    const { labels, report } = draw({ type: 'combo', title: 'Long category comparison',
      data: categories.map((month, i) => ({ month, revenue: 100 + i * 20, margin: 0.2 + i * 0.05 })),
      encoding: { x: { field: 'month' } },
      layers: [{ mark: 'bar', encoding: { y: { field: 'revenue' } } },
        { mark: 'line', axis: 'right', encoding: { y: { field: 'margin', format: '.0%' } } }],
    }, 820, 460);
    const text = labels.records.filter((label) => label.axis === 'x').map((label) => label.text).join(' ');
    for (const month of ['Jan', 'Feb', 'Mar']) expect(text).toContain(month);
    expect(labels.suppressed.some((label) => label.axis === 'x' && label.required)).toBe(false);
    expect(report.diagnostics.some((d) => d.code === 'label-collision' || d.code === 'text-occluded')).toBe(false);
  });

  it('does not discard funnel stage names because their optional exact values are too wide', () => {
    const { labels, report } = draw({ type: 'funnel', title: 'Conversion',
      data: [{ stage: 'Visits', value: 120000000000 }, { stage: 'Trials', value: 60000000000 }, { stage: 'Paid', value: 25000000000 }],
      encoding: { stage: { field: 'stage' }, value: { field: 'value' } } });
    expect(labels.records.map((label) => label.fullText)).toEqual(expect.arrayContaining(['Visits', 'Trials', 'Paid']));
    expect(labels.suppressed.filter((label) => label.required)).toEqual([]);
    expect(labels.suppressed.some((label) => !label.required)).toBe(true);
    expect(report.evidence?.marks.byKind.stage?.visible).toBe(3);
  });

  it('uses interior badges to retain ordinary Sankey node identities at tile size', () => {
    const { labels, report, strokes } = draw({ type: 'sankey', title: 'Traffic flow',
      data: [{ source: 'Visits', target: 'Signup', value: 100 }, { source: 'Signup', target: 'Trial', value: 60 }, { source: 'Trial', target: 'Paid', value: 25 }],
      encoding: { source: { field: 'source' }, target: { field: 'target' }, value: { field: 'value' } } });
    expect(labels.records.map((label) => label.fullText)).toEqual(expect.arrayContaining(['Visits', 'Signup', 'Trial', 'Paid']));
    expect(labels.suppressed.some((label) => label.required)).toBe(false);
    const bounded = report.evidence?.colors.samples.filter((paint) => paint.boundary) ?? [];
    expect(bounded).toHaveLength(3);
    for (const paint of bounded) expect(strokes).toContainEqual({
      color: paint.boundary!.color, opacity: paint.boundary!.opacity, width: paint.boundary!.width,
    });
    expect(report.diagnostics.some((d) => d.code === 'low-contrast-mark')).toBe(false);
    expect(report.diagnostics.some((d) => d.code === 'low-contrast-fill' && d.severity === 'info')).toBe(true);
  });

  it('prioritizes all ordinary slope names over secondary values when rows are crowded', () => {
    const data = [27.3, 52.5, 59.85, 47.25].flatMap((value, i) =>
      [{ period: 'Before', score: value, segment: `Group ${i}` }, { period: 'After', score: value + 4, segment: `Group ${i}` }]);
    const { labels, report } = draw({ type: 'slope', data,
      encoding: { x: { field: 'period' }, y: { field: 'score' }, series: { field: 'segment' } } });
    expect(labels.records.map((label) => label.fullText)).toEqual(expect.arrayContaining(['Group 0', 'Group 1', 'Group 2', 'Group 3']));
    expect(labels.suppressed.some((label) => label.required)).toBe(false);
    expect(report.diagnostics.some((d) => d.code === 'label-collision')).toBe(false);
  });

  it('does not create a dumbbell legend category for a metadata-only row', () => {
    const { labels, report } = draw({ type: 'dumbbell',
      data: [{ note: 'metadata' }, { category: 'A', group: 'Before', value: 1 }, { category: 'A', group: 'After', value: 2 }],
      encoding: { category: { field: 'category' }, value: { field: 'value' }, group: { field: 'group' } } });
    expect(labels.byRole('legend').map((label) => label.fullText)).toEqual(['Before', 'After']);
    expect(labels.suppressed.some((label) => label.role === 'legend')).toBe(false);
    expect(report.evidence?.marks.byKind.point?.visible).toBe(2);
  });

  it('honors explicit hidden dumbbell legends', () => {
    const { labels } = draw({ type: 'dumbbell', legend: false,
      data: [{ category: 'A', group: 'Before', value: 1 }, { category: 'A', group: 'After', value: 2 }],
      encoding: { category: { field: 'category' }, value: { field: 'value' }, group: { field: 'group' } } });
    expect(labels.byRole('legend')).toEqual([]);
    expect(labels.suppressed.some((label) => label.role === 'legend')).toBe(false);
  });

  it('bounds custom horizontal legends with an honest overflow cue and retained mark space', () => {
    const { surface, labels, tokens } = draw({ type: 'pie', data: [{ key: 'A', value: 1 }],
      legend: false, labels: false, encoding: { theta: { field: 'value' }, color: { field: 'key' } } });
    labels.clear();
    const entries = Array.from({ length: 40 }, (_, i) => ({ label: `Category ${i}`, color: '#2563eb' }));
    const plot = drawCategoricalLegend(surface, tokens, { x: 0, y: 0, width: 240, height: 160 }, entries, 'top');
    expect(plot.height).toBeGreaterThanOrEqual(24);
    expect(labels.byRole('legend').some((label) => /^\+\d+ more$/.test(label.fullText))).toBe(true);
    const omitted = labels.suppressed.reduce((n, label) => n + label.count, 0);
    const names = labels.byRole('legend').filter((label) => label.fullText.startsWith('Category'));
    expect(names.length + omitted).toBe(40);
    expect(names.length).toBeGreaterThan(0);
  });

  it('retains short names in small treemap tiles by reducing badge padding, not fonts', () => {
    const { labels, report, tokens } = draw({ type: 'treemap',
      data: Array.from({ length: 30 }, (_, i) => ({ category: String.fromCharCode(65 + i), value: 1 })),
      encoding: { category: { field: 'category' }, value: { field: 'value' } } });
    expect(report.evidence?.marks.byKind.tile?.drawn).toBe(30);
    const names = labels.records.filter((label) => label.fullText.length === 1 && label.fullText !== '1');
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((label) => label.size === tokens.font.size.small)).toBe(true);
  });
});
