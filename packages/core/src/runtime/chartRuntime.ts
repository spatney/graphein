import type { Datum, Size } from '../types';
import type { ChartSpec, KpiSpec, ValueRef } from '../spec/types';
import { chartDefinition } from '../spec/chartDefinitions';
import { resolveSketch } from '../spec/sketch';
import { applyTransforms } from '../spec/transform';
import { validateSpec } from '../spec/validate';
import { ensureSketchFont, type ThemeTokens } from '../theme';
import { Surface } from '../render/surface';
import { getDevicePixelRatio } from '../render/env';
import { fontsLoading, onFontsReady } from '../render/fonts';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { applyA11y } from '../a11y';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec, type CartesianModel } from './cartesian';
import { buildRenderReport, type RenderReport } from './report';
import { createInspector, type Inspector } from './inspect';
import { renderDebugView } from './debug';
import { isFaceted, buildFacetModels, drawFacet, facetReport } from './facet';
import {
  CARTESIAN_TYPES,
  cartesianRenderers,
  cartesianInteractionBuilders,
  customRenderers,
  drawAnnotations,
  drawAnnotationLabels,
  drawTrendlines,
  drawTrendlineLabels,
} from '../charts';
import type { RenderContext } from '../charts';
import { kpiSparklineSeries } from '../charts/kpi';
import { InteractionController, buildCartesianInteraction, type InteractionModel, type LegendHitRegion } from '../interaction';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { applyPick, dependentParams, DIM_ALPHA, resolveEmphasis, resolveFilterValues, type SelectConfig } from '../interaction/select';
import { filterRows } from '../interaction/predicate';
import { resolveValueRef } from '../pivot';
import type { SelectionParam, SelectionValue } from '../spec/selection';
import { prefersReducedMotion, resolveEntrance, resolveUpdate, type AnimationHandle, type ResolvedEntrance } from '../animation';
import type { ChartInstance, RenderOptions, SelectionChangeListener } from './render';
import {
  applyLegendVisibility,
  CANVAS_MARK_TYPES,
  COUNT_UP_TYPES,
  drawPlaceholder,
  EMPTY_DATA,
  paintBackground,
  publishLegendToggle,
  resolveSize,
  resolveSketchTokens,
  seriesFieldIdentity,
  signalReady,
  specLegendParam,
  SWEEP_TYPES,
  type LegendSelectionConfig,
} from './runtimeShared';
import { runCartesianEntrance, runCustomRendererProgress, runFadeEntrance, runUpdateCrossfade, snapshotLayer } from './chartAnimation';

interface FrameState {
  tokens: ThemeTokens;
  size: Size;
  anim: ResolvedEntrance;
  frameSignal: AbortSignal;
}

interface PreparedFrame {
  baseData: Datum[];
  type: ChartSpec['type'];
  colorDomain?: readonly string[];
  filtered: Datum[];
  effectiveSpec: ChartSpec;
  emphasis: ReturnType<typeof resolveEmphasis>;
  ownParam?: SelectionParam;
}

interface DispatchResult {
  interactionModel: InteractionModel | null;
  reportModel?: CartesianModel;
  report?: RenderReport;
  legendSelect?: { cfg: LegendSelectionConfig; hits: LegendHitRegion[] } | null;
}

export class ChartRuntime {
  readonly surface: Surface;
  readonly store: SelectionStore;
  private currentSpec: ChartSpec;
  private observer?: ResizeObserver;
  private interaction?: InteractionController;
  private entrance?: AnimationHandle;
  private updateTransition?: AnimationHandle;
  private preview?: ChartInstance;
  private destroyed = false;
  private lastValue: number | null = null;
  private lastCompare: number | null = null;
  private lastSparkline: number[] | null = null;
  private lastDrawnW = -1;
  private lastDrawnH = -1;
  private lastDpr = -1;
  private fontRefreshArmed = false;
  private pendingFontRefresh = false;
  private sketchFontArmed = false;
  private lastReport: RenderReport | null = null;
  private refreshReport?: () => RenderReport;
  private frameController?: AbortController;
  private dprQuery?: MediaQueryList;
  private dprQueryListener?: () => void;
  private pendingSelectionRedraw = false;
  private selectionRedrawQueued = false;
  private retainedSeriesField?: string;
  private retainedColorKeys: string[] = [];
  private txSrc?: Datum[];
  private txDef: unknown;
  private txOut: Datum[] = [];
  private readonly hostListeners = new Set<SelectionChangeListener>();
  private readonly inspector?: Inspector;
  private readonly unsubscribe: () => void;

  constructor(private readonly container: HTMLElement, spec: ChartSpec, private readonly options: RenderOptions = {}) {
    this.currentSpec = spec;
    this.surface = new Surface(container);
    this.store = options.store ?? createSelectionStore();
    this.seedParams(spec);
    this.inspector = options.inspect === false ? undefined : createInspector(this.surface.root, {
      onExternalEdit: (config) => this.applyExternalEdit(config),
    });
    this.unsubscribe = this.store.subscribe((name, value) => this.handleSelectionChange(name, value));
    this.setupResizeObserver();
    this.initialDraw();
  }

  instance(): ChartInstance {
    const getSpec = () => this.currentSpec;
    return {
      get spec() { return getSpec(); },
      surface: this.surface,
      store: this.store,
      report: () => this.report(),
      getSelection: (name?: string) => this.getSelection(name),
      setSelection: (name, value) => this.setSelection(name, value),
      clearSelection: (name?: string) => this.clearSelection(name),
      on: (_event, listener) => this.onSelection(listener),
      off: (_event, listener) => this.hostListeners.delete(listener),
      update: (next) => this.update(next),
      resize: () => this.resize(),
      destroy: () => this.destroy(),
    };
  }

  private initialDraw(): void {
    try {
      this.draw(true);
    } catch (error) {
      try { this.destroy(); } catch { this.surface.root.remove(); }
      throw error;
    }
  }

  private effectiveData(): Datum[] {
    const src = this.currentSpec.data ?? EMPTY_DATA;
    const tx = this.currentSpec.transform;
    if (!tx || tx.length === 0) return src;
    if (this.txSrc === src && this.txDef === tx) return this.txOut;
    this.txSrc = src;
    this.txDef = tx;
    this.txOut = applyTransforms(tx, src);
    return this.txOut;
  }

  private invalidateTransforms(): void {
    this.txSrc = undefined;
    this.txDef = undefined;
    this.txOut = [];
  }

  private draw(
    animateEntrance: boolean,
    valueTweenFrom?: number,
    compareTweenFrom?: number,
    sparklineTweenFrom?: number[],
  ): void {
    const frame = this.beginFrame(animateEntrance);
    const prepared = this.prepareFrame(frame);
    this.captureValueState(prepared);
    const dispatch = this.dispatch(frame, prepared, valueTweenFrom, compareTweenFrom, sparklineTweenFrom);
    this.wireInteraction(frame.tokens, prepared, dispatch);
    this.finishFrame(frame, prepared, dispatch);
  }

  private beginFrame(animateEntrance: boolean): FrameState {
    this.frameController?.abort('redraw');
    this.frameController = new AbortController();
    this.cancelFrameWork();
    const tokens = resolveSketchTokens(this.currentSpec);
    const size = resolveSize(this.container, this.currentSpec);
    this.lastDrawnW = size.width;
    this.lastDrawnH = size.height;
    this.lastDpr = getDevicePixelRatio();
    this.surface.resize(size.width, size.height, this.lastDpr);
    this.surface.root.removeAttribute('data-graphein-ready');
    this.surface.root.style.opacity = '';
    this.surface.root.style.transform = '';
    this.surface.clear();
    paintBackground(this.surface, tokens, this.currentSpec.background);
    const anim = resolveEntrance(this.currentSpec.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: !animateEntrance || this.options.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
    return { tokens, size, anim, frameSignal: this.frameController.signal };
  }

  private cancelFrameWork(): void {
    this.entrance?.cancel();
    this.entrance = undefined;
    this.updateTransition?.cancel();
    this.updateTransition = undefined;
    this.preview?.destroy();
    this.preview = undefined;
  }

  private prepareFrame(frame: FrameState): PreparedFrame {
    const baseData = this.effectiveData();
    const type = this.currentSpec.type;
    const colorDomain = this.prepareColorDomain(type, baseData);
    const filters = resolveFilterValues(this.currentSpec.filter, this.store);
    const filtered = filters.length ? filterRows(baseData, filters) : baseData;
    this.surface.evidence.reset(frame.size, filtered.length, this.currentSpec.background ?? frame.tokens.color.background);
    const effectiveSpec = filtered === (this.currentSpec.data ?? EMPTY_DATA)
      ? this.currentSpec
      : ({ ...this.currentSpec, data: filtered } as ChartSpec);
    return {
      baseData, type, colorDomain, filtered, effectiveSpec,
      emphasis: resolveEmphasis(this.currentSpec.highlight, this.store, DIM_ALPHA),
      ownParam: this.currentSpec.params?.[0],
    };
  }

  private prepareColorDomain(type: ChartSpec['type'], baseData: Datum[]): readonly string[] | undefined {
    if (!CARTESIAN_TYPES.has(type)) {
      this.retainedSeriesField = undefined;
      this.retainedColorKeys = [];
      return undefined;
    }
    const sourceSpec = { ...this.currentSpec, data: baseData } as CartesianChartSpec;
    const field = seriesFieldIdentity(sourceSpec, baseData);
    if (field !== this.retainedSeriesField) this.retainedColorKeys = [];
    this.retainedSeriesField = field;
    this.retainedColorKeys = seriesColorDomain(sourceSpec, this.retainedColorKeys);
    return this.retainedColorKeys;
  }

  private captureValueState(prepared: PreparedFrame): void {
    if (!COUNT_UP_TYPES.has(prepared.type) && !SWEEP_TYPES.has(prepared.type)) return;
    const data = prepared.effectiveSpec.data ?? EMPTY_DATA;
    this.lastValue = resolveValueRef((prepared.effectiveSpec as { value?: ValueRef }).value, data);
    this.lastCompare = SWEEP_TYPES.has(prepared.type)
      ? resolveValueRef((prepared.effectiveSpec as { compare?: ValueRef }).compare, data)
      : null;
    this.lastSparkline = prepared.type === 'kpi' ? kpiSparklineSeries(prepared.effectiveSpec as KpiSpec, data) : null;
  }

  private dispatch(
    frame: FrameState,
    prepared: PreparedFrame,
    valueFrom?: number,
    compareFrom?: number,
    sparklineFrom?: number[],
  ): DispatchResult {
    const facet = !this.currentSpec.debug && isFaceted(prepared.effectiveSpec)
      ? buildFacetModels(prepared.effectiveSpec, frame.tokens, frame.size, prepared.colorDomain) : null;
    if (this.currentSpec.debug) return this.dispatchDebug(frame, prepared);
    if (facet) return this.dispatchFacet(frame, prepared, facet);
    if (CARTESIAN_TYPES.has(prepared.type)) return this.dispatchCartesian(frame, prepared);
    return this.dispatchCustom(frame, prepared, valueFrom, compareFrom, sparklineFrom);
  }

  private dispatchDebug(frame: FrameState, prepared: PreparedFrame): DispatchResult {
    const thisOptions = this.options;
    const result = renderDebugView(this.surface, prepared.effectiveSpec, frame.tokens, frame.size, {
      renderPreview: (host, spec) => new ChartRuntime(host, spec, {
        inspect: false,
        get synchronous() { return thisOptions.synchronous; },
      }).instance(),
    });
    this.preview = result.preview ?? undefined;
    return { interactionModel: null, report: result.report };
  }

  private dispatchFacet(frame: FrameState, spec: PreparedFrame, layout: NonNullable<ReturnType<typeof buildFacetModels>>): DispatchResult {
    drawFacet(this.surface, spec.effectiveSpec, layout, frame.tokens);
    return { interactionModel: null, report: facetReport(spec.effectiveSpec, layout, frame.tokens, frame.size) };
  }

  private dispatchCartesian(frame: FrameState, prepared: PreparedFrame): DispatchResult {
    const renderer = cartesianRenderers[prepared.type];
    const model = buildCartesianModel(prepared.effectiveSpec as CartesianChartSpec, frame.tokens, {
      ...frame.size, colorDomain: prepared.colorDomain,
    });
    const legendCfg = applyLegendVisibility(model, this.store);
    const legendSelect = legendCfg && model.legendHits?.length ? { cfg: legendCfg, hits: model.legendHits } : null;
    model.emphasis = prepared.emphasis;
    if (!frame.anim.enabled) {
      drawAxesUnderlay(this.surface, model);
      if (renderer) renderer(this.surface, model);
      drawTrendlines(this.surface, model);
      drawAnnotations(this.surface, model);
    }
    drawOverlay(this.surface, model);
    drawAnnotationLabels(this.surface, model);
    drawTrendlineLabels(this.surface, model);
    const override = cartesianInteractionBuilders[prepared.type];
    const interactionModel = override ? (override(model) ?? null) : buildCartesianInteraction(model);
    if (frame.anim.enabled && renderer) this.entrance = runCartesianEntrance(this.surface, model, renderer,
      frame.tokens, this.currentSpec.background, frame.anim, () => this.finishEntrance(),
      chartDefinition(prepared.type).entrance === 'grow' ? 'grow' : 'wipe');
    return { interactionModel, reportModel: model, legendSelect };
  }

  private dispatchCustom(
    frame: FrameState,
    prepared: PreparedFrame,
    valueFrom?: number,
    compareFrom?: number,
    sparklineFrom?: number[],
  ): DispatchResult {
    const renderer = customRenderers[prepared.type];
    if (!renderer) return this.dispatchPlaceholder(frame, prepared.type);
    const ctx = this.customContext(frame, prepared);
    const interactionModel = renderer(this.surface, prepared.effectiveSpec, frame.tokens, frame.size, ctx) ?? null;
    if (frame.anim.enabled) this.startCustomEntrance(frame, prepared, renderer, ctx);
    else this.startValueTween(frame, prepared, renderer, ctx, valueFrom, compareFrom, sparklineFrom);
    return { interactionModel };
  }

  private dispatchPlaceholder(frame: FrameState, type: ChartSpec['type']): DispatchResult {
    drawPlaceholder(this.surface, frame.tokens, `“${type}” renderer not yet registered`);
    if (frame.anim.enabled) this.entrance = runFadeEntrance(this.surface, frame.anim, () => this.finishEntrance());
    return { interactionModel: null };
  }

  private customContext(frame: FrameState, prepared: PreparedFrame): RenderContext {
    return {
      emphasis: prepared.emphasis,
      store: this.store,
      param: prepared.ownParam?.name,
      def: prepared.ownParam?.select,
      sourceData: prepared.baseData,
      framed: this.options.frame === true,
      signal: frame.frameSignal,
      requestRedraw: () => { if (!this.destroyed) this.draw(false); },
    };
  }

  private startCustomEntrance(frame: FrameState, prepared: PreparedFrame, renderer: NonNullable<typeof customRenderers[ChartSpec['type']]>, ctx: RenderContext): void {
    if (!COUNT_UP_TYPES.has(prepared.type) && !SWEEP_TYPES.has(prepared.type)) {
      this.entrance = runFadeEntrance(this.surface, frame.anim, () => this.finishEntrance());
      return;
    }
    const key = COUNT_UP_TYPES.has(prepared.type) ? 'valueProgress' : 'sweepProgress';
    this.entrance = runCustomRendererProgress(this.surface, renderer, prepared.effectiveSpec, frame.tokens, frame.size, {
      anim: frame.anim, onDone: () => this.finishEntrance(), dataLength: prepared.filtered.length,
      background: this.currentSpec.background, context: ctx, progressKey: key,
    });
  }

  private startValueTween(
    frame: FrameState,
    prepared: PreparedFrame,
    renderer: NonNullable<typeof customRenderers[ChartSpec['type']]>,
    ctx: RenderContext,
    valueFrom?: number,
    compareFrom?: number,
    sparklineFrom?: number[],
  ): void {
    if ((valueFrom === undefined && sparklineFrom === undefined) ||
        (!COUNT_UP_TYPES.has(prepared.type) && !SWEEP_TYPES.has(prepared.type))) return;
    const tween = resolveUpdate(this.currentSpec.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: this.options.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
    if (!tween.enabled) return;
    const key = COUNT_UP_TYPES.has(prepared.type) ? 'valueProgress' : 'sweepProgress';
    this.entrance = runCustomRendererProgress(this.surface, renderer, prepared.effectiveSpec, frame.tokens, frame.size, {
      anim: tween, onDone: () => this.finishEntrance(), dataLength: prepared.filtered.length,
      background: this.currentSpec.background, context: ctx, progressKey: key,
      extraContext: { valueFrom, compareFrom, sparklineFrom },
    });
  }

  private wireInteraction(tokens: ThemeTokens, prepared: PreparedFrame, result: DispatchResult): void {
    if (!this.interaction) this.interaction = new InteractionController(this.surface, tokens);
    this.interaction.setModel(result.interactionModel, tokens);
    const canPick = prepared.ownParam && result.interactionModel?.pick;
    const canLegend = result.legendSelect && result.interactionModel?.legendHits?.length;
    if (!canPick && !canLegend) return this.interaction.setSelect(null);
    const cfg: SelectConfig | null = prepared.ownParam
      ? { store: this.store, param: prepared.ownParam.name, def: prepared.ownParam.select } : null;
    this.interaction.setSelect({
      onPick: cfg && result.interactionModel?.pick ? (value) => applyPick(cfg, value) : undefined,
      onLegendToggle: result.legendSelect ? (hit, event) => publishLegendToggle(
        this.store, result.legendSelect!.cfg, result.legendSelect!.hits, hit, event.shiftKey || event.altKey) : undefined,
    });
  }

  private finishFrame(frame: FrameState, prepared: PreparedFrame, result: DispatchResult): void {
    applyA11y(this.surface, this.currentSpec);
    this.inspector?.write(this.currentSpec);
    this.refreshReport = () => result.report ?? buildRenderReport({
      type: prepared.type, spec: this.currentSpec, data: prepared.filtered,
      tokens: frame.tokens, size: frame.size, model: result.reportModel,
      labels: this.surface.labels.records, suppressedLabels: this.surface.labels.suppressed,
      evidence: this.surface.evidence.snapshot(),
    });
    this.lastReport = this.refreshReport();
    if (!this.entrance) signalReady(this.surface);
    this.armFontRefresh();
    this.armSketchFont();
    this.armDprRefresh();
  }

  private finishEntrance(): void {
    if (this.refreshReport) this.lastReport = this.refreshReport();
    signalReady(this.surface);
    if (this.pendingFontRefresh && !this.destroyed) {
      this.pendingFontRefresh = false;
      this.draw(false);
    }
  }

  private armFontRefresh(): void {
    if (this.fontRefreshArmed || !fontsLoading()) return;
    this.fontRefreshArmed = true;
    onFontsReady(() => {
      this.fontRefreshArmed = false;
      if (this.destroyed) return;
      if (this.entrance) this.pendingFontRefresh = true;
      else this.draw(false);
    });
  }

  private armSketchFont(): void {
    if (this.sketchFontArmed || !resolveSketch(this.currentSpec)?.font) return;
    this.sketchFontArmed = true;
    void ensureSketchFont().then((loaded) => { if (loaded && !this.destroyed) this.draw(false); });
  }

  private armDprRefresh(): void {
    if (typeof globalThis.matchMedia !== 'function') return;
    this.clearDprRefresh();
    const query = globalThis.matchMedia(`(resolution: ${this.lastDpr}dppx)`);
    const listener = () => {
      if (this.destroyed) return;
      if (getDevicePixelRatio() !== this.lastDpr) this.draw(false);
      else this.armDprRefresh();
    };
    this.dprQuery = query;
    this.dprQueryListener = listener;
    if (typeof query.addEventListener === 'function') query.addEventListener('change', listener);
    else query.addListener?.(listener);
  }

  private clearDprRefresh(): void {
    if (!this.dprQuery || !this.dprQueryListener) return;
    if (typeof this.dprQuery.removeEventListener === 'function') {
      this.dprQuery.removeEventListener('change', this.dprQueryListener);
    } else this.dprQuery.removeListener?.(this.dprQueryListener);
    this.dprQuery = undefined;
    this.dprQueryListener = undefined;
  }

  private setupResizeObserver(): void {
    const auto = this.currentSpec.dimensions?.autoResize ??
      (this.currentSpec.dimensions?.width == null || this.currentSpec.dimensions?.height == null);
    if (!auto || typeof ResizeObserver === 'undefined') return;
    this.observer = new ResizeObserver(() => {
      if (this.destroyed) return;
      const s = resolveSize(this.container, this.currentSpec);
      if (s.width === this.lastDrawnW && s.height === this.lastDrawnH && getDevicePixelRatio() === this.lastDpr) return;
      this.draw(false);
    });
    this.observer.observe(this.container);
  }

  update(next: ChartSpec): void {
    if (this.destroyed) return;
    this.updateTransition?.cancel();
    this.updateTransition = undefined;
    this.pendingSelectionRedraw = false;
    this.selectionRedrawQueued = false;
    this.invalidateTransforms();
    this.seedParams(next);
    const prevType = this.currentSpec.type;
    const before = this.updateSnapshot(prevType, next);
    const prevW = this.surface.width;
    const prevH = this.surface.height;
    const prev = { value: this.lastValue, compare: this.lastCompare, sparkline: this.lastSparkline };
    this.currentSpec = next;
    const wantValue = prevType === next.type && (COUNT_UP_TYPES.has(next.type) || SWEEP_TYPES.has(next.type)) && prev.value != null;
    const wantSparkline = prevType === next.type && next.type === 'kpi' && !!prev.sparkline?.length;
    this.draw(false, wantValue ? (prev.value ?? undefined) : undefined,
      wantValue ? (prev.compare ?? undefined) : undefined,
      wantValue || wantSparkline ? (prev.sparkline ?? undefined) : undefined);
    this.startUpdateCrossfade(before, prevW, prevH, next);
  }

  private updateSnapshot(prevType: ChartSpec['type'], next: ChartSpec): HTMLCanvasElement | undefined {
    const anim = resolveUpdate(next.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: this.options.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
    const wantFade = anim.enabled && CANVAS_MARK_TYPES.has(prevType) && CANVAS_MARK_TYPES.has(next.type);
    return wantFade ? snapshotLayer(this.surface.marks) : undefined;
  }

  private startUpdateCrossfade(before: HTMLCanvasElement | undefined, prevW: number, prevH: number, next: ChartSpec): void {
    if (!before || this.surface.width !== prevW || this.surface.height !== prevH ||
        this.surface.marks.canvas.width !== before.width || this.surface.marks.canvas.height !== before.height) return;
    const anim = resolveUpdate(next.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: this.options.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
    this.updateTransition = runUpdateCrossfade(this.surface, before, anim);
  }

  resize(): void {
    if (!this.destroyed) this.draw(false);
  }

  report(): RenderReport {
    this.flushSelectionRedraw();
    if (!this.destroyed) {
      this.surface.collectEvidence?.();
      if (this.refreshReport) this.lastReport = this.refreshReport();
    }
    return this.lastReport ?? this.emptyReport();
  }

  private emptyReport(): RenderReport {
    return {
      type: this.currentSpec.type,
      size: resolveSize(this.container, this.currentSpec),
      markCount: 0, seriesCount: 0, colorCount: 0, ok: false,
      diagnostics: [{ code: 'render-evidence-incomplete', severity: 'warning',
        message: 'No completed draw evidence is available yet.' }],
      evidence: this.surface.evidence.snapshot(),
    };
  }

  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null> {
    this.flushSelectionRedraw();
    return name === undefined ? this.store.all() : this.store.get(name);
  }

  setSelection(name: string, value: SelectionValue | null): void {
    if (!this.destroyed) this.store.set(name, value);
  }

  clearSelection(name?: string): void {
    if (!this.destroyed) this.store.clear(name);
  }

  private onSelection(listener: SelectionChangeListener): () => void {
    this.hostListeners.add(listener);
    return () => this.hostListeners.delete(listener);
  }

  private handleSelectionChange(name: string, value: SelectionValue | null): void {
    for (const listener of [...this.hostListeners]) listener(name, value);
    if (this.destroyed) return;
    if (dependentParams(this.currentSpec.highlight, this.currentSpec.filter).has(name) ||
        specLegendParam(this.currentSpec) === name) this.scheduleSelectionRedraw();
  }

  private scheduleSelectionRedraw(): void {
    if (this.destroyed) return;
    this.pendingSelectionRedraw = true;
    if (this.options.synchronous === true) return this.flushSelectionRedraw();
    if (this.selectionRedrawQueued) return;
    this.selectionRedrawQueued = true;
    queueMicrotask(() => this.flushSelectionRedraw());
  }

  private flushSelectionRedraw(): void {
    if (!this.pendingSelectionRedraw || this.destroyed) return;
    this.pendingSelectionRedraw = false;
    this.selectionRedrawQueued = false;
    this.draw(false);
  }

  private applyExternalEdit(config: Record<string, unknown>): void {
    if (this.destroyed) return;
    const merged = { ...config, data: this.currentSpec.data } as ChartSpec;
    if (validateSpec(merged).errors.length > 0) return;
    this.update(merged);
  }

  private seedParams(spec: ChartSpec): void {
    for (const param of spec.params ?? []) {
      if (param.value !== undefined && this.store.get(param.name) == null) {
        this.store.set(param.name, param.value ?? null);
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribe();
    this.hostListeners.clear();
    this.entrance?.cancel();
    this.updateTransition?.cancel();
    this.frameController?.abort('destroy');
    this.frameController = undefined;
    this.clearDprRefresh();
    this.observer?.disconnect();
    this.inspector?.destroy();
    this.interaction?.destroy();
    try { this.preview?.destroy(); } finally { this.surface.destroy(); }
  }
}
