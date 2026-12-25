import type { RefObject } from 'react';
import { renderDashboard, type DashboardSpec } from 'graphein';
import { useMountedDashboard, type UseDashboardOptions } from './useMountedDashboard';

export type { UseDashboardOptions };

/**
 * Mount an Graphein dashboard into a DOM node and keep it in sync with `spec`.
 *
 * Mirrors {@link useChart}: created on mount, updated in place when `spec`
 * changes, torn down on unmount, StrictMode-safe.
 *
 * ```tsx
 * const ref = useDashboard(dashboardSpec);
 * return <div ref={ref} style={{ width: '100%' }} />;
 * ```
 */
export function useDashboard<T extends HTMLElement = HTMLDivElement>(
  spec: DashboardSpec,
  options: UseDashboardOptions = {},
): RefObject<T | null> {
  return useMountedDashboard<T>(renderDashboard, spec, options);
}
