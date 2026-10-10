import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { resolveTheme, type ThemeTokens } from '../theme';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { render, type ChartInstance, type SelectionChangeListener } from './render';
import { createInspector, type Inspector } from './inspect';
import { validateSpec } from '../spec/validate';
import { wireViews, isSlicerType } from './wire';
import { DEFAULT_BREAKPOINTS, partitionDashboardViews } from './dashboardLayout';
import { aggregateDashboardReports, type DashboardRenderReport, type RenderDiagnostic, type RenderReport } from './report';
import { LabelLedger, recordDomLabels, type LabelRole } from '../render/labelLedger';
import {
  DASHBOARD_CELL_CLASS,
  DASHBOARD_CLASS,
  dashboardStyles,
  inheritInto,
  stripCellHeight,
} from './dashboardChrome';
import {
  placeViews,
  resolveDashboardLayout,
  resolveDashboardSections,
  type DashboardCell,
  type ResolvedLayout,
  type WiredView,
} from './dashboardPlacement';
import { coalescedStore, SourceCellRegistry, type CoalescedSelectionStore } from './dashboardSelection';
import type { DashboardInstance, RenderDashboardOptions } from './dashboard';

/** DOM label/chrome element recorded for dashboard-level reporting. */
interface ChromeRecord { el: HTMLElement; role: LabelRole; path: string; background: string }
/** Mounted child chart instance plus its dashboard identity. */
interface MountedView { instance: ChartInstance; id: string; index: number; host: HTMLElement }
/** Child mount deferred until its host is attached and has a final size. */
interface DeferredMount { el: HTMLElement; view: WiredView; mounted: boolean }

/**
 * Everything about a dashboard that shapes its DOM — page chrome, layout,
 * params, and each view's card and wiring identity — but not its data or the
 * rest of each view's spec. Equal keys mean an update can re-render the mounted
 * views in place (so their marks morph) instead of rebuilding the page.
 */
function dashboardStructureKey(spec: DashboardSpec): string {
  const { data: _data, views, ...page } = spec as DashboardSpec & { data?: unknown };
  return JSON.stringify({
    ...page,
    views: views.map(({ spec: view, ...card }) => {
      const slicer = view as { field?: unknown; param?: unknown };
      return { ...card, type: view.type, params: view.params, field: slicer.field, param: slicer.param };
    }),
  });
}
/** Per-build resolved theme/layout state shared by DOM construction steps. */
interface BuildState {
  tokens: ThemeTokens;
  layout: ResolvedLayout;
  baseCols: number;
  breakpoints: { maxWidth: number; cols: number }[];
  pagePadding: number;
}

/** Resolve a dashboard target element from either a DOM node or selector. */
export function resolveDashboardContainer(target: HTMLElement | string): HTMLElement {
  if (typeof target === 'string') {
    const el = document.querySelector(target);
    if (!el) throw new Error(`Graphein: no element matches selector "${target}"`);
    return el as HTMLElement;
  }
  return target;
}

/** Create a browser dashboard instance bound to an already-resolved container. */
export function createDashboardInstance(
  container: HTMLElement,
  spec: DashboardSpec,
  options?: RenderDashboardOptions,
): DashboardInstance {
  const runtime = new DashboardRuntime(container, spec, options);
  return runtime.start();
}

class DashboardRuntime {
  private currentSpec: DashboardSpec;
  private readonly store: SelectionStore;
  private readonly childStore: CoalescedSelectionStore;
  private readonly instances: ChartInstance[] = [];
  private readonly mounted: MountedView[] = [];
  private readonly mountErrors: Array<{ host: HTMLElement; diagnostic: RenderDiagnostic }> = [];
  private readonly layoutDiagnostics: RenderDiagnostic[] = [];
  private readonly chrome: ChromeRecord[] = [];
  private readonly hostListeners = new Set<SelectionChangeListener>();
  private readonly sourceCells = new SourceCellRegistry();
  // Mounts still waiting for their host to become visible (collapsed sections,
  // hidden breakpoints); in-place updates retarget them at the latest view spec.
  private deferred: DeferredMount[] = [];
  private root: HTMLElement | undefined;
  private resizeObs: ResizeObserver | undefined;
  // Publishes the dashboard config to the DOM and rebuilds on external edits.
  // Recreated each build() (the root is rebuilt); disconnected in teardown().
  private dashboardInspector: Inspector | undefined;
  private destroyed = false;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly container: HTMLElement,
    spec: DashboardSpec,
    private readonly options?: RenderDashboardOptions,
  ) {
    this.currentSpec = spec;
    this.store = options?.store ?? createSelectionStore();
    this.childStore = coalescedStore(this.store);
  }

  start(): DashboardInstance {
    this.unsubscribe = this.store.subscribe((name, value) => {
      this.sourceCells.sync(name, value);
      for (const listener of [...this.hostListeners]) listener(name, value);
    });
    this.build();
    return this.instance();
  }

  private instance(): DashboardInstance {
    const runtimeSpec = () => this.currentSpec;
    return {
      get spec() { return runtimeSpec(); },
      store: this.store,
      views: this.instances,
      report: () => this.report(),
      getSelection: (name?: string) => name === undefined ? this.store.all() : this.store.get(name),
      setSelection: (name: string, value: SelectionValue | null): void => {
        this.store.set(name, value); this.childStore.flush();
      },
      clearSelection: (name?: string): void => {
        this.store.clear(name); this.childStore.flush();
      },
      on: (_event: 'selectionchange', listener: SelectionChangeListener): (() => void) => {
        this.hostListeners.add(listener); return () => this.hostListeners.delete(listener);
      },
      off: (_event: 'selectionchange', listener: SelectionChangeListener): void => {
        this.hostListeners.delete(listener);
      },
      update: (next: DashboardSpec): void => {
        if (this.destroyed) return;
        if (this.updateInPlace(next)) return;
        this.teardown(); this.currentSpec = next; this.build();
      },
      resize: (): void => {
        for (const inst of this.instances) inst.resize();
      },
      destroy: (): void => this.destroy(),
    };
  }

  private build(): void {
    const state = this.createBuildState();
    // Seed dashboard-level initial param values (without clobbering live ones).
    this.seedParams();
    this.sourceCells.clear();
    this.root = this.createRoot(state);
    this.appendHeader(state);
    const wired = wireViews(this.currentSpec.views as DashboardView[], this.currentSpec.interactions ?? 'auto') as WiredView[];
    // ---- Partition: top-strip navigators vs grid views ---------------------
    const { stripViews, gridViews } = partitionDashboardViews(wired, { ...state.layout, navigators: state.layout.navigators ?? 'top' });
    const deferred: DeferredMount[] = [];
    this.deferred = deferred;
    const groups = this.appendContent(stripViews, gridViews, state, deferred);
    this.attachAndLayout(state, groups, deferred);
    this.installInspector();
  }

  /**
   * Apply `next` to the live page when only data or view specs changed: every
   * mounted view is updated in place, so its marks morph, its numbers roll, and
   * its values tween — instead of the whole page being rebuilt and every view
   * replaying its entrance. Every view gets its newly wired spec (rows may have
   * been edited in place, and a peer's change can rewire its filters); unchanged
   * frames morph invisibly. Returns false when the page must be rebuilt: its
   * structure changed, or a view failed to update (the rebuild reports it).
   */
  private updateInPlace(next: DashboardSpec): boolean {
    if (!this.root || this.mountErrors.length > 0) return false;
    if (dashboardStructureKey(next) !== dashboardStructureKey(this.currentSpec)) return false;
    this.currentSpec = next;
    const tokens = resolveTheme(next.theme);
    const wired = wireViews(next.views as DashboardView[], next.interactions ?? 'auto') as WiredView[];
    const byId = new Map(wired.map((view) => [view.id, view]));
    for (const pending of this.deferred) pending.view = byId.get(pending.view.id) ?? pending.view;
    try {
      for (const mountedView of this.mounted) {
        const view = byId.get(mountedView.id);
        if (view) mountedView.instance.update(inheritInto(view.spec, next, tokens, !!(view.title || view.subtitle)));
      }
    } catch {
      return false;
    }
    this.dashboardInspector?.write(next);
    return true;
  }

  private createBuildState(): BuildState {
    const tokens = resolveTheme(this.currentSpec.theme);
    const layout = resolveDashboardLayout(this.currentSpec.layout);
    return {
      tokens,
      layout,
      baseCols: Math.max(1, layout.cols),
      breakpoints: (layout.breakpoints ?? DEFAULT_BREAKPOINTS).slice().sort((a, b) => a.maxWidth - b.maxWidth),
      pagePadding: layout.padding ?? Math.round(layout.gap * 1.4),
    };
  }

  private createRoot({ tokens, layout, pagePadding }: BuildState): HTMLElement {
    const root = document.createElement('div');
    root.className = DASHBOARD_CLASS;
    Object.assign(root.style, {
      boxSizing: 'border-box',
      width: this.currentSpec.dimensions?.width ? `${this.currentSpec.dimensions.width}px` : '100%',
      maxWidth: layout.maxWidth ? `${layout.maxWidth}px` : '',
      margin: layout.maxWidth ? '0 auto' : '',
      background: this.currentSpec.background ?? tokens.color.background,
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
    return root;
  }

  private appendHeader({ tokens }: BuildState): void {
    const titleText = typeof this.currentSpec.title === 'string' ? this.currentSpec.title : this.currentSpec.title?.text;
    if (!this.root || (!titleText && !this.currentSpec.subtitle)) return;
    // ---- Header: accent rule + title + subtitle ----------------------------
    const header = document.createElement('div');
    Object.assign(header.style, { display: 'flex', alignItems: 'center', gap: `${tokens.spacing.md}px`, padding: `0 ${tokens.spacing.xs}px` });
    const accent = document.createElement('div');
    Object.assign(accent.style, {
      flex: '0 0 auto', width: '5px', alignSelf: 'stretch', minHeight: '34px',
      borderRadius: '3px', background: tokens.color.accent,
    } as Partial<CSSStyleDeclaration>);
    const titles = document.createElement('div');
    Object.assign(titles.style, { display: 'flex', flexDirection: 'column', gap: '3px' } as Partial<CSSStyleDeclaration>);
    if (titleText) titles.appendChild(this.chromeText(titleText, 'title', tokens, '/title'));
    if (this.currentSpec.subtitle) titles.appendChild(this.chromeText(this.currentSpec.subtitle, 'subtitle', tokens, '/subtitle'));
    header.appendChild(accent);
    header.appendChild(titles);
    this.root.appendChild(header);
  }

  private chromeText(text: string, role: LabelRole, tokens: ThemeTokens, path: string): HTMLElement {
    const el = document.createElement('div');
    el.textContent = text;
    const isTitle = role === 'title';
    Object.assign(el.style, {
      font: `${isTitle ? tokens.font.weight.bold : tokens.font.weight.normal} ${isTitle ? tokens.font.size.title : tokens.font.size.small}px ${tokens.font.family}`,
      color: isTitle ? tokens.color.text : tokens.color.textMuted,
      ...(isTitle ? { letterSpacing: '-0.01em', lineHeight: '1.15' } : {}),
    } as Partial<CSSStyleDeclaration>);
    this.chrome.push({ el, role, path, background: this.currentSpec.background ?? tokens.color.background });
    return el;
  }

  private appendContent(stripViews: WiredView[], gridViews: WiredView[], state: BuildState, deferred: DeferredMount[]) {
    const groups: { grid: HTMLElement; cells: DashboardCell[]; baseCols: number }[] = [];
    if (stripViews.length) this.appendNavigator(stripViews, state, deferred);
    for (const plan of resolveDashboardSections(gridViews, state.layout)) {
      const { parent } = this.appendSectionShell(plan, state, deferred);
      const grid = document.createElement('div');
      Object.assign(grid.style, { display: 'grid', gridAutoRows: `${plan.rowHeight}px`, gap: `${state.layout.gap}px` });
      parent.appendChild(grid);
      const cells = placeViews(plan.views, plan.cols, state.layout.preset ?? 'auto');
      for (const cellInfo of cells) this.appendGridCell(grid, cellInfo, state, deferred);
      groups.push({ grid, cells, baseCols: plan.cols });
    }
    return groups;
  }

  private appendNavigator(views: WiredView[], { layout }: BuildState, deferred: DeferredMount[]): void {
    // ---- Navigator strip ---------------------------------------------------
    const strip = document.createElement('div');
    Object.assign(strip.style, { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: `${layout.gap}px` });
    for (const view of views) {
      const { cell, host } = this.createCard(view);
      this.registerSourceCell(view, cell);
      Object.assign(cell.style, {
        flex: '1 1 220px', minWidth: '200px', height: `${stripCellHeight(view, layout.rowHeight)}px`,
      } as Partial<CSSStyleDeclaration>);
      strip.appendChild(cell);
      deferred.push({ el: host, view, mounted: false });
    }
    this.root!.appendChild(strip);
  }

  private appendGridCell(grid: HTMLElement, cellInfo: DashboardCell, state: BuildState, deferred: DeferredMount[]): void {
    if (cellInfo.placement) {
      const index = this.currentSpec.views.findIndex((v) => v.id === cellInfo.view.id);
      this.layoutDiagnostics.push({ ...cellInfo.placement, severity: 'warning', viewId: cellInfo.view.id, path: `/views/${index}` });
    }
    const { cell, host } = this.createCard(cellInfo.view);
    this.registerSourceCell(cellInfo.view, cell);
    grid.appendChild(cell);
    cellInfo.el = cell;
    deferred.push({ el: host, view: cellInfo.view, mounted: false });
    void state;
  }

  private appendSectionShell(plan: ReturnType<typeof resolveDashboardSections>[number], state: BuildState, deferred: DeferredMount[]) {
    // ---- Responsive tile grids / optional sections -------------------------
    let parent: HTMLElement = this.root!;
    if (!plan.explicit) return { parent };
    const section = document.createElement('section');
    section.className = 'graphein-dashboard-section';
    if (plan.section?.id) section.setAttribute('data-section-id', plan.section.id);
    Object.assign(section.style, { display: 'flex', flexDirection: 'column', gap: `${state.layout.gap}px` });
    const body = document.createElement('div');
    const header = this.createSectionHeader(plan, state, () => {
      this.applyAllLayouts();
      this.mountDeferred(deferred);
      for (const inst of this.instances) inst.resize();
    });
    section.appendChild(header.button);
    Object.assign(body.style, { display: plan.collapsed ? 'none' : 'block' });
    section.appendChild(body);
    this.root!.appendChild(section);
    parent = body;
    return { parent };
  }

  private createSectionHeader(plan: ReturnType<typeof resolveDashboardSections>[number], state: BuildState, onOpen: () => void) {
    const { tokens } = state;
    const button = document.createElement('button');
    button.type = 'button';
    Object.assign(button.style, {
      appearance: 'none', border: '0', borderBottom: `1px solid ${tokens.color.border}`,
      background: plan.section?.background ?? 'transparent', color: tokens.color.text,
      padding: `${tokens.spacing.sm}px ${tokens.spacing.xs}px`, display: 'flex',
      alignItems: 'center', justifyContent: 'space-between', gap: `${tokens.spacing.sm}px`,
      textAlign: 'left', cursor: 'pointer', borderRadius: `${tokens.radius.md}px ${tokens.radius.md}px 0 0`,
      fontFamily: tokens.font.family,
    } as Partial<CSSStyleDeclaration>);
    const titles = this.sectionTitles(plan, state);
    const marker = document.createElement('span');
    marker.textContent = plan.collapsed ? '+' : '−';
    Object.assign(marker.style, { color: tokens.color.accent, fontWeight: String(tokens.font.weight.bold) });
    button.appendChild(titles);
    button.appendChild(marker);
    button.addEventListener('click', () => {
      const body = button.nextElementSibling as HTMLElement | null;
      if (!body) return;
      const nextCollapsed = body.style.display !== 'none';
      body.style.display = nextCollapsed ? 'none' : 'block';
      marker.textContent = nextCollapsed ? '+' : '−';
      if (!nextCollapsed) onOpen();
    });
    return { button };
  }

  private sectionTitles(plan: ReturnType<typeof resolveDashboardSections>[number], { tokens, layout }: BuildState): HTMLElement {
    const titles = document.createElement('span');
    Object.assign(titles.style, { display: 'flex', flexDirection: 'column', gap: '2px' });
    const sectionIndex = layout.sections?.indexOf(plan.section!);
    const add = (text: string, role: LabelRole, path: string, upper = false): void => {
      const el = document.createElement('span');
      el.textContent = text;
      Object.assign(el.style, {
        color: tokens.color.textMuted, fontSize: `${tokens.font.size.small}px`,
        ...(upper ? { fontWeight: String(tokens.font.weight.medium), letterSpacing: '0.06em', textTransform: 'uppercase' } : {}),
      } as Partial<CSSStyleDeclaration>);
      titles.appendChild(el);
      this.chrome.push({ el, role, path, background: plan.section?.background ?? this.currentSpec.background ?? tokens.color.background });
    };
    if (plan.section?.title) add(plan.section.title, 'title', `/layout/sections/${sectionIndex}/title`, true);
    if (plan.section?.subtitle) add(plan.section.subtitle, 'subtitle', `/layout/sections/${sectionIndex}/subtitle`);
    if (!plan.section?.title && !plan.section?.subtitle) add('Section', 'title', `/layout/sections/${sectionIndex}/title`);
    return titles;
  }

  private createCard(view: WiredView): { cell: HTMLElement; host: HTMLElement } {
    const tokens = resolveTheme(this.currentSpec.theme);
    const cell = document.createElement('div');
    this.applyCellChrome(cell, view, tokens);
    cell.classList.add(DASHBOARD_CELL_CLASS);
    cell.setAttribute('data-view-id', view.id);
    const hasCardChrome = !!(view.title || view.subtitle || view.accent || view.background || view.frame === false || view.padding === 'none');
    if (!hasCardChrome) return { cell, host: cell };
    Object.assign(cell.style, { display: 'flex', flexDirection: 'column' });
    // Remember the intended display so the responsive pass in applyLayout can
    // restore it after toggling visibility (it must not clobber `flex`).
    cell.dataset.cardDisplay = 'flex';
    this.appendCardAccent(cell, view);
    this.appendCardHeader(cell, view, tokens);
    const host = document.createElement('div');
    const inset = view.padding === 'none' ? 0 : tokens.spacing.sm;
    Object.assign(host.style, {
      flex: '1 1 auto', minWidth: '0', minHeight: '0', padding: `${inset}px`, boxSizing: 'border-box',
    } as Partial<CSSStyleDeclaration>);
    cell.appendChild(host);
    return { cell, host };
  }

  private applyCellChrome(cell: HTMLElement, view: WiredView, tokens: ThemeTokens): void {
    const framed = view.frame ?? true;
    cell.dataset.framed = framed ? 'true' : 'false';
    Object.assign(cell.style, {
      minWidth: '0', minHeight: '0', overflow: 'hidden', position: 'relative', boxSizing: 'border-box',
      borderRadius: framed ? `${tokens.radius.lg}px` : '0',
      border: framed ? `1px solid ${tokens.color.border}` : '0',
      background: view.background ?? (framed ? tokens.color.surface : 'transparent'),
    } as Partial<CSSStyleDeclaration>);
  }

  private appendCardAccent(cell: HTMLElement, view: WiredView): void {
    if (!view.accent) return;
    const accent = document.createElement('div');
    Object.assign(accent.style, {
      position: 'absolute', left: '0', top: '0', bottom: '0', width: '5px', background: view.accent, pointerEvents: 'none',
    } as Partial<CSSStyleDeclaration>);
    cell.appendChild(accent);
  }

  private appendCardHeader(cell: HTMLElement, view: WiredView, tokens: ThemeTokens): void {
    if (!view.title && !view.subtitle) return;
    const header = document.createElement('div');
    Object.assign(header.style, {
      flex: '0 0 auto', padding: `${tokens.spacing.sm}px ${tokens.spacing.md}px ${tokens.spacing.xs}px ${tokens.spacing.md}px`,
      display: 'flex', flexDirection: 'column', gap: '2px', borderBottom: `1px solid ${tokens.color.border}`,
    } as Partial<CSSStyleDeclaration>);
    if (view.title) this.appendCardText(header, view, view.title, 'title', tokens);
    if (view.subtitle) this.appendCardText(header, view, view.subtitle, 'subtitle', tokens);
    cell.appendChild(header);
  }

  private appendCardText(header: HTMLElement, view: WiredView, value: string, role: LabelRole, tokens: ThemeTokens): void {
    const el = document.createElement('div');
    el.textContent = value;
    Object.assign(el.style, {
      font: `${role === 'title' ? tokens.font.weight.medium : tokens.font.weight.normal} ${role === 'title' ? tokens.font.size.base : tokens.font.size.small}px ${tokens.font.family}`,
      color: role === 'title' ? tokens.color.text : tokens.color.textMuted,
      ...(role === 'title' ? { letterSpacing: '-0.01em' } : {}),
    } as Partial<CSSStyleDeclaration>);
    header.appendChild(el);
    this.chrome.push({
      el, role, path: `/views/${this.currentSpec.views.findIndex((v) => v.id === view.id)}/${role}`,
      background: view.background ?? tokens.color.surface,
    });
  }

  private registerSourceCell(view: WiredView, cell: HTMLElement): void {
    for (const name of this.publishingParams(view)) this.sourceCells.add(name, cell, this.store.get(name));
  }

  private publishingParams(view: WiredView): string[] {
    const names = new Set<string>();
    for (const param of view.spec.params ?? []) if (param?.name) names.add(param.name);
    if (isSlicerType(view.spec.type)) {
      const slicer = view.spec as { field?: unknown; param?: unknown };
      const name = typeof slicer.param === 'string' ? slicer.param : typeof slicer.field === 'string' ? slicer.field : undefined;
      if (name) names.add(name);
    }
    return [...names];
  }

  private attachAndLayout(state: BuildState, groups: { grid: HTMLElement; cells: DashboardCell[]; baseCols: number }[], deferred: DeferredMount[]): void {
    // Attach, set every grid's columns/spans, THEN mount — so each cell already
    // has its final size and every view draws correctly on first paint (no
    // mount-at-wrong-size churn, no reliance on a later resize to correct it).
    this.container.appendChild(this.root!);
    this.applyLayout(this.measure(state.baseCols), state, groups);
    this.mountDeferred(deferred);
    if (typeof ResizeObserver !== 'undefined' && this.root) {
      this.resizeObs = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? this.measure(state.baseCols);
        this.applyLayout(Math.round(w), state, groups);
        this.mountDeferred(deferred);
      });
      this.resizeObs.observe(this.root);
    }
  }

  private applyAllLayouts(): void {
    for (const inst of this.instances) inst.resize();
  }

  private applyLayout(width: number, state: BuildState, groups: { grid: HTMLElement; cells: DashboardCell[]; baseCols: number }[]): void {
    // ---- Layout engine: reflow tile spans/columns by available width -------
    for (const group of groups) {
      const gridWidth = Math.round(group.grid.getBoundingClientRect().width || width);
      const effCols = this.effectiveCols(gridWidth, group.baseCols, state.breakpoints);
      group.grid.style.gridTemplateColumns = `repeat(${effCols}, minmax(0, 1fr))`;
      const placements = placeViews(group.cells.map((cell) => cell.view), group.baseCols, state.layout.preset, {
        columns: effCols, width: gridWidth,
      });
      const byView = new Map(placements.map((cell) => [cell.view.id, cell]));
      for (const c of group.cells) this.applyCellPlacement(c, byView.get(c.view.id)!);
    }
  }

  private applyCellPlacement(c: DashboardCell, placed: DashboardCell): void {
    c.el.style.display = placed.hidden ? 'none' : (c.el.dataset.cardDisplay ?? '');
    if (placed.hidden) return;
    c.el.style.gridColumn = `${placed.x} / span ${placed.w}`;
    c.el.style.gridRow = `${placed.y} / span ${placed.h}`;
  }

  private effectiveCols(width: number, cols: number, breakpoints: BuildState['breakpoints']): number {
    for (const bp of breakpoints) if (width <= bp.maxWidth) return Math.max(1, Math.min(bp.cols, cols));
    return cols;
  }

  private measure(baseCols: number): number {
    return Math.round(this.root?.getBoundingClientRect().width || this.container.clientWidth || baseCols * 80);
  }

  private mountDeferred(deferred: DeferredMount[]): void {
    // Views are mounted via `render()`, which measures the host to size its
    // canvas/overlay. A host that is still detached measures 0 and falls back to
    // a 640px default — and because ResizeObserver delivers no initial callback
    // for a detached element, the corrective post-attach resize is skipped, so
    // the view stays at 640px (overflowing/clipping its cell — most visibly a
    // slicer whose right handle is clipped). So we build the skeleton first and
    // defer every mount until after the root is in the document.
    for (const m of deferred) {
      if (!m.mounted && this.root?.contains(m.el) && this.isVisibleForInitialMount(m.el)) {
        this.mount(m.el, m.view);
        m.mounted = true;
      }
    }
  }

  private isVisibleForInitialMount(el: HTMLElement): boolean {
    for (let cur: HTMLElement | null = el; cur && cur !== this.root; cur = cur.parentElement) {
      if (cur.style.display === 'none') return false;
    }
    return true;
  }

  private mount(host: HTMLElement, view: WiredView): void {
    const tokens = resolveTheme(this.currentSpec.theme);
    const finalSpec = inheritInto(view.spec, this.currentSpec, tokens, !!(view.title || view.subtitle));
    const index = this.currentSpec.views.findIndex((v) => v.id === view.id);
    const optionsRef = this.options;
    try {
      const instance = render(host, finalSpec, {
        store: this.childStore, frame: view.frame ?? true, inspect: this.options?.inspect,
        get synchronous() { return optionsRef?.synchronous; },
      });
      this.instances.push(instance);
      this.mounted.push({ instance, id: view.id, index, host });
    } catch (err) {
      host.textContent = String(err);
      this.mountErrors.push({ host, diagnostic: {
        code: 'view-render-error', severity: 'error', viewId: view.id, path: `/views/${index}`,
        message: `View "${view.id}" failed to render: ${String(err)}`,
        details: { viewId: view.id, viewType: view.spec.type },
      } });
    }
  }

  private installInspector(): void {
    if (this.options?.inspect === false || !this.root) return;
    this.dashboardInspector = createInspector(this.root, { onExternalEdit: (config) => this.applyExternalEdit(config) });
    this.dashboardInspector.write(this.currentSpec);
  }

  private applyExternalEdit(config: Record<string, unknown>): void {
    // External DOM edit of the dashboard's data-graphein-spec: merge with in-memory
    // data, validate, then rebuild. Invalid edits are ignored (last good kept).
    if (this.destroyed) return;
    const merged = { ...config, data: this.currentSpec.data } as DashboardSpec;
    if (validateSpec(merged).errors.length > 0) return;
    if (this.updateInPlace(merged)) return;
    this.teardown();
    this.currentSpec = merged;
    this.build();
  }

  private seedParams(): void {
    for (const param of this.currentSpec.params ?? []) {
      if (param.value !== undefined && this.store.get(param.name) == null) this.store.set(param.name, param.value ?? null);
    }
  }

  private visible(element: HTMLElement): boolean {
    for (let el: HTMLElement | null = element; el && el !== this.root; el = el.parentElement) {
      if (el.style.display === 'none' || el.style.visibility === 'hidden') return false;
    }
    return true;
  }

  private report(): DashboardRenderReport {
    const rect = this.root?.getBoundingClientRect();
    const size = {
      width: rect?.width || this.currentSpec.dimensions?.width || this.container.clientWidth || 640,
      height: rect?.height || this.currentSpec.dimensions?.height || this.container.clientHeight || 400,
    };
    const ledger = new LabelLedger();
    let measured = true;
    for (const item of this.chrome) {
      if (!this.visible(item.el)) continue;
      if (!recordDomLabels(ledger, item.el, { x: rect?.left ?? 0, y: rect?.top ?? 0 }, item.background, item.role, item.path)) measured = false;
    }
    const diagnostics = [...this.layoutDiagnostics, ...this.mountErrors.filter((e) => this.visible(e.host)).map((e) => e.diagnostic)];
    const reports = this.childReports(rect, diagnostics);
    return aggregateDashboardReports({ spec: this.currentSpec, size, views: reports, labels: ledger.records, chromeMeasured: measured, diagnostics });
  }

  private childReports(rect: DOMRect | undefined, diagnostics: RenderDiagnostic[]): NonNullable<RenderReport['views']> {
    const reports: NonNullable<RenderReport['views']> = [];
    for (const mountedView of this.mounted) {
      if (!this.visible(mountedView.host)) continue;
      let report = mountedView.instance.report();
      if (rect && rect.width > 0 && rect.height > 0) {
        report = this.withCardClipping(report, mountedView, diagnostics);
      }
      reports.push({ id: mountedView.id, index: mountedView.index, report });
    }
    return reports;
  }

  private withCardClipping(report: RenderReport, mountedView: MountedView, diagnostics: RenderDiagnostic[]): RenderReport {
    const viewport = mountedView.instance.surface.root.getBoundingClientRect();
    const card = mountedView.host.closest(`.${DASHBOARD_CELL_CLASS}`)?.getBoundingClientRect();
    const availableW = card ? Math.max(0, Math.min(viewport.right, card.right) - Math.max(viewport.left, card.left)) : viewport.width;
    const availableH = card ? Math.max(0, Math.min(viewport.bottom, card.bottom) - Math.max(viewport.top, card.top)) : viewport.height;
    const collapsed = availableW <= 1 || availableH <= 1;
    if (!collapsed && availableW + 1 >= report.size.width && availableH + 1 >= report.size.height) return report;
    diagnostics.push({
      code: collapsed ? 'empty-view' : 'view-clipped',
      severity: collapsed ? 'error' : 'warning',
      viewId: mountedView.id, path: `/views/${mountedView.index}`,
      message: `View "${mountedView.id}" has only ${roundPx(availableW)}×${roundPx(availableH)}px of visible card content for its ${report.size.width}×${report.size.height}px render.`,
      details: { viewId: mountedView.id, visibleWidth: availableW, visibleHeight: availableH },
    });
    if (!report.evidence) return report;
    const evidence = report.evidence;
    return { ...report, evidence: { ...evidence,
      marks: collapsed ? { ...evidence.marks, visible: 0,
        byKind: Object.fromEntries(Object.entries(evidence.marks.byKind).map(([kind, count]) => [kind, { ...count, visible: 0 }])) } : evidence.marks,
      coverage: { ...evidence.coverage, geometry: 'partial', marks: collapsed ? evidence.coverage.marks : 'partial' },
    } };
  }

  private teardown(): void {
    this.resizeObs?.disconnect();
    this.resizeObs = undefined;
    this.dashboardInspector?.destroy();
    this.dashboardInspector = undefined;
    for (const inst of this.instances) inst.destroy();
    this.instances.length = 0;
    this.mounted.length = 0;
    this.mountErrors.length = 0;
    this.layoutDiagnostics.length = 0;
    this.chrome.length = 0;
    this.deferred = [];
    if (this.root?.parentNode) this.root.parentNode.removeChild(this.root);
    this.root = undefined;
    this.sourceCells.clear();
  }

  private destroy(): void {
    this.destroyed = true;
    this.unsubscribe?.();
    this.childStore.destroy();
    this.hostListeners.clear();
    this.teardown();
  }
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}
