/**
 * Dashboard runtime — `renderDashboard(container, spec)`.
 *
 * Lays views out on responsive CSS grids, shares one {@link SelectionStore}
 * across them, and auto-wires cross-interaction (slicers filter charts; chart
 * clicks cross-highlight charts that share the field). Each view is mounted with
 * the same `render()` used for standalone charts — the dashboard is mostly a
 * spec rewriter (see {@link wireViews}) plus layout and a shared bus, so all of
 * Phase 1's filter/highlight machinery is reused unchanged.
 *
 * The implementation is decomposed into shared layout/placement/chrome/selection
 * modules so DOM and headless dashboards plan the same page before painting
 * through their respective backends.
 */

import type { DashboardSpec } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { type SelectionStore } from '../interaction/store';
import { type ChartInstance, type SelectionChangeListener } from './render';
import type { DashboardRenderReport } from './report';
import { createDashboardInstance, resolveDashboardContainer } from './dashboardDom';
export {
  defaultSpan,
  placeViews,
  resolveDashboardLayout,
  resolveDashboardSections,
  type DashboardCell,
  type DashboardPlacementOptions,
  type ResolvedLayout,
  type SectionPlan,
  type WiredView,
} from './dashboardPlacement';
export { inheritInto, stripCellHeight } from './dashboardChrome';

export interface RenderDashboardOptions {
  /** Forward a dynamically scoped final-frame animation override to every child. */
  synchronous?: boolean;
  /** Share a bus with charts/dashboards outside this one. */
  store?: SelectionStore;
  /**
   * Publish each view's config (and the dashboard's) to `data-graphein-spec` DOM
   * attributes and re-render on external edits, so browser tools can identify and
   * live-edit the page from the DOM. Optional; defaults to true. Set `false` to opt
   * out for the whole dashboard (propagates to every view).
   */
  inspect?: boolean;
}

export interface DashboardInstance {
  /** Re-render with a new dashboard spec (keeps the shared store/selection). */
  update(spec: DashboardSpec): void;
  /** Re-measure every view. */
  resize(): void;
  /** Tear down all views, observers, and listeners. */
  destroy(): void;
  /** The currently rendered dashboard spec. */
  readonly spec: DashboardSpec;
  /** The shared selection bus driving cross-interaction. */
  readonly store: SelectionStore;
  /** The mounted chart instances, in view order. */
  readonly views: ChartInstance[];
  /** Aggregate current child diagnostics/evidence, with original view IDs and scoped patches. */
  report(): DashboardRenderReport;
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  setSelection(name: string, value: SelectionValue | null): void;
  clearSelection(name?: string): void;
  on(event: 'selectionchange', listener: SelectionChangeListener): () => void;
  off(event: 'selectionchange', listener: SelectionChangeListener): void;
}

/** Render an interactive dashboard into a DOM container or selector. */
export function renderDashboard(
  target: HTMLElement | string,
  spec: DashboardSpec,
  options?: RenderDashboardOptions,
): DashboardInstance {
  return createDashboardInstance(resolveDashboardContainer(target), spec, options);
}
