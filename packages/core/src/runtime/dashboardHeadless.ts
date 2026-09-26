/** Headless dashboard public adapter. */

import type { DashboardSpec } from '../spec/dashboard';
import type { DashboardRenderReport } from './report';
import type { HeadlessTarget } from './headless';
import { renderDashboardToContextImpl } from './headlessDashboardRenderer';

/** Compose a dashboard spec onto a single canvas context. */
export function renderDashboardToContext(target: HeadlessTarget, spec: DashboardSpec): DashboardRenderReport {
  return renderDashboardToContextImpl(target, spec);
}
