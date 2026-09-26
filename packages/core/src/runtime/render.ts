/**
 * Chart runtime: the public `render(container, spec)` entry point.
 *
 * Mounts a hybrid canvas + HTML `Surface`, resolves the theme, dispatches to the
 * right chart renderer, and manages the lifecycle (update / resize / destroy)
 * plus a deterministic "ready" signal for screenshot harnesses.
 */

import type { Datum, Size } from '../types';
import type { ChartSpec, KpiSpec, ValueRef } from '../spec/types';
import { chartTypesWhere, chartDefinition } from '../spec/chartDefinitions';
import { resolveSketch } from '../spec/sketch';
import { applyTransforms } from '../spec/transform';
import { validateSpec } from '../spec/validate';
import { resolveTheme, withSketchFont, ensureSketchFont, type ThemeTokens } from '../theme';
import { Surface } from '../render/surface';
import { measureContentSize } from '../render/dom';
import type { CanvasLayer } from '../render/canvasLayer';
import { getDevicePixelRatio } from '../render/env';
import { fontsLoading, onFontsReady } from '../render/fonts';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec, type CartesianModel } from './cartesian';
import { buildRenderReport, type RenderReport } from './report';
import { createInspector } from './inspect';
import { renderDebugView } from './debug';
import { isFaceted, buildFacetModels, drawFacet, facetReport } from './facet';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import {
  CARTESIAN_TYPES,
  cartesianRenderers,
  cartesianInteractionBuilders,
  customRenderers,
  drawAnnotations,
  drawAnnotationLabels,
  drawTrendlines,
  drawTrendlineLabels,
  type CartesianRenderer,
  type CustomRenderer,
} from '../charts';
import { kpiSparklineSeries } from '../charts/kpi';
import { InteractionController, buildCartesianInteraction } from '../interaction';
import type { InteractionModel } from '../interaction';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import {
  applyPick,
  resolveEmphasis,
  resolveFilterValues,
  dependentParams,
  DIM_ALPHA,
  type SelectConfig,
} from '../interaction/select';
import { filterRows } from '../interaction/predicate';
import { resolveValueRef } from '../pivot';
import type { RenderContext } from '../charts';
import type { LegendHitRegion } from '../interaction';
import type { SelectionValue } from '../spec/selection';
import { inferType, toKey } from '../util/data';
import { applyA11y } from '../a11y';
import {
  animate,
  resolveEntrance,
  resolveUpdate,
  prefersReducedMotion,
  type AnimationHandle,
  type ResolvedEntrance,
} from '../animation';

/** A change to a named selection: the param name and its new value (or null). */
export type SelectionChangeListener = (name: string, value: SelectionValue | null) => void;

/** Options for {@link render}. */
export interface RenderOptions {
  /**
   * Paint final frames without entrance/update animation, preserving spec.animation.
   * Re-read on every draw so a scoped caller can restore this option after a pass.
   */
  synchronous?: boolean;
  /**
   * A shared selection bus. Pass the same store to multiple `render()` calls to
   * link them (cross-highlight / cross-filter). Omit to give the chart its own
   * private store.
   */
  store?: SelectionStore;
  /**
   * The chart is mounted inside a host that already provides card chrome (e.g. a
   * dashboard cell). Renderers that normally draw their own card (KPI) render
   * flat so the chrome isn't doubled. Optional; defaults to false.
   */
  frame?: boolean;
  /**
   * Publish the chart's effective config (spec minus `data`) to a
   * `data-graphein-spec` DOM attribute on the root and re-render when an external
   * tool edits it (merging the edit with the chart's in-memory data). Lets browser
   * tools identify and live-edit the chart from the DOM. Optional; defaults to true.
   * Set `false` to opt out (no attribute, no observer).
   */
  inspect?: boolean;
}

export interface ChartInstance {
  /** Re-render with a new spec (data or config changes). */
  update(spec: ChartSpec): void;
  /** Re-measure the container (or use explicit dims) and redraw. */
  resize(width?: number, height?: number): void;
  /** Tear down DOM, observers, and listeners. */
  destroy(): void;
  /** The currently rendered spec. */
  readonly spec: ChartSpec;
  /** The mounted surface (advanced/imperative use). */
  readonly surface: Surface;
  /**
   * Machine-readable diagnostics from the most recent render: mark count,
   * clipped axis labels, legend overflow, low-contrast colors, degenerate axes,
   * and out-of-bounds marks. Lets an agent verify the chart "looks right"
   * without vision. Computed purely from the resolved model, so it works
   * identically in the browser and headless.
   */
  report(): RenderReport;
  /** The selection bus this chart is bound to (advanced/linking use). */
  readonly store: SelectionStore;
  /** Read a param's current value, or a snapshot of all params when omitted. */
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  /** Set a param's value (drives highlight/filter across linked visuals). */
  setSelection(name: string, value: SelectionValue | null): void;
  /** Clear one param, or every param when `name` is omitted. */
  clearSelection(name?: string): void;
  /** Subscribe to selection changes; returns an unsubscribe function. */
  on(event: 'selectionchange', listener: SelectionChangeListener): () => void;
  /** Remove a previously-registered selection listener. */
  off(event: 'selectionchange', listener: SelectionChangeListener): void;
}

declare global {
  var __GRAPHEIN_READY: number | undefined;
  // Global kill-switch for entrance animations (screenshot/automation harnesses).
  var __GRAPHEIN_DISABLE_ANIM: boolean | undefined;
}

/** Chart kinds whose data marks are painted to the `marks` canvas and can cross-fade on update. */
const CANVAS_MARK_TYPES = chartTypesWhere((definition) => definition.paintsMarks);

/** Value charts whose number rolls up from 0 on entrance (kpi). */
const COUNT_UP_TYPES = chartTypesWhere((definition) => definition.entrance === 'countUp');

/** Radial charts whose wedges/needle sweep in on entrance (pie/gauge). */
const SWEEP_TYPES = chartTypesWhere((definition) => definition.entrance === 'sweep');

/** Stable empty-data sentinel so the no-data path keeps a single reference. */
const EMPTY_DATA: Datum[] = [];

interface LegendSelectionConfig {
  param: string;
  field: string;
}

function legendConfigFor(model: CartesianModel): LegendSelectionConfig | null {
  const legend = model.spec.legend;
  if (!(typeof legend === 'object' && legend.interactive === true)) return null;
  const field = model.seriesField;
  if (!field || !model.legendHits?.length) return null;
  return { param: legend.param ?? field, field };
}

function visibleLegendKeys(value: SelectionValue | null, field: string): Set<string> | null {
  if (!value || value.kind !== 'set' || value.field !== field) return null;
  return new Set(value.values.map((v) => toKey(v)));
}

function applyLegendVisibility(model: CartesianModel, store: SelectionStore): LegendSelectionConfig | null {
  const cfg = legendConfigFor(model);
  if (!cfg) return null;
  const visible = visibleLegendKeys(store.get(cfg.param), cfg.field);
  if (!visible) return cfg;
  model.series = model.series.filter((s) => visible.has(toKey(s.value)));
  return cfg;
}

function publishLegendToggle(
  store: SelectionStore,
  cfg: LegendSelectionConfig,
  allHits: readonly LegendHitRegion[],
  hit: LegendHitRegion,
  isolate: boolean,
): void {
  const all = allHits.map((h) => h.value);
  const allKeys = all.map((v) => toKey(v));
  const hitKey = toKey(hit.value);
  const current = visibleLegendKeys(store.get(cfg.param), cfg.field);
  const visible = current ? new Set(current) : new Set(allKeys);

  if (isolate) {
    if (visible.size === 1 && visible.has(hitKey)) {
      store.set(cfg.param, null);
      return;
    }
    visible.clear();
    visible.add(hitKey);
  } else if (visible.has(hitKey)) {
    visible.delete(hitKey);
  } else {
    visible.add(hitKey);
  }

  if (visible.size === 0 || visible.size === allKeys.length) {
    store.set(cfg.param, null);
    return;
  }
  store.set(cfg.param, {
    kind: 'set',
    field: cfg.field,
    values: all.filter((v) => visible.has(toKey(v))),
  });
}

function specLegendParam(spec: ChartSpec): string | null {
  const legend = spec.legend;
  if (!(typeof legend === 'object' && legend.interactive === true)) return null;
  if (legend.param) return legend.param;
  const enc = (spec as { encoding?: { series?: { field?: string }; color?: { field?: string } } }).encoding;
  return enc?.series?.field ?? enc?.color?.field ?? null;
}

function seriesFieldIdentity(spec: CartesianChartSpec, data: Datum[]): string | undefined {
  if (spec.encoding.series?.field) return spec.encoding.series.field;
  const color = spec.encoding.color;
  if (!color?.field) return undefined;
  const type = color.type ?? (data.length ? inferType(data, color.field) : 'nominal');
  return type === 'quantitative' ? undefined : color.field;
}

function resolveContainer(target: HTMLElement | string): HTMLElement {
  if (typeof target === 'string') {
    const el = document.querySelector(target);
    if (!el) throw new Error(`Graphein: no element matches selector "${target}"`);
    return el as HTMLElement;
  }
  return target;
}

function resolveSize(container: HTMLElement, spec: ChartSpec): Size {
  const d = spec.dimensions;
  const content = measureContentSize(container);
  const width = d?.width ?? (container.clientWidth > 0 ? content.width : 640);
  const height = d?.height ?? (container.clientHeight > 0 ? content.height : 400);
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

/** Resolve the theme, swapping in the handwriting font when sketching with text. */
function resolveSketchTokens(spec: ChartSpec): ThemeTokens {
  const tokens = resolveTheme(spec.theme);
  const sketch = resolveSketch(spec);
  return sketch?.font ? withSketchFont(tokens) : tokens;
}

function signalReady(surface: Surface): void {
  surface.root.setAttribute('data-graphein-ready', 'true');
  globalThis.__GRAPHEIN_READY = (globalThis.__GRAPHEIN_READY ?? 0) + 1;
}

function paintBackground(surface: Surface, tokens: ThemeTokens, override?: string): void {
  const bg = override ?? tokens.color.background;
  surface.root.style.background = bg;
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, surface.width, surface.height);
  ctx.restore();
}

export function render(
  target: HTMLElement | string,
  spec: ChartSpec,
  options?: RenderOptions,
): ChartInstance {
  const container = resolveContainer(target);
  const surface = new Surface(container);

  let currentSpec = spec;
  let observer: ResizeObserver | undefined;
  let interaction: InteractionController | undefined;
  let entrance: AnimationHandle | undefined;
  let updateTransition: AnimationHandle | undefined;
  // The nested chart instance backing the debug view's live preview (when
  // spec.debug is set). Destroyed and recreated on every draw() so it never
  // leaks observers/rAF when the overlay is cleared.
  let preview: ChartInstance | undefined;
  // The value the most recent draw() resolved for a single-value visual
  // (kpi/gauge), so a later data update() can tween the number/needle from
  // it to the new value instead of snapping. Null for non-value visuals.
  let lastValue: number | null = null;
  // Parallel to lastValue for the gauge comparison arc, so a data update() tweens
  // the "prior period" arc from its previous value like the main value arc.
  let lastCompare: number | null = null;
  // Parallel to lastValue for a kpi sparkline, so a data update() can morph the
  // trend line from its previous shape into the new one (see morphSparkline).
  let lastSparkline: number[] | null = null;
  let destroyed = false;
  // The size we last actually drew at. The resize observer redraws only when the
  // container's measured size diverges from this, so a resize that lands between
  // render() and the observer's first delivery (e.g. a dashboard that mounts a
  // view and then reflows its grid) is honored instead of dropped.
  let lastDrawnW = -1;
  let lastDrawnH = -1;
  // Set when a draw measured text while a web font was still loading. We listen
  // for the font once and redraw so the final layout uses real metrics.
  let fontRefreshArmed = false;
  // Set when the font settles mid-entrance: we defer the corrective redraw until
  // the entrance finishes so the animation isn't cut short by a snap.
  let pendingFontRefresh = false;
  // One-shot guard so the lazy sketch-font load only ever arms a single redraw.
  let sketchFontArmed = false;
  // The diagnostics from the most recent draw(), exposed via instance.report().
  let lastReport: RenderReport | null = null;
  let refreshReport: (() => RenderReport) | undefined;
  let frameController: AbortController | undefined;
  let lastDpr = -1;
  let dprQuery: MediaQueryList | undefined;
  let dprQueryListener: (() => void) | undefined;
  let pendingSelectionRedraw = false;
  let selectionRedrawQueued = false;
  // Palette history retains keys only; cross-filters never reseed it from a subset.
  let retainedSeriesField: string | undefined;
  let retainedColorKeys: string[] = [];

  // Memoize the transform pipeline so resize/redraw don't recompute it. Keyed on
  // the (immutable) spec.data and spec.transform references, so a new spec passed
  // to update() naturally refreshes the cache.
  let txSrc: Datum[] | undefined;
  let txDef: unknown;
  let txOut: Datum[] = [];
  const effectiveData = (): Datum[] => {
    const src = currentSpec.data ?? EMPTY_DATA;
    const tx = currentSpec.transform;
    if (!tx || tx.length === 0) return src;
    if (txSrc === src && txDef === tx) return txOut;
    txSrc = src;
    txDef = tx;
    txOut = applyTransforms(tx, src);
    return txOut;
  };
  const invalidateTransforms = (): void => {
    txSrc = undefined;
    txDef = undefined;
    txOut = [];
  };

  // Selection bus: shared (linked charts) or private to this instance. Seed any
  // initial param values that aren't already present so a shared store wins.
  const store = options?.store ?? createSelectionStore();
  for (const param of currentSpec.params ?? []) {
    if (param.value !== undefined && store.get(param.name) == null) {
      store.set(param.name, param.value ?? null);
    }
  }
  const hostListeners = new Set<SelectionChangeListener>();

  class ChartRuntime {
    beginFrame(animateEntrance: boolean) {
      frameController?.abort('redraw');
      frameController = new AbortController();
      const frameSignal = frameController.signal;
      entrance?.cancel();
      entrance = undefined;
      updateTransition?.cancel();
      updateTransition = undefined;
      preview?.destroy();
      preview = undefined;

      const tokens = resolveSketchTokens(currentSpec);
      const size = resolveSize(container, currentSpec);
      lastDrawnW = size.width;
      lastDrawnH = size.height;
      lastDpr = getDevicePixelRatio();
      surface.resize(size.width, size.height, lastDpr);
      surface.root.removeAttribute('data-graphein-ready');
      surface.root.style.opacity = '';
      surface.root.style.transform = '';
      surface.clear();
      paintBackground(surface, tokens, currentSpec.background);

      const anim = resolveEntrance(currentSpec.animation, {
        reducedMotion: prefersReducedMotion(),
        disabled: !animateEntrance || options?.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
      });
      return { tokens, size, anim, frameSignal };
    }

    prepareData(tokens: ThemeTokens, size: Size) {
      const filterValues = resolveFilterValues(currentSpec.filter, store);
      const baseData = effectiveData();
      const type = currentSpec.type;
      let colorDomain: readonly string[] | undefined;
      if (CARTESIAN_TYPES.has(type)) {
        const sourceSpec = { ...currentSpec, data: baseData } as CartesianChartSpec;
        const field = seriesFieldIdentity(sourceSpec, baseData);
        if (field !== retainedSeriesField) retainedColorKeys = [];
        retainedSeriesField = field;
        retainedColorKeys = seriesColorDomain(sourceSpec, retainedColorKeys);
        colorDomain = retainedColorKeys;
      } else {
        retainedSeriesField = undefined;
        retainedColorKeys = [];
      }
      const filtered = filterValues.length ? filterRows(baseData, filterValues) : baseData;
      surface.evidence.reset(size, filtered.length, currentSpec.background ?? tokens.color.background);
      const effectiveSpec =
        filtered === (currentSpec.data ?? EMPTY_DATA)
          ? currentSpec
          : ({ ...currentSpec, data: filtered } as ChartSpec);
      const emphasis = resolveEmphasis(currentSpec.highlight, store, DIM_ALPHA);
      const ownParam = currentSpec.params?.[0];
      return { baseData, type, colorDomain, filtered, effectiveSpec, emphasis, ownParam };
    }
  }

  const runtime = new ChartRuntime();

  const draw = (
    animateEntrance: boolean,
    valueTweenFrom?: number,
    compareTweenFrom?: number,
    sparklineTweenFrom?: number[],
  ): void => {
    const { tokens, size, anim, frameSignal } = runtime.beginFrame(animateEntrance);
    const { baseData, type, colorDomain, filtered, effectiveSpec, emphasis, ownParam } = runtime.prepareData(tokens, size);

    let interactionModel: InteractionModel | null = null;
    let reportModel: CartesianModel | undefined;
    let facetRpt: RenderReport | undefined;
    let debugReport: RenderReport | undefined;
    let legendSelect: { cfg: LegendSelectionConfig; hits: LegendHitRegion[] } | null = null;
    // Remember the value a single-value visual resolves this frame (over the
    // possibly cross-filtered rows the renderer actually sees), so a later
    // update() can tween the number/needle from it — see update()'s valueTween.
    if (COUNT_UP_TYPES.has(type) || SWEEP_TYPES.has(type)) {
      lastValue = resolveValueRef((effectiveSpec as { value?: ValueRef }).value, effectiveSpec.data ?? EMPTY_DATA);
      lastCompare = SWEEP_TYPES.has(type)
        ? resolveValueRef((effectiveSpec as { compare?: ValueRef }).compare, effectiveSpec.data ?? EMPTY_DATA)
        : null;
      lastSparkline =
        type === 'kpi' ? kpiSparklineSeries(effectiveSpec as KpiSpec, effectiveSpec.data ?? EMPTY_DATA) : null;
    }
    // Debug view: replace the chart with a diagnostic panel view (live preview +
    // spec + data + validation + report + summary). Opt in with `debug: true`; it
    // short-circuits the normal dispatch like faceting does.
    // Faceting: a trellis grid of comparable panels on one canvas. Static in v1
    // (no per-panel interaction), so it short-circuits the normal dispatch.
    const facetLayout =
      !currentSpec.debug && isFaceted(effectiveSpec) ? buildFacetModels(effectiveSpec, tokens, size, colorDomain) : null;
    if (currentSpec.debug) {
      const result = renderDebugView(surface, effectiveSpec, tokens, size, {
        renderPreview: (host, previewSpec) => render(host, previewSpec, {
          inspect: false,
          get synchronous() { return options?.synchronous; },
        }),
      });
      preview = result.preview ?? undefined;
      debugReport = result.report;
      interactionModel = null;
    } else if (facetLayout) {
      drawFacet(surface, effectiveSpec, facetLayout, tokens);
      facetRpt = facetReport(effectiveSpec, facetLayout, tokens, size);
    } else if (CARTESIAN_TYPES.has(type)) {
      const renderer = cartesianRenderers[type];
      const model = buildCartesianModel(effectiveSpec as CartesianChartSpec, tokens, { ...size, colorDomain });
      const legendCfg = applyLegendVisibility(model, store);
      if (legendCfg && model.legendHits?.length) legendSelect = { cfg: legendCfg, hits: model.legendHits };
      model.emphasis = emphasis;
      reportModel = model;
      // When animating, the marks (and their gridline underlay) are painted by
      // the entrance loop frame-by-frame; otherwise paint them once now.
      if (!anim.enabled) {
        drawAxesUnderlay(surface, model);
        if (renderer) renderer(surface, model);
        drawTrendlines(surface, model);
        drawAnnotations(surface, model);
      }
      drawOverlay(surface, model);
      drawAnnotationLabels(surface, model);
      drawTrendlineLabels(surface, model);
      const overrideInteraction = cartesianInteractionBuilders[type];
      interactionModel = overrideInteraction
        ? (overrideInteraction(model) ?? null)
        : buildCartesianInteraction(model);

      if (anim.enabled && renderer) {
        entrance = runCartesianEntrance(
          surface,
          model,
          renderer,
          tokens,
          currentSpec.background,
          anim,
          finishEntrance,
          chartDefinition(type).entrance === 'grow' ? 'grow' : 'wipe',
        );
      }
    } else {
      const renderer = customRenderers[type];
      if (renderer) {
        const ctx: RenderContext = {
          emphasis,
          store,
          param: ownParam?.name,
          def: ownParam?.select,
          sourceData: baseData,
          framed: options?.frame === true,
          signal: frameSignal,
          requestRedraw: () => {
            if (!destroyed) draw(false);
          },
        };
        interactionModel = renderer(surface, effectiveSpec, tokens, size, ctx) ?? null;
        if (anim.enabled) {
          if (COUNT_UP_TYPES.has(type) || SWEEP_TYPES.has(type)) {
            // Re-run the renderer each frame with an interpolation progress mixed
            // into its context (number roll-up / arc sweep). The final frame is
            // pixel-identical to the static draw above.
            const key = COUNT_UP_TYPES.has(type) ? 'valueProgress' : 'sweepProgress';
            entrance = runCustomRendererProgress(surface, renderer, effectiveSpec, tokens, size, {
              anim,
              onDone: finishEntrance,
              dataLength: filtered.length,
              background: currentSpec.background,
              context: ctx,
              progressKey: key,
            });
          } else {
            entrance = runFadeEntrance(surface, anim, finishEntrance);
          }
        } else if (
          (valueTweenFrom !== undefined || sparklineTweenFrom !== undefined) &&
          (COUNT_UP_TYPES.has(type) || SWEEP_TYPES.has(type))
        ) {
          // Data update() on a value visual: tween the number/needle from the
          // previously-shown value (valueTweenFrom) to the value just drawn above,
          // reusing the entrance count-up/sweep loop. The synchronous draw already
          // painted the final value (so SSR/no-rAF/test reads stay final); the first
          // rAF frame rolls back to ~the old value and animates forward.
          const tween = resolveUpdate(currentSpec.animation, {
            reducedMotion: prefersReducedMotion(),
            disabled: options?.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
          });
          if (tween.enabled) {
            const key = COUNT_UP_TYPES.has(type) ? 'valueProgress' : 'sweepProgress';
            entrance = runCustomRendererProgress(surface, renderer, effectiveSpec, tokens, size, {
              anim: tween,
              onDone: finishEntrance,
              dataLength: filtered.length,
              background: currentSpec.background,
              context: ctx,
              progressKey: key,
              extraContext: {
                valueFrom: valueTweenFrom,
                compareFrom: compareTweenFrom,
                sparklineFrom: sparklineTweenFrom,
              },
            });
          }
        }
      } else {
        drawPlaceholder(surface, tokens, `“${type}” renderer not yet registered`);
        if (anim.enabled) {
          entrance = runFadeEntrance(surface, anim, finishEntrance);
        }
      }
    }

    if (!interaction) interaction = new InteractionController(surface, tokens);
    interaction.setModel(interactionModel, tokens);
    // Wire click/tap selection when this chart defines a param and its model can
    // resolve a pick. Slicers publish via the render context instead.
    if ((ownParam && interactionModel?.pick) || (legendSelect && interactionModel?.legendHits?.length)) {
      const cfg: SelectConfig | null = ownParam ? { store, param: ownParam.name, def: ownParam.select } : null;
      interaction.setSelect({
        onPick: cfg && interactionModel?.pick ? (value) => applyPick(cfg, value) : undefined,
        onLegendToggle: legendSelect
          ? (hit, event) => {
              publishLegendToggle(store, legendSelect!.cfg, legendSelect!.hits, hit, event.shiftKey || event.altKey);
            }
          : undefined,
      });
    } else {
      interaction.setSelect(null);
    }

    applyA11y(surface, currentSpec);
    inspector?.write(currentSpec);

    // Derive the machine-readable render report from the resolved model. Pure
    // (reads the model + theme, never the canvas), so it works headlessly too.
    refreshReport = () => debugReport ?? facetRpt ?? buildRenderReport({
      type,
      spec: currentSpec,
      data: filtered,
      tokens,
      size,
      model: reportModel,
      labels: surface.labels.records,
      suppressedLabels: surface.labels.suppressed,
      evidence: surface.evidence.snapshot(),
    });
    lastReport = refreshReport();

    // Animated entrances signal ready on their final frame; everything else now.
    if (!entrance) signalReady(surface);

    // If text was measured with fallback metrics (web font still loading), arm a
    // one-shot corrective redraw for when the real font arrives.
    armFontRefresh();
    // Sketch charts use a bundled handwriting font that loads lazily; once it's
    // ready, redraw so text is laid out with its real glyph metrics.
    armSketchFont();
    armDprRefresh();
  };

  // Entrance completion: mark ready, then apply any font-load correction that was
  // deferred so it wouldn't interrupt the animation.
  const finishEntrance = (): void => {
    if (refreshReport) lastReport = refreshReport();
    signalReady(surface);
    if (pendingFontRefresh && !destroyed) {
      pendingFontRefresh = false;
      draw(false);
    }
  };

  // Self-healing layout: a chart drawn before its web font loads is measured with
  // fallback metrics. Listen once for the font and redraw with real metrics. If
  // an entrance is mid-flight, defer the redraw to its completion to avoid a snap.
  const armFontRefresh = (): void => {
    if (fontRefreshArmed || !fontsLoading()) return;
    fontRefreshArmed = true;
    onFontsReady(() => {
      fontRefreshArmed = false;
      if (destroyed) return;
      if (entrance) {
        pendingFontRefresh = true;
      } else {
        draw(false);
      }
    });
  };

  // The sketch font is bundled and loads lazily (data URL, no network). When it
  // first becomes available, redraw once so handwriting metrics replace the
  // fallback ones. `ensureSketchFont` resolves `true` only on the load that
  // actually injected it, so this never loops.
  const armSketchFont = (): void => {
    if (sketchFontArmed || !resolveSketch(currentSpec)?.font) return;
    sketchFontArmed = true;
    void ensureSketchFont().then((loaded) => {
      if (loaded && !destroyed) draw(false);
    });
  };

  const clearDprRefresh = (): void => {
    if (!dprQuery || !dprQueryListener) return;
    if (typeof dprQuery.removeEventListener === 'function') {
      dprQuery.removeEventListener('change', dprQueryListener);
    } else {
      dprQuery.removeListener?.(dprQueryListener);
    }
    dprQuery = undefined;
    dprQueryListener = undefined;
  };

  const armDprRefresh = (): void => {
    if (typeof globalThis.matchMedia !== 'function') return;
    clearDprRefresh();
    const query = globalThis.matchMedia(`(resolution: ${lastDpr}dppx)`);
    const listener = () => {
      if (destroyed) return;
      if (getDevicePixelRatio() !== lastDpr) draw(false);
      else armDprRefresh();
    };
    dprQuery = query;
    dprQueryListener = listener;
    if (typeof query.addEventListener === 'function') query.addEventListener('change', listener);
    else query.addListener?.(listener);
  };

  const flushSelectionRedraw = (): void => {
    if (!pendingSelectionRedraw || destroyed) return;
    pendingSelectionRedraw = false;
    selectionRedrawQueued = false;
    draw(false);
  };

  const scheduleSelectionRedraw = (): void => {
    if (destroyed) return;
    pendingSelectionRedraw = true;
    if (options?.synchronous === true) {
      flushSelectionRedraw();
      return;
    }
    if (selectionRedrawQueued) return;
    selectionRedrawQueued = true;
    queueMicrotask(flushSelectionRedraw);
  };

  const autoResize =
    currentSpec.dimensions?.autoResize ??
    (currentSpec.dimensions?.width == null || currentSpec.dimensions?.height == null);

  if (autoResize && typeof ResizeObserver !== 'undefined') {
    // Redraw on container resize, but only when the measured size actually
    // diverges from what we last drew. That skips the redundant delivery the
    // observer fires on observe() (same size as the explicit draw below) while
    // still honoring a resize that lands before the first delivery — e.g. a
    // dashboard that mounts a view and then reflows its grid. (Unconditionally
    // skipping the first delivery dropped that reflow, leaving the chart stuck at
    // its pre-reflow size on any redraw where a font load didn't mask it.)
    // Resizes never animate — they must be instant to avoid jank while dragging.
    observer = new ResizeObserver(() => {
      if (destroyed) return;
      const s = resolveSize(container, currentSpec);
      if (s.width === lastDrawnW && s.height === lastDrawnH && getDevicePixelRatio() === lastDpr) return;
      draw(false);
    });
    observer.observe(container);
  }

  // Apply a new spec: seed params, pick the right transition (marks cross-fade or
  // value/needle tween), then redraw. Shared by the public update() and the DOM
  // inspector's external-edit path.
  const update = (next: ChartSpec): void => {
    if (destroyed) return;
    updateTransition?.cancel();
    updateTransition = undefined;
    pendingSelectionRedraw = false;
    selectionRedrawQueued = false;
    invalidateTransforms();

    // Seed any newly-introduced initial param values from the next spec.
    for (const param of next.params ?? []) {
      if (param.value !== undefined && store.get(param.name) == null) {
        store.set(param.name, param.value ?? null);
      }
    }

    // Decide whether to cross-fade the marks layer: both the outgoing and
    // incoming chart must be canvas-mark kinds, motion must be enabled, and
    // the surface size must be unchanged (a dimension change is a resize, not
    // a data morph — those snap to avoid a stretched bitmap).
    const prevType = currentSpec.type;
    const prevW = surface.width;
    const prevH = surface.height;
    const anim = resolveUpdate(next.animation, {
      reducedMotion: prefersReducedMotion(),
      disabled: options?.synchronous === true || globalThis.__GRAPHEIN_DISABLE_ANIM === true,
    });
    const wantFade =
      anim.enabled && CANVAS_MARK_TYPES.has(prevType) && CANVAS_MARK_TYPES.has(next.type);
    const before = wantFade ? snapshotLayer(surface.marks) : undefined;

    // Value visuals (kpi/gauge) aren't canvas-mark kinds, so instead of a
    // bitmap cross-fade we roll the number / sweep the needle from the value the
    // last draw showed to the new one. Needs the same value type on both sides
    // and a real previous value; draw() gates the actual motion on resolveUpdate
    // (reduced-motion / screenshot kill-switch → snaps).
    const prevValue = lastValue;
    const prevCompare = lastCompare;
    const prevSparkline = lastSparkline;
    const wantValueTween =
      prevType === next.type &&
      (COUNT_UP_TYPES.has(next.type) || SWEEP_TYPES.has(next.type)) &&
      prevValue != null;
    // A KPI can morph its sparkline into the new shape even when the numeric
    // value itself is unavailable (shows "—"), so drive that off the previous
    // series independently of the value roll-up.
    const wantSparklineTween =
      prevType === next.type &&
      next.type === 'kpi' &&
      prevSparkline != null &&
      prevSparkline.length > 0;

    currentSpec = next;
    draw(
      false,
      wantValueTween ? (prevValue ?? undefined) : undefined,
      wantValueTween ? (prevCompare ?? undefined) : undefined,
      wantValueTween || wantSparklineTween ? (prevSparkline ?? undefined) : undefined,
    );

    if (
      before &&
      surface.width === prevW &&
      surface.height === prevH &&
      surface.marks.canvas.width === before.width &&
      surface.marks.canvas.height === before.height
    ) {
      updateTransition = runUpdateCrossfade(surface, before, anim);
    }
  };

  // Two-way DOM inspection: publish the config to `data-graphein-spec` (done in
  // draw() via inspector.write) and re-render when an external tool edits it,
  // merging the edited config with the chart's in-memory data. Edits that fail
  // validation are ignored so a partial edit can't break the live chart.
  const onExternalEdit = (config: Record<string, unknown>): void => {
    if (destroyed) return;
    const merged = { ...config, data: currentSpec.data } as ChartSpec;
    if (validateSpec(merged).errors.length > 0) return;
    update(merged);
  };
  // Publishes the config to the DOM (data-graphein-spec) and re-renders on
  // external edits. Undefined when inspection is disabled (options.inspect:false).
  const inspector =
    options?.inspect === false ? undefined : createInspector(surface.root, { onExternalEdit });

  // React to selection changes: notify host listeners, then redraw if the change
  // touches a param this chart consumes (its highlight or a filter clause).
  const unsubscribe = store.subscribe((name, value) => {
    for (const listener of [...hostListeners]) listener(name, value);
    if (destroyed) return;
    if (dependentParams(currentSpec.highlight, currentSpec.filter).has(name) || specLegendParam(currentSpec) === name) {
      scheduleSelectionRedraw();
    }
  });

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    unsubscribe();
    hostListeners.clear();
    entrance?.cancel();
    updateTransition?.cancel();
    frameController?.abort('destroy');
    frameController = undefined;
    clearDprRefresh();
    observer?.disconnect();
    inspector?.destroy();
    interaction?.destroy();
    try {
      preview?.destroy();
    } finally {
      surface.destroy();
    }
  };

  try {
    draw(true);
  } catch (error) {
    try {
      destroy();
    } catch {
      surface.root.remove();
    }
    throw error;
  }

  return {
    get spec() {
      return currentSpec;
    },
    surface,
    store,
    report(): RenderReport {
      flushSelectionRedraw();
      if (!destroyed) {
        surface.collectEvidence?.();
        if (refreshReport) lastReport = refreshReport();
      }
      // Fall back to a minimal report if called before the first draw settles.
      return (
        lastReport ?? {
          type: currentSpec.type,
          size: resolveSize(container, currentSpec),
          markCount: 0,
          seriesCount: 0,
          colorCount: 0,
          ok: false,
          diagnostics: [{ code: 'render-evidence-incomplete', severity: 'warning',
            message: 'No completed draw evidence is available yet.' }],
          evidence: surface.evidence.snapshot(),
        }
      );
    },
    getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null> {
      flushSelectionRedraw();
      return name === undefined ? store.all() : store.get(name);
    },
    setSelection(name: string, value: SelectionValue | null): void {
      if (destroyed) return;
      store.set(name, value);
    },
    clearSelection(name?: string): void {
      if (destroyed) return;
      store.clear(name);
    },
    on(_event: 'selectionchange', listener: SelectionChangeListener): () => void {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    off(_event: 'selectionchange', listener: SelectionChangeListener): void {
      hostListeners.delete(listener);
    },
    update(next: ChartSpec): void {
      update(next);
    },
    resize(): void {
      if (destroyed) return;
      draw(false);
    },
    destroy,
  };
}

/**
 * Cartesian entrance. Two modes: a left-to-right `wipe` with a brief fade
 * (line/area/scatter/box), or `grow` where the renderer re-runs each frame with
 * an `entranceProgress` so bars rise out of the value baseline. Gridlines + axis
 * baselines stay fully drawn throughout; the final frame is pixel-identical to a
 * static draw.
 */
function runCartesianEntrance(
  surface: Surface,
  model: CartesianModel,
  renderer: CartesianRenderer,
  tokens: ThemeTokens,
  background: string | undefined,
  anim: ResolvedEntrance,
  onDone: () => void,
  mode: 'wipe' | 'grow' = 'wipe',
): AnimationHandle {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const bg = background ?? tokens.color.background;

  const paintFrame = (t: number): void => {
    surface.marks.clear();
    surface.evidence.reset({ width: surface.width, height: surface.height }, model.spec.data?.length ?? 0, bg);
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, surface.width, surface.height);
    ctx.restore();
    drawAxesUnderlay(surface, model);
    if (mode === 'grow') {
      // Marks grow from the baseline; leave the shared model clean afterwards so
      // interaction/report code always sees the fully-drawn state.
      model.entranceProgress = t;
      renderer(surface, model);
      model.entranceProgress = undefined;
      drawTrendlines(surface, model);
      drawAnnotations(surface, model);
      return;
    }
    if (t <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.2 + 0.8 * t);
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width * t, plot.height + 1);
    ctx.clip();
    renderer(surface, model);
    ctx.restore();
    drawTrendlines(surface, model);
    drawAnnotations(surface, model);
  };

  paintFrame(0);
  return animate({
    duration: anim.duration,
    easing: anim.easing,
    onUpdate: paintFrame,
    onComplete: () => {
      paintFrame(1);
      onDone();
    },
  });
}

/**
 * Custom-chart entrance that re-renders the visual each frame with an
 * interpolation progress (0..1) mixed into its RenderContext — the number
 * roll-up (kpi) and arc sweep (pie/gauge). `paint` clears the layers and
 * repaints; the final frame (t=1) is pixel-identical to a static draw.
 *
 * Note we do *not* paint frame 0 synchronously: the caller already rendered the
 * final state, and `animate()` schedules the first frame via rAF (which runs
 * before the browser's first paint, so the roll still starts from ~0 with no
 * flash). This keeps the synchronous DOM — and thus SSR / no-rAF / test reads —
 * showing the final value rather than 0.
 */
function runCustomProgress(
  anim: ResolvedEntrance,
  onDone: () => void,
  paint: (t: number) => void,
): AnimationHandle {
  return animate({
    duration: anim.duration,
    easing: anim.easing,
    onUpdate: paint,
    onComplete: () => {
      paint(1);
      onDone();
    },
  });
}

function runCustomRendererProgress(
  surface: Surface,
  renderer: CustomRenderer,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  options: {
    anim: ResolvedEntrance;
    onDone: () => void;
    dataLength: number;
    background?: string;
    context: RenderContext;
    progressKey: 'valueProgress' | 'sweepProgress';
    extraContext?: Partial<RenderContext>;
  },
): AnimationHandle {
  return runCustomProgress(options.anim, options.onDone, (t) => {
    surface.overlay.replaceChildren();
    surface.marks.clear();
    surface.labels.clear();
    surface.evidence.reset(size, options.dataLength, options.background ?? tokens.color.background);
    paintBackground(surface, tokens, options.background);
    renderer(surface, spec, tokens, size, {
      ...options.context,
      ...options.extraContext,
      [options.progressKey]: t,
    });
  });
}

/**
 * Custom-chart entrance: a compositor-friendly opacity + slight upward rise of
 * the whole surface. Used for charts whose content is already fully painted
 * (pie/heatmap canvas, kpi/table/matrix DOM), so re-running the renderer per
 * frame isn't needed.
 */
function runFadeEntrance(
  surface: Surface,
  anim: ResolvedEntrance,
  onDone: () => void,
): AnimationHandle {
  const root = surface.root;
  const apply = (t: number): void => {
    root.style.opacity = String(t);
    const dy = (1 - t) * 8;
    root.style.transform = dy > 0.02 ? `translateY(${dy.toFixed(2)}px)` : '';
  };

  apply(0);
  return animate({
    duration: anim.duration,
    easing: anim.easing,
    onUpdate: apply,
    onComplete: () => {
      root.style.opacity = '';
      root.style.transform = '';
      onDone();
    },
  });
}

/**
 * Copy a canvas layer's current backing store into a detached canvas so it can
 * be composited later (used to cross-fade the previous frame on update()).
 */
function snapshotLayer(layer: CanvasLayer): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = layer.canvas.width;
  off.height = layer.canvas.height;
  if (off.width > 0 && off.height > 0) {
    const octx = off.getContext('2d');
    octx?.drawImage(layer.canvas, 0, 0);
  }
  return off;
}

/**
 * Update transition: cross-fade the marks layer from the previous frame to the
 * freshly drawn one. The new frame is already live on the canvas when this runs,
 * so we snapshot it and composite `new` under `old` with `old` fading out. The
 * final frame is pixel-identical to the static (instant) draw.
 */
function runUpdateCrossfade(
  surface: Surface,
  before: HTMLCanvasElement,
  anim: ResolvedEntrance,
): AnimationHandle {
  const after = snapshotLayer(surface.marks);
  const ctx = surface.marks.ctx;
  const w = surface.marks.width;
  const h = surface.marks.height;

  const paint = (t: number): void => {
    surface.marks.clear();
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.drawImage(after, 0, 0, w, h);
    if (t < 1) {
      ctx.globalAlpha = 1 - t;
      ctx.drawImage(before, 0, 0, w, h);
    }
    ctx.restore();
  };

  paint(0);
  return animate({
    duration: anim.duration,
    easing: anim.easing,
    onUpdate: paint,
    onComplete: () => paint(1),
  });
}

function drawPlaceholder(surface: Surface, tokens: ThemeTokens, message: string): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.fillStyle = tokens.color.textMuted;
  ctx.font = `${tokens.font.size.base}px ${tokens.font.family}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(message, surface.width / 2, surface.height / 2);
  ctx.restore();
}
