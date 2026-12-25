// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { ChartInstance, ChartSpec, DashboardInstance, DashboardSpec } from 'graphein';

const core = vi.hoisted(() => ({ render: vi.fn(), renderDashboard: vi.fn(), createSelectionStore: vi.fn() }));
vi.mock('graphein', () => core);
import { createChart, createDashboard } from './slim';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('slim components', () => {
  it('draw, update and unmount through the render function they were made with', () => {
    const instance = { update: vi.fn(), destroy: vi.fn(), on: vi.fn(() => () => {}) };
    const renderChart = vi.fn(() => instance as unknown as ChartInstance);
    const renderPage = vi.fn(() => instance as unknown as DashboardInstance);
    const [Chart, Dashboard] = [createChart(renderChart), createDashboard(renderPage)];
    const chart = (title: string): ChartSpec => ({ type: 'bar', data: [], title, encoding: { x: { field: 'a' }, y: { field: 'b' } } });
    const page: DashboardSpec = { type: 'dashboard', views: [] };
    const root = createRoot(document.createElement('div'));
    const show = (title: string): void => act(() => root.render([createElement(Chart, { key: 1, spec: chart(title) }), createElement(Dashboard, { key: 2, spec: page })]));

    show('one');
    show('two');
    act(() => root.unmount());
    expect(renderChart.mock.calls).toEqual([[expect.any(HTMLElement), chart('one'), expect.anything()]]);
    expect(renderPage).toHaveBeenCalledOnce();
    expect(instance.update.mock.calls).toEqual([[chart('two')]]);
    expect(instance.destroy).toHaveBeenCalledTimes(2);
    expect(core.render).not.toHaveBeenCalled();
    expect(core.renderDashboard).not.toHaveBeenCalled();
  });
});
