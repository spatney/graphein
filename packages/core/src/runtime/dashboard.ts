/**
 * Dashboard runtime — `renderDashboard(container, spec)`.
 *
 * Lays views out on responsive CSS grids, shares one {@link SelectionStore}
 * across them, and auto-wires cross-interaction (slicers, clicks and interactive
 * legends filter the views that use the field). Each view runs in the same chart
 * runtime as a standalone chart — the dashboard is mostly a spec rewriter (see
 * {@link wireViews}) plus layout and a shared bus.
 *
 * The implementation is decomposed into shared layout/placement/chrome/selection
 * modules so DOM and headless dashboards plan the same page before painting
 * through their respective backends.
 */

import { allCharts } from '../charts';
import type { ChartSet } from '../charts/registry';
import type { DashboardSpec } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { type SelectionStore } from '../interaction/store';
import type { SelectionInput } from '../interaction/select';
import { type ChartInstance, type SelectionChangeListener } from './render';
import type { DashboardRenderReport } from './report';
import type { PngOptions, SvgOptions } from './export';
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
  /**
   * The page as it is now, selections included, as a standalone SVG document. As wide
   * as the live page and as tall as its views need, unless given a size.
   */
  toSVG(options?: Omit<SvgOptions, 'store' | 'view'>): string;
  /** The page as it is now, as a PNG image (two pixels per CSS pixel by default). */
  toPNG(options?: PngOptions): Promise<Blob>;
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  setSelection(name: string, value: SelectionValue | null): void;
  /**
   * Set several params as one change. Entries are selections, `null` to clear, or bare
   * values shaped by the view publishing the param: `{ region: ['West'], sales: [10, 50] }`.
   * See {@link ChartInstance.setSelection}.
   */
  setSelection(values: Record<string, SelectionInput>): void;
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
  return mountDashboard(target, spec, allCharts, options);
}

/** {@link renderDashboard} for a page that only loads some chart types. */
export function mountDashboard(target: HTMLElement | string, spec: DashboardSpec, charts: ChartSet, options?: RenderDashboardOptions): DashboardInstance {
  return createDashboardInstance(resolveDashboardContainer(target), spec, charts, options);
}
