// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  it('shows an outside change, and its clearing, in the slicer that owns the param', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard());
    const shown = () => c.querySelector('[role="combobox"]')!.textContent;
    d.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
    d.report();
    expect(shown()).toBe('West▾');
    d.clearSelection();
    d.report();
    expect(shown()).toBe('Any▾');
    // The next pick starts from what is shown, not from the cleared value.
    c.querySelector<HTMLElement>('[role="combobox"]')!.click();
    const [, east] = document.querySelectorAll<HTMLInputElement>('[role="listbox"] input');
    east.click();
    expect(d.getSelection('region')).toEqual({ kind: 'set', field: 'region', values: ['East'] });
    d.destroy();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('cross-filters from a clicked table row, which stays marked', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard({
      layout: undefined,
      views: [
        { id: 'total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
        { id: 'rows', spec: { type: 'table', columns: [{ field: 'sales' }, { field: 'region' }] } },
      ],
    }));
    const total = () => { d.report(); return c.querySelector('[data-view-id="total"]')!.textContent; };
    const click = () => c.querySelectorAll('tbody td')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(total()).toContain('38');
    click();
    d.report();
    expect(total()).toContain('24');
    expect([...c.querySelectorAll('tbody tr')].map((row) => row.classList.contains('sel'))).toEqual([true, false, true, false]);
    click();
    d.report();
    expect(total()).toContain('38');
    d.destroy();
  });

  it('lists active selections as chips that remove them', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard({
      filterBar: true,
      views: [
        { id: 'region', spec: { type: 'dropdown', field: 'region', multiple: true } },
        { id: 'sales', spec: { type: 'range', field: 'sales', label: 'Order value', format: '$,.0f' } },
        { id: 'trend', spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } } } },
      ],
      layout: undefined,
    }));
    const bar = c.querySelector<HTMLElement>('[role="group"][aria-label="Active filters"]')!;
    const chips = () => [...bar.querySelectorAll('button')].map((chip) => chip.textContent);
    expect(bar.style.display).toBe('none');
    d.setSelection({ region: ['West', 'East', 'North', 'South', 'Mid'], sales: [10, 50], __sel__trend: { kind: 'point', fields: ['month', 'region'], tuples: [['Jan', 'West']] } });
    expect(bar.style.display).toBe('flex');
    expect(chips()).toEqual(['Region: West, East, North, +2 more×', 'Order value: $10 – $50×', 'Month: Jan · Region: West×', 'Clear all']);
    expect(bar.querySelector('button')!.getAttribute('aria-label')).toBe('Remove filter Region: West, East, North, South, Mid');

    bar.querySelectorAll('button')[1].focus();
    bar.querySelectorAll('button')[1].click();
    expect(chips()).toEqual(['Region: West, East, North, +2 more×', 'Month: Jan · Region: West×', 'Clear all']);
    expect(document.activeElement).toBe(bar.querySelectorAll('button')[1]);
    bar.querySelectorAll('button')[2].click();
    expect(Object.values(d.getSelection()!)).toEqual([null, null, null]);
    expect(bar.style.display).toBe('none');
    d.destroy();
  });

  it('scrolls inside a fixed height, and paints cards and charts alike', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard({
      layout: undefined,
      views: [
        { id: 'navy', title: 'Navy', background: '#172554', spec: { type: 'kpi', value: 1 } },
        { id: 'own', title: 'Own theme', spec: { type: 'kpi', value: 1, theme: 'dark' } },
        { id: 'tint', background: 'rgba(0, 128, 128, 0.1)', spec: { type: 'kpi', value: 1 } },
        { id: 'gradient', background: 'linear-gradient(red, blue)', spec: { type: 'kpi', value: 1 } },
      ],
    }));
    const root = c.querySelector<HTMLElement>('.graphein-dashboard')!;
    expect([root.style.height, root.style.overflow]).toEqual(['520px', 'auto']);
    const card = (id: string) => c.querySelector<HTMLElement>(`[data-view-id="${id}"]`)!;
    const chart = (i: number) => d.views[i].surface.root.style.background;
    expect(chart(0)).toBe(card('navy').style.background);
    // The light theme's dark text would vanish on navy.
    expect(d.views[0].spec.theme).toMatchObject({ base: 'dark' });
    expect(chart(1)).toBe(card('own').style.background);
    expect(chart(2)).toBe('rgb(230, 242, 242)');
    expect(chart(3)).toBe('transparent');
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
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-controls')!)?.contains(c.querySelector('[data-view-id="trend"]'))).toBe(true);
    expect(d.views.map((v) => v.report().type)).toEqual(['dropdown', 'bar']);
    d.destroy();
  });

  it('leaves collapsed views alone, then catches them up with a single draw', () => {
    const c = mount();
    const d = renderDashboard(c, dashboard({
      layout: { sections: [{ title: 'Detail', views: ['trend'] }, { title: 'Late', views: ['total'], collapsed: true }] },
      views: [
        { id: 'total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
        { id: 'trend', spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } } },
        { id: 'region', spec: { type: 'dropdown', field: 'region' } },
      ],
    }));
    const [detail, late] = c.querySelectorAll<HTMLElement>('.graphein-dashboard-section > button');
    const trend = d.views[0];
    const draws = vi.spyOn(trend.surface, 'clear');
    detail.click();
    d.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
    d.report();
    expect(draws).not.toHaveBeenCalled();
    detail.click();
    expect(draws).toHaveBeenCalledTimes(1);
    expect(trend.report().markCount).toBe(2);
    // Opening another section doesn't redraw this one, and `views` stays in view order.
    late.click();
    expect(draws).toHaveBeenCalledTimes(1);
    expect(d.views.map((view) => view.spec.type)).toEqual(['kpi', 'bar', 'dropdown']);
    d.destroy();
  });

  it('does not take the empty size of a collapsed section for a resize', () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: unknown[]) => void) { resized.push(() => callback([])); }
      observe() {}
      disconnect() {}
    });
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: Element) { return this.closest('[style*="display: none"]') ? 0 : 700; });
    try {
      const c = mount();
      const d = renderDashboard(c, dashboard({ layout: { sections: [{ title: 'Detail', views: ['trend'] }] } }));
      const trend = d.views.find((view) => view.spec.type === 'bar')!;
      const { size } = trend.report();
      const draws = vi.spyOn(trend.surface, 'clear');
      const toggle = c.querySelector<HTMLElement>('.graphein-dashboard-section > button')!;
      for (let i = 0; i < 2; i++) {
        toggle.click();
        for (const deliver of resized) deliver();
      }
      expect(trend.report().size).toEqual(size);
      expect(draws).not.toHaveBeenCalled();
      d.destroy();
    } finally {
      width.mockRestore();
      vi.unstubAllGlobals();
    }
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

  it('computes shared columns once for the page, and again when its data or steps change', () => {
    const c = mount();
    const priced = (prices: string[], calculate = 'price * 2'): DashboardSpec => ({
      ...page([]), data: prices.map((price, i) => ({ region: `R${i}`, price })),
      transform: [{ parse: { price: 'number' } }, { calculate, as: 'sales' }],
    });
    const spec = priced(['$1,000', '$20']);
    expect(validateSpec(spec)).toMatchObject({ valid: true, warnings: [] });
    const d = renderDashboard(c, spec);
    const sales = () => d.views.map((view) => view.spec.data?.map((row) => row.sales));
    try {
      const [total] = d.views;
      expect(sales()).toEqual([[2000, 40], [2000, 40]]);
      // One table for every view, so a click in one filters the other.
      expect(d.views[1].spec.data).toBe(total.spec.data);
      d.setSelection('__sel__bars', { kind: 'set', field: 'region', values: ['R1'] });
      expect(total.report().evidence?.data.inputRows).toBe(1);
      d.clearSelection();
      d.update(priced(['$5'], 'price * 3'));
      expect(sales()).toEqual([[15], [15]]);
      expect(d.views[0]).toBe(total);
      expect(d.spec.transform).toHaveLength(2);
    } finally {
      d.destroy();
      c.remove();
    }
  });

  it('rewords titles in place, and does not bring back a cleared initial selection', () => {
    const c = mount();
    const worded = (word: string, extraView = false): DashboardSpec => {
      const spec = page([1, 2, 3], extraView);
      return {
        ...spec, title: `${word} page`, subtitle: `${word} sub`, params: [{ name: 'region', select: { type: 'point' }, value: { kind: 'set', field: 'region', values: ['West'] } }],
        layout: { sections: [{ title: `${word} section`, views: ['bars'] }] },
        views: [{ ...spec.views[0], title: `${word} total`, spec: { ...spec.views[0].spec, filter: [{ param: 'region' }] } }, ...spec.views.slice(1)],
      };
    };
    const d = renderDashboard(c, worded('Old'));
    try {
      const before = [...d.views];
      expect(c.querySelector('[data-view-id="total"]')!.textContent).toContain('1');
      d.clearSelection('region');
      d.update(worded('New'));
      expect(d.views).toEqual(before);
      for (const text of ['New page', 'New sub', 'New section', 'New total']) expect(c.textContent).toContain(text);
      expect(c.textContent).not.toContain('Old');
      expect(d.getSelection('region')).toBeNull();
      // Not even when the page has to be rebuilt.
      d.update(worded('New', true));
      expect(d.views[0]).not.toBe(before[0]);
      expect(d.getSelection('region')).toBeNull();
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
