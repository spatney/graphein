// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToContext } from '../runtime/headless';
import { stressCases } from '../runtime/stress.fixtures';
import { freezeStressData, stressContext } from '../runtime/stress.context';
import { LabelLedger } from '../render/labelLedger';
import { measureText, setMeasureContext } from '../render/text';
import type { Surface } from '../render/surface';
import type { Rect } from '../types';
import { resolveTheme } from '../theme';
import { formatValue } from '../format';
import { contrastRatio, parseColor } from '../color';
import { createSelectionStore } from '../interaction/store';
import { drawKpi } from './kpi';
import { drawMatrix } from './matrix';
import { drawCalendarHeatmap } from './calendarHeatmap';
import { drawList } from './slicers/list';
import { drawDateRange } from './slicers/dateRange';
import { paintTableCanvas, type ViewColumn } from './tableView';

const cases = stressCases();
const size = { width: 240, height: 160 };

interface PaintedText extends Rect {
  text: string;
  size: number;
  color: string;
}

function snapshot() {
  const probe = stressContext(size.width, size.height);
  const text: PaintedText[] = [];
  const paint = probe.ctx.fillText.bind(probe.ctx);
  probe.ctx.fillText = (value: string, x: number, y: number): void => {
    const font = String(probe.ctx.font);
    const fontSize = Number(/([\d.]+)px/.exec(font)?.[1] ?? 12);
    const width = measureText(value, font).width;
    const height = fontSize * 1.2;
    const align = probe.ctx.textAlign;
    const baseline = probe.ctx.textBaseline;
    text.push({
      text: value, size: fontSize, color: String(probe.ctx.fillStyle), width, height,
      x: x - (align === 'right' || align === 'end' ? width : align === 'center' ? width / 2 : 0),
      y: y - (baseline === 'middle' ? height / 2 : baseline === 'alphabetic' || baseline === 'bottom' ? height : 0),
    });
    paint(value, x, y);
  };
  const labels = new LabelLedger();
  const surface = { headless: true, marks: { ctx: probe.ctx }, labels, ...size } as unknown as Surface;
  return { ...probe, text, labels, surface };
}

function expectInside(text: PaintedText[]) {
  for (const label of text.filter((value) => value.text)) {
    expect(label.x, label.text).toBeGreaterThanOrEqual(-0.5);
    expect(label.x + label.width, label.text).toBeLessThanOrEqual(size.width + 0.5);
    expect(label.y, label.text).toBeGreaterThanOrEqual(-0.5);
    expect(label.y + label.height, label.text).toBeLessThanOrEqual(size.height + 0.5);
  }
}

describe('BI and calendar compact fidelity', () => {
  it.each([
    ['kpi', 'huge-numbers', 'text-occluded'],
    ['matrix', 'ordinary', 'text-occluded'],
    ['list', 'long-labels', 'text-occluded'],
    ['dateRange', 'baseline', 'low-contrast-text'],
    ['calendarHeatmap', 'ordinary', 'label-collision'],
  ])('keeps %s %s readable without %s', (type, mutation, code) => {
    const fixtures = cases.filter((c) => c.type === type && c.mutation === mutation && c.variant === 'default');
    expect(fixtures).toHaveLength(8);
    for (const fixture of fixtures) {
      freezeStressData(fixture.spec);
      const probe = stressContext(fixture.size.width, fixture.size.height);
      const report = renderToContext({
        marks: probe.ctx, width: fixture.size.width, height: fixture.size.height,
      }, fixture.spec);
      expect(probe.invalidGeometry).toEqual([]);
      expect(report.evidence?.marks.visible).toBeGreaterThan(0);
      const findings = report.diagnostics.filter((finding) => finding.code === code);
      expect(findings, `${fixture.sizeId}/${fixture.theme}: ${JSON.stringify(findings)}`).toEqual([]);
    }
  });

  it('fits the unchanged KPI value with actual wide-font measurements', () => {
    const measurement = {
      font: '',
      measureText(value: string) {
        return { width: value.length * Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 12) * 0.75 };
      },
    } as CanvasRenderingContext2D;
    setMeasureContext(measurement);
    try {
      const shot = snapshot();
      drawKpi(shot.surface, { type: 'kpi', value: 333333330300 }, resolveTheme('light'), size);
      const value = shot.text.find((label) => label.text === '333,333,330,300')!;
      expect(value).toBeDefined();
      expect(value.size).toBeGreaterThanOrEqual(18);
      expectInside(shot.text);
    } finally {
      setMeasureContext(null);
    }
  });

  it('keeps explicit KPI formatting and extreme sparkline geometry finite', () => {
    const formatted = snapshot();
    drawKpi(formatted.surface, {
      type: 'kpi', value: 333333330300, format: '$,.2f', color: '#112233',
    }, resolveTheme('light'), size);
    expect(formatted.text.some((label) => label.text === '$333,333,330,300.00' && label.color === '#112233')).toBe(true);
    expectInside(formatted.text);

    for (const context of [undefined, { valueProgress: 0.5, sparklineFrom: [1e308, -1e308] }]) {
      const extreme = snapshot();
      drawKpi(extreme.surface, {
        type: 'kpi', value: 1, data: [{ n: -1e308 }, { n: 1e308 }], sparkline: { field: 'n' },
      }, resolveTheme('light'), size, context);
      expect(extreme.invalidGeometry).toEqual([]);
      expect(extreme.paints()).toBeGreaterThan(0);
    }
  });

  it('draws all ordinary matrix column identities and values inside the tile', () => {
    const fixture = cases.find((c) => c.type === 'matrix' && c.mutation === 'ordinary' &&
      c.variant === 'default' && c.sizeId === 'tile' && c.theme === 'light')!;
    const shot = snapshot();
    drawMatrix(shot.surface, fixture.spec, resolveTheme('light'), size);
    for (const name of ['Consumer', 'Business', 'Enterprise']) {
      expect(shot.labels.records.some((label) => label.fullText === name), name).toBe(true);
    }
    expect(shot.text.filter((label) => /^\d+$/.test(label.text))).toHaveLength(6);
    expect(shot.text.every((label) => label.size >= resolveTheme('light').font.size.small)).toBe(true);
    expectInside(shot.text);
  });

  it('windows overly wide headless tables with an explicit cue, not clipped text', () => {
    const shot = snapshot();
    const columns: ViewColumn[] = Array.from({ length: 12 }, (_, i) => ({
      key: `c${i}`, title: `Column ${i + 1}`, align: 'right', width: 118, isMeasure: true,
    }));
    paintTableCanvas({
      ctx: shot.ctx, labels: shot.labels, tokens: resolveTheme('light'),
      rect: { x: 0, y: 0, ...size }, columns, rowCount: 2,
      getCell: (row, col) => ({ value: row * 12 + col, raw: row * 12 + col }),
    });
    expect(columns).toHaveLength(12);
    expect(shot.text.some((label) => label.text.includes('more columns'))).toBe(true);
    expect(shot.labels.suppressed.some((label) => label.reason === 'static-viewport' && label.required)).toBe(true);
    expectInside(shot.text);
  });

  it('retains a real matrix row when a continuation cue cannot also fit', () => {
    const shot = snapshot();
    paintTableCanvas({
      ctx: shot.ctx, labels: shot.labels, tokens: resolveTheme('light'),
      rect: { x: 0, y: 0, width: 240, height: 70 }, rowCount: 8,
      columns: [{ key: 'v', title: 'Value', align: 'right' }],
      getCell: (row) => ({ value: 100 + row, raw: 100 + row }),
    });
    expect(shot.text.some((label) => label.text === '100')).toBe(true);
    expect(shot.labels.suppressed.some((label) => label.reason === 'static-viewport')).toBe(true);
    expectInside(shot.text);
  });

  it('keeps long list labels accessible and reserves a separate overflow cue', () => {
    const shot = snapshot();
    const data = Array.from({ length: 18 }, (_, i) => ({
      group: `Enterprise Customer Success Operations — Western Region Division ${i}`,
    }));
    const store = createSelectionStore({ group: { kind: 'set', field: 'group', values: [data[0].group] } });
    const tokens = resolveTheme('light');
    drawList(shot.surface, { type: 'list', field: 'group', data }, tokens, size, { store });
    const first = shot.labels.records.find((label) => label.fullText === data[0].group)!;
    expect(first.truncated).toBe(true);
    expect(shot.text.some((label) => label.text === data[0].group)).toBe(false);
    const cue = shot.text.find((label) => label.text.includes('more'))!;
    const options = shot.labels.records.filter((label) => data.some((row) => row.group === label.fullText));
    expect(cue.y).toBeGreaterThanOrEqual(Math.max(...options.map((label) => label.box.y + label.box.height)));
    const check = shot.text.find((label) => label.text === '✓')!;
    expect(contrastRatio(parseColor(check.color)!, parseColor(tokens.color.accent)!)).toBeGreaterThanOrEqual(4.5);
    expectInside(shot.text);
  });

  it('uses readable date-range text and stacks full explicitly formatted bounds', () => {
    const shot = snapshot();
    const data = [{ nested: { date: '2024-01-01' } }, { nested: { date: '2024-01-31' } }];
    const format = '%Y-%m-%d %H:%M:%S';
    const tokens = resolveTheme('light');
    drawDateRange(shot.surface, { type: 'dateRange', field: 'nested.date', data, format }, tokens, size);
    const low = formatValue(new Date(2024, 0, 1), format);
    const high = formatValue(new Date(2024, 0, 31), format);
    expect(shot.text.some((label) => label.text === low)).toBe(true);
    expect(shot.text.some((label) => label.text === high)).toBe(true);
    expect(shot.text.find((label) => label.text === high)!.y).toBeGreaterThan(shot.text.find((label) => label.text === low)!.y);
    expectInside(shot.text);
  });

  it('retains every ordinary calendar month by staggering rather than deleting labels', () => {
    const fixture = cases.find((c) => c.type === 'calendarHeatmap' && c.mutation === 'ordinary' &&
      c.variant === 'default' && c.sizeId === 'tile' && c.theme === 'light')!;
    const shot = snapshot();
    drawCalendarHeatmap(shot.surface, fixture.spec, resolveTheme('light'), size);
    const months = shot.text.filter((label) => /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/.test(label.text));
    expect(months).toHaveLength(12);
    expect(new Set(months.map((label) => label.y)).size).toBe(2);
    expect(shot.labels.suppressed.filter((label) => label.path === '/encoding/date')).toEqual([]);
    for (let i = 0; i < months.length; i++) {
      for (let j = i + 1; j < months.length; j++) {
        const a = months[i], b = months[j];
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlap, `${a.text}/${b.text}`).toBe(false);
      }
    }
    expectInside(shot.text);
  });

  it('keeps extreme conditional bars finite without changing their domains', () => {
    const shot = snapshot();
    const domain: [number, number] = [-1e308, 1e308];
    paintTableCanvas({
      ctx: shot.ctx, labels: shot.labels, tokens: resolveTheme('light'),
      rect: { x: 0, y: 0, ...size }, rowCount: 2,
      columns: [{ key: 'v', title: 'Value', align: 'right', conditionalFormat: { type: 'bar', domain, baseline: 'zero' } }],
      conditionalDomains: [domain],
      getCell: (row) => ({ value: row ? 1e308 : -1e308, raw: row ? 1e308 : -1e308 }),
    });
    expect(shot.invalidGeometry).toEqual([]);
    expect(domain).toEqual([-1e308, 1e308]);
  });

  it('preserves finite calendar totals after intermediate overflow and exposes unrepresentable totals', () => {
    for (const values of [[1e308, 1e308, -1e308], [1e308, 1e308]]) {
      const shot = snapshot();
      const data = values.map((value) => Object.freeze({ day: '2024-01-01', value }));
      Object.freeze(data);
      const report = renderToContext({ marks: shot.ctx, ...size }, {
        type: 'calendarHeatmap', data,
        encoding: { date: { field: 'day' }, color: { field: 'value' } },
      });
      expect(shot.invalidGeometry).toEqual([]);
      if (values.length === 3) {
        expect(report.evidence?.data.representedRows).toBe(3);
        expect(report.evidence?.marks.visible).toBe(1);
      } else {
        expect(report.evidence?.data.representedRows).toBe(0);
        expect(report.evidence?.marks.visible).toBe(0);
        expect(report.diagnostics.some((finding) => finding.code === 'unrepresented-data')).toBe(true);
      }
    }
  });
});
