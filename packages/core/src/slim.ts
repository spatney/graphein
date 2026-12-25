/**
 * graphein/slim — ship only the chart types a page draws.
 *
 * The main entry can draw every type, because a spec may ask for any of them. An
 * app that knows its charts up front names them here instead, and a bundler leaves
 * the others out:
 *
 * ```ts
 * import { createRender, bar, line } from 'graphein/slim';
 *
 * const render = createRender([bar, line]);
 * render('#app', { type: 'line', data, encoding });
 * ```
 *
 * A spec of any other type draws a note saying so. Import everything that isn't
 * about drawing (`validateSpec`, `summarize`, `createSelectionStore`…) from
 * `graphein`, which loads only what is used.
 */

import { chartSet, type ChartRenderer } from './charts/registry';
import type { DashboardSpec } from './spec/dashboard';
import type { ChartSpec } from './spec/types';
import { mountDashboard, type DashboardInstance, type RenderDashboardOptions } from './runtime/dashboard';
import { mountChart, type ChartInstance, type RenderOptions } from './runtime/render';

export * from './charts/renderers';
export type { ChartRenderer };

/** A `render()` that draws the given chart types. */
export function createRender(
  renderers: readonly ChartRenderer[],
): (target: HTMLElement | string, spec: ChartSpec, options?: RenderOptions) => ChartInstance {
  const charts = chartSet(renderers);
  return (target, spec, options) => mountChart(target, spec, charts, options);
}

/** A `renderDashboard()` for pages made of the given chart types and slicers. */
export function createRenderDashboard(
  renderers: readonly ChartRenderer[],
): (target: HTMLElement | string, spec: DashboardSpec, options?: RenderDashboardOptions) => DashboardInstance {
  const charts = chartSet(renderers);
  return (target, spec, options) => mountDashboard(target, spec, charts, options);
}
