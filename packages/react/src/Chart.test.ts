// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StrictMode, act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';

// Mock the core runtime so we exercise the wrapper's lifecycle without needing
// a real canvas / ResizeObserver (those are verified in the browser harness).
vi.mock('graphein', () => ({
  render: vi.fn((el: HTMLElement, spec: unknown) => ({
    surface: { root: el },
    spec,
    update: vi.fn(),
    resize: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn(() => () => {}),
    off: vi.fn(),
    getSelection: vi.fn(),
    setSelection: vi.fn(),
    clearSelection: vi.fn(),
  })),
}));

import { render as coreRender } from 'graphein';
import type { ChartSpec, SelectionStore } from 'graphein';
import { Chart } from './Chart';
import { useChart } from './useChart';

// React 19 expects an explicit act environment flag.
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mockRender = vi.mocked(coreRender);

function specOf(title: string): ChartSpec {
  return {
    type: 'bar',
    data: [{ a: 'x', b: 1 }],
    encoding: { x: { field: 'a' }, y: { field: 'b' } },
    title,
  };
}

function lastInstance() {
  const results = mockRender.mock.results;
  return results[results.length - 1].value as {
    update: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    spec: ChartSpec;
  };
}

describe('@graphein/react <Chart>', () => {
  beforeEach(() => {
    mockRender.mockClear();
  });

  it('renders into a container div on mount', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const spec = specOf('A');

    act(() => root.render(createElement(Chart, { spec })));

    expect(mockRender).toHaveBeenCalledTimes(1);
    const [el, passedSpec] = mockRender.mock.calls[0];
    expect(el).toBeInstanceOf(HTMLElement);
    expect(passedSpec).toBe(spec);
    // The wrapper renders a fill-by-default div.
    const div = container.querySelector('div') as HTMLDivElement;
    expect(div).toBeTruthy();
    expect(div.style.width).toBe('100%');

    act(() => root.unmount());
  });

  it('forwards div props and refs', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const ref = createRef<HTMLDivElement>();

    act(() =>
      root.render(createElement(Chart, {
        spec: specOf('A'),
        ref,
        id: 'chart-host',
        role: 'img',
        'aria-label': 'Wrapped chart',
        style: { height: 240 },
      })),
    );

    expect(ref.current).toBe(container.querySelector('#chart-host'));
    expect(ref.current?.getAttribute('role')).toBe('img');
    expect(ref.current?.getAttribute('aria-label')).toBe('Wrapped chart');
    expect(ref.current?.style.width).toBe('100%');
    expect(ref.current?.style.height).toBe('240px');

    act(() => root.unmount());
  });

  it('updates (not re-creates) the chart when the spec changes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const specA = specOf('A');
    act(() => root.render(createElement(Chart, { spec: specA })));
    const instance = lastInstance();
    expect(instance.update).not.toHaveBeenCalled();

    const specB = specOf('B');
    act(() => root.render(createElement(Chart, { spec: specB })));

    // Still only one render() — the chart was updated in place.
    expect(mockRender).toHaveBeenCalledTimes(1);
    expect(instance.update).toHaveBeenCalledTimes(1);
    expect(instance.update).toHaveBeenCalledWith(specB);

    act(() => root.unmount());
  });

  it('leaves the chart alone when a re-render says the same thing', () => {
    const root = createRoot(document.createElement('div'));
    const data = [{ a: 'x', b: 1 }];
    const inline = (): ChartSpec => ({ ...specOf('A'), data });
    act(() => root.render(createElement(Chart, { spec: inline() })));
    act(() => root.render(createElement(Chart, { spec: inline() })));
    const instance = lastInstance();
    expect(instance.update).not.toHaveBeenCalled();
    // Rows pushed onto the same array are a change, whatever React would make of it.
    data.push({ a: 'y', b: 2 });
    act(() => root.render(createElement(Chart, { spec: inline() })));
    expect(instance.update).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it('destroys the chart on unmount', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => root.render(createElement(Chart, { spec: specOf('A') })));
    const instance = lastInstance();

    act(() => root.unmount());
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('invokes onReady on mount and on each update', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onReady = vi.fn();

    act(() => root.render(createElement(Chart, { spec: specOf('A'), onReady })));
    expect(onReady).toHaveBeenCalledTimes(1);

    act(() => root.render(createElement(Chart, { spec: specOf('B'), onReady })));
    expect(onReady).toHaveBeenCalledTimes(2);

    act(() => root.unmount());
  });

  it('passes a shared store and forwards selection changes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const store = { id: 'shared' } as unknown as SelectionStore;
    const onSelectionChange = vi.fn();

    act(() =>
      root.render(createElement(Chart, { spec: specOf('A'), store, onSelectionChange })),
    );

    // render() received the store option (third arg).
    const opts = mockRender.mock.calls[0][2] as { store?: unknown } | undefined;
    expect(opts?.store).toBe(store);

    // The instance subscribed to 'selectionchange'; invoking the captured
    // listener forwards to the user's callback.
    const instance = mockRender.mock.results[0].value as { on: ReturnType<typeof vi.fn> };
    const [evt, listener] = instance.on.mock.calls[0];
    expect(evt).toBe('selectionchange');
    const value = { kind: 'set', field: 'region', values: ['W'] };
    (listener as (n: string, v: unknown) => void)('region', value);
    expect(onSelectionChange).toHaveBeenCalledWith('region', value);

    act(() => root.unmount());
  });

  it('does not skip a real spec update after remounting for a new store', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const storeA = { id: 'a' } as unknown as SelectionStore;
    const storeB = { id: 'b' } as unknown as SelectionStore;
    const specA = specOf('A');

    act(() => root.render(createElement(Chart, { spec: specA, store: storeA })));
    const first = lastInstance();
    act(() => root.render(createElement(Chart, { spec: specA, store: storeB })));
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(mockRender).toHaveBeenCalledTimes(2);
    const second = lastInstance();

    const specB = specOf('B');
    act(() => root.render(createElement(Chart, { spec: specB, store: storeB })));
    expect(second.update).toHaveBeenCalledTimes(1);
    expect(second.update).toHaveBeenCalledWith(specB);

    act(() => root.unmount());
  });

  it('is StrictMode-safe without leaking duplicate live instances', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => root.render(createElement(StrictMode, null, createElement(Chart, { spec: specOf('A') }))));
    expect(mockRender).toHaveBeenCalledTimes(2);
    const first = mockRender.mock.results[0].value as { destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    const second = mockRender.mock.results[1].value as { destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();

    act(() => root.render(createElement(StrictMode, null, createElement(Chart, { spec: specOf('B') }))));
    expect(first.update).not.toHaveBeenCalled();
    expect(second.update).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    expect(second.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('@graphein/react useChart', () => {
  beforeEach(() => {
    mockRender.mockClear();
  });

  it('mounts a chart on the attached ref and tears it down on unmount', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    function Host({ spec }: { spec: ChartSpec }) {
      const ref = useChart<HTMLDivElement>(spec);
      return createElement('div', { ref, style: { height: 320 } });
    }

    act(() => root.render(createElement(Host, { spec: specOf('A') })));
    expect(mockRender).toHaveBeenCalledTimes(1);
    const instance = lastInstance();

    act(() => root.unmount());
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });
});
