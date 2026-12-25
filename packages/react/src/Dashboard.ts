import { renderDashboard } from 'graphein';
import { createDashboard } from './createDashboard';

export type { DashboardProps } from './createDashboard';

/**
 * Declarative React wrapper around the Graphein dashboard runtime.
 *
 * Renders a container `<div>` (full width by default; height comes from the
 * dashboard's grid rows) and draws `spec` into it. Pass a new `spec` to update;
 * unmounting tears it down. Auto-wires cross-interaction unless `spec` opts out.
 *
 * ```tsx
 * <Dashboard spec={{ type: 'dashboard', data, views, interactions: 'auto' }} />
 * ```
 */
export const Dashboard = /* @__PURE__ */ createDashboard(renderDashboard);
