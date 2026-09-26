// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { ChartSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';
import { renderDashboard, type RenderDashboardOptions } from './dashboard';
import { renderToContext } from './headless';
import { scopeViewDiagnostic, type DashboardRenderReport, type RenderReport } from './report';

function context(): CanvasRenderingContext2D {
  const data: Record<string, unknown> = {
    globalAlpha: 1,
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return new Proxy(data, {
    get(target, key: string) { return key in target ? target[key] : () => {}; },
    set(target, key: string, value) { target[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
}

let oldAnimation: boolean | undefined;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => context()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  oldAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => { globalThis.__GRAPHEIN_DISABLE_ANIM = oldAnimation; });

const spec: DashboardSpec = {
  type: 'dashboard', interactions: [], data: [{ x: 'A', v: 1 }, { x: 'B', v: 20 }],
  views: [
    { id: 'plot/primary', spec: { type: 'bar', encoding: { x: { field: 'x' }, y: { field: 'v', scale: { domain: [0, 5] } } } } },
    { id: 'filter', spec: { type: 'dropdown', field: 'x' } },
  ],
};

function mount() {
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientWidth', { value: 1000 });
  Object.defineProperty(container, 'clientHeight', { value: 600 });
  document.body.appendChild(container);
  return container;
}

describe('aggregate dashboard reports', () => {
  it('forwards a scoped synchronous option without permanently freezing child animations', () => {
    const host = mount();
    const previousAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
    const previousRequest = globalThis.requestAnimationFrame;
    const previousCancel = globalThis.cancelAnimationFrame;
    const request = vi.fn(() => 1);
    globalThis.__GRAPHEIN_DISABLE_ANIM = false;
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = vi.fn();
    const options: RenderDashboardOptions = { synchronous: true };
    const input: DashboardSpec = { type: 'dashboard',
      views: [{ id: 'value', spec: { type: 'kpi', value: 1, animation: true } }] };
    let dashboard: ReturnType<typeof renderDashboard> | undefined;
    try {
      dashboard = renderDashboard(host, input, options);
      dashboard.update(input);
      expect(request).not.toHaveBeenCalled();
      expect(dashboard.report().evidence?.marks.visible).toBe(1);
      options.synchronous = false;
      dashboard.views[0].update({ type: 'kpi', value: 2, animation: true });
      expect(request).toHaveBeenCalled();
      expect(dashboard.views[0].spec.animation).toBe(true);
    } finally {
      dashboard?.destroy();
      globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnimation;
      globalThis.requestAnimationFrame = previousRequest;
      globalThis.cancelAnimationFrame = previousCancel;
      host.remove();
    }
  });

  it('scopes browser child findings and patches by original view index despite navigator reordering', () => {
    const host = mount();
    const dashboard = renderDashboard(host, spec);
    const report = dashboard.report();
    const child = report.views?.find((view) => view.id === 'plot/primary');
    expect(child?.index).toBe(0);
    expect(report.markCount).toBe(dashboard.views.reduce((n, view) => n + view.report().markCount, 0));
    expect(report.evidence?.coverage.marks).toBe('complete');
    const diagnostic = report.diagnostics.find((d) => d.code === 'marks-clipped');
    expect(diagnostic).toMatchObject({ viewId: 'plot/primary', path: '/views/0/spec/encoding/y/scale/domain',
      details: { viewId: 'plot/primary' }, action: { kind: 'semantic', safety: 'requires-review' } });
    expect(diagnostic?.fix).toEqual([{ op: 'remove', path: '/views/0/spec/encoding/y/scale/domain' }]);
    dashboard.destroy();
    host.remove();
  });

  it('keeps selection/update/resize behavior and refreshes child facts', () => {
    const host = mount();
    const dashboard = renderDashboard(host, { type: 'dashboard', data: [{ x: 'A', v: 1 }, { x: 'B', v: 2 }],
      views: [{ id: 'plot', spec: { type: 'bar', filter: [{ param: 'x' }], encoding: { x: { field: 'x' }, y: { field: 'v' } } } }] });
    expect(dashboard.report().markCount).toBe(2);
    dashboard.setSelection('x', { kind: 'set', field: 'x', values: ['A'] });
    expect(dashboard.report().markCount).toBe(1);
    dashboard.resize();
    expect(dashboard.report().evidence?.marks.visible).toBe(1);
    dashboard.update({ type: 'dashboard', views: [{ id: 'literal', spec: { type: 'kpi', value: 10 } }] });
    expect(dashboard.report().views?.map((v) => v.id)).toEqual(['literal']);
    expect(dashboard.getSelection('x')).toEqual({ kind: 'set', field: 'x', values: ['A'] });
    dashboard.destroy();
    host.remove();
  });

  it('does not mistake a collapsed browser card for a successful fallback-size child', () => {
    const host = mount();
    const dashboard = renderDashboard(host, { type: 'dashboard',
      views: [{ id: 'empty-card', spec: { type: 'bar', data: [{ x: 'A', y: 1 }],
        encoding: { x: { field: 'x' }, y: { field: 'y' } } } }] });
    const box = (width: number, height: number) => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: height,
      width, height, toJSON() { return {}; } }) as DOMRect;
    const root = host.querySelector('.graphein-dashboard')!;
    const card = host.querySelector('[data-view-id="empty-card"]')!;
    root.getBoundingClientRect = () => box(1000, 600);
    card.getBoundingClientRect = () => box(400, 100);
    dashboard.views[0].surface.root.getBoundingClientRect = () => box(400, 0);
    const report = dashboard.report();
    expect(report.markCount).toBe(1);
    expect(report.evidence?.marks.visible).toBe(0);
    expect(report.diagnostics.find((d) => d.code === 'empty-view')?.viewId).toBe('empty-card');
    expect(report.ok).toBe(false);
    dashboard.destroy();
    host.remove();
  });

  it('omits explicitly collapsed views without pretending they were drawn', () => {
    const host = mount();
    const dashboard = renderDashboard(host, { type: 'dashboard',
      layout: { sections: [{ title: 'Hidden', views: ['hidden'], collapsed: true }] },
      views: [{ id: 'hidden', spec: { type: 'kpi', value: 1 } }, { id: 'visible', spec: { type: 'kpi', value: 2 } }] });
    expect(dashboard.report().views?.map((v) => v.id)).toEqual(['visible']);
    expect(dashboard.report().evidence?.marks.drawn).toBe(1);
    dashboard.destroy();
    host.remove();
  });

  it('uses the same view conventions headlessly and counts only marks inside the final canvas', () => {
    const report = renderToContext({ marks: context(), width: 1000, height: 600 }, spec);
    expectTypeOf(report).toEqualTypeOf<DashboardRenderReport>();
    expectTypeOf(report.type).toEqualTypeOf<'dashboard'>();
    expect(report.views?.find((v) => v.id === 'plot/primary')?.index).toBe(0);
    expect(report.diagnostics.find((d) => d.code === 'marks-clipped')?.fix?.[0].path).toBe('/views/0/spec/encoding/y/scale/domain');
    const clipped = renderToContext({ marks: context(), width: 1000, height: 100 }, {
      type: 'dashboard', layout: { padding: 0, rowHeight: 100 },
      views: [{ id: 'offscreen', x: 1, y: 5, h: 2, spec: { type: 'kpi', value: 1 } }],
    } as unknown as ChartSpec);
    expect(clipped.evidence?.marks.visible).toBe(0);
    expect(clipped.diagnostics.find((d) => d.code === 'view-clipped')?.viewId).toBe('offscreen');
  });

  it('propagates zero-match headless filtering with the affected view ID', () => {
    const report = renderToContext({ marks: context(), width: 800, height: 500 }, {
      type: 'dashboard', data: [{ x: 'A', y: 1 }],
      views: [{ id: 'filtered', spec: { type: 'bar', filter: [{ field: 'x', oneOf: ['missing'] }],
        encoding: { x: { field: 'x' }, y: { field: 'y' } } } }],
    } as unknown as ChartSpec);
    expect(report.evidence?.marks.visible).toBe(0);
    expect(report.diagnostics.find((d) => d.code === 'empty-data')?.viewId).toBe('filtered');
  });
  it('scopes patches and action paths without changing child diagnostics', () => {
    const original = { code: 'example', severity: 'warning' as const, message: 'Example',
      path: '/legend', fix: [{ op: 'replace' as const, path: '/legend', value: false }],
      action: { kind: 'presentation' as const, safety: 'requires-review' as const, paths: ['/legend'] } };
    const scoped = scopeViewDiagnostic(original, 'id/with~chars', 3, 'bar');
    expect(scoped.fix?.[0]).toEqual({ op: 'replace', path: '/views/3/spec/legend', value: false });
    expect(scoped.action?.paths).toEqual(['/views/3/spec/legend']);
    expect(original.fix[0].path).toBe('/legend');
  });

  it('retains the legacy chart return type for a chart-only headless input', () => {
    const chart: ChartSpec = { type: 'kpi', value: 1 };
    const report = renderToContext({ marks: context(), width: 400, height: 240 }, chart);
    expectTypeOf(report).toEqualTypeOf<RenderReport>();
    expect(report.type).toBe('kpi');
  });
});
