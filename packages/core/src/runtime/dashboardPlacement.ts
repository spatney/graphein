import type { ChartSpec } from '../spec/types';
import type { DashboardLayout, DashboardSection, DashboardView } from '../spec/dashboard';
import { isSlicerType } from './wire';

/** Full-width dashboard grid defaults before density and caller overrides apply. */
const DEFAULTS = { cols: 12, rowHeight: 96, gap: 14 } as const;
/** Density presets that tune row height and gaps together. */
const DENSITY: Record<NonNullable<DashboardLayout['density']>, { rowHeight: number; gap: number }> = {
  compact: { rowHeight: 80, gap: 10 },
  standard: { rowHeight: DEFAULTS.rowHeight, gap: DEFAULTS.gap },
  comfortable: { rowHeight: 116, gap: 18 },
};

/** Dashboard layout with defaulted grid dimensions, preserving optional caller fields. */
export type ResolvedLayout = Required<Pick<DashboardLayout, 'cols' | 'rowHeight' | 'gap'>> &
  Pick<DashboardLayout, 'breakpoints' | 'navigators' | 'sections' | 'preset' | 'maxWidth' | 'density' | 'padding'>;

/** A dashboard view after interaction wiring has normalized its chart spec. */
export type WiredView = DashboardView & { spec: ChartSpec };

/** Diagnostic emitted when partially explicit placement cannot fit as requested. */
export type PlacementDiagnostic = {
  code: 'dashboard-placement-adjusted';
  message: string;
  details: Record<string, unknown>;
};
export type DashboardCell = {
  el: HTMLElement;
  view: WiredView;
  x?: number;
  y?: number;
  w: number;
  h: number;
  baseCols: number;
  /** Responsive hidden views do not reserve a grid footprint. */
  hidden?: boolean;
  /** Placement warning produced while keeping the resolved card inside the grid. */
  placement?: PlacementDiagnostic;
};

/** A section-level layout plan: view membership plus effective grid settings. */
export type SectionPlan = {
  section?: DashboardSection;
  views: WiredView[];
  cols: number;
  rowHeight: number;
  collapsed: boolean;
  explicit: boolean;
};

export interface DashboardPlacementOptions {
  /** Effective responsive columns; defaults to the full-width `cols`. */
  columns?: number;
  /** Grid width for per-view responsive rules. Omit to resolve base placement. */
  width?: number;
}

type Slot = { x: number; y: number; w: number; h: number };

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const overlaps = (a: Slot, b: Slot): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function hasExplicitPlacement(view: DashboardView): boolean {
  return view.x != null || view.y != null;
}

function matchingResponsive(view: DashboardView, width: number): NonNullable<DashboardView['responsive']>[number] | undefined {
  return view.responsive
    ?.filter((r) => width <= r.maxWidth)
    .sort((a, b) => a.maxWidth - b.maxWidth)[0];
}

/** Default column/row span for a view, by type (at full column count). */
export function defaultSpan(spec: ChartSpec, cols: number): { w: number; h: number } {
  const t = spec.type;
  if (isSlicerType(t)) return { w: Math.min(3, cols), h: 2 };
  if (t === 'kpi') return { w: Math.min(3, cols), h: 2 };
  if (t === 'table' || t === 'matrix') return { w: cols, h: 4 };
  if (t === 'funnel' || t === 'pie') return { w: Math.min(4, cols), h: 4 };
  return { w: Math.min(6, cols), h: 4 };
}

/** Resolve dashboard layout defaults from optional caller-supplied layout chrome. */
export function resolveDashboardLayout(layout?: DashboardLayout): ResolvedLayout {
  const density = layout?.density ?? 'standard';
  const dense = DENSITY[density];
  return {
    cols: layout?.cols ?? DEFAULTS.cols,
    rowHeight: layout?.rowHeight ?? dense.rowHeight,
    gap: layout?.gap ?? dense.gap,
    breakpoints: layout?.breakpoints,
    navigators: layout?.navigators,
    sections: layout?.sections,
    preset: layout?.preset,
    maxWidth: layout?.maxWidth,
    density: layout?.density,
    padding: layout?.padding,
  };
}

function makeCells(views: readonly WiredView[], cols: number, columns: number, preset: DashboardLayout['preset'], width?: number): DashboardCell[] {
  const fullWidth = columns === cols;
  // Narrow grids reflow in source order; caller coordinates return at full width.
  const sideW = Math.min(3, cols);
  const isSidebar = (view: WiredView) =>
    isSlicerType(view.spec.type) || view.spec.type === 'table' || view.spec.type === 'matrix';
  return views.map((view) => {
    const span = defaultSpan(view.spec, cols);
    const sidebarDefault = preset === 'sidebar' && !hasExplicitPlacement(view);
    const baseW = view.w ?? (sidebarDefault ? isSidebar(view) ? sideW : Math.max(1, cols - sideW) : span.w);
    const responsive = width === undefined ? undefined : matchingResponsive(view, width);
    const w = responsive?.w ?? baseW;
    return {
      el: undefined as unknown as HTMLElement, view,
      x: fullWidth ? view.x : undefined, y: fullWidth ? view.y : undefined,
      w: clamp(fullWidth ? w : Math.round(w * columns / cols), 1, columns),
      h: responsive?.h ?? view.h ?? span.h, baseCols: cols,
      ...(responsive?.hidden ? { hidden: true } : {}),
    };
  });
}

function createReservoir(columns: number) {
  const occupied: Slot[] = [];
  const reserve = (cell: DashboardCell, x: number, y: number): void => {
    if (![x, y, cell.w, cell.h, x + cell.w, y + cell.h].every(Number.isFinite)) {
      throw new Error('Graphein: dashboard positions and spans must have finite grid bounds.');
    }
    cell.x = x;
    cell.y = y;
    occupied.push({ x, y, w: cell.w, h: cell.h });
  };
  const atColumn = (cell: DashboardCell, x: number, startY = 1): number => {
    let y = startY;
    for (;;) {
      const hits = occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
      if (!hits.length) return y;
      y = hits.reduce((next, slot) => Math.max(next, slot.y + slot.h), y);
    }
  };
  const markAdjusted = (cell: DashboardCell, reason: string, from: { x?: number; y?: number }, to: { x: number; y: number }): void => {
    cell.placement = {
      code: 'dashboard-placement-adjusted',
      message: `View "${cell.view.id}" was moved because its requested dashboard placement ${reason}.`,
      details: { viewId: cell.view.id, requested: from, resolved: to, columns, span: { w: cell.w, h: cell.h } },
    };
  };
  return { occupied, reserve, atColumn, markAdjusted };
}

function reservePartial(cells: DashboardCell[], columns: number, reservoir: ReturnType<typeof createReservoir>): void {
  const visible = cells.filter((cell) => !cell.hidden);
  // Reserve fixed cells first, including ones later in source order. Explicit
  // overlaps remain caller intent; automatic cells must avoid those footprints.
  for (const cell of visible) if (cell.x != null && cell.y != null) reservoir.reserve(cell, cell.x, cell.y);
  // Fixed rows are reserved before column-only views choose their free row.
  for (const cell of visible) {
    if (cell.y == null || cell.x != null) continue;
    let x = 1;
    let y = cell.y;
    for (;;) {
      if (x + cell.w - 1 > columns) {
        // A row-pinned card can exhaust the row after avoiding fixed cards.
        // Move it to the next free row rather than allowing x + w to escape.
        y = reservoir.atColumn(cell, 1, y + 1);
        reservoir.markAdjusted(cell, 'would escape the grid columns', { y: cell.y }, { x: 1, y });
        x = 1;
        break;
      }
      const hits = reservoir.occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
      if (!hits.length) break;
      x = hits.reduce((next, slot) => Math.max(next, slot.x + slot.w), x);
    }
    reservoir.reserve(cell, x, y);
  }
  for (const cell of visible) {
    if (cell.x == null || cell.y != null) continue;
    let x = cell.x;
    if (x + cell.w - 1 > columns) {
      // A column-pinned card wider than the responsive grid cannot honor that
      // column; preserve the span but restart in column 1 with a diagnostic.
      x = 1;
      reservoir.markAdjusted(cell, 'would escape the grid columns', { x: cell.x }, { x, y: reservoir.atColumn(cell, x) });
    }
    reservoir.reserve(cell, x, reservoir.atColumn(cell, x));
  }
}

function reserveAutomatic(
  cells: DashboardCell[], columns: number, cols: number, preset: DashboardLayout['preset'],
  reservoir: ReturnType<typeof createReservoir>,
): void {
  const visible = cells.filter((cell) => !cell.hidden);
  const automatic = visible.filter((cell) => cell.x == null && cell.y == null);
  const sideW = Math.min(3, cols);
  const isSidebar = (view: WiredView) => isSlicerType(view.spec.type) || view.spec.type === 'table' || view.spec.type === 'matrix';
  if (columns === cols && preset === 'sidebar') {
    reserveSidebar(automatic, columns, sideW, isSidebar, reservoir);
    return;
  }
  const ordered = columns === cols && preset === 'kpi-first'
    ? [...automatic].sort((a, b) => Number(b.view.spec.type === 'kpi') - Number(a.view.spec.type === 'kpi'))
    : automatic;
  reserveFlow(ordered, columns, reservoir);
}

function reserveSidebar(
  automatic: DashboardCell[], columns: number, sideW: number, isSidebar: (view: WiredView) => boolean,
  reservoir: ReturnType<typeof createReservoir>,
): void {
  let sideY = 1;
  for (const cell of automatic.filter((item) => isSidebar(item.view))) {
    const y = reservoir.atColumn(cell, 1, sideY);
    reservoir.reserve(cell, 1, y);
    sideY = y + cell.h;
  }
  let contentY = 1;
  for (const cell of automatic.filter((item) => !isSidebar(item.view))) {
    const x = sideW < columns && cell.w <= columns - sideW ? sideW + 1 : 1;
    const y = reservoir.atColumn(cell, x, contentY);
    reservoir.reserve(cell, x, y);
    contentY = y + cell.h;
  }
}

function reserveFlow(cells: DashboardCell[], columns: number, reservoir: ReturnType<typeof createReservoir>): void {
  const cursor = { x: 1, y: 1 };
  for (const cell of cells) {
    let x = cursor.x, y = cursor.y, fullRow = x === 1, nextRow = Infinity;
    for (;;) {
      if (x + cell.w - 1 > columns) {
        y = fullRow && Number.isFinite(nextRow) ? Math.max(y + 1, nextRow) : y + 1;
        x = 1; fullRow = true; nextRow = Infinity;
      }
      const hits = reservoir.occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
      if (!hits.length) break;
      for (const slot of hits) nextRow = Math.min(nextRow, slot.y + slot.h);
      x = hits.reduce((next, slot) => Math.max(next, slot.x + slot.w), x + 1);
    }
    reservoir.reserve(cell, x, y);
    cursor.x = x + cell.w;
    cursor.y = y;
  }
}

/** Resolve grid positions once for browser and headless, keeping spans distinct from coordinates. */
export function placeViews(
  views: readonly WiredView[], cols: number, preset: DashboardLayout['preset'],
  options: DashboardPlacementOptions = {},
): DashboardCell[] {
  const columns = Math.max(1, options.columns ?? cols);
  const cells = makeCells(views, cols, columns, preset, options.width);
  const reservoir = createReservoir(columns);
  reservePartial(cells, columns, reservoir);
  reserveAutomatic(cells, columns, cols, preset, reservoir);
  return cells;
}

/** Resolve explicit dashboard sections plus any implicit trailing section. */
export function resolveDashboardSections(
  views: WiredView[],
  layout: Pick<ResolvedLayout, 'cols' | 'rowHeight' | 'sections'>,
): SectionPlan[] {
  if (!layout.sections?.length) {
    return [{ views, cols: Math.max(1, layout.cols), rowHeight: Math.max(1, layout.rowHeight), collapsed: false, explicit: false }];
  }
  const byId = new Map(views.map((v) => [v.id, v]));
  const used = new Set<string>();
  const plans: SectionPlan[] = [];
  for (const section of layout.sections) {
    const sectionViews = section.views.map((id) => byId.get(id)).filter((v): v is WiredView => !!v && !used.has(v.id));
    sectionViews.forEach((v) => used.add(v.id));
    plans.push({
      section,
      views: sectionViews,
      cols: Math.max(1, section.cols ?? layout.cols),
      rowHeight: Math.max(1, section.rowHeight ?? layout.rowHeight),
      collapsed: section.collapsed === true,
      explicit: true,
    });
  }
  const trailing = views.filter((v) => !used.has(v.id));
  if (trailing.length) {
    plans.push({ views: trailing, cols: Math.max(1, layout.cols), rowHeight: Math.max(1, layout.rowHeight), collapsed: false, explicit: true });
  }
  return plans;
}
