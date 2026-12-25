import type { Datum, Size } from '../types';
import { CHART_TYPES, type ChartSpec, type KpiSpec, type ValueRef } from '../spec/types';
import { chartDefinition } from '../spec/chartDefinitions';
import { resolveSketch } from '../spec/sketch';
import { brushParam, clickParams, publishedParams, selectionShape } from '../spec/selectionFields';
import { ensureSketchFont, type ThemeTokens } from '../theme';
import { Surface } from '../render/surface';
import { getDevicePixelRatio } from '../render/env';
import { fontsLoading, onFontsReady } from '../render/fonts';
import { withLocale } from '../format/locale';
import { resetTextMeasurements } from '../render/text';

import { applyA11y } from '../a11y';
import { summarizeRows } from '../analyze/summarize';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec, type CartesianModel } from './cartesian';
import { ColumnCache } from './columns';
import { followed, panned, sharedView, viewSelection, zoomed, zoomOptions, type View, type ZoomAxis } from './viewport';
import { buildRenderReport, type RenderReport } from './report';
import { createInspector, type Inspector } from './inspect';
import { chartToSVG, drawPNG, frozenView, toCSV, type PngOptions, type SvgOptions } from './export';
import { renderChartToContext } from './headless';
import { renderDebugView } from './debug';
import { isFaceted, applyFacetState, buildFacetModels, drawFacet, facetInteraction, facetReport } from './facet';
import { CARTESIAN_TYPES, type ChartSet, type CustomRenderer, type RenderContext } from '../charts/registry';
import { drawCartesianText, paintCartesianPlot } from './cartesianFrame';
import { kpiSparklineSeries } from '../charts/kpi';
import { InteractionController, finishInteraction, buildCartesianInteraction, type InteractionModel, type LegendHitRegion } from '../interaction';
import { cartesianBrush } from '../interaction/brush';
import { PlotGestures } from '../interaction/gestures';
import { KeyboardNavigator } from '../interaction/keyboard';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { accessor, toNumber, toTime } from '../util/data';
import { applyPick, dependentParams, DIM_ALPHA, publishPick, resolveEmphasis, setSelections, type SelectionInput } from '../interaction/select';
import { resolveValueRef } from '../pivot';
import type { SelectionParam, SelectionValue } from '../spec/selection';
import { prefersReducedMotion, resolveEntrance, resolveUpdate, type AnimationHandle, type ResolvedEntrance } from '../animation';
import type { AppendOptions, ChartInstance, RenderOptions, SelectionChangeListener } from './render';
import { RowPipeline } from './frameRows';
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
import { clearMorphFrame, isHeavyFrame, morphFrameOf } from '../charts/morphFrame';
import { captureChrome, clearChrome, setChromeEntrance, type ChromeSnapshot } from '../render/chromeMotion';

/** Chart types whose update transitions morph mark geometry instead of cross-fading. */
const MORPH_TYPES: ReadonlySet<ChartSpec['type']> = new Set<ChartSpec['type']>(['bar', 'line', 'area', 'scatter', 'box', 'violin']);
/** Above this many rows a custom chart's update cross-fades instead of re-rendering per frame. */
const CUSTOM_MORPH_ROW_LIMIT = 5000;
/**
 * Above this many rows an entrance that re-lays marks out every frame becomes a
 * fade of the finished chart: the frames would outlast the animation.
 */
const ENTRANCE_ROW_LIMIT = 10_000;

/** Whether two specs plot the same x column, so a zoomed range still means the same thing. */
function sameXField(a: ChartSpec, b: ChartSpec): boolean {
  const field = (spec: ChartSpec): string | undefined => (spec as { encoding?: { x?: { field?: string } } }).encoding?.x?.field;
  return a.type === b.type && field(a) === field(b);
}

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
  /** The rows to draw, one per mark when an encoding aggregates. */
  filtered: Datum[];
  /** The rows behind them. */
  detail: Datum[];
  /** The spec whose channels read columns that `filtered` has. */
  spec: ChartSpec;
  /** Whether the values of `filtered` add up to a whole. */
  additive: boolean;
  /** `spec` with `filtered` as its data. */
  effectiveSpec: ChartSpec;
  emphasis: ReturnType<typeof resolveEmphasis>;
  /** The params a click publishes to. */
  params: SelectionParam[];
}

interface DispatchResult {
  interactionModel: InteractionModel | null;
  reportModel?: CartesianModel;
  report?: RenderReport;
  legendSelect?: { cfg: LegendSelectionConfig; hits: LegendHitRegion[] } | null;
  zoomAxis?: ZoomAxis;
}

export class ChartRuntime {
  readonly surface: Surface;
  readonly store: SelectionStore;
  private currentSpec: ChartSpec;
  private observer?: ResizeObserver;
  private interaction?: InteractionController;
  private gestures?: PlotGestures;
  private keyboard?: KeyboardNavigator;
  // The part of the x-axis the reader zoomed to, unless a shared param holds it.
  private view: View | null = null;
  // The axis on screen, when the reader can zoom it.
  private zoomAxis?: ZoomAxis;
  // A redraw waiting for the next animation frame: a zoom step, or appended rows.
  private frameRequest = 0;
  private appended: Datum[] = [];
  private appendLimit: number | undefined;
  private lastAppend = -Infinity;
  // Set when a shared zoom range moved, which must track the pointer rather than glide.
  private snapSelection = false;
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
  // Selection changes don't resize anything, so their redraws reuse the last size:
  // measuring would flush layout once per linked view, right after the previous
  // one dirtied it. The resize observer still corrects a size that did change.
  private keepSize = false;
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
  // Building one walks the frame's labels and rows, so it waits until it is read
  // (or until destroy(), after which the last report stays available).
  private lastReport: RenderReport | null = null;
  private refreshReport?: () => RenderReport;
  private reportStale = false;
  // Set when the spec may differ from the one the inspector last published.
  private publishSpec = true;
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
  // Memoizes transforms and filters so resize/selection redraws don't recompute them,
  // as do the parsed columns and the alt text of rows that didn't change. Explicit
  // update() invalidates them all (and bumps `revision`, for renderers' own caches)
  // even when the caller reuses object references, so in-place row edits cannot
  // render stale data.
  private readonly pipeline = new RowPipeline();
  private columns = new ColumnCache();
  private narrated?: { rows: Datum[]; text: string };
  private revision = 0;
  // A hidden view (a collapsed dashboard section) skips every draw and catches up
  // with one when it is shown again.
  private paused = false;
  private stale = false;
  private readonly hostListeners = new Set<SelectionChangeListener>();
  private readonly inspector?: Inspector;
  private readonly unsubscribe: () => void;

  /**
   * `seeded` names the params whose initial `value` was already applied, so clearing
   * one sticks. A dashboard shares it across views it rebuilds.
   */
  constructor(
    private readonly container: HTMLElement,
    spec: ChartSpec,
    private readonly charts: ChartSet,
    private readonly options: RenderOptions = {},
    private readonly seeded: Set<string> = new Set(),
  ) {
    this.currentSpec = spec;
    this.surface = new Surface(container);
    // Selection bus: shared (linked charts) or private to this instance. Seed any
    // initial param values that aren't already present so a shared store wins.
    this.store = options.store ?? createSelectionStore();
    this.seedParams(spec);
    // Two-way DOM inspection publishes config to `data-graphein-spec` and
    // re-renders on external edits after merging back in-memory data.
    this.inspector = options.inspect === false ? undefined : createInspector(this.surface.root, {
      onExternalEdit: (config) => void this.applyExternalEdit(config),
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
      setSelection: (target: string | Record<string, SelectionInput>, value?: SelectionValue | null) => this.setSelection(target, value),
      clearSelection: (name?: string) => this.clearSelection(name),
      on: (_event, listener) => this.onSelection(listener),
      off: (_event, listener) => this.hostListeners.delete(listener),
      append: (rows, options) => this.append(rows, options),
      zoomTo: (range) => this.zoomTo(range),
      toSVG: (options) => this.toSVG(options),
      toPNG: (options) => this.toPNG(options),
      toCSV: () => toCSV(this.visibleRows()),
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

  /** Forget everything derived from the rows: they may have been edited in place. */
  private invalidateRows(): void {
    this.pipeline.invalidate();
    this.columns = new ColumnCache();
    this.narrated = undefined;
    this.revision += 1;
  }

  /** The alt text for `rows`, which redraws of the same data share. */
  private narrate({ spec, filtered: rows, additive }: PreparedFrame): string {
    if (this.narrated?.rows !== rows) this.narrated = { rows, text: summarizeRows(spec, rows, additive) };
    return this.narrated.text;
  }

  private draw(
    animateEntrance: boolean,
    valueTweenFrom?: number,
    compareTweenFrom?: number,
    sparklineTweenFrom?: number[],
  ): void {
    if (this.paused) {
      this.stale = true;
      return;
    }
    // Explicit stages keep the browser runtime aligned with the headless path:
    // frame setup → data prep → renderer dispatch → interaction → report/hooks.
    withLocale(this.currentSpec.locale, () => {
      const frame = this.beginFrame(animateEntrance);
      const prepared = this.prepareFrame(frame);
      this.captureValueState(prepared);
      const dispatch = this.dispatch(frame, prepared, valueTweenFrom, compareTweenFrom, sparklineTweenFrom);
      this.zoomAxis = zoomOptions(this.currentSpec) ? dispatch.zoomAxis : undefined;
      this.wireInteraction(frame.tokens, prepared, dispatch);
      this.finishFrame(frame, prepared, dispatch);
    });
  }

  private beginFrame(animateEntrance: boolean): FrameState {
    this.frameController?.abort('redraw');
    this.frameController = new AbortController();
    this.cancelFrameWork();
    resetTextMeasurements();
    const tokens = resolveSketchTokens(this.currentSpec);
    const size = this.keepSize && this.lastDrawnW > 0
      ? { width: this.lastDrawnW, height: this.lastDrawnH }
      : resolveSize(this.container, this.currentSpec);
    this.lastDrawnW = size.width;
    this.lastDrawnH = size.height;
    this.lastDpr = getDevicePixelRatio();
    this.surface.resize(size.width, size.height, this.lastDpr);
    this.surface.root.removeAttribute('data-graphein-ready');
    this.surface.root.style.opacity = '';
    this.surface.root.style.transform = '';
    if (this.currentSpec.debug || this.surface.control?.type !== this.currentSpec.type) this.surface.releaseControl();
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
    // Resolve interactivity for this frame: the rows after cross-filtering, and
    // the highlight (emphasis) to dim non-selected marks.
    const { base: baseData, rows: filtered, detail, spec, additive } = this.pipeline.resolve(this.currentSpec, this.store);
    const { type } = spec;
    const colorDomain = this.prepareColorDomain(spec, baseData);
    this.surface.evidence.reset(frame.size, filtered.length, this.currentSpec.background ?? frame.tokens.color.background);
    const effectiveSpec = filtered === (spec.data ?? EMPTY_DATA) ? spec : ({ ...spec, data: filtered } as ChartSpec);
    return {
      baseData, type, colorDomain, filtered, detail, spec, additive, effectiveSpec,
      emphasis: resolveEmphasis(this.currentSpec.highlight, this.store, DIM_ALPHA, filtered),
      params: clickParams(this.currentSpec),
    };
  }

  private prepareColorDomain(spec: ChartSpec, baseData: Datum[]): readonly string[] | undefined {
    if (!CARTESIAN_TYPES.has(spec.type)) {
      this.retainedSeriesField = undefined;
      this.retainedColorKeys = [];
      return undefined;
    }
    const sourceSpec = { ...spec, data: baseData } as CartesianChartSpec;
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
    if (!this.charts.cartesian[prepared.type] && !this.charts.custom[prepared.type]) return this.dispatchPlaceholder(frame, prepared.type);
    if (facet) return this.dispatchFacet(frame, prepared, facet);
    if (CARTESIAN_TYPES.has(prepared.type)) return this.dispatchCartesian(frame, prepared);
    return this.dispatchCustom(frame, prepared, valueFrom, compareFrom, sparklineFrom);
  }

  private dispatchDebug(frame: FrameState, prepared: PreparedFrame): DispatchResult {
    const thisOptions = this.options;
    const result = renderDebugView(this.surface, prepared.effectiveSpec, frame.tokens, frame.size, {
      renderPreview: (host, spec) => new ChartRuntime(host, spec, this.charts, {
        inspect: false,
        get synchronous() { return thisOptions.synchronous; },
      }).instance(),
    });
    this.preview = result.preview ?? undefined;
    return { interactionModel: null, report: result.report };
  }

  private dispatchFacet(frame: FrameState, { effectiveSpec, emphasis }: PreparedFrame, layout: NonNullable<ReturnType<typeof buildFacetModels>>): DispatchResult {
    const legendCfg = applyFacetState(layout, emphasis, this.store);
    drawFacet(this.surface, effectiveSpec, layout, frame.tokens, this.charts);
    const { legendHits } = layout.header;
    return {
      interactionModel: finishInteraction(effectiveSpec, facetInteraction(layout, this.charts)),
      report: facetReport(effectiveSpec, layout, frame.tokens, frame.size),
      legendSelect: legendCfg && legendHits ? { cfg: legendCfg, hits: legendHits } : null,
    };
  }

  private dispatchCartesian(frame: FrameState, prepared: PreparedFrame): DispatchResult {
    const renderer = this.charts.cartesian[prepared.type];
    const model = buildCartesianModel(prepared.effectiveSpec as CartesianChartSpec, frame.tokens, {
      ...frame.size, colorDomain: prepared.colorDomain, view: this.currentView(), source: prepared.baseData, cache: this.columns,
    });
    const legendCfg = applyLegendVisibility(model, this.store);
    const legendSelect = legendCfg && model.legendHits?.length ? { cfg: legendCfg, hits: model.legendHits } : null;
    model.emphasis = prepared.emphasis;
    // When animating, the marks (and their gridline underlay) are painted by
    // the entrance loop frame-by-frame; otherwise paint them once now.
    const grows = chartDefinition(prepared.type).entrance === 'grow';
    const animateMarks = frame.anim.enabled && !(grows && prepared.filtered.length > ENTRANCE_ROW_LIMIT);
    if (!animateMarks) paintCartesianPlot(this.surface, model, () => renderer?.(this.surface, model));
    const lateLabels = drawCartesianText(this.surface, model);
    const override = this.charts.interaction[prepared.type];
    const interactionModel = finishInteraction(model.spec, override ? (override(model) ?? null) : buildCartesianInteraction(model));
    if (animateMarks && renderer) this.entrance = runCartesianEntrance(this.surface, model, renderer,
      frame.tokens, this.currentSpec.background, frame.anim, () => this.finishEntrance(),
      grows ? 'grow' : 'wipe', lateLabels);
    else if (frame.anim.enabled) this.entrance = runFadeEntrance(this.surface, frame.anim, () => this.finishEntrance());
    this.lastModel = model;
    const morphFrom = this.pendingMorph;
    this.pendingMorph = undefined;
    if (morphFrom && !frame.anim.enabled) this.startMorph(frame, model, morphFrom);
    const zoomAxis = model.x.continuous && { ...model.x, scale: model.x.continuous, region: model.plot };
    return { interactionModel, reportModel: model, legendSelect, zoomAxis };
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
    const renderer = this.charts.custom[prepared.type]!;
    const ctx = this.customContext(frame, prepared);
    const interactionModel = finishInteraction(prepared.effectiveSpec,
      renderer(this.surface, prepared.effectiveSpec, frame.tokens, frame.size, ctx) ?? null);
    const sliceFrom = this.pendingSliceMorph;
    this.pendingSliceMorph = undefined;
    const morphFrom = this.pendingCustomMorph;
    this.pendingCustomMorph = undefined;
    if (frame.anim.enabled) this.startCustomEntrance(frame, prepared, renderer, ctx);
    else if (sliceFrom && prepared.type === 'pie') this.startSliceMorph(frame, prepared, renderer, ctx, sliceFrom);
    else if (morphFrom !== undefined && morphFrameOf(this.surface, prepared.type) !== undefined) {
      this.startCustomMorph(frame, prepared, renderer, ctx, morphFrom);
    } else this.startValueTween(frame, prepared, renderer, ctx, valueFrom, compareFrom, sparklineFrom);
    return { interactionModel, zoomAxis: interactionModel?.zoomAxis };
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
    renderer: CustomRenderer,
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
    renderer: CustomRenderer,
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
    if ((next.data?.length ?? 0) > CUSTOM_MORPH_ROW_LIMIT) return undefined;
    if (resolveSketch(prev) || resolveSketch(next) || !this.updateMotion(next).enabled) return undefined;
    const slices = pieStateOf(this.surface);
    return slices?.length ? slices : undefined;
  }

  private dispatchPlaceholder(frame: FrameState, type: ChartSpec['type']): DispatchResult {
    const text = (CHART_TYPES as readonly string[]).includes(type) ? `“${type}” is not among the chart types this page loads` : `“${type}” is not a chart type`;
    drawPlaceholder(this.surface, frame.tokens, text);
    if (frame.anim.enabled) this.entrance = runFadeEntrance(this.surface, frame.anim, () => this.finishEntrance());
    return {
      interactionModel: null,
      report: {
        type, size: frame.size, markCount: 0, seriesCount: 0, colorCount: 0, ok: false,
        diagnostics: [{ code: 'chart-type-unavailable', severity: 'error', path: '/type', message: `${text}.` }],
        evidence: this.surface.evidence.snapshot(),
      },
    };
  }

  private customContext(frame: FrameState, prepared: PreparedFrame): RenderContext {
    return {
      emphasis: prepared.emphasis,
      store: this.store,
      params: prepared.params,
      sourceData: prepared.baseData,
      revision: this.revision,
      framed: this.options.frame === true,
      signal: frame.frameSignal,
      view: this.currentView(),
      requestRedraw: () => { if (!this.destroyed) this.draw(false); },
      memo: new Map(),
    };
  }

  private startCustomEntrance(frame: FrameState, prepared: PreparedFrame, renderer: CustomRenderer, ctx: RenderContext): void {
    // Re-run the renderer each frame with an interpolation progress mixed into
    // its context (number roll-up / arc sweep / marks growing in). The final
    // frame is pixel-identical to the static draw above.
    const key = COUNT_UP_TYPES.has(prepared.type) ? 'valueProgress'
      : SWEEP_TYPES.has(prepared.type) ? 'sweepProgress'
        : chartDefinition(prepared.type).entrance === 'grow' ? 'entranceProgress' : null;
    const heavy = (prepared.filtered.length > ENTRANCE_ROW_LIMIT && !chartDefinition(prepared.type).valueChart) || isHeavyFrame(this.surface);
    if (!key || heavy) {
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
    renderer: CustomRenderer,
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
    this.wireSelect(this.interaction, prepared, result);
    this.interaction.setModel(result.interactionModel, tokens);
    this.wireGestures(this.interaction, tokens, prepared, result);
  }

  private wireSelect(interaction: InteractionController, prepared: PreparedFrame, result: DispatchResult): void {
    // Wire click/tap and hover selection when this chart defines params and its
    // model can resolve a pick. Brushes are gestures (see wireGestures), and
    // slicers publish via the render context.
    const params = result.interactionModel?.pick ? prepared.params : [];
    const hovered = params.filter(({ select }) => select.on === 'hover');
    const clicked = params.filter((param) => !hovered.includes(param));
    const canLegend = result.legendSelect && result.interactionModel?.legendHits?.length;
    if (!params.length && !canLegend) return interaction.setSelect(null);
    interaction.setSelect({
      onPick: clicked.length ? (value) => publishPick(this.store, clicked, () => value, prepared.detail) : undefined,
      onHover: hovered.length ? (value) => {
        // What is under the pointer replaces the last thing that was; nothing accumulates.
        for (const { name, select } of hovered) {
          applyPick({ store: this.store, param: name, def: { ...select, toggle: false }, rows: prepared.detail }, value);
        }
      } : undefined,
      onLegendToggle: result.legendSelect ? (hit, event) => publishLegendToggle(
        this.store, result.legendSelect!.cfg, result.legendSelect!.hits, hit, event.shiftKey || event.altKey) : undefined,
    });
  }

  private wireGestures(interaction: InteractionController, tokens: ThemeTokens, prepared: PreparedFrame, result: DispatchResult): void {
    const model = CARTESIAN_TYPES.has(prepared.type) ? result.reportModel : undefined;
    const param = brushParam(this.currentSpec);
    const brush = (param && (model ? cartesianBrush(model, param.select) : result.interactionModel?.brush?.(param.select))) ?? null;
    const axis = this.zoomAxis;
    if (brush || axis) {
      this.gestures ??= new PlotGestures(this.surface, {
        onBrush: (value) => { const target = brushParam(this.currentSpec); if (target) this.store.set(target.name, value); },
        onDrag: (active) => interaction.suspend(active),
      });
    }
    const rows = prepared.filtered.length;
    this.gestures?.update(brush, param ? this.store.get(param.name) : null, axis ? {
      region: axis.region,
      wheel: zoomOptions(this.currentSpec)?.wheel !== false,
      active: axis.full !== undefined,
      zoom: (factor, at) => this.stepView((x) => zoomed(x, factor, at, rows)),
      pan: (dx) => this.stepView((x) => panned(x, dx, rows)),
      reset: () => this.setView(null),
    } : null, tokens);

    if (result.interactionModel) {
      this.keyboard ??= new KeyboardNavigator(this.surface, interaction, {
        onEscape: () => {
          if (!this.gestures?.clearBrush()) publishPick(this.store, clickParams(this.currentSpec), () => null);
        },
      });
    }
    this.keyboard?.update(result.interactionModel, axis ? {
      zoom: (factor, at) => this.stepView((x) => zoomed(x, factor, at ?? axis.region.x + axis.region.width / 2, rows)),
      pan: (share) => this.stepView((x) => panned(x, -share * axis.region.width, rows)),
      reset: () => this.setView(null),
    } : null);
  }

  /** The range a zoomed x-axis shows: the one its param shares, or this chart's own. */
  private currentView(): View | null {
    if (!zoomOptions(this.currentSpec)) return null;
    return sharedView(this.currentSpec, this.store) ?? this.view;
  }

  /** Move the view one gesture step on from what is on screen. False when it can't go further. */
  private stepView(next: (x: ZoomAxis) => View | null): boolean {
    // Several events can land between frames; each has to build on the one before.
    this.flushFrame();
    this.flushSelectionRedraw();
    return this.zoomAxis ? this.setView(next(this.zoomAxis)) : false;
  }

  private setView(view: View | null): boolean {
    const before = this.currentView();
    if (before === view || (before && view && before[0] === view[0] && before[1] === view[1])) return false;
    const param = zoomOptions(this.currentSpec)?.param;
    // Slots of a band axis mean nothing to another chart.
    const shares = param !== undefined && this.zoomAxis !== undefined && this.zoomAxis.kind !== 'band';
    this.view = shares ? null : view;
    if (shares) this.store.set(param, viewSelection(this.zoomAxis!, view));
    else {
      this.requestFrame();
    }
    return true;
  }

  private zoomTo(range: readonly [number | string | Date, number | string | Date] | null): void {
    if (this.destroyed || !zoomOptions(this.currentSpec)) return;
    const { place } = this.zoomAxis ?? {};
    const [from, to] = (range ?? []).map((bound) => (place ? place(bound) : typeof bound === 'number' ? bound : toTime(bound)));
    // A slot is as wide as one place, and the last one shows as a whole.
    const [lo, hi] = [Math.min(from, to), Math.max(from, to) + (place ? 1 : 0)];
    this.setView(range && lo < hi && (!place || lo >= 0) && Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : null);
  }

  private append(rows: readonly Datum[], options: AppendOptions = {}): void {
    if (this.destroyed || rows.length === 0) return;
    for (const row of rows) this.appended.push(row);
    this.appendLimit = options.maxRows;
    this.requestFrame();
  }

  /** Redraw on the next animation frame, however many changes arrive before it. */
  private requestFrame(): void {
    if (this.options.synchronous === true) return this.drawFrame();
    if (!this.frameRequest) this.frameRequest = requestAnimationFrame(() => { this.frameRequest = 0; this.drawFrame(); });
  }

  private flushFrame(): void {
    if (!this.frameRequest) return;
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest = 0;
    this.drawFrame();
  }

  private drawFrame(): void {
    if (this.destroyed) return;
    if (this.appended.length) return this.drawAppended();
    this.redrawInPlace(false);
  }

  private drawAppended(): void {
    const rows = this.appended;
    this.appended = [];
    const x = this.zoomAxis;
    if (this.view && x?.latest !== undefined) {
      const read = accessor(x.field);
      let next = x.latest;
      if (x.kind === 'band') next += rows.length;
      else for (const row of rows) next = Math.max(next, (x.kind === 'time' ? toTime(read(row)) : toNumber(read(row))) || -Infinity);
      this.view = followed(this.view, x.latest, next);
    }
    const all = [...(this.currentSpec.data ?? EMPTY_DATA), ...rows];
    const data = this.appendLimit !== undefined && all.length > this.appendLimit ? all.slice(all.length - this.appendLimit) : all;
    // A slow feed glides from frame to frame. A fast one would only ever start its transitions.
    const now = globalThis.performance?.now() ?? Date.now();
    const calm = now - this.lastAppend > this.updateMotion(this.currentSpec).duration * 1.5;
    this.lastAppend = now;
    if (calm) return this.update({ ...this.currentSpec, data });
    this.currentSpec = { ...this.currentSpec, data };
    this.invalidateRows();
    this.redrawInPlace(false);
  }

  /** Redraw at the current size, optionally carrying the marks on screen to their new places. */
  private redrawInPlace(morph: boolean): void {
    if (morph) {
      this.pendingMorph = this.morphSource(this.currentSpec, this.currentSpec);
      this.pendingSliceMorph = this.sliceMorphSource(this.currentSpec, this.currentSpec);
      this.pendingCustomMorph = this.customMorphSource(this.currentSpec, this.currentSpec);
      this.pendingChrome = captureChrome(this.surface);
    }
    this.keepSize = this.observer !== undefined;
    try {
      this.draw(false);
    } finally {
      this.keepSize = false;
      this.pendingMorph = undefined;
      this.pendingSliceMorph = undefined;
      this.pendingCustomMorph = undefined;
      this.pendingChrome = undefined;
    }
  }

  private finishFrame(frame: FrameState, prepared: PreparedFrame, result: DispatchResult): void {
    const summary = (): string => this.narrate(prepared);
    applyA11y(this.surface, prepared.effectiveSpec, this.currentSpec.description ? '' : summary());
    if (this.publishSpec) {
      this.publishSpec = false;
      this.inspector?.write(this.currentSpec);
    }
    // Derive the machine-readable render report from the resolved model. Pure
    // (reads the model + theme, never the canvas), so it works headlessly too.
    this.refreshReport = () => result.report ?? buildRenderReport({
      type: prepared.type, spec: prepared.spec, data: prepared.filtered,
      tokens: frame.tokens, size: frame.size, model: result.reportModel,
      labels: this.surface.labels.records, suppressedLabels: this.surface.labels.suppressed,
      evidence: this.surface.evidence.snapshot(), summary: summary(),
    });
    this.reportStale = true;
    // An entrance repaints the evidence frame by frame, so keep the finished
    // frame's report in case the chart is destroyed before it completes.
    if (this.entrance) this.captureReport();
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

  private captureReport(): void {
    this.surface.collectEvidence?.();
    if (this.refreshReport) this.lastReport = this.refreshReport();
    this.reportStale = false;
  }

  private finishEntrance(): void {
    // Entrance completion: mark ready, then apply any font-load correction that
    // was deferred so it wouldn't interrupt the animation.
    this.reportStale = true;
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
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(this.container);
  }

  /** Follow the container's size, unless the spec fixes it. */
  fit(): void {
    // A hidden container measures 0; setPaused(false) compares sizes once it is shown.
    if (this.destroyed || this.paused || !this.observer) return;
    const s = resolveSize(this.container, this.currentSpec);
    if (s.width === this.lastDrawnW && s.height === this.lastDrawnH && getDevicePixelRatio() === this.lastDpr) return;
    this.draw(false);
  }

  update(next: ChartSpec): void {
    if (this.destroyed) return;
    this.updateTransition?.cancel();
    this.updateTransition = undefined;
    this.pendingSelectionRedraw = false;
    this.selectionRedrawQueued = false;
    // The new spec replaces the data, including rows appended to the old one but not drawn yet.
    this.appended = [];
    if (!sameXField(this.currentSpec, next)) this.view = null;
    this.invalidateRows();
    this.seedParams(next);
    if (this.paused) {
      this.currentSpec = next;
      this.publishSpec = true;
      this.stale = true;
      return;
    }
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
    this.publishSpec = true;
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

  private toSVG(options: Omit<SvgOptions, 'store' | 'view'> = {}): string {
    this.flushFrame();
    const { spec, store } = frozenView(this.currentSpec, this.store);
    return chartToSVG(spec, this.charts, { ...options, ...this.exportSize(options), store, view: this.currentView() ?? undefined }).svg;
  }

  private toPNG(options: PngOptions = {}): Promise<Blob> {
    this.flushFrame();
    const { spec, store } = frozenView(this.currentSpec, this.store);
    const view = this.currentView() ?? undefined;
    return drawPNG({ ...this.exportSize(options), scale: options.scale }, (target) => renderChartToContext({ ...target, store, view }, spec, this.charts));
  }

  private exportSize({ width, height }: { width?: number; height?: number }): Size {
    return { width: width ?? this.surface.width, height: height ?? this.surface.height };
  }

  /** The rows on screen: transformed, and narrowed by the current filters. */
  private visibleRows(): Datum[] {
    this.flushFrame();
    return withLocale(this.currentSpec.locale, () => this.pipeline.resolve(this.currentSpec, this.store).rows);
  }

  /** Stop drawing while the host is hidden; showing it again draws at most once. */
  setPaused(paused: boolean): void {
    if (this.destroyed || paused === this.paused) return;
    this.paused = paused;
    if (paused) return;
    const size = resolveSize(this.container, this.currentSpec);
    if (!this.stale && size.width === this.lastDrawnW && size.height === this.lastDrawnH) return;
    this.stale = false;
    this.draw(false);
  }

  report(): RenderReport {
    this.flushFrame();
    if (this.stale) {
      // A hidden view answers for what it would show at the size it had, without waking up.
      this.keepSize = true;
      try {
        this.setPaused(false);
      } finally {
        this.keepSize = false;
        this.setPaused(true);
      }
    }
    this.flushSelectionRedraw();
    if (!this.destroyed) {
      this.surface.collectEvidence?.();
      this.captureReport();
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

  setSelection(target: string | Record<string, SelectionInput>, value: SelectionValue | null = null): void {
    if (this.destroyed) return;
    if (typeof target === 'string') return this.store.set(target, value);
    const published = publishedParams(this.currentSpec);
    setSelections(this.store, target, (name) => selectionShape(published, name));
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
    if (brushParam(this.currentSpec)?.name === name) this.gestures?.showSelection(value);
    const zooms = zoomOptions(this.currentSpec)?.param === name;
    if (zooms) this.snapSelection = true;
    if (zooms || dependentParams(this.currentSpec.highlight, this.currentSpec.filter).has(name) ||
        specLegendParam(this.currentSpec) === name || this.showsOwnSelection(name, value)) this.scheduleSelectionRedraw();
  }

  /** Slicers display their value and tables tint their selected rows, so both follow their own params. */
  private showsOwnSelection(name: string, value: SelectionValue | null): boolean {
    const { control } = this.surface;
    return control !== undefined && !control.shows?.(name, value) && publishedParams(this.currentSpec).some((param) => param.name === name);
  }

  private scheduleSelectionRedraw(): void {
    if (this.destroyed) return;
    if (this.paused) {
      this.stale = true;
      return;
    }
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
    const snap = this.snapSelection;
    this.snapSelection = false;
    this.redrawInPlace(!snap);
  }

  private async applyExternalEdit(config: Record<string, unknown>): Promise<void> {
    // Loaded with the first edit: most pages never see one, and the validator is big.
    const { validateSpec } = await import('./validator');
    if (this.destroyed) return;
    // External DOM edits are config-only; merge them with in-memory data and
    // ignore invalid partial edits so the last good render remains intact.
    const merged = { ...config, data: this.currentSpec.data } as ChartSpec;
    if (validateSpec(merged).errors.length > 0) return;
    this.update(merged);
  }

  private seedParams(spec: ChartSpec): void {
    for (const { name, select, value } of spec.params ?? []) {
      if (select) this.store.define?.(name, select);
      if (value === undefined || this.seeded.has(name)) continue;
      this.seeded.add(name);
      if (this.store.get(name) == null) this.store.set(name, value ?? null);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    if (this.reportStale) this.captureReport();
    this.refreshReport = undefined;
    this.destroyed = true;
    this.unsubscribe();
    this.hostListeners.clear();
    this.entrance?.cancel();
    this.updateTransition?.cancel();
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest);
    this.frameController?.abort('destroy');
    this.frameController = undefined;
    this.clearDprRefresh();
    this.observer?.disconnect();
    this.inspector?.destroy();
    this.gestures?.destroy();
    this.keyboard?.destroy();
    this.interaction?.destroy();
    try { this.preview?.destroy(); } finally { this.surface.destroy(); }
  }
}
