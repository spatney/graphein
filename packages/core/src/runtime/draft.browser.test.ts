// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DashboardSpec } from '../spec/dashboard';
import type { BarSpec } from '../spec/types';
import { createSelectionStore } from '../interaction/store';
import { draft } from './draft';
import * as rendering from './render';

function context(): CanvasRenderingContext2D {
  const gradient = { addColorStop() {} };
  const values: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (text: string) => ({ width: text.length * 6 }),
    setLineDash() {},
  };
  return new Proxy(values, {
    get(target, key: string) { return target[key] ?? (() => undefined); },
    set() { return true; },
  }) as unknown as CanvasRenderingContext2D;
}

let previousAnimation: boolean | undefined;
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context());
  previousAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  vi.restoreAllMocks();
  globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnimation;
});

const bar: BarSpec = {
  type: 'bar', dimensions: { width: 640, height: 400, autoResize: false },
  data: [{ category: 'A', value: 2 }, { category: 'B', value: 5 }],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
};
const crowded: BarSpec = {
  ...bar, dimensions: { width: 380, height: 260, autoResize: false },
  data: Array.from({ length: 24 }, (_, i) => ({
    category: 'Total', value: i + 1, series: `A long series name ${i}`,
  })),
  encoding: { ...bar.encoding, series: { field: 'series' } },
};

function withReportFailure(host: HTMLElement, spec: BarSpec, failingReads: number[]) {
  const render = rendering.render;
  let updates = 0;
  let reads = 0;
  const mount = vi.spyOn(rendering, 'render').mockImplementation((...args) => {
    const instance = render(...args);
    const update = instance.update;
    const report = instance.report;
    instance.update = (next) => { updates++; update(next); };
    instance.report = () => {
      if (failingReads.includes(++reads)) throw new Error('Report unavailable');
      return report();
    };
    return instance;
  });
  try {
    const result = draft(spec, { container: host, quality: true });
    return { result, updates, mounts: mount.mock.calls.length };
  } finally {
    mount.mockRestore();
  }
}

describe('draft browser lifecycle', () => {
  it('keeps the chart-specific instance API and cleans up its single mounted surface', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const result = draft(bar, { container: host, quality: true });
    expect(result.instance).toBeDefined();
    expect(result.dashboardInstance).toBeUndefined();
    expect(result.instance?.spec).toEqual(result.spec);
    expect(result.instance?.report()).toEqual(result.report);
    expect(host.querySelectorAll('.graphein-layer-marks')).toHaveLength(1);
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    result.instance?.destroy();
    expect(host.children).toHaveLength(0);
    host.remove();
  });

  it('dispatches a typed dashboard and preserves its shared selection store', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const store = createSelectionStore();
    const selection = { kind: 'set', field: 'category', values: ['A'] } as const;
    store.set('selected', { ...selection, values: [...selection.values] });
    const dash: DashboardSpec = {
      type: 'dashboard', dimensions: { width: 640, height: 400, autoResize: false },
      interactions: 'none',
      views: [{ id: 'bars', spec: bar }, { id: 'value', spec: { type: 'kpi', value: 5 } }],
    };
    const result = draft(dash, { container: host, quality: true, renderOptions: { store, inspect: false } });
    expect(result.instance).toBeUndefined();
    expect(result.dashboardInstance?.spec).toEqual(result.spec);
    expect(result.dashboardInstance?.report()).toEqual(result.report);
    expect(result.report?.type).toBe('dashboard');
    expect(result.report?.views?.map((v) => v.id)).toEqual(['bars', 'value']);
    expect(result.dashboardInstance?.getSelection('selected')).toEqual(selection);
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    expect(host.querySelectorAll('.graphein-layer-marks')).toHaveLength(2);
    result.dashboardInstance?.destroy();
    expect(host.querySelectorAll('.graphein-layer-marks')).toHaveLength(0);
    host.remove();
  });

  it('supports dashboards in the default one-render path without a quality trace', () => {
    const host = document.createElement('div');
    const result = draft({ type: 'dashboard', views: [{ id: 'one', spec: { type: 'kpi', value: 3 } }] }, { container: host });
    expect(result.rendered).toBe(true);
    expect(result.report?.type).toBe('dashboard');
    expect(result.quality).toBeUndefined();
    result.dashboardInstance?.destroy();
    expect(host.children).toHaveLength(0);
  });

  it('evaluates a completed frame without rewriting explicit animation settings', () => {
    const host = document.createElement('div');
    const animated: BarSpec = { ...bar, animation: { enabled: true, duration: 500 } };
    globalThis.__GRAPHEIN_DISABLE_ANIM = false;
    const result = draft(animated, { container: host, quality: true });
    try {
      expect(result.rendered).toBe(true);
      expect(result.report?.evidence?.marks.visible).toBe(2);
      expect(result.instance?.spec.animation).toEqual(animated.animation);
      expect(result.spec).toEqual(animated);
      expect(globalThis.__GRAPHEIN_DISABLE_ANIM).toBe(false);
      expect(result.instance?.report()).toEqual(result.report);
    } finally {
      result.instance?.destroy();
      globalThis.__GRAPHEIN_DISABLE_ANIM = true;
    }
  });

  it.each([false, undefined])('restores animation state (%s) even when mounting fails', (state) => {
    if (state === undefined) delete globalThis.__GRAPHEIN_DISABLE_ANIM;
    else globalThis.__GRAPHEIN_DISABLE_ANIM = state;
    try {
      const result = draft(bar, { container: '#missing-draft-quality-target', quality: true });
      expect(result.rendered).toBe(false);
      expect(result.quality?.stopReason).toBe('render-failed');
      expect(result.report).toBeUndefined();
      expect(globalThis.__GRAPHEIN_DISABLE_ANIM).toBe(state);
      if (state === undefined) {
        expect(Object.prototype.hasOwnProperty.call(globalThis, '__GRAPHEIN_DISABLE_ANIM')).toBe(false);
      }
    } finally {
      globalThis.__GRAPHEIN_DISABLE_ANIM = true;
    }
  });

  it('restores a throwing browser candidate without remounting or leaking a surface', () => {
    const host = document.createElement('div');
    const { result, updates, mounts } = withReportFailure(host, crowded, [2]);
    try {
      expect(mounts).toBe(1);
      expect(updates).toBe(2);
      expect(result.quality?.renderPasses).toBe(mounts + updates);
      expect(result.quality?.stopReason).toBe('candidate-failed');
      expect(result.instance?.spec).toBe(result.spec);
      expect(result.spec).toBe(crowded);
      expect(result.instance?.report()).toEqual(result.report);
      expect(host.querySelectorAll('.graphein-layer-marks')).toHaveLength(1);
    } finally {
      result.instance?.destroy();
    }
    expect(host.children).toHaveLength(0);
  });

  it('destroys a mounted instance when its initial report fails', () => {
    const host = document.createElement('div');
    const { result, updates, mounts } = withReportFailure(host, bar, [1]);
    expect(mounts).toBe(1);
    expect(updates).toBe(0);
    expect(result.rendered).toBe(false);
    expect(result.instance).toBeUndefined();
    expect(result.report).toBeUndefined();
    expect(result.quality?.stopReason).toBe('render-failed');
    expect(host.children).toHaveLength(0);
  });

  it('destroys the wrapper rather than returning stale state if restoration fails', () => {
    const host = document.createElement('div');
    const { result, updates, mounts } = withReportFailure(host, crowded, [2, 3]);
    expect(mounts + updates).toBe(3);
    expect(result.quality?.stopReason).toBe('restore-failed');
    expect(result.rendered).toBe(false);
    expect(result.instance).toBeUndefined();
    expect(result.report).toBeUndefined();
    expect(host.children).toHaveLength(0);
  });
});
