/**
 * Dashboard runtime — `renderDashboard(container, spec)`.
 *
 * Lays views out on responsive CSS grids, shares one {@link SelectionStore}
 * across them, and auto-wires cross-interaction (slicers filter charts; chart
 * clicks cross-highlight charts that share the field). Each view is mounted with
 * the same `render()` used for standalone charts — the dashboard is mostly a
 * spec rewriter (see {@link wireViews}) plus layout and a shared bus, so all of
 * Phase 1's filter/highlight machinery is reused unchanged.
 */

import type { ChartSpec } from '../spec/types';
import type { DashboardLayout, DashboardSection, DashboardSpec, DashboardView } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { resolveTheme, type ThemeTokens } from '../theme';
import { createSelectionStore, type SelectionListener, type SelectionStore } from '../interaction/store';
import { render, type ChartInstance, type SelectionChangeListener } from './render';
import { createInspector, type Inspector } from './inspect';
import { validateSpec } from '../spec/validate';
import { wireViews, isSlicerType } from './wire';
import { DEFAULT_BREAKPOINTS, partitionDashboardViews } from './dashboardLayout';
import { aggregateDashboardReports, type RenderReport, type RenderDiagnostic, type DashboardRenderReport } from './report';
import { LabelLedger, recordDomLabels, type LabelRole } from '../render/labelLedger';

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

const DEFAULTS = { cols: 12, rowHeight: 96, gap: 14 } as const;
const DENSITY: Record<NonNullable<DashboardLayout['density']>, { rowHeight: number; gap: number }> = {
  compact: { rowHeight: 80, gap: 10 },
  standard: { rowHeight: DEFAULTS.rowHeight, gap: DEFAULTS.gap },
  comfortable: { rowHeight: 116, gap: 18 },
};
const DASHBOARD_CLASS = 'graphein-dashboard';
const DASHBOARD_CELL_CLASS = 'graphein-dashboard-cell';
const DASHBOARD_SOURCE_CLASS = 'is-source';

function dashboardStyles(tokens: ThemeTokens): string {
  const accent = tokens.color.accent;
  const surface = tokens.color.surface;
  return `
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}[data-framed="true"] {
  transition: border-color 120ms ease, background-color 120ms ease;
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}[data-framed="true"]:hover {
  border-color: ${accent};
  background-color: ${surface};
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}:focus-visible {
  outline: 2px solid ${accent};
  outline-offset: 2px;
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}.${DASHBOARD_SOURCE_CLASS} {
  border-color: ${accent};
  box-shadow: inset 0 0 0 1px ${accent};
}
`;
}

function selectionIsActive(value: SelectionValue | null | unknown): boolean {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== 'object') return true;
  const v = value as Partial<SelectionValue>;
  if (v.kind === 'point') return Array.isArray(v.tuples) && v.tuples.length > 0;
  if (v.kind === 'set') return Array.isArray(v.values) && v.values.length > 0;
  if (v.kind === 'range') return v.min != null || v.max != null;
  if (v.kind === 'text') return typeof v.query === 'string' && v.query.length > 0;
  return true;
}

type CoalescedSelectionStore = SelectionStore & { flush(): void; destroy(): void };

function coalescedStore(base: SelectionStore): CoalescedSelectionStore {
  const listeners = new Set<SelectionListener>();
  const pending = new Map<string, SelectionValue | null>();
  let queued = false;
  const flush = (): void => {
    if (pending.size === 0) return;
    queued = false;
    const batch = [...pending];
    pending.clear();
    for (const [name, value] of batch) {
      for (const listener of [...listeners]) listener(name, value);
    }
  };
  const schedule = (name: string, value: SelectionValue | null): void => {
    pending.set(name, value);
    if (queued) return;
    queued = true;
    queueMicrotask(flush);
  };
  const unsubscribe = base.subscribe(schedule);
  return {
    get: (name) => base.get(name),
    set: (name, value) => base.set(name, value),
    clear: (name) => base.clear(name),
    all: () => base.all(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush,
    destroy() {
      unsubscribe();
      pending.clear();
      listeners.clear();
    },
  };
}

/**
 * Height for a navigator-strip cell. Slider-based slicers (`dateRange`, `range`)
 * need room for their header, preset chips, and the dual-slider track + thumbs,
 * which the default compact height clips; titled cards add a header bar on top.
 */
export function stripCellHeight(view: DashboardView, rowHeight: number): number {
  const titled = !!(view.title || view.subtitle);
  const titlePad = titled ? 30 : 0;
  const base = Math.max(96, rowHeight + 8);
  if (view.spec.type === 'dateRange') return Math.max(base, 150 + titlePad);
  if (view.spec.type === 'range') return Math.max(base, 132 + titlePad);
  return Math.max(base, 96 + titlePad);
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type ResolvedLayout = Required<Pick<DashboardLayout, 'cols' | 'rowHeight' | 'gap'>> &
  Pick<DashboardLayout, 'breakpoints' | 'navigators' | 'sections' | 'preset' | 'maxWidth' | 'density' | 'padding'>;
type WiredView = DashboardView & { spec: ChartSpec };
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
  placement?: { code: 'dashboard-placement-adjusted'; message: string; details: Record<string, unknown> };
};
type Cell = DashboardCell;
export type { WiredView };
type SectionPlan = {
  section?: DashboardSection;
  views: WiredView[];
  cols: number;
  rowHeight: number;
  collapsed: boolean;
  explicit: boolean;
};

/** Default column/row span for a view, by type (at full column count). */
export function defaultSpan(spec: ChartSpec, cols: number): { w: number; h: number } {
  const t = spec.type;
  if (isSlicerType(t)) return { w: Math.min(3, cols), h: 2 };
  if (t === 'kpi') return { w: Math.min(3, cols), h: 2 };
  if (t === 'table' || t === 'matrix') return { w: cols, h: 4 };
  if (t === 'funnel' || t === 'pie') return { w: Math.min(4, cols), h: 4 };
  return { w: Math.min(6, cols), h: 4 };
}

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

function resolveContainer(target: HTMLElement | string): HTMLElement {
  if (typeof target === 'string') {
    const el = document.querySelector(target);
    if (!el) throw new Error(`Graphein: no element matches selector "${target}"`);
    return el as HTMLElement;
  }
  return target;
}

/** Inherit the dashboard's data/theme/background onto a (wired) view spec. */
export function inheritInto(spec: ChartSpec, dash: DashboardSpec, tokens: ThemeTokens, suppressTitle = false): ChartSpec {
  const next = { ...spec } as ChartSpec & { data?: unknown; theme?: unknown; background?: string; title?: unknown };
  if (next.data == null && dash.data) next.data = dash.data;
  next.theme = spec.theme ?? dash.theme;
  if (next.background == null) next.background = tokens.color.surface;
  if (suppressTitle) delete next.title;
  return next as ChartSpec;
}

function hasExplicitPlacement(view: DashboardView): boolean {
  return view.x != null || view.y != null;
}

export interface DashboardPlacementOptions {
  /** Effective responsive columns; defaults to the full-width `cols`. */
  columns?: number;
  /** Grid width for per-view responsive rules. Omit to resolve base placement. */
  width?: number;
}

/** Resolve grid positions once for browser and headless, keeping spans distinct from coordinates. */
export function placeViews(
  views: readonly WiredView[], cols: number, preset: DashboardLayout['preset'],
  options: DashboardPlacementOptions = {},
): Cell[] {
  const columns = Math.max(1, options.columns ?? cols);
  // Narrow grids reflow in source order; caller coordinates return at full width.
  const fullWidth = columns === cols;
  const sideW = Math.min(3, cols);
  const isSidebar = (view: WiredView) =>
    isSlicerType(view.spec.type) || view.spec.type === 'table' || view.spec.type === 'matrix';
  const cells: Cell[] = views.map((view) => {
    const span = defaultSpan(view.spec, cols);
    const sidebarDefault = preset === 'sidebar' && !hasExplicitPlacement(view);
    const baseW = view.w ?? (sidebarDefault ? isSidebar(view) ? sideW : Math.max(1, cols - sideW) : span.w);
    const responsive = options.width === undefined ? undefined : matchingResponsive(view, options.width);
    const w = responsive?.w ?? baseW;
    return {
      el: undefined as unknown as HTMLElement, view,
      x: fullWidth ? view.x : undefined, y: fullWidth ? view.y : undefined,
      w: clamp(fullWidth ? w : Math.round(w * columns / cols), 1, columns),
      h: responsive?.h ?? view.h ?? span.h, baseCols: cols,
      ...(responsive?.hidden ? { hidden: true } : {}),
    };
  });
  type Slot = { x: number; y: number; w: number; h: number };
  const occupied: Slot[] = [];
  const overlaps = (a: Slot, b: Slot): boolean =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const reserve = (cell: Cell, x: number, y: number): void => {
    if (![x, y, cell.w, cell.h, x + cell.w, y + cell.h].every(Number.isFinite)) {
      throw new Error('Graphein: dashboard positions and spans must have finite grid bounds.');
    }
    cell.x = x;
    cell.y = y;
    occupied.push({ x, y, w: cell.w, h: cell.h });
  };
  const markAdjusted = (cell: Cell, reason: string, from: { x?: number; y?: number }, to: { x: number; y: number }): void => {
    cell.placement = {
      code: 'dashboard-placement-adjusted',
      message: `View "${cell.view.id}" was moved because its requested dashboard placement ${reason}.`,
      details: { viewId: cell.view.id, requested: from, resolved: to, columns, span: { w: cell.w, h: cell.h } },
    };
  };
  const atColumn = (cell: Cell, x: number, startY = 1): number => {
    let y = startY;
    for (;;) {
      const hits = occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
      if (!hits.length) return y;
      y = hits.reduce((next, slot) => Math.max(next, slot.y + slot.h), y);
    }
  };
  const visible = cells.filter((cell) => !cell.hidden);
  // Reserve fixed cells first, including ones later in source order. Explicit
  // overlaps remain caller intent; automatic cells must avoid those footprints.
  for (const cell of visible) {
    if (cell.x != null && cell.y != null) reserve(cell, cell.x, cell.y);
  }
  // Fixed rows are reserved before column-only views choose their free row.
  for (const cell of visible) {
    if (cell.y != null && cell.x == null) {
      let x = 1;
      let y = cell.y!;
      for (;;) {
        if (x + cell.w - 1 > columns) {
          const nextY = atColumn(cell, 1, y + 1);
          markAdjusted(cell, 'would escape the grid columns', { y: cell.y }, { x: 1, y: nextY });
          x = 1;
          y = nextY;
          break;
        }
        const hits = occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
        if (!hits.length) break;
        x = hits.reduce((next, slot) => Math.max(next, slot.x + slot.w), x);
      }
      reserve(cell, x, y);
    }
  }
  for (const cell of visible) {
    if (cell.x != null && cell.y == null) {
      let x = cell.x;
      if (x + cell.w - 1 > columns) {
        x = 1;
        markAdjusted(cell, 'would escape the grid columns', { x: cell.x }, { x, y: atColumn(cell, x) });
      }
      reserve(cell, x, atColumn(cell, x));
    }
  }
  const automatic = visible.filter((cell) => cell.x == null && cell.y == null);
  if (fullWidth && preset === 'sidebar') {
    let sideY = 1;
    for (const cell of automatic.filter((item) => isSidebar(item.view))) {
      const y = atColumn(cell, 1, sideY);
      reserve(cell, 1, y);
      sideY = y + cell.h;
    }
    let contentY = 1;
    for (const cell of automatic.filter((item) => !isSidebar(item.view))) {
      const x = sideW < columns && cell.w <= columns - sideW ? sideW + 1 : 1;
      const y = atColumn(cell, x, contentY);
      reserve(cell, x, y);
      contentY = y + cell.h;
    }
    return cells;
  }

  const ordered = fullWidth && preset === 'kpi-first'
    ? [...automatic].sort((a, b) => Number(b.view.spec.type === 'kpi') - Number(a.view.spec.type === 'kpi'))
    : automatic;
  const cursor = { x: 1, y: 1 };
  for (const cell of ordered) {
    let x = cursor.x, y = cursor.y;
    let fullRow = x === 1;
    let nextRow = Infinity;
    for (;;) {
      if (x + cell.w - 1 > columns) {
        y = fullRow && Number.isFinite(nextRow) ? Math.max(y + 1, nextRow) : y + 1;
        x = 1;
        fullRow = true;
        nextRow = Infinity;
      }
      const hits = occupied.filter((slot) => overlaps({ x, y, w: cell.w, h: cell.h }, slot));
      if (!hits.length) break;
      for (const slot of hits) nextRow = Math.min(nextRow, slot.y + slot.h);
      x = hits.reduce((next, slot) => Math.max(next, slot.x + slot.w), x + 1);
    }
    reserve(cell, x, y);
    cursor.x = x + cell.w;
    cursor.y = y;
  }
  return cells;
}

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

function matchingResponsive(view: DashboardView, width: number): NonNullable<DashboardView['responsive']>[number] | undefined {
  return view.responsive
    ?.filter((r) => width <= r.maxWidth)
    .sort((a, b) => a.maxWidth - b.maxWidth)[0];
}

export function renderDashboard(
  target: HTMLElement | string,
  spec: DashboardSpec,
  options?: RenderDashboardOptions,
): DashboardInstance {
  const container = resolveContainer(target);
  const store = options?.store ?? createSelectionStore();
  const childStore = coalescedStore(store);

  let currentSpec = spec;
  const instances: ChartInstance[] = [];
  const mounted: Array<{ instance: ChartInstance; id: string; index: number; host: HTMLElement }> = [];
  const mountErrors: Array<{ host: HTMLElement; diagnostic: RenderDiagnostic }> = [];
  const layoutDiagnostics: RenderDiagnostic[] = [];
  const chrome: Array<{ el: HTMLElement; role: LabelRole; path: string; background: string }> = [];
  const hostListeners = new Set<SelectionChangeListener>();
  let root: HTMLElement | undefined;
  let resizeObs: ResizeObserver | undefined;
  // Publishes the dashboard config to the DOM and rebuilds on external edits.
  // Recreated each build() (the root is rebuilt); disconnected in teardown().
  let dashboardInspector: Inspector | undefined;
  let destroyed = false;
  let sourceCells = new Map<string, Set<HTMLElement>>();
  const visible = (element: HTMLElement): boolean => {
    for (let el: HTMLElement | null = element; el && el !== root; el = el.parentElement) {
      if (el.style.display === 'none' || el.style.visibility === 'hidden') return false;
    }
    return true;
  };

  const syncSourceCell = (name: string, value: SelectionValue | null): void => {
    const cells = sourceCells.get(name);
    if (!cells) return;
    for (const cell of cells) cell.classList.toggle(DASHBOARD_SOURCE_CLASS, selectionIsActive(value));
  };

  const build = (): void => {
    const tokens = resolveTheme(currentSpec.theme);
    const layout = resolveDashboardLayout(currentSpec.layout);
    const baseCols = Math.max(1, layout.cols);
    const breakpoints = (layout.breakpoints ?? DEFAULT_BREAKPOINTS).slice().sort((a, b) => a.maxWidth - b.maxWidth);
    const navMode = layout.navigators ?? 'top';
    const pagePadding = layout.padding ?? Math.round(layout.gap * 1.4);

    // Seed dashboard-level initial param values (without clobbering live ones).
    for (const param of currentSpec.params ?? []) {
      if (param.value !== undefined && store.get(param.name) == null) {
        store.set(param.name, param.value ?? null);
      }
    }

    sourceCells = new Map();

    root = document.createElement('div');
    root.className = DASHBOARD_CLASS;
    Object.assign(root.style, {
      boxSizing: 'border-box',
      width: currentSpec.dimensions?.width ? `${currentSpec.dimensions.width}px` : '100%',
      maxWidth: layout.maxWidth ? `${layout.maxWidth}px` : '',
      margin: layout.maxWidth ? '0 auto' : '',
      background: currentSpec.background ?? tokens.color.background,
      color: tokens.color.text,
      fontFamily: tokens.font.family,
      padding: `${pagePadding}px`,
      display: 'flex',
      flexDirection: 'column',
      gap: `${layout.gap}px`,
    } as Partial<CSSStyleDeclaration>);

    const style = document.createElement('style');
    style.setAttribute('data-graphein-dashboard-style', '');
    style.textContent = dashboardStyles(tokens);
    root.appendChild(style);

    // ---- Header: accent rule + title + subtitle ----------------------------
    const titleText =
      typeof currentSpec.title === 'string' ? currentSpec.title : currentSpec.title?.text;
    if (titleText || currentSpec.subtitle) {
      const header = document.createElement('div');
      Object.assign(header.style, {
        display: 'flex',
        alignItems: 'center',
        gap: `${tokens.spacing.md}px`,
        padding: `0 ${tokens.spacing.xs}px`,
      } as Partial<CSSStyleDeclaration>);

      const accent = document.createElement('div');
      Object.assign(accent.style, {
        flex: '0 0 auto',
        width: '5px',
        alignSelf: 'stretch',
        minHeight: '34px',
        borderRadius: '3px',
        background: tokens.color.accent,
      } as Partial<CSSStyleDeclaration>);
      header.appendChild(accent);

      const titles = document.createElement('div');
      Object.assign(titles.style, { display: 'flex', flexDirection: 'column', gap: '3px' } as Partial<CSSStyleDeclaration>);
      if (titleText) {
        const h = document.createElement('div');
        h.textContent = titleText;
        Object.assign(h.style, {
          font: `${tokens.font.weight.bold} ${tokens.font.size.title}px ${tokens.font.family}`,
          color: tokens.color.text,
          letterSpacing: '-0.01em',
          lineHeight: '1.15',
        } as Partial<CSSStyleDeclaration>);
        titles.appendChild(h);
        chrome.push({ el: h, role: 'title', path: '/title', background: currentSpec.background ?? tokens.color.background });
      }
      if (currentSpec.subtitle) {
        const sub = document.createElement('div');
        sub.textContent = currentSpec.subtitle;
        Object.assign(sub.style, {
          font: `${tokens.font.weight.normal} ${tokens.font.size.small}px ${tokens.font.family}`,
          color: tokens.color.textMuted,
        } as Partial<CSSStyleDeclaration>);
        titles.appendChild(sub);
        chrome.push({ el: sub, role: 'subtitle', path: '/subtitle', background: currentSpec.background ?? tokens.color.background });
      }
      header.appendChild(titles);
      root.appendChild(header);
    }

    const wired = wireViews(currentSpec.views as DashboardView[], currentSpec.interactions ?? 'auto') as WiredView[];

    // ---- Partition: top-strip navigators vs grid views ---------------------
    const { stripViews, gridViews } = partitionDashboardViews(wired, { ...layout, navigators: navMode });

    const mount = (host: HTMLElement, view: WiredView): void => {
      const finalSpec = inheritInto(view.spec, currentSpec, tokens, !!(view.title || view.subtitle));
      const index = currentSpec.views.findIndex((v) => v.id === view.id);
      try {
        const instance = render(host, finalSpec, {
          store: childStore, frame: view.frame ?? true, inspect: options?.inspect,
          get synchronous() { return options?.synchronous; },
        });
        instances.push(instance);
        mounted.push({ instance, id: view.id, index, host });
      } catch (err) {
        host.textContent = String(err);
        mountErrors.push({ host, diagnostic: {
          code: 'view-render-error', severity: 'error', viewId: view.id, path: `/views/${index}`,
          message: `View "${view.id}" failed to render: ${String(err)}`,
          details: { viewId: view.id, viewType: view.spec.type },
        } });
      }
    };

    const cellChrome = (cell: HTMLElement, view?: DashboardView): void => {
      const framed = view?.frame ?? true;
      cell.dataset.framed = framed ? 'true' : 'false';
      Object.assign(cell.style, {
        minWidth: '0',
        minHeight: '0',
        overflow: 'hidden',
        position: 'relative',
        boxSizing: 'border-box',
        borderRadius: framed ? `${tokens.radius.lg}px` : '0',
        border: framed ? `1px solid ${tokens.color.border}` : '0',
        background: view?.background ?? (framed ? tokens.color.surface : 'transparent'),
      } as Partial<CSSStyleDeclaration>);
    };

    const createCard = (view: WiredView): { cell: HTMLElement; host: HTMLElement } => {
      const cell = document.createElement('div');
      cellChrome(cell, view);
      cell.classList.add(DASHBOARD_CELL_CLASS);
      cell.setAttribute('data-view-id', view.id);
      const hasCardChrome =
        !!(view.title || view.subtitle || view.accent || view.background || view.frame === false || view.padding === 'none');
      if (!hasCardChrome) return { cell, host: cell };

      Object.assign(cell.style, { display: 'flex', flexDirection: 'column' } as Partial<CSSStyleDeclaration>);
      // Remember the intended display so the responsive pass in applyLayout can
      // restore it after toggling visibility (it must not clobber `flex`).
      cell.dataset.cardDisplay = 'flex';
      if (view.accent) {
        const accent = document.createElement('div');
        Object.assign(accent.style, {
          position: 'absolute',
          left: '0',
          top: '0',
          bottom: '0',
          width: '5px',
          background: view.accent,
          pointerEvents: 'none',
        } as Partial<CSSStyleDeclaration>);
        cell.appendChild(accent);
      }

      const inset = view.padding === 'none' ? 0 : tokens.spacing.sm;
      if (view.title || view.subtitle) {
        const header = document.createElement('div');
        Object.assign(header.style, {
          flex: '0 0 auto',
          padding: `${tokens.spacing.sm}px ${tokens.spacing.md}px ${tokens.spacing.xs}px ${tokens.spacing.md}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          borderBottom: `1px solid ${tokens.color.border}`,
        } as Partial<CSSStyleDeclaration>);
        if (view.title) {
          const title = document.createElement('div');
          title.textContent = view.title;
          Object.assign(title.style, {
            font: `${tokens.font.weight.medium} ${tokens.font.size.base}px ${tokens.font.family}`,
            color: tokens.color.text,
            letterSpacing: '-0.01em',
          } as Partial<CSSStyleDeclaration>);
          header.appendChild(title);
          chrome.push({ el: title, role: 'title', path: `/views/${currentSpec.views.findIndex((v) => v.id === view.id)}/title`,
            background: view.background ?? tokens.color.surface });
        }
        if (view.subtitle) {
          const subtitle = document.createElement('div');
          subtitle.textContent = view.subtitle;
          Object.assign(subtitle.style, {
            font: `${tokens.font.weight.normal} ${tokens.font.size.small}px ${tokens.font.family}`,
            color: tokens.color.textMuted,
          } as Partial<CSSStyleDeclaration>);
          header.appendChild(subtitle);
          chrome.push({ el: subtitle, role: 'subtitle', path: `/views/${currentSpec.views.findIndex((v) => v.id === view.id)}/subtitle`,
            background: view.background ?? tokens.color.surface });
        }
        cell.appendChild(header);
      }
      const host = document.createElement('div');
      Object.assign(host.style, {
        flex: '1 1 auto',
        minWidth: '0',
        minHeight: '0',
        padding: `${inset}px`,
        boxSizing: 'border-box',
      } as Partial<CSSStyleDeclaration>);
      cell.appendChild(host);
      return { cell, host };
    };

    const publishingParams = (view: WiredView): string[] => {
      const names = new Set<string>();
      for (const param of view.spec.params ?? []) {
        if (param?.name) names.add(param.name);
      }
      if (isSlicerType(view.spec.type)) {
        const slicer = view.spec as ChartSpec & { field?: unknown; param?: unknown };
        const name = typeof slicer.param === 'string' ? slicer.param : typeof slicer.field === 'string' ? slicer.field : undefined;
        if (name) names.add(name);
      }
      return [...names];
    };

    const registerSourceCell = (view: WiredView, cell: HTMLElement): void => {
      for (const name of publishingParams(view)) {
        const cells = sourceCells.get(name) ?? new Set<HTMLElement>();
        cells.add(cell);
        sourceCells.set(name, cells);
        syncSourceCell(name, store.get(name));
      }
    };

    const sectionPlans = resolveDashboardSections(gridViews, layout);
    const layoutGroups: { grid: HTMLElement; cells: Cell[]; baseCols: number }[] = [];

    // Views are mounted via `render()`, which measures the host to size its
    // canvas/overlay. A host that is still detached measures 0 and falls back to
    // a 640px default — and because ResizeObserver delivers no initial callback
    // for a detached element, the corrective post-attach resize is skipped, so
    // the view stays at 640px (overflowing/clipping its cell — most visibly a
    // slicer whose right handle is clipped). So we build the skeleton first and
    // defer every mount until after the root is in the document.
    const deferredMounts: { el: HTMLElement; view: WiredView; mounted: boolean }[] = [];

    // ---- Navigator strip ---------------------------------------------------
    if (stripViews.length) {
      const strip = document.createElement('div');
      Object.assign(strip.style, {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        gap: `${layout.gap}px`,
      } as Partial<CSSStyleDeclaration>);
      for (const view of stripViews) {
        const { cell, host } = createCard(view);
        registerSourceCell(view, cell);
        Object.assign(cell.style, {
          flex: '1 1 220px',
          minWidth: '200px',
          height: `${stripCellHeight(view, layout.rowHeight)}px`,
        } as Partial<CSSStyleDeclaration>);
        strip.appendChild(cell);
        deferredMounts.push({ el: host, view, mounted: false });
      }
      root.appendChild(strip);
    }

    // ---- Responsive tile grids / optional sections -------------------------
    for (const plan of sectionPlans) {
      let parent: HTMLElement = root;
      let body: HTMLElement | undefined;
      if (plan.explicit) {
        const section = document.createElement('section');
        section.className = 'graphein-dashboard-section';
        if (plan.section?.id) section.setAttribute('data-section-id', plan.section.id);
        Object.assign(section.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: `${layout.gap}px`,
        } as Partial<CSSStyleDeclaration>);

        const header = document.createElement('button');
        header.type = 'button';
        Object.assign(header.style, {
          appearance: 'none',
          border: '0',
          borderBottom: `1px solid ${tokens.color.border}`,
          background: plan.section?.background ?? 'transparent',
          color: tokens.color.text,
          padding: `${tokens.spacing.sm}px ${tokens.spacing.xs}px`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: `${tokens.spacing.sm}px`,
          textAlign: 'left',
          cursor: 'pointer',
          borderRadius: `${tokens.radius.md}px ${tokens.radius.md}px 0 0`,
          fontFamily: tokens.font.family,
        } as Partial<CSSStyleDeclaration>);
        const titles = document.createElement('span');
        Object.assign(titles.style, { display: 'flex', flexDirection: 'column', gap: '2px' } as Partial<CSSStyleDeclaration>);
        if (plan.section?.title) {
          const title = document.createElement('span');
          title.textContent = plan.section.title;
          Object.assign(title.style, {
            color: tokens.color.textMuted,
            fontWeight: String(tokens.font.weight.medium),
            fontSize: `${tokens.font.size.small}px`,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
          } as Partial<CSSStyleDeclaration>);
          titles.appendChild(title);
          chrome.push({ el: title, role: 'title', path: `/layout/sections/${layout.sections?.indexOf(plan.section)}/title`,
            background: plan.section.background ?? currentSpec.background ?? tokens.color.background });
        }
        if (plan.section?.subtitle) {
          const subtitle = document.createElement('span');
          subtitle.textContent = plan.section.subtitle;
          Object.assign(subtitle.style, { color: tokens.color.textMuted, fontSize: `${tokens.font.size.small}px` } as Partial<CSSStyleDeclaration>);
          titles.appendChild(subtitle);
          chrome.push({ el: subtitle, role: 'subtitle', path: `/layout/sections/${layout.sections?.indexOf(plan.section)}/subtitle`,
            background: plan.section.background ?? currentSpec.background ?? tokens.color.background });
        }
        if (!plan.section?.title && !plan.section?.subtitle) {
          const spacer = document.createElement('span');
          spacer.textContent = 'Section';
          Object.assign(spacer.style, { color: tokens.color.textMuted, fontSize: `${tokens.font.size.small}px` } as Partial<CSSStyleDeclaration>);
          titles.appendChild(spacer);
        }
        const marker = document.createElement('span');
        marker.textContent = plan.collapsed ? '+' : '−';
        Object.assign(marker.style, { color: tokens.color.accent, fontWeight: String(tokens.font.weight.bold) } as Partial<CSSStyleDeclaration>);
        header.appendChild(titles);
        header.appendChild(marker);
        section.appendChild(header);

        body = document.createElement('div');
        Object.assign(body.style, { display: plan.collapsed ? 'none' : 'block' } as Partial<CSSStyleDeclaration>);
        section.appendChild(body);
        header.addEventListener('click', () => {
          if (!body) return;
          const nextCollapsed = body.style.display !== 'none';
          body.style.display = nextCollapsed ? 'none' : 'block';
          marker.textContent = nextCollapsed ? '+' : '−';
          if (!nextCollapsed) {
            applyAllLayouts();
            for (const m of deferredMounts) {
              if (!m.mounted && body.contains(m.el)) {
                mount(m.el, m.view);
                m.mounted = true;
              }
            }
            for (const inst of instances) inst.resize();
          }
        });
        root.appendChild(section);
        parent = body;
      }

      const grid = document.createElement('div');
      Object.assign(grid.style, {
        display: 'grid',
        gridAutoRows: `${plan.rowHeight}px`,
        gap: `${layout.gap}px`,
      } as Partial<CSSStyleDeclaration>);
      parent.appendChild(grid);

      const cells = placeViews(plan.views, plan.cols, layout.preset ?? 'auto');
      for (const cellInfo of cells) {
        if (cellInfo.placement) {
          const index = currentSpec.views.findIndex((v) => v.id === cellInfo.view.id);
          layoutDiagnostics.push({
            ...cellInfo.placement,
            severity: 'warning',
            viewId: cellInfo.view.id,
            path: `/views/${index}`,
          });
        }
        const { cell, host } = createCard(cellInfo.view);
        registerSourceCell(cellInfo.view, cell);
        grid.appendChild(cell);
        cellInfo.el = cell;
        deferredMounts.push({ el: host, view: cellInfo.view, mounted: false });
      }
      layoutGroups.push({ grid, cells, baseCols: plan.cols });
    }

    const effectiveCols = (width: number, cols: number): number => {
      for (const bp of breakpoints) {
        if (width <= bp.maxWidth) return Math.max(1, Math.min(bp.cols, cols));
      }
      return cols;
    };

    // ---- Layout engine: reflow tile spans/columns by available width -------
    const applyLayout = (width: number): void => {
      for (const group of layoutGroups) {
        const gridWidth = Math.round(group.grid.getBoundingClientRect().width || width);
        const effCols = effectiveCols(gridWidth, group.baseCols);
        group.grid.style.gridTemplateColumns = `repeat(${effCols}, minmax(0, 1fr))`;
        const placements = placeViews(group.cells.map((cell) => cell.view), group.baseCols, layout.preset, {
          columns: effCols, width: gridWidth,
        });
        const byView = new Map(placements.map((cell) => [cell.view.id, cell]));
        for (const c of group.cells) {
          const placed = byView.get(c.view.id)!;
          c.el.style.display = placed.hidden ? 'none' : (c.el.dataset.cardDisplay ?? '');
          if (placed.hidden) continue;
          c.el.style.gridColumn = `${placed.x} / span ${placed.w}`;
          c.el.style.gridRow = `${placed.y} / span ${placed.h}`;
        }
      }
    };

    const applyAllLayouts = (): void => applyLayout(measure());

    const measure = (): number =>
      Math.round(root?.getBoundingClientRect().width || container.clientWidth || baseCols * 80);

    // Attach, set every grid's columns/spans, THEN mount — so each cell already
    // has its final size and every view draws correctly on first paint (no
    // mount-at-wrong-size churn, no reliance on a later resize to correct it).
    container.appendChild(root);
    applyLayout(measure());

    const isVisibleForInitialMount = (el: HTMLElement): boolean => {
      for (let cur: HTMLElement | null = el; cur && cur !== root; cur = cur.parentElement) {
        if (cur.style.display === 'none') return false;
      }
      return true;
    };

    const mountVisibleDeferred = (): void => {
      for (const m of deferredMounts) {
        if (!m.mounted && root?.contains(m.el) && isVisibleForInitialMount(m.el)) {
          mount(m.el, m.view);
          m.mounted = true;
        }
      }
    };

    for (const m of deferredMounts) {
      if (!m.mounted && root.contains(m.el) && isVisibleForInitialMount(m.el)) {
        mount(m.el, m.view);
        m.mounted = true;
      }
    }

    if (typeof ResizeObserver !== 'undefined' && root) {
      resizeObs = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? measure();
        applyLayout(Math.round(w));
        mountVisibleDeferred();
      });
      resizeObs.observe(root);
    }

    if (options?.inspect !== false && root) {
      dashboardInspector = createInspector(root, { onExternalEdit: applyExternalEdit });
      dashboardInspector.write(currentSpec);
    }
  };

  // External DOM edit of the dashboard's data-graphein-spec: merge with in-memory
  // data, validate, then rebuild. Invalid edits are ignored (last good kept).
  const applyExternalEdit = (config: Record<string, unknown>): void => {
    if (destroyed) return;
    const merged = { ...config, data: currentSpec.data } as DashboardSpec;
    if (validateSpec(merged).errors.length > 0) return;
    teardown();
    currentSpec = merged;
    build();
  };

  const teardown = (): void => {
    if (resizeObs) {
      resizeObs.disconnect();
      resizeObs = undefined;
    }
    if (dashboardInspector) {
      dashboardInspector.destroy();
      dashboardInspector = undefined;
    }
    for (const inst of instances) inst.destroy();
    instances.length = 0;
    mounted.length = 0;
    mountErrors.length = 0;
    layoutDiagnostics.length = 0;
    chrome.length = 0;
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = undefined;
    sourceCells = new Map();
  };

  const unsubscribe = store.subscribe((name, value) => {
    syncSourceCell(name, value);
    for (const listener of [...hostListeners]) listener(name, value);
  });

  build();

  return {
    get spec() {
      return currentSpec;
    },
    store,
    views: instances,
    report(): DashboardRenderReport {
      const rect = root?.getBoundingClientRect();
      const size = {
        width: rect?.width || currentSpec.dimensions?.width || container.clientWidth || 640,
        height: rect?.height || currentSpec.dimensions?.height || container.clientHeight || 400,
      };
      const ledger = new LabelLedger();
      let measured = true;
      for (const item of chrome) {
        if (!visible(item.el)) continue;
        if (!recordDomLabels(ledger, item.el, { x: rect?.left ?? 0, y: rect?.top ?? 0 },
          item.background, item.role, item.path)) measured = false;
      }
      const diagnostics = [
        ...layoutDiagnostics,
        ...mountErrors.filter((e) => visible(e.host)).map((e) => e.diagnostic),
      ];
      const reports: NonNullable<RenderReport['views']> = [];
      for (const mountedView of mounted) {
        if (!visible(mountedView.host)) continue;
        let report = mountedView.instance.report();
        if (rect && rect.width > 0 && rect.height > 0) {
          const viewport = mountedView.instance.surface.root.getBoundingClientRect();
          const card = mountedView.host.closest(`.${DASHBOARD_CELL_CLASS}`)?.getBoundingClientRect();
          const availableW = card ? Math.max(0, Math.min(viewport.right, card.right) - Math.max(viewport.left, card.left)) : viewport.width;
          const availableH = card ? Math.max(0, Math.min(viewport.bottom, card.bottom) - Math.max(viewport.top, card.top)) : viewport.height;
          const collapsed = availableW <= 1 || availableH <= 1;
          if (collapsed || availableW + 1 < report.size.width || availableH + 1 < report.size.height) {
            diagnostics.push({
              code: collapsed ? 'empty-view' : 'view-clipped',
              severity: collapsed ? 'error' : 'warning',
              viewId: mountedView.id, path: `/views/${mountedView.index}`,
              message: `View "${mountedView.id}" has only ${roundPx(availableW)}×${roundPx(availableH)}px of visible card content for its ${report.size.width}×${report.size.height}px render.`,
              details: { viewId: mountedView.id, visibleWidth: availableW, visibleHeight: availableH },
            });
            if (report.evidence) {
              const evidence = report.evidence;
              report = { ...report, evidence: { ...evidence,
                marks: collapsed ? { ...evidence.marks, visible: 0,
                  byKind: Object.fromEntries(Object.entries(evidence.marks.byKind).map(([kind, count]) => [kind, { ...count, visible: 0 }])) } : evidence.marks,
                coverage: { ...evidence.coverage, geometry: 'partial', marks: collapsed ? evidence.coverage.marks : 'partial' },
              } };
            }
          }
        }
        reports.push({ id: mountedView.id, index: mountedView.index, report });
      }
      return aggregateDashboardReports({
        spec: currentSpec, size,
        views: reports,
        labels: ledger.records, chromeMeasured: measured,
        diagnostics,
      });
    },
    getSelection(name?: string) {
      return name === undefined ? store.all() : store.get(name);
    },
    setSelection(name: string, value: SelectionValue | null): void {
      store.set(name, value);
      childStore.flush();
    },
    clearSelection(name?: string): void {
      store.clear(name);
      childStore.flush();
    },
    on(_event: 'selectionchange', listener: SelectionChangeListener): () => void {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    off(_event: 'selectionchange', listener: SelectionChangeListener): void {
      hostListeners.delete(listener);
    },
    update(next: DashboardSpec): void {
      if (destroyed) return;
      teardown();
      currentSpec = next;
      build();
    },
    resize(): void {
      for (const inst of instances) inst.resize();
    },
    destroy(): void {
      destroyed = true;
      unsubscribe();
      childStore.destroy();
      hostListeners.clear();
      teardown();
    },
  };
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}
