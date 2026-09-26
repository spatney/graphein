import type { DashboardLayout } from '../spec/dashboard';
import type { WiredView } from './dashboard';

/** Responsive dashboard breakpoints shared by browser and headless renderers. */
export const DEFAULT_BREAKPOINTS: { maxWidth: number; cols: number }[] = [
  { maxWidth: 600, cols: 1 },
  { maxWidth: 960, cols: 6 },
];

/** Compact slicers that belong in the top navigator strip (lists stay in the grid). */
export const STRIP_SLICERS = new Set(['dropdown', 'search', 'dateRange', 'range']);

export interface DashboardViewPartition {
  /** Slicer views rendered in the top navigator strip. */
  stripViews: WiredView[];
  /** Views rendered through section/grid layout. */
  gridViews: WiredView[];
}

/** Split views into the top navigator strip and the regular section/grid flow. */
export function partitionDashboardViews(
  views: readonly WiredView[],
  layout: Pick<DashboardLayout, 'navigators' | 'sections'>,
): DashboardViewPartition {
  const navMode = layout.navigators ?? 'top';
  const sectionedIds = new Set((layout.sections ?? []).flatMap((section) => section.views));
  // Explicitly sectioned slicers stay where the caller placed them; only
  // unplaced compact slicers become dashboard-level navigator controls.
  const stripViews =
    navMode === 'top'
      ? views.filter((v) => STRIP_SLICERS.has(v.spec.type) && v.x == null && v.y == null && !sectionedIds.has(v.id))
      : [];
  const stripIds = new Set(stripViews.map((v) => v.id));
  return { stripViews, gridViews: views.filter((v) => !stripIds.has(v.id)) };
}
