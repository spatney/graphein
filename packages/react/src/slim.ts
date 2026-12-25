'use client';
/**
 * @graphein/react/slim — the components for apps that name their chart types, so
 * that a bundler can leave the other renderers out.
 *
 * ```tsx
 * import { bar, createRender, line } from 'graphein/slim';
 * import { createChart } from '@graphein/react/slim';
 *
 * export const Chart = createChart(createRender([bar, line]));
 * ```
 */
export { createChart, type ChartProps } from './createChart';
export { createDashboard, type DashboardProps } from './createDashboard';
export type { RenderChart, UseChartOptions } from './useMountedChart';
export type { RenderDashboard, UseDashboardOptions } from './useMountedDashboard';
export { useSelection, type SelectionSource } from './useSelection';
export { createSelectionStore } from 'graphein';
