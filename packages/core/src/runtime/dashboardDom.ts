import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { publishedParams, selectionShape } from '../spec/selectionFields';
import { resolveTheme, type ThemeTokens } from '../theme';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { setSelections, type SelectionInput } from '../interaction/select';
import { nextDomId } from '../charts/domIds';
import type { ChartInstance, SelectionChangeListener } from './render';
import type { ChartSet } from '../charts/registry';
import { ChartRuntime } from './chartRuntime';
import { createInspector, type Inspector } from './inspect';
import { wireViews } from './wire';
import { DEFAULT_BREAKPOINTS, partitionDashboardViews, stripColumns } from './dashboardLayout';
import { aggregateDashboardReports, type DashboardRenderReport, type RenderDiagnostic, type RenderReport } from './report';
import { LabelLedger, recordDomLabels, type LabelRole } from '../render/labelLedger';
import {
  cardStyle,
  DASHBOARD_CELL_CLASS,
  DASHBOARD_CLASS,
  dashboardStyles,
  inheritInto,
  pageTitle,
  stripCellHeight,
  withSharedRows,
} from './dashboardChrome';
import { activeFilters, FilterBar } from './dashboardFilterBar';
import {
  placeViews,
  resolveDashboardLayout,
  resolveDashboardSections,
  type DashboardCell,
  type ResolvedLayout,
  type SectionPlan,
  type WiredView,
} from './dashboardPlacement';
import { coalescedStore, SourceCellRegistry, type CoalescedSelectionStore } from './dashboardSelection';
import { withMeasuredHosts } from './runtimeShared';
import { dashboardToSVG, drawPNG, frozenView, type PngOptions, type SvgOptions } from './export';
import { dashboardHeight, renderDashboardToContextImpl } from './headlessDashboardRenderer';
import type { DashboardInstance, RenderDashboardOptions } from './dashboard';
import { withLocale } from '../format';

/** One text of the page chrome: where it is shown and what a spec says it should be. */
interface ChromeRecord {
  el: HTMLElement;
  role: LabelRole;
  path: string;
  background: string;
  text(spec: DashboardSpec): string | undefined;
}
/** Mounted child chart plus its dashboard identity. */
interface MountedView { runtime: ChartRuntime; instance: ChartInstance; id: string; index: number; host: HTMLElement }
/** Child mount deferred until its host is attached and has a final size. */
interface DeferredMount { el: HTMLElement; view: WiredView; mounted: boolean }
/** One tile grid: the page's, or a section's. */
interface GridGroup { grid: HTMLElement; cells: DashboardCell[]; baseCols: number }

/** Whether a title and subtitle exist; what they say can change in place. */
const labelsOf = (item: { title?: unknown; subtitle?: unknown }): unknown => [Boolean(item.title), Boolean(item.subtitle)];

/**
 * Everything about a dashboard that shapes its DOM — page chrome, layout,
 * params, and each view's card and wiring identity — but not its data, its
 * wording or the rest of each view's spec. Equal keys mean an update can
 * re-render the mounted views in place (so their marks morph) instead of
 * rebuilding the page.
 */
function dashboardStructureKey(spec: DashboardSpec): string {
  const { data: _data, transform: _transform, views, title: _title, subtitle: _subtitle, layout, ...page } = spec;
  return JSON.stringify({
    ...page,
    labels: labelsOf({ title: pageTitle(spec).text, subtitle: pageTitle(spec).subtitle }),
    layout: { ...layout, sections: layout?.sections?.map(({ title, subtitle, ...section }) => ({ ...section, labels: labelsOf({ title, subtitle }) })) },
    views: views.map(({ spec: view, title, subtitle, ...card }) => {
      const slicer = view as { field?: unknown; param?: unknown };
      return {
        ...card, labels: labelsOf({ title, subtitle }), type: view.type, theme: view.theme, params: view.params, field: slicer.field, param: slicer.param,
      };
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
  charts: ChartSet,
  options?: RenderDashboardOptions,
): DashboardInstance {
  const runtime = new DashboardRuntime(container, spec, charts, options);
  return runtime.start();
}

class DashboardRuntime {
  private currentSpec: DashboardSpec;
  /** The current spec with the rows its views share. */
  private page: DashboardSpec;
  private readonly store: SelectionStore;
  private readonly childStore: CoalescedSelectionStore;
  private readonly instances: ChartInstance[] = [];
  private readonly mounted: MountedView[] = [];
  private readonly mountErrors: Array<{ host: HTMLElement; diagnostic: RenderDiagnostic }> = [];
  private readonly layoutDiagnostics: RenderDiagnostic[] = [];
  private readonly chrome: ChromeRecord[] = [];
  private readonly hostListeners = new Set<SelectionChangeListener>();
  private readonly sourceCells: SourceCellRegistry;
  /** Params whose initial value was applied: rebuilding the page must not bring back what the user cleared. */
  private readonly seeded = new Set<string>();
  /** The views with their cross-interaction filled in, as last built or updated. */
  private wired: WiredView[] = [];
  private readonly cards = new Map<string, HTMLElement>();
  private filterBar: FilterBar | undefined;
  private strip: HTMLElement | undefined;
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
    private readonly charts: ChartSet,
    private readonly options?: RenderDashboardOptions,
  ) {
    this.currentSpec = this.page = spec;
    this.store = options?.store ?? createSelectionStore();
    this.childStore = coalescedStore(this.store);
    this.sourceCells = new SourceCellRegistry(this.store);
  }

  start(): DashboardInstance {
    this.unsubscribe = this.store.subscribe((name, value) => {
      this.sourceCells.sync(name);
      this.syncFilterBar();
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
      toSVG: (options) => this.picture(options).svg,
      toPNG: (options) => this.toPNG(options),
      getSelection: (name?: string) => name === undefined ? this.store.all() : this.store.get(name),
      setSelection: (target: string | Record<string, SelectionInput>, value: SelectionValue | null = null): void => {
        if (typeof target === 'string') this.store.set(target, value);
        else this.setSelections(target);
        this.childStore.flush();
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
        withMeasuredHosts(this.shownHosts(), () => {
          for (const inst of this.instances) inst.resize();
        });
      },
      destroy: (): void => this.destroy(),
    };
  }

  private setSelections(values: Record<string, SelectionInput>): void {
    const published = this.wired.flatMap((view) => publishedParams(view.spec, this.page.data));
    setSelections(this.store, values, (name) => selectionShape(published, name));
  }

  private build(): void {
    const state = this.createBuildState();
    this.wire();
    // Seed dashboard-level initial param values (without clobbering live ones).
    this.seedParams();
    this.root = this.createRoot(state);
    this.appendHeader(state);
    if (this.currentSpec.filterBar) this.appendFilterBar(state);
    // ---- Partition: top-strip navigators vs grid views ---------------------
    const { stripViews, gridViews } = partitionDashboardViews(this.wired, { ...state.layout, navigators: state.layout.navigators ?? 'top' });
    const deferred: DeferredMount[] = [];
    this.deferred = deferred;
    const groups = this.appendContent(stripViews, gridViews, state, deferred);
    this.syncSourceCells();
    this.attachAndLayout(state, groups, deferred);
    this.installInspector();
  }

  private wire(): void {
    this.page = withSharedRows(this.currentSpec);
    const { views, interactions = 'auto', data, params = [] } = this.page;
    this.wired = wireViews(views as DashboardView[], interactions, data) as WiredView[];
    // Views read each other's params, so all have to be known before the first one draws.
    for (const { name, select } of [...params, ...this.wired.flatMap((view) => view.spec.params ?? [])]) {
      if (select) this.store.define?.(name, select);
    }
  }

  private syncSourceCells(): void {
    this.sourceCells.clear();
    for (const view of this.wired) {
      const card = this.cards.get(view.id);
      const names = [...publishedParams(view.spec, this.page.data), ...(view.spec.params ?? [])].map(({ name }) => name);
      if (card) this.sourceCells.set(card, names);
    }
  }

  private appendFilterBar({ tokens }: BuildState): void {
    this.filterBar = withLocale(this.currentSpec.locale, () => new FilterBar(tokens, (params) => {
      setSelections(this.store, Object.fromEntries(params.map((name) => [name, null])), (name) => ({ kind: 'set', field: name }));
      this.childStore.flush();
    }));
    this.root!.appendChild(this.filterBar.el);
    this.syncFilterBar();
  }

  private syncFilterBar(): void {
    withLocale(this.currentSpec.locale, () => this.filterBar?.show(activeFilters(this.page, this.wired, this.store)));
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
    this.wire();
    const byId = new Map(this.wired.map((view) => [view.id, view]));
    for (const pending of this.deferred) pending.view = byId.get(pending.view.id) ?? pending.view;
    try {
      withMeasuredHosts(this.shownHosts(), () => {
        for (const mountedView of this.mounted) {
          const view = byId.get(mountedView.id);
          if (view) mountedView.instance.update(inheritInto(view, this.page));
        }
      });
    } catch {
      return false;
    }
    for (const { el, text } of this.chrome) el.textContent = text(next) ?? '';
    this.syncSourceCells();
    this.syncFilterBar();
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
    const { width, height } = this.currentSpec.dimensions ?? {};
    const root = document.createElement('div');
    root.className = DASHBOARD_CLASS;
    Object.assign(root.style, {
      boxSizing: 'border-box',
      width: width ? `${width}px` : '100%',
      height: height ? `${height}px` : '',
      overflow: height ? 'auto' : '',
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
    const { text: title, subtitle } = pageTitle(this.currentSpec);
    if (!this.root || (!title && !subtitle)) return;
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
    if (title) titles.appendChild(this.pageText('title', tokens, (spec) => pageTitle(spec).text));
    if (subtitle) titles.appendChild(this.pageText('subtitle', tokens, (spec) => pageTitle(spec).subtitle));
    header.appendChild(accent);
    header.appendChild(titles);
    this.root.appendChild(header);
  }

  /** Create an element for one of the page's own texts, which updates keep current. */
  private chromeText(tag: string, record: Omit<ChromeRecord, 'el'>): HTMLElement {
    const el = document.createElement(tag);
    el.textContent = record.text(this.currentSpec) ?? '';
    this.chrome.push({ ...record, el });
    return el;
  }

  private pageText(role: 'title' | 'subtitle', tokens: ThemeTokens, text: ChromeRecord['text']): HTMLElement {
    const el = this.chromeText('div', { role, path: `/${role}`, background: this.currentSpec.background ?? tokens.color.background, text });
    const isTitle = role === 'title';
    Object.assign(el.style, {
      font: `${isTitle ? tokens.font.weight.bold : tokens.font.weight.normal} ${isTitle ? tokens.font.size.title : tokens.font.size.small}px ${tokens.font.family}`,
      color: isTitle ? tokens.color.text : tokens.color.textMuted,
      ...(isTitle ? { letterSpacing: '-0.01em', lineHeight: '1.15' } : {}),
    } as Partial<CSSStyleDeclaration>);
    return el;
  }

  private appendContent(stripViews: WiredView[], gridViews: WiredView[], state: BuildState, deferred: DeferredMount[]): GridGroup[] {
    const groups: GridGroup[] = [];
    if (stripViews.length) this.appendNavigator(stripViews, state, deferred);
    for (const plan of resolveDashboardSections(gridViews, state.layout)) {
      const grid = document.createElement('div');
      Object.assign(grid.style, { display: 'grid', gridAutoRows: `${plan.rowHeight}px`, gap: `${state.layout.gap}px` });
      const cells = placeViews(plan.views, plan.cols, state.layout.preset ?? 'auto');
      for (const cellInfo of cells) this.appendGridCell(grid, cellInfo, deferred);
      const group = { grid, cells, baseCols: plan.cols };
      groups.push(group);
      if (plan.explicit) this.appendSection(plan, grid, state, () => {
        this.applyLayout(this.measure(state.baseCols), state, [group]);
        this.mountDeferred(deferred);
      });
      else this.root!.appendChild(grid);
    }
    return groups;
  }

  private appendNavigator(views: WiredView[], { layout, tokens }: BuildState, deferred: DeferredMount[]): void {
    // ---- Navigator strip ---------------------------------------------------
    const strip = this.strip = document.createElement('div');
    Object.assign(strip.style, { display: 'grid', gap: `${layout.gap}px` });
    for (const view of views) {
      const { cell, host } = this.createCard(view);
      cell.style.minHeight = `${stripCellHeight(view, tokens)}px`;
      strip.appendChild(cell);
      deferred.push({ el: host, view, mounted: false });
    }
    this.root!.appendChild(strip);
  }

  private appendGridCell(grid: HTMLElement, cellInfo: DashboardCell, deferred: DeferredMount[]): void {
    if (cellInfo.placement) {
      const index = this.currentSpec.views.findIndex((v) => v.id === cellInfo.view.id);
      this.layoutDiagnostics.push({ ...cellInfo.placement, severity: 'warning', viewId: cellInfo.view.id, path: `/views/${index}` });
    }
    const { cell, host } = this.createCard(cellInfo.view);
    grid.appendChild(cell);
    cellInfo.el = cell;
    deferred.push({ el: host, view: cellInfo.view, mounted: false });
  }

  /** A titled band around a grid. `onOpen` runs before its views are shown again. */
  private appendSection(plan: SectionPlan, grid: HTMLElement, state: BuildState, onOpen: () => void): void {
    const section = document.createElement('section');
    section.className = 'graphein-dashboard-section';
    if (plan.section?.id) section.setAttribute('data-section-id', plan.section.id);
    Object.assign(section.style, { display: 'flex', flexDirection: 'column', gap: `${state.layout.gap}px` });
    const body = document.createElement('div');
    body.id = nextDomId('dashboard-section');
    body.appendChild(grid);
    const { button, marker } = this.createSectionHeader(plan, state);
    button.setAttribute('aria-controls', body.id);
    const setOpen = (open: boolean): void => {
      body.style.display = open ? 'block' : 'none';
      marker.textContent = open ? '−' : '+';
      button.setAttribute('aria-expanded', String(open));
    };
    setOpen(!plan.collapsed);
    button.addEventListener('click', () => {
      const open = body.style.display === 'none';
      setOpen(open);
      if (open) onOpen();
      this.fitViews();
    });
    section.append(button, body);
    this.root!.appendChild(section);
  }

  private createSectionHeader(plan: SectionPlan, state: BuildState): { button: HTMLButtonElement; marker: HTMLElement } {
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
    marker.setAttribute('aria-hidden', 'true');
    Object.assign(marker.style, { color: tokens.color.accent, fontWeight: String(tokens.font.weight.bold) });
    button.appendChild(titles);
    button.appendChild(marker);
    return { button, marker };
  }

  private sectionTitles(plan: SectionPlan, { tokens, layout }: BuildState): HTMLElement {
    const titles = document.createElement('span');
    Object.assign(titles.style, { display: 'flex', flexDirection: 'column', gap: '2px' });
    const index = layout.sections?.indexOf(plan.section!) ?? -1;
    const background = plan.section?.background ?? this.currentSpec.background ?? tokens.color.background;
    const add = (role: 'title' | 'subtitle', text: ChromeRecord['text'], upper = false): void => {
      const el = this.chromeText('span', { role, path: `/layout/sections/${index}/${role}`, background, text });
      Object.assign(el.style, {
        color: tokens.color.textMuted, fontSize: `${tokens.font.size.small}px`,
        ...(upper ? { fontWeight: String(tokens.font.weight.medium), letterSpacing: '0.06em', textTransform: 'uppercase' } : {}),
      } as Partial<CSSStyleDeclaration>);
      titles.appendChild(el);
    };
    if (plan.section?.title) add('title', (spec) => spec.layout?.sections?.[index]?.title, true);
    if (plan.section?.subtitle) add('subtitle', (spec) => spec.layout?.sections?.[index]?.subtitle);
    if (!plan.section?.title && !plan.section?.subtitle) add('title', () => 'Section');
    return titles;
  }

  private createCard(view: WiredView): { cell: HTMLElement; host: HTMLElement } {
    const { tokens, background } = cardStyle(view, this.currentSpec);
    const cell = document.createElement('div');
    this.applyCellChrome(cell, view, tokens, background);
    cell.classList.add(DASHBOARD_CELL_CLASS);
    cell.setAttribute('data-view-id', view.id);
    this.cards.set(view.id, cell);
    const inset = view.padding === 'none' ? 0 : tokens.spacing.sm;
    const hasCardChrome = !!(view.title || view.subtitle || view.accent || view.background || view.frame === false || view.padding === 'none');
    if (!hasCardChrome) {
      cell.style.padding = `${inset}px`;
      return { cell, host: cell };
    }
    Object.assign(cell.style, { display: 'flex', flexDirection: 'column' });
    // Remember the intended display so the responsive pass in applyLayout can
    // restore it after toggling visibility (it must not clobber `flex`).
    cell.dataset.cardDisplay = 'flex';
    this.appendCardAccent(cell, view);
    this.appendCardHeader(cell, view, tokens);
    const host = document.createElement('div');
    Object.assign(host.style, {
      flex: '1 1 auto', minWidth: '0', minHeight: '0', padding: `${inset}px`, boxSizing: 'border-box',
    } as Partial<CSSStyleDeclaration>);
    cell.appendChild(host);
    return { cell, host };
  }

  private applyCellChrome(cell: HTMLElement, view: WiredView, tokens: ThemeTokens, background: string): void {
    const framed = view.frame ?? true;
    cell.dataset.framed = framed ? 'true' : 'false';
    Object.assign(cell.style, {
      minWidth: '0', minHeight: '0', overflow: 'hidden', position: 'relative', boxSizing: 'border-box',
      borderRadius: framed ? `${tokens.radius.lg}px` : '0',
      border: framed ? `1px solid ${tokens.color.border}` : '0',
      background,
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
    if (view.title) this.appendCardText(header, view, 'title', tokens);
    if (view.subtitle) this.appendCardText(header, view, 'subtitle', tokens);
    cell.appendChild(header);
  }

  private appendCardText(header: HTMLElement, view: WiredView, role: 'title' | 'subtitle', tokens: ThemeTokens): void {
    const index = this.currentSpec.views.findIndex((v) => v.id === view.id);
    const el = this.chromeText('div', {
      role, path: `/views/${index}/${role}`, background: view.background ?? tokens.color.surface, text: (spec) => spec.views[index]?.[role],
    });
    Object.assign(el.style, {
      font: `${role === 'title' ? tokens.font.weight.medium : tokens.font.weight.normal} ${role === 'title' ? tokens.font.size.base : tokens.font.size.small}px ${tokens.font.family}`,
      color: role === 'title' ? tokens.color.text : tokens.color.textMuted,
      ...(role === 'title' ? { letterSpacing: '-0.01em' } : {}),
    } as Partial<CSSStyleDeclaration>);
    header.appendChild(el);
  }

  private attachAndLayout(state: BuildState, groups: GridGroup[], deferred: DeferredMount[]): void {
    // Attach, set every grid's columns/spans, THEN mount — so each cell already
    // has its final size and every view draws correctly on first paint (no
    // mount-at-wrong-size churn, no reliance on a later resize to correct it).
    this.container.appendChild(this.root!);
    this.applyLayout(this.measure(state.baseCols), state, groups);
    this.mountDeferred(deferred);
    if (typeof ResizeObserver !== 'undefined' && this.root && this.currentSpec.dimensions?.autoResize !== false) {
      this.resizeObs = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? this.measure(state.baseCols);
        this.applyLayout(Math.round(w), state, groups);
        this.mountDeferred(deferred);
        this.fitViews();
      });
      this.resizeObs.observe(this.root);
    }
  }

  private shownHosts(): Set<HTMLElement> {
    return new Set(this.mounted.map(({ host }) => host).filter((host) => this.visible(host)));
  }

  /**
   * Bring every view to its new size. Those nobody can see (collapsed section,
   * hidden at this width) stop drawing and catch up when they are shown again.
   */
  private fitViews(): void {
    const shown = this.shownHosts();
    withMeasuredHosts(shown, () => {
      for (const { runtime, host } of this.mounted) {
        runtime.setPaused(!shown.has(host));
        runtime.fit();
      }
    });
  }

  private applyLayout(width: number, state: BuildState, groups: readonly GridGroup[]): void {
    // ---- Layout engine: reflow tile spans/columns by available width -------
    // Measure every grid before restyling any: each read after a write lays the page out again.
    const widths = groups.map((group) => Math.round(group.grid.getBoundingClientRect().width || width));
    if (this.strip) {
      const across = stripColumns(this.strip.childElementCount, this.strip.getBoundingClientRect().width || width, state.layout.gap);
      this.strip.style.gridTemplateColumns = `repeat(${across}, minmax(0, 1fr))`;
    }
    for (const [i, group] of groups.entries()) {
      const gridWidth = widths[i];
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

  private pageWidth(): number {
    return this.root?.getBoundingClientRect().width || this.currentSpec.dimensions?.width || this.container.clientWidth || 640;
  }

  private measure(baseCols: number): number {
    return Math.round(this.root?.getBoundingClientRect().width || this.container.clientWidth || baseCols * 80);
  }

  private mountDeferred(deferred: DeferredMount[]): void {
    // Mounting a view measures its host to size the view's
    // canvas/overlay. A host that is still detached measures 0 and falls back to
    // a 640px default — and because ResizeObserver delivers no initial callback
    // for a detached element, the corrective post-attach resize is skipped, so
    // the view stays at 640px (overflowing/clipping its cell — most visibly a
    // slicer whose right handle is clipped). So we build the skeleton first and
    // defer every mount until after the root is in the document.
    const ready = deferred.filter((m) => !m.mounted && this.root?.contains(m.el) && this.visible(m.el));
    withMeasuredHosts(ready.map((m) => m.el), () => {
      for (const m of ready) {
        this.mount(m.el, m.view);
        m.mounted = true;
      }
    });
  }

  private mount(host: HTMLElement, view: WiredView): void {
    const index = this.currentSpec.views.findIndex((v) => v.id === view.id);
    const optionsRef = this.options;
    try {
      const runtime = new ChartRuntime(host, inheritInto(view, this.page), this.charts, {
        store: this.childStore, frame: view.frame ?? true, inspect: this.options?.inspect,
        get synchronous() { return optionsRef?.synchronous; },
      }, this.seeded);
      const instance = runtime.instance();
      // A section opened later mounts its views last; `views` still lists them in view order.
      const later = this.mounted.findIndex((other) => other.index > index);
      const at = later < 0 ? this.mounted.length : later;
      this.instances.splice(at, 0, instance);
      this.mounted.splice(at, 0, { runtime, instance, id: view.id, index, host });
    } catch (err) {
      host.textContent = String(err);
      this.mountErrors.push({ host, diagnostic: {
        code: 'view-render-error', severity: 'error', viewId: view.id, path: `/views/${index}`,
        message: `View "${view.id}" failed to render: ${String(err)}`,
        details: { viewId: view.id, viewType: view.spec.type },
      } });
    }
  }

  /** The page drawn statically with its current selections. */
  private picture(options: Omit<SvgOptions, 'store' | 'view'> = {}): ReturnType<typeof dashboardToSVG> {
    this.childStore.flush();
    const { spec, store } = frozenView(this.currentSpec, this.store);
    return dashboardToSVG(spec, this.charts, { ...options, width: options.width ?? this.pageWidth(), store });
  }

  private async toPNG({ scale, width = this.pageWidth(), height }: PngOptions = {}): Promise<Blob> {
    this.childStore.flush();
    const { spec, store } = frozenView(this.currentSpec, this.store);
    return drawPNG({ width, height: height ?? dashboardHeight(spec, width), scale }, (target) => renderDashboardToContextImpl({ ...target, store }, spec, this.charts));
  }

  private installInspector(): void {
    if (this.options?.inspect === false || !this.root) return;
    this.dashboardInspector = createInspector(this.root, { onExternalEdit: (config) => void this.applyExternalEdit(config) });
    this.dashboardInspector.write(this.currentSpec);
  }

  private async applyExternalEdit(config: Record<string, unknown>): Promise<void> {
    // External DOM edit of the dashboard's data-graphein-spec: merge with in-memory
    // data, validate, then rebuild. Invalid edits are ignored (last good kept).
    const { validateSpec } = await import('./validator');
    if (this.destroyed) return;
    const merged = { ...config, data: this.currentSpec.data } as DashboardSpec;
    if (validateSpec(merged).errors.length > 0) return;
    if (this.updateInPlace(merged)) return;
    this.teardown();
    this.currentSpec = merged;
    this.build();
  }

  private seedParams(): void {
    for (const { name, value } of this.currentSpec.params ?? []) {
      if (value === undefined || this.seeded.has(name)) continue;
      this.seeded.add(name);
      if (this.store.get(name) == null) this.store.set(name, value ?? null);
    }
  }

  private visible(element: HTMLElement): boolean {
    for (let el: HTMLElement | null = element; el && el !== this.root; el = el.parentElement) {
      if (el.style.display === 'none' || el.style.visibility === 'hidden') return false;
    }
    return true;
  }

  private report(): DashboardRenderReport {
    // A click may still be on its way to the other views.
    this.childStore.flush();
    const rect = this.root?.getBoundingClientRect();
    const size = {
      width: this.pageWidth(),
      height: rect?.height || this.currentSpec.dimensions?.height || this.container.clientHeight || 400,
    };
    const ledger = new LabelLedger();
    let measured = true;
    for (const item of this.chrome) {
      if (!this.visible(item.el)) continue;
      if (!recordDomLabels(ledger, item.el, { x: rect?.left ?? 0, y: rect?.top ?? 0 }, item.background, item.role, item.path)) measured = false;
    }
    for (const el of this.filterBar?.labels ?? []) {
      const { surface } = resolveTheme(this.currentSpec.theme).color;
      if (!recordDomLabels(ledger, el, { x: rect?.left ?? 0, y: rect?.top ?? 0 }, surface, 'other', '/filterBar')) measured = false;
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
    this.filterBar = undefined;
    this.strip = undefined;
    this.cards.clear();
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
