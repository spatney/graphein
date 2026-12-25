/**
 * Headless dashboard composition — `renderDashboardToContext`.
 *
 * Lays a dashboard's views out on the same responsive grid as the browser
 * runtime, then paints each view onto one canvas via {@link renderToContext}
 * translated into its cell. No DOM: the whole page rasterizes to a single PNG
 * server-side, and the per-view reports fold into one aggregate {@link RenderReport}.
 */

import type { DashboardSpec } from '../spec/dashboard';
import type { DashboardRenderReport } from './report';
import { allCharts } from '../charts';
import { drawDebugCanvas } from './debugCanvas';
import type { HeadlessTarget } from './headless';
import { renderDashboardToContextImpl } from './headlessDashboardRenderer';

/** Compose a dashboard spec onto a single canvas context. */
export function renderDashboardToContext(target: HeadlessTarget, spec: DashboardSpec): DashboardRenderReport {
  return renderDashboardToContextImpl(target, spec, allCharts, drawDebugCanvas);
}
