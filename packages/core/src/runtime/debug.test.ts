// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render } from './render';
import { renderToContext } from './headless';
import type { BarSpec } from '../spec/types';

function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
  };
  return new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set() {
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const barSpec = (over: Partial<BarSpec> = {}): BarSpec => ({
  type: 'bar',
  dimensions: { width: 420, height: 260, autoResize: false },
  data: [
    { category: 'A', value: 2 },
    { category: 'B', value: 5 },
    { category: 'C', value: 3 },
  ],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
  ...over,
});

const mount = (width = 640, height = 400): HTMLElement => {
  const c = document.createElement('div');
  Object.defineProperty(c, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(c, 'clientHeight', { configurable: true, value: height });
  document.body.appendChild(c);
  return c;
};

const debugHost = (el: HTMLElement): HTMLElement | null => el.querySelector('.graphein-debug');
const panelText = (el: HTMLElement): string => debugHost(el)?.textContent ?? '';

let prevAnim: boolean | undefined;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    fakeContext()) as typeof HTMLCanvasElement.prototype.getContext;
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

describe('debug view (DOM)', () => {
  it('renders diagnostic panels instead of the chart when debug is true', () => {
    const el = mount();
    const chart = render(el, barSpec({ title: 'Sales', debug: true }));
    const host = debugHost(el);
    expect(host).not.toBeNull();
    const text = panelText(el);
    // All comprehensive panels present.
    for (const label of ['Live preview', 'Summary', 'Validation', 'Render report', 'Spec', 'Data']) {
      expect(text).toContain(label);
    }
    // Spec JSON reflects the type; data panel shows the row count.
    expect(text).toContain('"type"');
    expect(text).toContain('3 rows');
    chart.destroy();
  });

  it('mounts a live preview of the real chart', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: true }));
    const preview = el.querySelector('.graphein-debug-preview');
    expect(preview).not.toBeNull();
    // The preview hosts a nested graphein surface (the real chart).
    expect(preview!.querySelector('.graphein-root')).not.toBeNull();
    chart.destroy();
  });

  it('report() reflects the underlying chart (not the debug shell)', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: true }));
    const report = chart.report();
    expect(report.type).toBe('bar');
    expect(report.markCount).toBeGreaterThan(0);
    chart.destroy();
  });

  it('renders the normal chart when debug is false/omitted (regression)', () => {
    const el = mount();
    const chart = render(el, barSpec());
    expect(debugHost(el)).toBeNull();
    chart.destroy();
  });

  it('honors an explicit sections list', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: { sections: ['spec'] } }));
    const headers = [...el.querySelectorAll('.graphein-debug-panel-header')].map((h) => h.textContent ?? '');
    expect(headers.length).toBe(1);
    expect(headers[0]).toContain('Spec');
    expect(el.querySelector('.graphein-debug-preview')).toBeNull();
    chart.destroy();
  });

  it('reports the underlying chart even when preview is not shown', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: { sections: ['spec'] } }));
    expect(chart.report().markCount).toBeGreaterThan(0);
    chart.destroy();
  });

  it('caps the data table with the rows option', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: { sections: ['data'], rows: 2 } }));
    const bodyRows = el.querySelectorAll('.graphein-debug table tbody tr');
    expect(bodyRows.length).toBe(2);
    expect(panelText(el)).toContain('showing first 2');
    chart.destroy();
  });

  it('surfaces validation errors in the validation panel', () => {
    const el = mount();
    // A bar without a y channel is invalid.
    const chart = render(el, { type: 'bar', data: [{ category: 'A' }], encoding: { x: { field: 'category' } }, dimensions: { width: 420, height: 260, autoResize: false }, debug: true } as BarSpec);
    expect(panelText(el)).toContain('error');
    chart.destroy();
  });

  it('tears down the nested preview on destroy (no leaked roots)', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: true }));
    // Outer surface root + nested preview root.
    expect(el.querySelectorAll('.graphein-root').length).toBeGreaterThanOrEqual(2);
    chart.destroy();
    expect(el.querySelectorAll('.graphein-root').length).toBe(0);
    expect(debugHost(el)).toBeNull();
  });

  it('re-renders on update without duplicating the debug host', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: true }));
    chart.update(barSpec({ debug: true, data: [{ category: 'X', value: 9 }] }));
    expect(el.querySelectorAll('.graphein-debug').length).toBe(1);
    expect(panelText(el)).toContain('1 row');
    // Exactly one outer + one preview root (no leak from the previous draw).
    expect(el.querySelectorAll('.graphein-root').length).toBe(2);
    chart.destroy();
  });

  it('can toggle debug off via update()', () => {
    const el = mount();
    const chart = render(el, barSpec({ debug: true }));
    expect(debugHost(el)).not.toBeNull();
    chart.update(barSpec({ debug: false }));
    expect(debugHost(el)).toBeNull();
    // Only the normal chart's own root remains.
    expect(el.querySelectorAll('.graphein-root').length).toBe(1);
    chart.destroy();
  });
});

describe('debug view (headless)', () => {
  it('paints a fallback and returns the underlying chart report', () => {
    const ctx = fakeContext();
    const report = renderToContext({ marks: ctx, width: 480, height: 320 }, barSpec({ debug: true }));
    expect(report.type).toBe('bar');
    expect(report.markCount).toBeGreaterThan(0);
  });

  it('does not throw for a value chart in debug mode', () => {
    const ctx = fakeContext();
    const report = renderToContext({ marks: ctx, width: 300, height: 200 }, {
        type: 'kpi',
        value: { field: 'value', aggregate: 'sum' },
        data: [{ value: 42 }],
        debug: true,
      } as never);
    expect(report.markCount).toBeGreaterThan(0);
  });
});
