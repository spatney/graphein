// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { dashboardStressCases } from './dashboardStress.fixtures';
import { renderDashboardToContext } from './dashboardHeadless';
import { stressContext } from './stress.context';
import { LabelLedger, labelsOverlap, type LabelRecord } from '../render/labelLedger';
import { contrastRatio, parseColor } from '../color';
import type { DashboardSpec } from '../spec/dashboard';

const fixtures = dashboardStressCases().filter((fixture) =>
  ((fixture.id === 'thirteen-view-kpi-first-many' || fixture.id === 'twelve-view-auto-page-chrome') &&
    ['card', 'page', 'wide'].includes(fixture.sizeId)) ||
  (fixture.id === 'six-view-sidebar-empty' && fixture.sizeId === 'wide'));

function captureLabels<T>(render: () => T) {
  const ledgers = new Set<LabelLedger>();
  const add = LabelLedger.prototype.add;
  const spy = vi.spyOn(LabelLedger.prototype, 'add').mockImplementation(function (this: LabelLedger, label: LabelRecord) {
    ledgers.add(this);
    add.call(this, label);
  });
  try {
    return { result: render(), ledgers };
  } finally {
    spy.mockRestore();
  }
}

function paintProbe(width: number, height: number) {
  const probe = stressContext(width, height);
  const text: { text: string; x: number; y: number; color: string; font: string }[] = [];
  const fillText = probe.ctx.fillText.bind(probe.ctx);
  probe.ctx.fillText = (value, x, y) => {
    text.push({ text: value, x, y, color: String(probe.ctx.fillStyle), font: probe.ctx.font });
    fillText(value, x, y);
  };
  return { ...probe, text };
}

function chromeLabels(ledgers: Set<LabelLedger>): LabelRecord[] {
  return [...ledgers].find((ledger) => ledger.records.some((label) => label.path?.startsWith('/views/')))?.records ?? [];
}

describe('headless dashboard flat-label allocation', () => {
  it.each(fixtures)('$id/$sizeId keeps the affected flat labels separate', (fixture) => {
    const probe = stressContext(fixture.size.width, fixture.size.height);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, ...fixture.size }, fixture.spec));
    const affected = fixture.id === 'thirteen-view-kpi-first-many' ? ['trend-a', 'trend-b'] : ['l1', 'l2'];
    const collisions = result.diagnostics.filter((finding) => finding.code === 'label-collision' &&
      (fixture.id === 'six-view-sidebar-empty'
        ? finding.details?.scope === 'dashboard-chrome'
        : affected.includes(finding.viewId ?? '')));
    const pairs: unknown[] = [];
    for (const ledger of ledgers) {
      const flat = ledger.records.filter((label) => label.angle === 0);
      for (let i = 0; i < flat.length && pairs.length < 3; i++) {
        for (let j = i + 1; j < flat.length && pairs.length < 3; j++) {
          if (labelsOverlap(flat[i], flat[j], 0.5)) pairs.push([flat[i], flat[j]].map((label) => ({
            text: label.text.slice(0, 45), role: label.role, box: label.box, path: label.path,
          })));
        }
      }
    }
    expect(probe.invalidGeometry).toEqual([]);
    expect(collisions.length, JSON.stringify({ examples: collisions.map((finding) => finding.details?.examples), pairs })).toBe(0);
  });

  it('draws views from the rows its own transform makes', () => {
    const probe = paintProbe(600, 300);
    const report = renderDashboardToContext({ marks: probe.ctx, width: 600, height: 300 }, {
      type: 'dashboard', data: [{ price: '$1,000' }, { price: '$234' }], transform: [{ parse: { price: 'number' } }],
      views: [{ id: 'total', spec: { type: 'kpi', value: { field: 'price', aggregate: 'sum' } } }],
    });
    expect(report.ok).toBe(true);
    expect(probe.text.map(({ text }) => text)).toContain('1,234');
  });

  it('actually paints the sidebar and chart headers at separate card positions', () => {
    const fixture = fixtures.find((value) => value.id === 'six-view-sidebar-empty')!;
    const probe = paintProbe(fixture.size.width, fixture.size.height);
    const { ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, ...fixture.size }, fixture.spec));
    const labels = chromeLabels(ledgers);
    const search = labels.find((label) => label.path === '/views/0/title')!;
    const bar = labels.find((label) => label.path === '/views/4/title')!;
    expect(bar.box.y).toBeGreaterThan(search.box.y + search.box.height);
    for (const label of [search, bar]) {
      expect(probe.text.filter((paint) => paint.text === label.text &&
        paint.x === label.box.x && paint.y === label.box.y)).toHaveLength(1);
    }
  });

  it('stacks wrapped slicer rows below the tallest card of the row above', () => {
    const rects: { y: number; h: number }[] = [];
    const probe = stressContext(500, 900);
    probe.ctx.strokeRect = (_x, y, _w, h) => { rects.push({ y, h }); };
    renderDashboardToContext({ marks: probe.ctx, width: 500, height: 900 }, {
      type: 'dashboard', data: [{ region: 'West', day: '2024-01-01' }, { region: 'East', day: '2024-03-01' }],
      views: [
        { id: 'dates', spec: { type: 'dateRange', field: 'day' } }, { id: 'a', spec: { type: 'dropdown', field: 'region' } },
        { id: 'b', spec: { type: 'search', field: 'region' } }, { id: 'c', spec: { type: 'dropdown', field: 'region', param: 'c' } },
      ],
    });
    const [dates, , below, last] = rects;
    expect(below.y).toBeGreaterThan(dates.y + dates.h);
    expect(last.y).toBe(below.y);
  });

  it('lists seeded selections in the filter bar, above the views', () => {
    const paint = (filterBar: boolean, seeded: boolean) => {
      const probe = paintProbe(800, 500);
      const report = renderDashboardToContext({ marks: probe.ctx, width: 800, height: 500 }, {
        type: 'dashboard', title: 'Sales', filterBar, data: [{ order_region: 'West', sales: 3 }, { order_region: 'East', sales: 4 }],
        params: seeded ? [{ name: 'order_region', select: { type: 'point' }, value: { kind: 'set', field: 'order_region', values: ['West'] } }] : [],
        views: [{ id: 'region', spec: { type: 'list', field: 'order_region' } }, { id: 'total', title: 'Total', spec: { type: 'kpi', value: { field: 'sales' } } }],
      });
      return { report, chip: probe.text.find(({ text }) => text === 'Order region: West'), card: probe.text.find(({ text }) => text === 'Total')! };
    };
    const { chip, card, report } = paint(true, true);
    expect(chip!.y).toBeLessThan(card.y);
    expect(report.diagnostics.filter(({ severity }) => severity !== 'info')).toEqual([]);
    expect(card.y).toBeGreaterThan(paint(false, true).card.y);
    expect(paint(true, false).chip).toBeUndefined();
  });

  it('keeps default chrome text readable on the explicitly light page in dark mode', () => {
    for (const fixture of fixtures.filter((value) => value.id === 'twelve-view-auto-page-chrome' && value.theme === 'dark')) {
      const probe = stressContext(fixture.size.width, fixture.size.height);
      const report = renderDashboardToContext({ marks: probe.ctx, ...fixture.size }, fixture.spec);
      const warnings = report.diagnostics.filter((finding) => finding.code === 'low-contrast-text' &&
        finding.details?.scope === 'dashboard-chrome');
      expect(warnings).toEqual([]);
    }
  });

  it('chooses readable painted defaults on opaque and composited card backgrounds', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', theme: 'light', background: '#ffffff',
      layout: { cols: 2, rowHeight: 150, padding: 12, breakpoints: [] },
      views: [
        { id: 'dark', title: 'Dark card', subtitle: 'Default subtitle', background: '#172554',
          x: 1, y: 1, w: 1, h: 1, spec: { type: 'kpi', value: 1 } },
        { id: 'tint', title: 'Tinted card', subtitle: 'Readable tint', background: 'rgba(0, 0, 0, 0.85)',
          x: 2, y: 1, w: 1, h: 1, spec: { type: 'kpi', value: 2 } },
      ],
    };
    const probe = paintProbe(640, 300);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 640, height: 300 }, spec));
    const labels = chromeLabels(ledgers).filter((label) => label.path?.startsWith('/views/'));
    expect(labels).toHaveLength(4);
    for (const label of labels) {
      const painted = probe.text.find((paint) => paint.text === label.text && paint.x === label.box.x && paint.y === label.box.y)!;
      expect(painted).toBeDefined();
      expect(parseColor(painted.color)).toEqual(parseColor(label.color!));
      const background = parseColor(label.background!)!;
      expect(background.a).toBe(1);
      expect(contrastRatio(parseColor(painted.color)!, background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(result.diagnostics.filter((finding) => finding.code === 'low-contrast-text' &&
      finding.details?.scope === 'dashboard-chrome')).toEqual([]);
  });

  it('preserves explicit dashboard and per-view text tokens instead of waiving their contrast findings', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', theme: { color: { text: '#112233', textMuted: '#334455' } },
      layout: { cols: 2, rowHeight: 180, padding: 12, breakpoints: [] },
      views: [
        { id: 'explicit', title: 'Explicit title', subtitle: 'Explicit subtitle', background: '#000000',
          w: 1, h: 1, spec: { type: 'kpi', value: 1 } },
        { id: 'local', title: 'Per-view title', background: '#000000', w: 1, h: 1,
          spec: { type: 'kpi', value: 2, background: '#000000', theme: { color: { text: '#bbccdd' } } } },
      ],
    };
    const probe = paintProbe(640, 350);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 640, height: 350 }, spec));
    const labels = chromeLabels(ledgers);
    expect(labels.find((label) => label.path === '/views/0/title')?.color).toBe('#112233');
    expect(labels.find((label) => label.path === '/views/0/subtitle')?.color).toBe('#334455');
    expect(labels.find((label) => label.path === '/views/1/title')?.color).toBe('#bbccdd');
    expect(result.diagnostics.some((finding) => finding.code === 'low-contrast-text' &&
      finding.details?.scope === 'dashboard-chrome')).toBe(true);
  });

  it('reserves line heights for explicit fonts and uses the requested font family', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', title: 'Large title', subtitle: 'Large subtitle',
      theme: { font: { family: 'monospace', size: { title: 34, base: 24, small: 18 } } },
      layout: { cols: 1, rowHeight: 180, padding: 12, breakpoints: [] },
      views: [{ id: 'card', title: 'Card title', subtitle: 'Card subtitle', h: 2,
        spec: { type: 'kpi', value: 1 } }],
    };
    const probe = paintProbe(700, 600);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 700, height: 600 }, spec));
    const labels = chromeLabels(ledgers);
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) expect(labelsOverlap(labels[i], labels[j], 0.5)).toBe(false);
      expect(probe.text.find((paint) => paint.text === labels[i].text)?.font).toContain('monospace');
    }
    expect(labels.find((label) => label.path === '/title')?.size).toBe(34);
    expect(result.diagnostics.filter((finding) => finding.code === 'label-collision' &&
      finding.details?.scope === 'dashboard-chrome')).toEqual([]);
  });

  it('avoids a caller-pinned card without moving its explicit coordinates', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', layout: { cols: 2, rowHeight: 100, gap: 8, padding: 0, breakpoints: [] },
      views: [
        { id: 'auto', title: 'Automatic', w: 1, h: 1, spec: { type: 'kpi', value: 1 } },
        { id: 'fixed', title: 'Pinned', x: 1, y: 1, w: 1, h: 1, spec: { type: 'kpi', value: 2 } },
      ],
    };
    const probe = stressContext(640, 400);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 640, height: 400 }, spec));
    const labels = chromeLabels(ledgers);
    const automatic = labels.find((label) => label.path === '/views/0/title')!;
    const pinned = labels.find((label) => label.path === '/views/1/title')!;
    expect(pinned.box.y).toBe(8);
    expect(automatic.box.x).toBeGreaterThan(pinned.box.x + pinned.box.width);
    expect(labelsOverlap(automatic, pinned, 0.5)).toBe(false);
    expect(result.diagnostics.filter((finding) => finding.code === 'label-collision' &&
      finding.details?.scope === 'dashboard-chrome')).toEqual([]);
    expect(spec.views[1]).toMatchObject({ x: 1, y: 1, w: 1, h: 1 });
  });

  it('does not guess a page backdrop behind an explicitly overlapping translucent card', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', layout: { cols: 1, rowHeight: 200, padding: 0, breakpoints: [] },
      views: [
        { id: 'back', title: 'Back card', x: 1, y: 1, w: 1, h: 1, background: '#111111',
          spec: { type: 'kpi', value: 1 } },
        { id: 'front', title: 'Front card', x: 1, y: 1, w: 1, h: 1, background: 'rgba(0, 0, 0, 0.1)',
          spec: { type: 'kpi', value: 2 } },
      ],
    };
    const probe = stressContext(400, 300);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 400, height: 300 }, spec));
    const labels = chromeLabels(ledgers);
    const back = labels.find((label) => label.path === '/views/0/title')!;
    const front = labels.find((label) => label.path === '/views/1/title')!;
    expect(front.box.y).toBe(back.box.y);
    expect(parseColor(front.background!)?.a).toBe(0.1);
    expect(result.diagnostics.some((finding) => finding.code === 'label-collision' &&
      finding.details?.scope === 'dashboard-chrome')).toBe(true);
  });

  it('reports natural dashboard size and exact clipping without shrinking or collapsing content', () => {
    const fixture = fixtures.find((value) => value.id === 'six-view-sidebar-empty')!;
    const before = JSON.stringify(fixture.spec);
    const probe = stressContext(fixture.size.width, fixture.size.height);
    const report = renderDashboardToContext({ marks: probe.ctx, ...fixture.size }, fixture.spec);
    const clipped = report.diagnostics.filter((finding) => finding.code === 'view-clipped');
    expect(clipped.map((finding) => finding.viewId)).toEqual(['empty-line']);
    expect(clipped[0]).toMatchObject({
      severity: 'warning', path: '/views/5',
      details: {
        viewport: { x: 0, y: 0, width: 1280, height: 720 },
        viewBounds: { x: 328.5, y: 596, width: 623, height: 350 },
        contentBounds: { x: 336.5, y: 638, width: 607, height: 300 },
        visibleWidth: 607, visibleHeight: 82, visibleCardHeight: 124,
        neededSize: { width: 1280, height: 958 },
      },
    });
    expect(report.diagnostics.some((finding) => finding.code === 'empty-view' || finding.code === 'view-render-error')).toBe(false);
    const child = report.views?.find((view) => view.id === 'empty-line')!.report;
    expect(child.size).toEqual({ width: 607, height: 300 });
    const tall = stressContext(1280, 958);
    const expanded = renderDashboardToContext({ marks: tall.ctx, width: 1280, height: 958 }, fixture.spec);
    expect(expanded.diagnostics.filter((finding) => finding.code === 'view-clipped')).toEqual([]);
    expect(expanded.views?.find((view) => view.id === 'empty-line')!.report.size).toEqual(child.size);
    expect(JSON.stringify(fixture.spec)).toBe(before);
  });

  it('uses shared responsive hiding and preserves natural dimensions for offscreen cards', () => {
    const spec: DashboardSpec = {
      type: 'dashboard', layout: { cols: 12, rowHeight: 100, gap: 10, padding: 0, navigators: 'inline' },
      views: [
        { id: 'first', title: 'First', w: 12, h: 2, spec: { type: 'kpi', value: 1 } },
        { id: 'second', title: 'Second', w: 12, h: 2, spec: { type: 'kpi', value: 2 } },
        { id: 'hidden', responsive: [{ maxWidth: 600, hidden: true }], spec: { type: 'kpi', value: 3 } },
      ],
    };
    const probe = stressContext(400, 180);
    const report = renderDashboardToContext({ marks: probe.ctx, width: 400, height: 180 }, spec);
    expect(report.views?.map((view) => view.id)).toEqual(['first', 'second']);
    const second = report.diagnostics.find((finding) => finding.code === 'view-clipped' && finding.viewId === 'second')!;
    expect(second).toMatchObject({ severity: 'warning', details: {
      visibleWidth: 384, visibleHeight: 0, neededSize: { width: 400, height: 430 },
    } });
    expect(report.views?.find((view) => view.id === 'second')!.report.size).toEqual({ width: 384, height: 160 });
    expect(report.diagnostics.some((finding) => finding.code === 'empty-view')).toBe(false);
  });

  it('matches browser dashboard structure by rendering top navigators before collapsed section headers', () => {
    const spec: DashboardSpec = {
      type: 'dashboard',
      data: [{ region: 'West', month: 'Jan', sales: 1 }],
      layout: { cols: 2, rowHeight: 100, gap: 8, padding: 0,
        sections: [{ title: 'Collapsed group', views: ['chart'], collapsed: true }] },
      views: [
        { id: 'region', title: 'Region filter', spec: { type: 'dropdown', field: 'region' } },
        { id: 'chart', title: 'Chart', spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } } },
      ],
    };
    const probe = stressContext(640, 360);
    const { result, ledgers } = captureLabels(() =>
      renderDashboardToContext({ marks: probe.ctx, width: 640, height: 360 }, spec));
    const labels = chromeLabels(ledgers);
    expect(result.views?.map((view) => view.id)).toEqual(['region']);
    expect(labels.find((label) => label.text === 'Collapsed group')).toBeDefined();
    const nav = labels.find((label) => label.path === '/views/0/title')!;
    const section = labels.find((label) => label.text === 'Collapsed group')!;
    expect(nav.box.y).toBeLessThan(section.box.y);
  });
});
