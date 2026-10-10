// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DashboardSpec } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { placeViews, renderDashboard, resolveDashboardLayout, resolveDashboardSections } from './dashboard';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  restoreCanvasStub();
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

const spec = (type = 'kpi') =>
  type === 'kpi'
    ? ({ type: 'kpi', value: 1 } as const)
    : ({ type: 'bar', data: [{ x: 'A', y: 1 }], encoding: { x: { field: 'x' }, y: { field: 'y' } } } as const);

describe('dashboard layout helpers', () => {
  it('keeps legacy layout defaults when new chrome fields are absent', () => {
    expect(resolveDashboardLayout()).toMatchObject({ cols: 12, rowHeight: 96, gap: 14 });
  });

  it('builds explicit sections plus an implicit trailing section', () => {
    const layout = resolveDashboardLayout({
      sections: [{ title: 'A', views: ['a'], cols: 6, rowHeight: 80 }],
    });
    const sections = resolveDashboardSections(
      [
        { id: 'a', spec: spec() },
        { id: 'b', spec: spec('bar') },
      ],
      layout,
    );
    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatchObject({ cols: 6, rowHeight: 80, explicit: true });
    expect(sections[0].views.map((v) => v.id)).toEqual(['a']);
    expect(sections[1].views.map((v) => v.id)).toEqual(['b']);
  });
});

describe('dashboard validation', () => {
  it('validates sections, card chrome, responsive spans, and page chrome', () => {
    const dash: DashboardSpec = {
      type: 'dashboard',
      data: [{ month: '2024-01', sales: 10 }],
      layout: {
        preset: 'kpi-first',
        density: 'compact',
        padding: 8,
        maxWidth: 900,
        sections: [{ title: 'Overview', views: ['k'] }],
      },
      views: [
        {
          id: 'k',
          title: 'Revenue',
          accent: '#14b8a6',
          padding: 'standard',
          responsive: [{ maxWidth: 600, w: 12, h: 2 }],
          spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } },
        },
      ],
    };
    expect(validateSpec(dash).errors).toEqual([]);
  });

  it('rejects duplicate section assignments and bad responsive rules', () => {
    const result = validateSpec({
      type: 'dashboard',
      data: [{ sales: 1 }],
      layout: { sections: [{ views: ['k'] }, { views: ['k', 'missing'] }], density: 'tight' },
      views: [{ id: 'k', responsive: [{ maxWidth: 'small' }], spec: { type: 'kpi', value: 1 } }],
    });
    expect(result.errors.map((e) => e.path)).toEqual(
      expect.arrayContaining([
        'views[0].responsive[0].maxWidth',
        'layout.density',
        'layout.sections[1].views[0]',
        'layout.sections[1].views[1]',
      ]),
    );
  });

  it('validates the documented sections example', () => {
    const example = JSON.parse(
      readFileSync(resolve(process.cwd(), '..', '..', 'docs', 'examples', 'dashboard-sections.json'), 'utf8'),
    );
    expect(validateSpec(example).errors).toEqual([]);
  });
});

describe('renderDashboard', () => {
  const rows = [
    { region: 'West', month: 'Jan', sales: 10 },
    { region: 'East', month: 'Jan', sales: 6 },
    { region: 'West', month: 'Feb', sales: 14 },
    { region: 'East', month: 'Feb', sales: 8 },
  ];

  const dashboard = (over: Partial<DashboardSpec> = {}): DashboardSpec => ({
    type: 'dashboard',
    title: 'Sales dashboard',
    subtitle: 'Regional performance',
    data: rows,
    dimensions: { width: 900, height: 520 },
    layout: {
      preset: 'kpi-first',
      density: 'compact',
      maxWidth: 1000,
      sections: [{ id: 'main', title: 'Main', subtitle: 'Charts', views: ['total', 'trend'], cols: 6, rowHeight: 70 }],
    },
    views: [
      { id: 'region', title: 'Region', spec: { type: 'dropdown', field: 'region', multiple: true }, w: 3, h: 2 },
      { id: 'total', title: 'Total sales', accent: '#14b8a6', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
      {
        id: 'trend',
        title: 'Trend',
        responsive: [{ maxWidth: 500, hidden: true }],
        spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } } },
      },
    ],
    interactions: 'auto',
    ...over,
  });

  const mount = () => {
    const c = document.createElement('div');
    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 900 });
    Object.defineProperty(c, 'clientHeight', { configurable: true, value: 520 });
    document.body.appendChild(c);
    return c;
  };

  it('mounts dashboard chrome, sections, navigators, and view instances', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard());
    expect(c.querySelector('.graphein-dashboard')).toBeTruthy();
    expect(c.textContent).toContain('Sales dashboard');
    expect(c.textContent).toContain('Main');
    expect(c.querySelectorAll('[data-view-id]')).toHaveLength(3);
    expect(d.views).toHaveLength(3);
    expect(d.views.map((v) => v.report().type)).toEqual(['dropdown', 'kpi', 'bar']);
    d.destroy();
    expect(c.children).toHaveLength(0);
  });

  it('injects scoped dashboard styles and marks view cells', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard());
    const style = c.querySelector('.graphein-dashboard > style[data-graphein-dashboard-style]');
    expect(style?.textContent).toContain('.graphein-dashboard .graphein-dashboard-cell:focus-visible');
    expect(style?.textContent).toContain('outline: 2px solid #0d9488');
    const cells = c.querySelectorAll('[data-view-id]');
    expect(cells).toHaveLength(3);
    expect([...cells].every((cell) => cell.classList.contains('graphein-dashboard-cell'))).toBe(true);
    d.destroy();
  });

  it('shares dashboard selections, notifies listeners, and cross-filters chart rows', () => {
    const d = renderDashboard(mount(), dashboard());
    const chart = d.views.find((v) => v.report().type === 'bar')!;
    expect(chart.report().markCount).toBe(4);
    const events: Array<[string, unknown]> = [];
    const off = d.on('selectionchange', (name, value) => events.push([name, value]));

    d.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });

    expect(d.getSelection('region')).toEqual({ kind: 'set', field: 'region', values: ['West'] });
    expect(events).toHaveLength(1);
    expect(chart.report().markCount).toBe(2);
    off();
    d.clearSelection('region');
    expect(events).toHaveLength(1);
    expect(chart.report().markCount).toBe(4);
    d.destroy();
  });

  it('never filters the source on its own click (it self-dims, keeps all marks)', () => {
    const d = renderDashboard(mount(), dashboard());
    const bar = d.views.find((v) => v.report().type === 'bar')!;
    expect(bar.report().markCount).toBe(4);
    // Simulate a click on the bar: its auto param keys on the x field (month).
    d.setSelection('__sel__trend', { kind: 'point', fields: ['month'], tuples: [['Jan']] });
    // Source keeps all four marks (dimmed, not hidden) — it does not filter itself.
    expect(bar.report().markCount).toBe(4);
    d.clearSelection('__sel__trend');
    d.destroy();
  });

  it('toggles the source affordance for the active publishing view', () => {
    const c = mount();
    const d = renderDashboard(
      c,
      dashboard({
        layout: { sections: [{ views: ['trend', 'peer'], cols: 6, rowHeight: 70 }] },
        views: [
          {
            id: 'trend',
            spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } },
          },
          {
            id: 'peer',
            spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } },
          },
        ],
      }),
    );
    const source = c.querySelector('[data-view-id="trend"]')!;
    const peer = c.querySelector('[data-view-id="peer"]')!;
    expect(source.classList.contains('is-source')).toBe(false);
    d.setSelection('__sel__trend', { kind: 'point', fields: ['month'], tuples: [['Jan']] });
    expect(source.classList.contains('is-source')).toBe(true);
    expect(peer.classList.contains('is-source')).toBe(false);
    d.clearSelection('__sel__trend');
    expect(source.classList.contains('is-source')).toBe(false);
    d.destroy();
  });

  it('toggles every publisher cell for the same param', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard({
      layout: { sections: [{ views: ['a', 'b'], cols: 6, rowHeight: 70 }] },
      views: [
        { id: 'a', spec: { type: 'dropdown', field: 'region' } },
        { id: 'b', spec: { type: 'list', field: 'region' } },
      ],
    }));
    const cells = [...c.querySelectorAll('[data-view-id]')];
    expect(cells).toHaveLength(2);
    d.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
    expect(cells.every((cell) => cell.classList.contains('is-source'))).toBe(true);
    d.clearSelection('region');
    expect(cells.every((cell) => !cell.classList.contains('is-source'))).toBe(true);
    d.destroy();
  });

  it('cross-filters peer views from an interactive legend param under auto wiring', () => {
    const d = renderDashboard(mount(), dashboard({
      layout: { sections: [{ views: ['trend', 'peer'], cols: 6, rowHeight: 70 }] },
      views: [
        {
          id: 'trend',
          spec: {
            type: 'bar',
            legend: { interactive: true, param: 'visibleRegion' },
            encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } },
          },
        },
        {
          id: 'peer',
          spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } },
        },
      ],
    }));
    const peer = d.views[1];
    expect(peer.report().markCount).toBe(4);
    d.setSelection('visibleRegion', { kind: 'set', field: 'region', values: ['West'] });
    expect(peer.report().markCount).toBe(2);
    d.destroy();
  });

  it('updates, resizes, and ignores updates after destroy', () => {
    const d = renderDashboard(mount(), dashboard());
    d.update(
      dashboard({
        title: 'Updated',
        views: [
          { id: 'region', spec: { type: 'dropdown', field: 'region' } },
          { id: 'total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
        ],
      }),
    );
    expect(d.spec.title).toBe('Updated');
    expect(d.views).toHaveLength(2);
    d.resize();
    expect(d.views.every((v) => v.surface.width > 0)).toBe(true);
    d.destroy();
    d.update(dashboard({ title: 'After destroy' }));
    expect(d.spec.title).toBe('Updated');
  });

  it('lays out responsive cells and mounts collapsed sections when opened', () => {
    const c = mount();
    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 420 });
    const d = renderDashboard(
      c,
      dashboard({
        layout: { sections: [{ title: 'Hidden', views: ['trend'], collapsed: true }] },
        views: [
          { id: 'region', spec: { type: 'dropdown', field: 'region' } },
          {
            id: 'trend',
            responsive: [{ maxWidth: 500, w: 1, h: 3 }],
            spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } },
          },
        ],
      }),
    );
    expect(d.views.map((v) => v.report().type)).toEqual(['dropdown']);
    const button = c.querySelector('.graphein-dashboard-section > button')!;
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(d.views.map((v) => v.report().type)).toEqual(['dropdown', 'bar']);
    d.destroy();
  });

  it('applies shared resolved placement at full and responsive widths', () => {
    const spec: DashboardSpec = {
      type: 'dashboard',
      layout: { cols: 4, rowHeight: 80, gap: 10, padding: 0, navigators: 'inline',
        breakpoints: [{ maxWidth: 600, cols: 1 }] },
      views: [
        { id: 'tall', w: 2, h: 4, spec: { type: 'kpi', value: 1 } },
        { id: 'short', w: 2, h: 1, spec: { type: 'kpi', value: 2 } },
        { id: 'fixed', x: 1, y: 1, w: 2, h: 2,
          responsive: [{ maxWidth: 500, w: 4, h: 1 }], spec: { type: 'kpi', value: 3 } },
        { id: 'hidden', w: 1, h: 1, responsive: [{ maxWidth: 500, hidden: true }],
          spec: { type: 'kpi', value: 4 } },
      ],
    };
    const before = JSON.stringify(spec);
    for (const width of [900, 420, 900]) {
      const c = mount();
      Object.defineProperty(c, 'clientWidth', { configurable: true, value: width });
      const d = renderDashboard(c, spec);
      try {
        const placed = placeViews(spec.views, 4, 'auto', { columns: width <= 600 ? 1 : 4, width });
        for (const cell of placed) {
          const element = c.querySelector(`[data-view-id="${cell.view.id}"]`) as HTMLElement;
          if (cell.hidden) {
            expect(element.style.display).toBe('none');
          } else {
            expect(element.style.gridColumn).toBe(`${cell.x} / span ${cell.w}`);
            expect(element.style.gridRow).toBe(`${cell.y} / span ${cell.h}`);
          }
        }
      } finally {
        d.destroy();
        c.remove();
      }
    }
    expect(JSON.stringify(spec)).toBe(before);
  });
});

describe('dashboard updates', () => {
  const mount = () => {
    const c = document.createElement('div');
    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 900 });
    Object.defineProperty(c, 'clientHeight', { configurable: true, value: 520 });
    document.body.appendChild(c);
    return c;
  };
  const page = (sales: number[], extraView = false): DashboardSpec => ({
    type: 'dashboard',
    data: ['West', 'East', 'North'].map((region, i) => ({ region, sales: sales[i] })),
    views: [
      { id: 'total', title: 'Total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } }, w: 4, h: 2 },
      { id: 'bars', spec: { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' } } }, w: 8, h: 3 },
      ...(extraView ? [{ id: 'extra', spec: { type: 'kpi' as const, value: 1 }, w: 4, h: 2 }] : []),
    ],
  });

  it('re-renders the live views in place when only data changes', () => {
    const c = mount();
    const d = renderDashboard(c, page([1, 2, 3]));
    try {
      const before = [...d.views];
      const roots = before.map((view) => view.surface.root);
      d.update(page([4, 5, 6]));
      // Same instances and DOM — the views morph/roll instead of re-mounting.
      expect(d.views).toEqual(before);
      expect(d.views.map((view) => view.surface.root)).toEqual(roots);
      expect(d.views[1].spec.data?.map((row) => row.sales)).toEqual([4, 5, 6]);
      expect(c.querySelectorAll('.graphein-root')).toHaveLength(2);
    } finally {
      d.destroy();
      c.remove();
    }
  });

  it('rebuilds the page when its structure changes', () => {
    const c = mount();
    const d = renderDashboard(c, page([1, 2, 3]));
    try {
      const first = d.views[0];
      d.update(page([1, 2, 3], true));
      expect(d.views).toHaveLength(3);
      expect(d.views[0]).not.toBe(first);
    } finally {
      d.destroy();
      c.remove();
    }
  });

  it('re-renders views whose rows were edited in place', () => {
    const c = mount();
    const spec = page([1, 2, 3]);
    const d = renderDashboard(c, spec);
    try {
      spec.data!.push({ region: 'South', sales: 30 });
      d.update(spec);
      expect(d.views[0].surface.root.textContent).toContain('36');
      const bars = d.views[1].report().evidence?.marks;
      const reference = renderDashboard(mount(), { ...spec, data: [...spec.data!] });
      expect(bars).toEqual(reference.views[1].report().evidence?.marks);
      reference.destroy();
    } finally {
      d.destroy();
      c.remove();
    }
  });

  it('falls back to a rebuild that reports a view failing to update', () => {
    const c = mount();
    const d = renderDashboard(c, page([1, 2, 3]));
    try {
      const next = page([4, 5, 6]);
      next.views[1] = { ...next.views[1], spec: { ...next.views[1].spec, palette: ['notacolor'] } as ChartSpec };
      expect(() => d.update(next)).not.toThrow();
      expect(d.report().diagnostics.some((item) => item.code === 'view-render-error' && item.viewId === 'bars')).toBe(true);
      expect(d.views[0].surface.root.textContent).toContain('15');
    } finally {
      d.destroy();
      c.remove();
    }
  });
});
