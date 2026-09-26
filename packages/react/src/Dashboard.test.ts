// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StrictMode, act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';

// Mock the core runtime so we exercise the wrapper's lifecycle without a real
// canvas / ResizeObserver (verified in the browser harness).
vi.mock('graphein', () => ({
  renderDashboard: vi.fn((el: HTMLElement, spec: unknown) => ({
    spec,
    store: { subscribe: vi.fn(() => () => {}) },
    views: [],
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

import { renderDashboard as coreRenderDashboard } from 'graphein';
import type { DashboardSpec, SelectionStore } from 'graphein';
import { Dashboard } from './Dashboard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const mockRender = vi.mocked(coreRenderDashboard);

function dashOf(title: string): DashboardSpec {
  return {
    type: 'dashboard',
    data: [{ region: 'West', sales: 1 }],
    title,
    views: [{ id: 'bars', spec: { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' } } } }],
  };
}

function lastInstance() {
  const results = mockRender.mock.results;
  return results[results.length - 1].value as {
    update: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  };
}

describe('@graphein/react <Dashboard>', () => {
  beforeEach(() => mockRender.mockClear());

  it('renders into a full-width container on mount', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const spec = dashOf('A');

    act(() => root.render(createElement(Dashboard, { spec })));

    expect(mockRender).toHaveBeenCalledTimes(1);
    const [el, passedSpec] = mockRender.mock.calls[0];
    expect(el).toBeInstanceOf(HTMLElement);
    expect(passedSpec).toBe(spec);
    const div = container.querySelector('div') as HTMLDivElement;
    expect(div.style.width).toBe('100%');

    act(() => root.unmount());
  });

  it('forwards div props and refs', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const ref = createRef<HTMLDivElement>();

    act(() =>
      root.render(createElement(Dashboard, {
        spec: dashOf('A'),
        ref,
        id: 'dashboard-host',
        role: 'region',
        'aria-label': 'Dashboard',
        style: { minHeight: 360 },
      })),
    );

    expect(ref.current).toBe(container.querySelector('#dashboard-host'));
    expect(ref.current?.getAttribute('role')).toBe('region');
    expect(ref.current?.getAttribute('aria-label')).toBe('Dashboard');
    expect(ref.current?.style.width).toBe('100%');
    expect(ref.current?.style.minHeight).toBe('360px');

    act(() => root.unmount());
  });

  it('updates in place when the spec changes, and destroys on unmount', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => root.render(createElement(Dashboard, { spec: dashOf('A') })));
    const instance = lastInstance();
    expect(instance.update).not.toHaveBeenCalled();

    act(() => root.render(createElement(Dashboard, { spec: dashOf('B') })));
    expect(mockRender).toHaveBeenCalledTimes(1);
    expect(instance.update).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('passes a shared store, fires onReady, and forwards selection changes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const store = { id: 'shared' } as unknown as SelectionStore;
    const onReady = vi.fn();
    const onSelectionChange = vi.fn();

    act(() =>
      root.render(createElement(Dashboard, { spec: dashOf('A'), store, onReady, onSelectionChange })),
    );

    expect(onReady).toHaveBeenCalledTimes(1);
    const opts = mockRender.mock.calls[0][2] as { store?: unknown } | undefined;
    expect(opts?.store).toBe(store);

    const instance = lastInstance();
    const [evt, listener] = instance.on.mock.calls[0];
    expect(evt).toBe('selectionchange');
    const value = { kind: 'set', field: 'region', values: ['East'] };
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
    const specA = dashOf('A');

    act(() => root.render(createElement(Dashboard, { spec: specA, store: storeA })));
    const first = lastInstance();
    act(() => root.render(createElement(Dashboard, { spec: specA, store: storeB })));
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(mockRender).toHaveBeenCalledTimes(2);
    const second = lastInstance();

    const specB = dashOf('B');
    act(() => root.render(createElement(Dashboard, { spec: specB, store: storeB })));
    expect(second.update).toHaveBeenCalledTimes(1);
    expect(second.update).toHaveBeenCalledWith(specB);

    act(() => root.unmount());
  });

  it('is StrictMode-safe without leaking duplicate live instances', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => root.render(createElement(StrictMode, null, createElement(Dashboard, { spec: dashOf('A') }))));
    expect(mockRender).toHaveBeenCalledTimes(2);
    const first = mockRender.mock.results[0].value as { destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    const second = mockRender.mock.results[1].value as { destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();

    act(() => root.render(createElement(StrictMode, null, createElement(Dashboard, { spec: dashOf('B') }))));
    expect(first.update).not.toHaveBeenCalled();
    expect(second.update).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    expect(second.destroy).toHaveBeenCalledTimes(1);
  });
});
