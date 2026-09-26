// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from './render';
import { customRenderers, type CustomRenderer } from '../charts';
import type { KpiSpec } from '../spec/types';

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

function mount(): HTMLElement {
  const c = document.createElement('div');
  Object.defineProperty(c, 'clientWidth', { configurable: true, value: 420 });
  Object.defineProperty(c, 'clientHeight', { configurable: true, value: 260 });
  document.body.appendChild(c);
  return c;
}

const spec = (over: Partial<KpiSpec> = {}): KpiSpec => ({
  type: 'kpi',
  dimensions: { width: 240, height: 120, autoResize: false },
  value: 1,
  label: 'One',
  ...over,
});

let prevAnim: boolean | undefined;
let prevResizeObserver: typeof ResizeObserver | undefined;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => fakeContext()) as typeof HTMLCanvasElement.prototype.getContext;
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  prevResizeObserver = globalThis.ResizeObserver;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
  globalThis.ResizeObserver = undefined as typeof ResizeObserver | undefined;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
  globalThis.ResizeObserver = prevResizeObserver;
});

describe('RenderContext.signal', () => {
  it('aborts the previous frame on update, resize, selection redraw, and destroy', () => {
    const host = mount();
    const original = customRenderers.kpi;
    const signals: AbortSignal[] = [];
    customRenderers.kpi = ((surface, renderedSpec, tokens, size, context) => {
      signals.push(context!.signal!);
      original!(surface, renderedSpec, tokens, size, context);
    }) as CustomRenderer;
    try {
      const chart = render(host, spec({ data: [{ group: 'A' }], filter: [{ param: 'g' }] }));
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(false);

      chart.update(spec({ value: 2, data: [{ group: 'A' }], filter: [{ param: 'g' }] }));
      expect(signals).toHaveLength(2);
      expect(signals[0]).toMatchObject({ aborted: true, reason: 'redraw' });
      expect(signals[1].aborted).toBe(false);
      expect(signals.filter((signal) => !signal.aborted)).toHaveLength(1);

      chart.resize();
      expect(signals).toHaveLength(3);
      expect(signals[1]).toMatchObject({ aborted: true, reason: 'redraw' });
      expect(signals[2].aborted).toBe(false);
      expect(signals.filter((signal) => !signal.aborted)).toHaveLength(1);

      chart.setSelection('g', { kind: 'set', field: 'group', values: ['A'] });
      chart.report();
      expect(signals).toHaveLength(4);
      expect(signals[2]).toMatchObject({ aborted: true, reason: 'redraw' });
      expect(signals[3].aborted).toBe(false);
      expect(signals.filter((signal) => !signal.aborted)).toHaveLength(1);

      chart.destroy();
      expect(signals[3]).toMatchObject({ aborted: true, reason: 'destroy' });
      expect(signals.filter((signal) => !signal.aborted)).toHaveLength(0);
    } finally {
      customRenderers.kpi = original;
      host.remove();
    }
  });

  it('lets renderer-owned document listeners be released on destroy', () => {
    const host = mount();
    const original = customRenderers.kpi;
    const listener = vi.fn();
    customRenderers.kpi = ((surface, renderedSpec, tokens, size, context) => {
      document.addEventListener('graphein-signal-test', listener, { signal: context!.signal });
      original!(surface, renderedSpec, tokens, size, context);
    }) as CustomRenderer;
    try {
      const chart = render(host, spec());
      document.dispatchEvent(new Event('graphein-signal-test'));
      expect(listener).toHaveBeenCalledTimes(1);
      chart.destroy();
      document.dispatchEvent(new Event('graphein-signal-test'));
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      customRenderers.kpi = original;
      host.remove();
    }
  });
});
