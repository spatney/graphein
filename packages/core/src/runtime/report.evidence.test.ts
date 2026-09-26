import { describe, expect, it } from 'vitest';
import type { LabelRecord } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { resolveTheme } from '../theme';
import { buildRenderReport } from './report';

function report(labels: LabelRecord[]) {
  const ledger = new EvidenceLedger();
  ledger.reset({ width: 2000, height: 2000 });
  ledger.begin('literal');
  ledger.mark('value', 10, 10, 20, 20, '#000');
  return buildRenderReport({
    type: 'kpi', spec: { type: 'kpi', value: 1 }, data: [], tokens: resolveTheme(),
    size: { width: 2000, height: 2000 }, evidence: ledger.snapshot(), labels,
  });
}

function label(i: number, x = (i % 40) * 45, y = Math.floor(i / 40) * 30): LabelRecord {
  return { role: 'data-label', text: `L${i}`, fullText: `L${i}`, truncated: false,
    box: { x, y, width: 20, height: 12 }, angle: 0, size: 10 };
}

describe('spatial label collision diagnostics', () => {
  it('detects real collisions after label 300 with bounded examples', () => {
    const labels = Array.from({ length: 401 }, (_, i) => label(i));
    labels[400] = label(400, labels[350].box.x, labels[350].box.y);
    const finding = report(labels).diagnostics.find((d) => d.code === 'label-collision');
    expect(finding?.severity).toBe('warning');
    expect(finding?.details).toMatchObject({ collisions: 1, exact: true });
    expect((finding?.details?.examples as unknown[]).length).toBeLessThanOrEqual(3);
  });

  describe('actual mark boundary contrast', () => {
    it.each([
      ['#111111', 1, false],
      ['#ffffff', 1, true],
      ['#111111', 0, true],
      ['#111111', 0.01, true],
    ])('checks the recorded %s boundary at width %s instead of exempting a chart family', (color, width, warns) => {
      const ledger = new EvidenceLedger();
      ledger.reset({ width: 100, height: 100 }, 0, '#ffffff');
      ledger.begin('literal');
      ledger.mark('value', 10, 10, 20, 20, '#fefefe', 1, undefined, 1, '#ffffff', false,
        { color: String(color), opacity: 1, width: Number(width) });
      const r = buildRenderReport({ type: 'kpi', spec: { type: 'kpi', value: 1 }, data: [],
        size: { width: 100, height: 100 }, tokens: resolveTheme(), labels: [], evidence: ledger.snapshot() });
      expect(r.diagnostics.some((d) => d.code === 'low-contrast-mark')).toBe(warns);
      expect(r.diagnostics.some((d) => d.code === 'low-contrast-fill')).toBe(!warns);
    });
  });

  it('does not skip exact dense counts just above the old limit', () => {
    const finding = report(Array.from({ length: 301 }, (_, i) => label(i, 20, 20)))
      .diagnostics.find((d) => d.code === 'label-collision');
    expect(finding?.details).toMatchObject({ collisions: 301 * 300 / 2, exact: true });
  });

  it('uses an honest lower bound instead of unbounded work for pathological density', () => {
    const r = report(Array.from({ length: 2000 }, (_, i) => label(i, 20, 20)));
    const finding = r.diagnostics.find((d) => d.code === 'label-collision');
    expect(finding?.details).toMatchObject({ exact: false, checks: 250_000 });
    expect(finding?.message).toContain('At least');
    expect(r.evidence?.coverage.text).toBe('partial');
    expect((finding?.details?.examples as unknown[]).length).toBeLessThanOrEqual(3);
  });

  it('handles huge finite boxes without iterating through their spatial extent', () => {
    const labels = Array.from({ length: 350 }, (_, i) => label(i));
    labels.push({ ...label(350), box: { x: -1e100, y: 0, width: 2e100, height: 100 } });
    const r = report(labels);
    expect(r.diagnostics.some((d) => d.code === 'label-collision')).toBe(true);
    expect(r.diagnostics.some((d) => d.code === 'invalid-label-geometry')).toBe(false);
  });

  it('reports invalid boxes without entering non-finite spatial loops', () => {
    const r = report([
      { ...label(0), box: { x: NaN, y: 0, width: 10, height: 12 } },
      { ...label(1), box: { x: Number.MAX_VALUE, y: 0, width: Number.MAX_VALUE, height: 12 } },
    ]);
    expect(r.diagnostics.find((d) => d.code === 'invalid-label-geometry')?.details?.count).toBe(2);
    expect(r.ok).toBe(false);
  });
});
