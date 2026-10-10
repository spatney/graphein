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
import { runCartesianEntrance, runCartesianMorph, runCustomRendererProgress, runFadeEntrance, runUpdateCrossfade, snapshotLayer } from './chartAnimation';
import { planGeometryMorph, type GeometryMorph } from './morph';
import type { CartesianGeometry } from '../charts/geometry';
import { pieStateOf, type PieSliceState } from '../charts/pieState';
import { clearMorphFrame, morphFrameOf } from '../charts/morphFrame';
import { captureChrome, clearChrome, setChromeEntrance, type ChromeSnapshot } from '../render/chromeMotion';

/** Chart types whose update transitions morph mark geometry instead of cross-fading. */
const MORPH_TYPES: ReadonlySet<ChartSpec['type']> = new Set<ChartSpec['type']>(['bar', 'line', 'area', 'scatter', 'box']);
/** Above this many rows a custom chart's update cross-fades instead of re-rendering per frame. */
const CUSTOM_MORPH_ROW_LIMIT = 5000;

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
  // The cartesian model behind the frame on screen; its `geometry` is where an
  // update morph starts from. Cleared whenever a non-cartesian frame is drawn.
  private lastModel?: CartesianModel;
  // The in-flight update morph and its latest eased progress, so an update that
  // interrupts it morphs onward from what is actually on screen.
  private morphState?: { morph: GeometryMorph; t: number };
  // Outgoing geometry handed from update()/selection redraws to the next draw.
  private pendingMorph?: CartesianGeometry;
  // Outgoing pie/donut slices handed to the next draw so slices re-balance.
  private pendingSliceMorph?: readonly PieSliceState[];
  // Outgoing keyed marks (see charts/morphFrame) a custom renderer stashed,
  // handed to the next draw so its marks travel instead of cross-fading.
  private pendingCustomMorph?: unknown;
  // The axes, annotations and trendlines on screen when an update began, so a
  // morph moves them with the marks (see render/chromeMotion).
  private pendingChrome?: ChromeSnapshot;
  // The nested chart instance backing the debug view's live preview (when
  // spec.debug is set). Destroyed and recreated on every draw() so it never
  // leaks observers/rAF when the overlay is cleared.
  private preview?: ChartInstance;
  private destroyed = false;
  // The value the most recent draw() resolved for a single-value visual
  // (kpi/gauge), so a later data update() can tween the number/needle from
  // it to the new value instead of snapping. Null for non-value visuals.
  private lastValue: number | null = null;
  // Parallel to lastValue for the gauge comparison arc, so a data update() tweens
  // the "prior period" arc from its previous value like the main value arc.
  private lastCompare: number | null = null;
  // Parallel to lastValue for a kpi sparkline, so a data update() can morph the
  // trend line from its previous shape into the new one (see morphSparkline).
  private lastSparkline: number[] | null = null;
  // The size we last actually drew at. The resize observer redraws only when the
  // container's measured size, or current DPR, diverges from this frame.
  private lastDrawnW = -1;
  private lastDrawnH = -1;
  private lastDpr = -1;
  // Set when a draw measured text while a web font was still loading. We listen
  // for the font once and redraw so the final layout uses real metrics.
  private fontRefreshArmed = false;
  // Set when the font settles mid-entrance: we defer the corrective redraw until
  // the entrance finishes so the animation isn't cut short by a snap.
  private pendingFontRefresh = false;
  // One-shot guard so the lazy sketch-font load only ever arms a single redraw.
  private sketchFontArmed = false;
  // The diagnostics from the most recent draw(), exposed via instance.report().
  private lastReport: RenderReport | null = null;
  private refreshReport?: () => RenderReport;
  private frameController?: AbortController;
  // Re-armed after every DPR change; removed on destroy. Browser zoom and moving
  // a window between monitors can change backing scale without a CSS resize.
  private dprQuery?: MediaQueryList;
  private dprQueryListener?: () => void;
  // Selection changes can arrive in bursts (e.g. clearSelection emits per param);
  // coalesce them to one redraw per chart per microtask, while report()/reads
  // flush the pending frame so observable state is still current.
  private pendingSelectionRedraw = false;
  private selectionRedrawQueued = false;
  // Palette history retains keys only; cross-filters never reseed it from a subset.
  private retainedSeriesField?: string;
  private retainedColorKeys: string[] = [];
  // Memoize the transform pipeline so resize/selection redraws don't recompute it.
  // Explicit update() invalidates the memo even when the caller reuses object
  // references, so in-place row edits cannot render stale transformed data.
  private txSrc?: Datum[];
  private txDef: unknown;
  private txOut: Datum[] = [];
  private readonly hostListeners = new Set<SelectionChangeListener>();
  private readonly inspector?: Inspector;
  private readonly unsubscribe: () => void;

  constructor(private readonly container: HTMLElement, spec: ChartSpec, private readonly options: RenderOptions = {}) {
    this.currentSpec = spec;
    this.surface = new Surface(container);
    // Selection bus: shared (linked charts) or private to this instance. Seed any
    // initial param values that aren't already present so a shared store wins.
    this.store = options.store ?? createSelectionStore();
    this.seedParams(spec);
    // Two-way DOM inspection publishes config to `data-graphein-spec` and
    // re-renders on external edits after merging back in-memory data.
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
    // Explicit stages keep the browser runtime aligned with the headless path:
    // frame setup → data prep → renderer dispatch → interaction → report/hooks.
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
    this.morphState = undefined;
    setChromeEntrance(this.surface, null);
    this.preview?.destroy();
    this.preview = undefined;
  }

  private prepareFrame(frame: FrameState): PreparedFrame {
    const baseData = this.effectiveData();
    const type = this.currentSpec.type;
    const colorDomain = this.prepareColorDomain(type, baseData);
    // Resolve interactivity for this frame: the rows after cross-filtering, and
    // the highlight (emphasis) to dim non-selected marks.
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
    // Remember the value a single-value visual resolves this frame (over the
    // possibly cross-filtered rows the renderer actually sees), so a later
    // update() can tween the number/needle from it — see update()'s valueTween.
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
    // Debug and faceting are runtime-level compositions rather than leaf
    // renderers, so they short-circuit the normal cartesian/custom dispatch.
    this.lastModel = undefined;
    // Morph sources were captured before this draw; a renderer that can morph
    // re-stashes the marks it paints now, so nothing stale outlives the frame.
    clearMorphFrame(this.surface);
    clearChrome(this.surface);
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
    // When animating, the marks (and their gridline underlay) are painted by
    // the entrance loop frame-by-frame; otherwise paint them once now.
    if (!frame.anim.enabled) {
      drawAxesUnderlay(this.surface, model);
      if (renderer) renderer(this.surface, model);
      drawTrendlines(this.surface, model);
      drawAnnotations(this.surface, model);
    }
    drawOverlay(this.surface, model);
    const lateLabels = [...drawAnnotationLabels(this.surface, model), ...drawTrendlineLabels(this.surface, model)];
    const override = cartesianInteractionBuilders[prepared.type];
    const interactionModel = override ? (override(model) ?? null) : buildCartesianInteraction(model);
    if (frame.anim.enabled && renderer) this.entrance = runCartesianEntrance(this.surface, model, renderer,
      frame.tokens, this.currentSpec.background, frame.anim, () => this.finishEntrance(),
      chartDefinition(prepared.type).entrance === 'grow' ? 'grow' : 'wipe', lateLabels);
    this.lastModel = model;
    const morphFrom = this.pendingMorph;
    this.pendingMorph = undefined;
    if (morphFrom && !frame.anim.enabled) this.startMorph(frame, model, morphFrom);
    return { interactionModel, reportModel: model, legendSelect };
  }

  /**
   * Start an update morph from `from` (the outgoing frame's geometry) to the
   * frame just drawn statically. A no-op when the pair can't be morphed, which
   * leaves update() free to fall back to its cross-fade.
   */
  private startMorph(frame: FrameState, model: CartesianModel, from: CartesianGeometry): void {
    const to = model.geometry;
    const anim = this.updateMotion(this.currentSpec);
    if (!to || !anim.enabled) return;
    const morph = planGeometryMorph(from, to);
    if (!morph) return;
    const timing = morph.durationScale ? { ...anim, duration: anim.duration * morph.durationScale } : anim;
    this.updateTransition = runCartesianMorph(this.surface, model, morph, frame.tokens, this.currentSpec.background, timing,
      (t) => { this.morphState = { morph, t }; },
      () => { this.morphState = undefined; this.updateTransition = undefined; this.interaction?.refresh(); },
      this.pendingChrome);
  }

  /** Update-transition timing for `spec` under the current motion environment. */
  private updateMotion(spec: ChartSpec): ResolvedEntrance {
    return resolveUpdate(spec.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: this.options.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
  }

  /**
   * The geometry an update from `prev` to `next` should morph from — what is on
   * screen right now, including a partially-played morph — or undefined when the
   * transition shouldn't morph (different or non-cartesian types, sketch/facet/
   * debug compositions, or motion disabled).
   */
  private morphSource(prev: ChartSpec, next: ChartSpec): CartesianGeometry | undefined {
    if (prev.type !== next.type || !MORPH_TYPES.has(next.type)) return undefined;
    if (prev.debug || next.debug || isFaceted(prev) || isFaceted(next)) return undefined;
    if (resolveSketch(prev) || resolveSketch(next)) return undefined;
    if (!this.updateMotion(next).enabled) return undefined;
    if (this.morphState) return this.morphState.morph.at(this.morphState.t);
    return this.lastModel?.geometry;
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
    const sliceFrom = this.pendingSliceMorph;
    this.pendingSliceMorph = undefined;
    const morphFrom = this.pendingCustomMorph;
    this.pendingCustomMorph = undefined;
    if (frame.anim.enabled) this.startCustomEntrance(frame, prepared, renderer, ctx);
    else if (sliceFrom && prepared.type === 'pie') this.startSliceMorph(frame, prepared, renderer, ctx, sliceFrom);
    else if (morphFrom !== undefined && morphFrameOf(this.surface, prepared.type) !== undefined) {
      this.startCustomMorph(frame, prepared, renderer, ctx, morphFrom);
    } else this.startValueTween(frame, prepared, renderer, ctx, valueFrom, compareFrom, sparklineFrom);
    return { interactionModel };
  }

  /**
   * Custom-chart update morph: the renderer re-runs each frame with the marks
   * that were on screen (`morphFrom`) and a morph progress, so bars, tiles,
   * cells, nodes and links travel to the new data. The static draw above is
   * the final frame; tween frames are transient, so reports stay on it.
   */
  private startCustomMorph(
    frame: FrameState,
    prepared: PreparedFrame,
    renderer: NonNullable<typeof customRenderers[ChartSpec['type']]>,
    ctx: RenderContext,
    morphFrom: unknown,
  ): void {
    const tween = this.updateMotion(this.currentSpec);
    if (!tween.enabled) return;
    this.entrance = runCustomRendererProgress(this.surface, renderer, prepared.effectiveSpec, frame.tokens, frame.size, {
      anim: tween, onDone: () => this.finishEntrance(), dataLength: prepared.filtered.length,
      background: this.currentSpec.background, context: ctx, progressKey: 'morphProgress',
      extraContext: { morphFrom }, transient: true, paintInitial: true, chrome: this.pendingChrome,
    });
  }

  /**
   * The marks a custom chart's update from `prev` to `next` should travel from
   * (including a partially-played morph), or undefined when it can't morph:
   * a type change, pie (which re-balances slices instead), sketch/debug, or
   * motion disabled. Renderers opt in by stashing their marks.
   */
  private customMorphSource(prev: ChartSpec, next: ChartSpec): unknown {
    if (prev.type !== next.type || next.type === 'pie' || CARTESIAN_TYPES.has(next.type)) return undefined;
    if (prev.debug || next.debug || resolveSketch(prev) || resolveSketch(next)) return undefined;
    // Morph frames re-run the whole renderer over both datasets' marks; large ones cross-fade.
    if ((prev.data?.length ?? 0) > CUSTOM_MORPH_ROW_LIMIT || (next.data?.length ?? 0) > CUSTOM_MORPH_ROW_LIMIT) return undefined;
    if (!this.updateMotion(next).enabled) return undefined;
    return morphFrameOf(this.surface, next.type);
  }

  /**
   * Re-balance pie/donut slices from the ones on screen: the renderer re-runs
   * each frame with a morph progress (the static draw above is the final frame).
   */
  private startSliceMorph(
    frame: FrameState,
    prepared: PreparedFrame,
    renderer: NonNullable<typeof customRenderers[ChartSpec['type']]>,
    ctx: RenderContext,
    sliceFrom: readonly PieSliceState[],
  ): void {
    const tween = this.updateMotion(this.currentSpec);
    if (!tween.enabled) return;
    this.entrance = runCustomRendererProgress(this.surface, renderer, prepared.effectiveSpec, frame.tokens, frame.size, {
      anim: tween, onDone: () => this.finishEntrance(), dataLength: prepared.filtered.length,
      background: this.currentSpec.background, context: ctx, progressKey: 'morphProgress',
      extraContext: { sliceFrom }, transient: true, paintInitial: true,
    });
  }

  /** The pie/donut slices an update from `prev` to `next` should re-balance from. */
  private sliceMorphSource(prev: ChartSpec, next: ChartSpec): readonly PieSliceState[] | undefined {
    if (prev.type !== 'pie' || next.type !== 'pie' || prev.debug || next.debug) return undefined;
    if (resolveSketch(prev) || resolveSketch(next) || !this.updateMotion(next).enabled) return undefined;
    const slices = pieStateOf(this.surface);
    return slices?.length ? slices : undefined;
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
    // Re-run the renderer each frame with an interpolation progress mixed into
    // its context (number roll-up / arc sweep / marks growing in). The final
    // frame is pixel-identical to the static draw above.
    const key = COUNT_UP_TYPES.has(prepared.type) ? 'valueProgress'
      : SWEEP_TYPES.has(prepared.type) ? 'sweepProgress'
        : chartDefinition(prepared.type).entrance === 'grow' ? 'entranceProgress' : null;
    if (!key) {
      this.entrance = runFadeEntrance(this.surface, frame.anim, () => this.finishEntrance());
      return;
    }
    this.entrance = runCustomRendererProgress(this.surface, renderer, prepared.effectiveSpec, frame.tokens, frame.size, {
      anim: frame.anim, onDone: () => this.finishEntrance(), dataLength: prepared.filtered.length,
      background: this.currentSpec.background, context: ctx, progressKey: key, entranceChrome: true,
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
    // Data update() on a value visual: tween the number/needle from the
    // previously-shown value to the value just drawn above, reusing the entrance
    // count-up/sweep loop. The synchronous draw already painted the final value
    // (so SSR/no-rAF/test reads stay final); the first rAF frame rolls back to
    // ~the old value and animates forward.
    const tween = this.updateMotion(this.currentSpec);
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
    // Wire click/tap selection when this chart defines a param and its model can
    // resolve a pick. Slicers publish via the render context instead.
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
    // Derive the machine-readable render report from the resolved model. Pure
    // (reads the model + theme, never the canvas), so it works headlessly too.
    this.refreshReport = () => result.report ?? buildRenderReport({
      type: prepared.type, spec: this.currentSpec, data: prepared.filtered,
      tokens: frame.tokens, size: frame.size, model: result.reportModel,
      labels: this.surface.labels.records, suppressedLabels: this.surface.labels.suppressed,
      evidence: this.surface.evidence.snapshot(),
    });
    this.lastReport = this.refreshReport();
    // Animated entrances signal ready on their final frame; everything else now.
    if (!this.entrance) signalReady(this.surface);
    // If text was measured with fallback metrics (web font still loading), arm a
    // one-shot corrective redraw for when the real font arrives.
    this.armFontRefresh();
    // Sketch charts use a bundled handwriting font that loads lazily; once it's
    // ready, redraw so text is laid out with its real glyph metrics.
    this.armSketchFont();
    this.armDprRefresh();
  }

  private finishEntrance(): void {
    // Entrance completion: mark ready, then apply any font-load correction that
    // was deferred so it wouldn't interrupt the animation.
    if (this.refreshReport) this.lastReport = this.refreshReport();
    signalReady(this.surface);
    this.interaction?.refresh();
    if (this.pendingFontRefresh && !this.destroyed) {
      this.pendingFontRefresh = false;
      this.draw(false);
    }
  }

  private armFontRefresh(): void {
    // Self-healing layout: a chart drawn before its web font loads is measured
    // with fallback metrics. Listen once for the font and redraw with real
    // metrics. If an entrance is mid-flight, defer the redraw to its completion
    // to avoid a snap.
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
    // The sketch font is bundled and loads lazily (data URL, no network). When it
    // first becomes available, redraw once so handwriting metrics replace the
    // fallback ones. `ensureSketchFont` resolves `true` only on the load that
    // actually injected it, so this never loops.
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
    // Redraw on container resize, but only when the measured size or DPR actually
    // diverges from what we last drew. That skips the redundant delivery the
    // observer fires on observe() while still honoring a resize that lands before
    // the first delivery — e.g. a dashboard reflow. Resizes never animate.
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
    // Marks morph from what is on screen: cartesian bars grow and slide, lines
    // reshape and points glide; pie slices re-balance; custom charts that stash
    // keyed marks (funnel stages, waterfall bars, treemap tiles, heatmap cells,
    // sankey nodes and links, …) travel to their new geometry and colors.
    // Anything that can't morph falls back to a cross-fade of the marks layer:
    // both the outgoing and incoming chart must be canvas-mark kinds, motion
    // must be enabled, and the surface size must be unchanged (a dimension
    // change is a resize, not a data morph — those snap to avoid a stretched
    // bitmap).
    const prevType = this.currentSpec.type;
    const morphFrom = this.morphSource(this.currentSpec, next);
    const sliceFrom = this.sliceMorphSource(this.currentSpec, next);
    const customFrom = this.customMorphSource(this.currentSpec, next);
    const before = this.updateSnapshot(prevType, next);
    const prevW = this.surface.width;
    const prevH = this.surface.height;
    // Value visuals (kpi/gauge) aren't canvas-mark kinds, so instead of a
    // bitmap cross-fade we roll the number / sweep the needle from the value the
    // last draw showed to the new one. Needs the same value type on both sides
    // and a real previous value; draw() gates the actual motion on resolveUpdate
    // (reduced-motion / screenshot kill-switch → snaps).
    const prev = { value: this.lastValue, compare: this.lastCompare, sparkline: this.lastSparkline };
    this.currentSpec = next;
    const wantValue = prevType === next.type && (COUNT_UP_TYPES.has(next.type) || SWEEP_TYPES.has(next.type)) && prev.value != null;
    // A KPI can morph its sparkline into the new shape even when the numeric
    // value itself is unavailable (shows "—"), so drive that off the previous
    // series independently of the value roll-up.
    const wantSparkline = prevType === next.type && next.type === 'kpi' && !!prev.sparkline?.length;
    this.pendingMorph = morphFrom;
    this.pendingSliceMorph = sliceFrom;
    this.pendingCustomMorph = customFrom;
    this.pendingChrome = captureChrome(this.surface);
    try {
      this.draw(false, wantValue ? (prev.value ?? undefined) : undefined,
        wantValue ? (prev.compare ?? undefined) : undefined,
        wantValue || wantSparkline ? (prev.sparkline ?? undefined) : undefined);
    } finally {
      this.pendingMorph = undefined;
      this.pendingSliceMorph = undefined;
      this.pendingCustomMorph = undefined;
      this.pendingChrome = undefined;
    }
    // A morph, slice re-balance or custom-mark morph replaces the cross-fade.
    if (!this.morphState && !this.entrance) this.startUpdateCrossfade(before, prevW, prevH, next);
  }

  private updateSnapshot(prevType: ChartSpec['type'], next: ChartSpec): HTMLCanvasElement | undefined {
    const wantFade = this.updateMotion(next).enabled && CANVAS_MARK_TYPES.has(prevType) && CANVAS_MARK_TYPES.has(next.type);
    return wantFade ? snapshotLayer(this.surface.marks) : undefined;
  }

  private startUpdateCrossfade(before: HTMLCanvasElement | undefined, prevW: number, prevH: number, next: ChartSpec): void {
    if (!before || this.surface.width !== prevW || this.surface.height !== prevH ||
        this.surface.marks.canvas.width !== before.width || this.surface.marks.canvas.height !== before.height) return;
    this.updateTransition = runUpdateCrossfade(this.surface, before, this.updateMotion(next));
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
    // Cross-filters, highlights and legend toggles morph from what's on screen,
    // so dashboards re-flow fluidly instead of snapping.
    this.pendingMorph = this.morphSource(this.currentSpec, this.currentSpec);
    this.pendingSliceMorph = this.sliceMorphSource(this.currentSpec, this.currentSpec);
    this.pendingCustomMorph = this.customMorphSource(this.currentSpec, this.currentSpec);
    this.pendingChrome = captureChrome(this.surface);
    try {
      this.draw(false);
    } finally {
      this.pendingMorph = undefined;
      this.pendingSliceMorph = undefined;
      this.pendingCustomMorph = undefined;
      this.pendingChrome = undefined;
    }
  }

  private applyExternalEdit(config: Record<string, unknown>): void {
    if (this.destroyed) return;
    // External DOM edits are config-only; merge them with in-memory data and
    // ignore invalid partial edits so the last good render remains intact.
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
