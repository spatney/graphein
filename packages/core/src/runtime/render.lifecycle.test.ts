// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, type RenderOptions } from './render';
import type { BarSpec, LineSpec } from '../spec/types';
import { cartesianRenderers } from '../charts';
import { createSelectionStore } from '../interaction/store';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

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

const lineSpec = (): LineSpec => ({
  type: 'line',
  dimensions: { width: 420, height: 260, autoResize: false },
  data: [
    { month: '2024-01', value: 4 },
    { month: '2024-02', value: 7 },
  ],
  encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
});

const mount = (width = 640, height = 400): HTMLElement => {
  const c = document.createElement('div');
  Object.defineProperty(c, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(c, 'clientHeight', { configurable: true, value: height });
  document.body.appendChild(c);
  return c;
};

let prevAnim: boolean | undefined;
let prevResizeObserver: typeof ResizeObserver | undefined;
beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  prevResizeObserver = globalThis.ResizeObserver;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  restoreCanvasStub();
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
  globalThis.ResizeObserver = prevResizeObserver;
});

describe('render lifecycle', () => {
  it('sizes implicit canvases to the host content box, including after resize', () => {
    const host = mount(342, 156);
    host.style.padding = '8px';
    host.style.border = '2px solid black';
    const chart = render(host, barSpec({ dimensions: undefined }));
    try {
      expect(chart.surface.width).toBe(326);
      expect(chart.surface.height).toBe(140);
      expect(chart.surface.marks.canvas.style.width).toBe('326px');
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: 500 });
      chart.resize();
      expect(chart.surface.width).toBe(484);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('preserves explicit dimensions even when the host has padding', () => {
    const host = mount(342, 156);
    host.style.padding = '8px';
    const chart = render(host, barSpec());
    try {
      expect(chart.surface.width).toBe(420);
      expect(chart.surface.height).toBe(260);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('does not replace an exhausted content box with the large detached-host fallback', () => {
    const host = mount(16, 16);
    host.style.padding = '8px';
    const chart = render(host, barSpec({ dimensions: undefined }));
    try {
      expect(chart.surface.width).toBe(1);
      expect(chart.surface.height).toBe(1);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('applies a param\'s initial value once, so clearing it survives updates', () => {
    const host = mount();
    const region = { kind: 'set' as const, field: 'category', values: ['A'] };
    const params = [{ name: 'pick', select: { type: 'point' as const }, value: region }];
    const chart = render(host, barSpec({ params, filter: [{ param: 'pick' }] }));
    try {
      expect(chart.report().markCount).toBe(1);
      chart.clearSelection('pick');
      chart.update(barSpec({ params, filter: [{ param: 'pick' }, { param: 'late' }] }));
      expect(chart.getSelection('pick')).toBeNull();
      expect(chart.report().markCount).toBe(3);
      // A param that arrives later still gets its initial value.
      chart.update(barSpec({ params: [...params, { name: 'late', select: { type: 'point' }, value: region }], filter: [{ param: 'late' }] }));
      expect(chart.report().markCount).toBe(1);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('sets several params from bare values', () => {
    const host = mount();
    const chart = render(host, barSpec({ params: [{ name: 'pick', select: { type: 'point' } }], filter: [{ param: 'value' }] }));
    try {
      chart.setSelection({ pick: ['A', 'B'], value: { kind: 'range', field: 'value', min: 3 } });
      expect(chart.getSelection()).toEqual({
        pick: { kind: 'set', field: 'category', values: ['A', 'B'] }, value: { kind: 'range', field: 'value', min: 3 },
      });
      expect(chart.report().markCount).toBe(2);
      chart.setSelection({ value: null });
      expect(chart.report().markCount).toBe(3);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('rebuilds a slicer only when its own settings change, restoring the focus', () => {
    const host = mount();
    const data = [{ region: 'West' }, { region: 'East' }];
    const list = { type: 'list' as const, field: 'region', data };
    const chart = render(host, list);
    try {
      const boxes = () => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      boxes()[1].focus();
      chart.update({ ...list, data: [...data, { region: 'North' }] });
      const kept = document.activeElement;
      expect(kept).toBe(boxes()[1]);
      chart.update({ ...list, label: 'Area' });
      expect(document.activeElement).not.toBe(kept);
      expect(document.activeElement).toBe(boxes()[1]);
      chart.update(barSpec());
      expect(host.querySelector('input')).toBeNull();
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('does not leave a mounted root when a canvas context cannot be created', () => {
    const host = mount();
    const previous = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() =>
      null) as typeof HTMLCanvasElement.prototype.getContext;
    try {
      expect(() => render(host, barSpec())).toThrow();
      expect(host.querySelector('.graphein-root')).toBeNull();
    } finally {
      HTMLCanvasElement.prototype.getContext = previous;
      host.remove();
    }
  });

  it('tears down a failed initial render before an instance can be returned', () => {
    const host = mount();
    const sibling = document.createElement('p');
    sibling.textContent = 'Keep host content';
    host.appendChild(sibling);
    const store = createSelectionStore();
    const subscribe = store.subscribe.bind(store);
    const unsubscribed = vi.fn();
    const subscription = vi.spyOn(store, 'subscribe').mockImplementation((listener) => {
      const off = subscribe(listener);
      return () => {
        unsubscribed();
        off();
      };
    });
    const renderer = cartesianRenderers.bar;
    cartesianRenderers.bar = () => {
      throw new Error('Simulated renderer failure');
    };
    try {
      expect(() => render(host, barSpec(), { store })).toThrow('Simulated renderer failure');
      expect(unsubscribed).toHaveBeenCalledOnce();
      expect(host.querySelector('.graphein-root')).toBeNull();
      expect(host.textContent).toBe('Keep host content');
    } finally {
      cartesianRenderers.bar = renderer;
      subscription.mockRestore();
      host.remove();
    }
  });

  it('returns final frames without queuing transitions while the quality animation gate is set', () => {
    const host = mount();
    const previous = globalThis.requestAnimationFrame;
    const request = vi.fn(() => 1);
    globalThis.requestAnimationFrame = request;
    const spec = barSpec({ animation: true });
    let chart: ReturnType<typeof render> | undefined;
    try {
      chart = render(host, spec);
      chart.update({ ...spec, data: [{ category: 'Updated', value: 7 }] });
      expect(request).not.toHaveBeenCalled();
      expect(chart.report().evidence?.marks).toMatchObject({ drawn: 1, visible: 1 });
      expect(chart.surface.root.getAttribute('data-graphein-ready')).toBe('true');
      expect(chart.surface.root.style.opacity).toBe('');
      expect(chart.spec.animation).toBe(true);
    } finally {
      chart?.destroy();
      globalThis.requestAnimationFrame = previous;
      host.remove();
    }
  });

  it('scopes synchronous rendering per instance and restores normal update animations', () => {
    const host = mount();
    const previousAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
    const previousRequest = globalThis.requestAnimationFrame;
    const previousCancel = globalThis.cancelAnimationFrame;
    const request = vi.fn(() => 1);
    const cancel = vi.fn();
    globalThis.__GRAPHEIN_DISABLE_ANIM = false;
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
    const options: RenderOptions = { synchronous: true };
    const spec = barSpec({ animation: true });
    let chart: ReturnType<typeof render> | undefined;
    try {
      chart = render(host, spec, options);
      chart.update({ ...spec, data: [{ category: 'Updated', value: 7 }] });
      expect(request).not.toHaveBeenCalled();
      expect(chart.report().evidence?.marks).toMatchObject({ drawn: 1, visible: 1 });
      expect(globalThis.__GRAPHEIN_DISABLE_ANIM).toBe(false);
      expect(chart.spec.animation).toBe(true);
      options.synchronous = false;
      chart.update({ ...spec, data: [{ category: 'Updated again', value: 9 }] });
      expect(request).toHaveBeenCalled();
    } finally {
      chart?.destroy();
      globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnimation;
      globalThis.requestAnimationFrame = previousRequest;
      globalThis.cancelAnimationFrame = previousCancel;
      host.remove();
    }
  });

  it('mounts a surface, reports diagnostics, and exposes seeded selections', () => {
    const chart = render(
      mount(),
      barSpec({
        params: [
          {
            name: 'picked',
            select: { type: 'point', fields: ['category'] },
            value: { kind: 'point', fields: ['category'], tuples: [['B']] },
          },
        ],
        highlight: { param: 'picked' },
      }),
    );

    expect(chart.surface.root.parentElement).toBeTruthy();
    expect(chart.surface.width).toBe(420);
    expect(chart.report()).toMatchObject({ type: 'bar', markCount: 3, ok: true });
    expect(chart.getSelection('picked')).toEqual({
      kind: 'point',
      fields: ['category'],
      tuples: [['B']],
    });
    expect(chart.getSelection()).toEqual({
      picked: { kind: 'point', fields: ['category'], tuples: [['B']] },
    });
    chart.destroy();
  });

  it('updates data and chart type while refreshing report and params', () => {
    const chart = render(mount(), barSpec());
    expect(chart.report().markCount).toBe(3);

    chart.update({
      ...barSpec({ data: [{ category: 'Only', value: 9 }] }),
      params: [
        {
          name: 'category',
          select: { type: 'point', fields: ['category'] },
          value: { kind: 'point', fields: ['category'], tuples: [['Only']] },
        },
      ],
    });

    expect(chart.spec.type).toBe('bar');
    expect(chart.report().markCount).toBe(1);
    expect(chart.getSelection('category')).toEqual({
      kind: 'point',
      fields: ['category'],
      tuples: [['Only']],
    });

    chart.update(lineSpec());
    expect(chart.spec.type).toBe('line');
    expect(chart.report()).toMatchObject({ type: 'line', markCount: 2 });
    chart.destroy();
  });

  it('resizes from container measurements when dimensions are implicit', () => {
    const c = mount(320, 180);
    const chart = render(c, {
      ...barSpec(),
      dimensions: undefined,
    });
    expect(chart.surface.width).toBe(320);
    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 510 });
    Object.defineProperty(c, 'clientHeight', { configurable: true, value: 240 });
    chart.resize();
    expect(chart.surface.width).toBe(510);
    expect(chart.surface.height).toBe(240);
    chart.destroy();
  });

  it('auto-resizes with ResizeObserver and disconnects on destroy', () => {
    let observed: Element | undefined;
    let callback: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    class StubResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callback = cb;
      }
      observe(el: Element) {
        observed = el;
      }
      disconnect = disconnect;
      unobserve() {}
      takeRecords(): ResizeObserverEntry[] {
        return [];
      }
    }
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;

    const c = mount(400, 220);
    const chart = render(c, { ...barSpec(), dimensions: undefined });
    expect(observed).toBe(c);
    expect(chart.surface.width).toBe(400);

    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 720 });
    Object.defineProperty(c, 'clientHeight', { configurable: true, value: 360 });
    callback?.([] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
    expect(chart.surface.width).toBe(720);
    expect(chart.surface.height).toBe(360);

    chart.destroy();
    expect(disconnect).toHaveBeenCalled();
    expect(c.children).toHaveLength(0);
  });

  it('cleans up host listeners and DOM on destroy', () => {
    const c = mount();
    const chart = render(c, barSpec({ highlight: { param: 'region' } }));
    const listener = vi.fn();
    chart.on('selectionchange', listener);
    chart.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
    expect(listener).toHaveBeenCalledTimes(1);

    chart.destroy();
    chart.store.set('region', { kind: 'set', field: 'region', values: ['East'] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(c.children).toHaveLength(0);
  });

  it('makes public mutators no-ops after destroy while keeping the last report', () => {
    const c = mount();
    const chart = render(c, barSpec({ highlight: { param: 'region' } }));
    const before = chart.report();
    chart.destroy();

    chart.update(barSpec({ data: [{ category: 'Zombie', value: 10 }] }));
    chart.resize();
    chart.setSelection('region', { kind: 'set', field: 'region', values: ['East'] });
    chart.clearSelection('region');
    chart.destroy();

    expect(chart.report()).toEqual(before);
    expect(chart.spec).toEqual(barSpec({ highlight: { param: 'region' } }));
    expect(c.children).toHaveLength(0);
  });

  it('invalidates transformed data on explicit update even when references are reused', () => {
    const data = [
      { category: 'A', value: 1 },
      { category: 'B', value: 2 },
    ];
    const spec = barSpec({
      data,
      transform: [{ filter: { field: 'value', gt: 1 } }],
    });
    const chart = render(mount(), spec);
    expect(chart.report().markCount).toBe(1);

    data[0].value = 3;
    chart.update(spec);

    expect(chart.report().markCount).toBe(2);
    chart.destroy();
  });

  it('redraws when devicePixelRatio changes without a CSS resize', () => {
    const previousDpr = globalThis.devicePixelRatio;
    const previousMatchMedia = globalThis.matchMedia;
    let listener: (() => void) | undefined;
    const remove = vi.fn();
    globalThis.devicePixelRatio = 1;
    globalThis.matchMedia = vi.fn(() => ({
      matches: true,
      media: '(resolution: 1dppx)',
      onchange: null,
      addEventListener: (_event: string, cb: () => void) => { listener = cb; },
      removeEventListener: remove,
      addListener: (cb: () => void) => { listener = cb; },
      removeListener: remove,
      dispatchEvent: () => false,
    } as MediaQueryList));

    try {
      const chart = render(mount(400, 240), { ...barSpec(), dimensions: undefined });
      expect(chart.surface.dpr).toBe(1);
      globalThis.devicePixelRatio = 2;
      listener?.();
      expect(chart.surface.dpr).toBe(2);
      chart.destroy();
      expect(remove).toHaveBeenCalled();
    } finally {
      if (previousDpr === undefined) delete globalThis.devicePixelRatio;
      else globalThis.devicePixelRatio = previousDpr;
      globalThis.matchMedia = previousMatchMedia;
    }
  });

  it('coalesces async selection redraws and flushes pending work on report reads', async () => {
    const renderer = cartesianRenderers.bar;
    const calls = vi.fn(renderer);
    cartesianRenderers.bar = calls;
    const chart = render(mount(), barSpec({
      data: [
        { category: 'A', value: 1, region: 'West' },
        { category: 'B', value: 2, region: 'East' },
      ],
      filter: [{ param: 'region' }],
    }));
    try {
      calls.mockClear();
      chart.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
      chart.setSelection('region', { kind: 'set', field: 'region', values: ['East'] });
      await Promise.resolve();
      expect(calls).toHaveBeenCalledTimes(1);

      chart.setSelection('region', { kind: 'set', field: 'region', values: ['West'] });
      expect(chart.report().markCount).toBe(1);
      expect(calls).toHaveBeenCalledTimes(2);
    } finally {
      cartesianRenderers.bar = renderer;
      chart.destroy();
    }
  });
});
