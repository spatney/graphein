/**
 * Headless rendering — paint a chart onto any caller-supplied 2D context
 * (e.g. `@napi-rs/canvas`, `node-canvas`, an `OffscreenCanvas`) with **no DOM**.
 *
 * This is the server-side half of the critique loop: it reuses the exact same
 * model build + mark renderers as the browser, but routes overlay text through
 * the canvas text path (see `render/overlayText.ts`) instead of the HTML overlay.
 * It is dependency-free — the caller owns canvas creation and PNG/SVG encoding,
 * so `graphein` itself stays zero-dependency. The companion `@graphein/node`
 * package wires this to `@napi-rs/canvas`. The path mirrors the browser runtime
 * stages: frame setup, data prep, dispatch, and report collection.
 *
 * Returns the same {@link RenderReport} as `instance.report()`, so an agent can
 * generate → validate → render → critique entirely on the server.
 */

import type { Datum, Rect, Size } from '../types';
import type { ChartSpec } from '../spec/types';
import { resolveSketch } from '../spec/sketch';
import { clickParams } from '../spec/selectionFields';
import { resolveTheme, withSketchFont } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { resetTextMeasurements, withTextMeasurement } from '../render/text';
import { withLocale } from '../format/locale';
import type { BackingStoreEvidence } from '../render/evidence';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec, type CartesianModel } from './cartesian';
import { buildRenderReport, type RenderReport, type DashboardRenderReport, type AnyRenderReport } from './report';
import { drawDebugCanvas } from './debugCanvas';
import { applyLegendVisibility } from './runtimeShared';
import { sharedView } from './viewport';
import { isFaceted, applyFacetState, buildFacetModels, drawFacet, facetReport } from './facet';
import { drawCartesianText, paintCartesianPlot } from './cartesianFrame';
import { renderDashboardToContext } from './dashboardHeadless';
import type { DashboardSpec } from '../spec/dashboard';
import { allCharts } from '../charts';
import { CARTESIAN_TYPES, type ChartSet, type RenderContext } from '../charts/registry';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { resolveEmphasis, DIM_ALPHA } from '../interaction/select';
import { RowPipeline } from './frameRows';
import { summarizeRows } from '../analyze/summarize';

/** A minimal 2D-context target. Pass `interaction` if any renderer needs it. */
export interface HeadlessTarget {
  /** The primary 2D context chart marks + text are painted onto. */
  marks: CanvasRenderingContext2D;
  /** Optional secondary context for hover layers (unused on the static path). */
  interaction?: CanvasRenderingContext2D;
  /** Logical (CSS-pixel) width to draw at. */
  width: number;
  /** Logical (CSS-pixel) height to draw at. */
  height: number;
  /** Visible clip already applied by a composing caller, in this target's coordinates. */
  clip?: Rect;
  /** Shared selection state for composed static views; absent means a private store. */
  store?: SelectionStore;
  /** The part of the x-axis to show, when picturing a chart the reader has zoomed. */
  view?: readonly [number, number];
  /** Optional backing-store evidence supplied by a headless canvas host. */
  backingStore?: BackingStoreEvidence;
  /** The composing host already provides card chrome (same convention as render options). */
  frame?: boolean;
}

interface HeadlessFrame {
  charts: ChartSet;
  type: ChartSpec['type'];
  ctx: CanvasRenderingContext2D;
  size: Size;
  tokens: ReturnType<typeof headlessTokens>;
  surface: Surface;
  bg: string;
  store: SelectionStore;
  /** The spec whose channels read columns that `data` has. */
  spec: ChartSpec;
  /** Whether its values add up to a whole. */
  additive: boolean;
  baseData: Datum[];
  data: Datum[];
  effectiveSpec: ChartSpec;
  colorDomain?: readonly string[];
}

function headlessTokens(spec: ChartSpec) {
  const tokens = resolveTheme(spec.theme);
  const sketch = resolveSketch(spec);
  return sketch?.font ? withSketchFont(tokens) : tokens;
}

/**
 * Paint `spec` onto `target.marks` (in CSS pixels — the caller sets up any
 * device-pixel-ratio scaling on the context beforehand) and return the render
 * report. No animation, no interactivity, no DOM.
 *
 * Supports every chart type: canvas-backed charts paint through the same
 * renderers as the browser, while the DOM-backed kpi, table, matrix, slicers and
 * dashboard paint a static canvas snapshot, so the whole catalog validates
 * server-side.
 */
export function renderToContext(target: HeadlessTarget, spec: DashboardSpec): DashboardRenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec): RenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec | DashboardSpec): AnyRenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec | DashboardSpec): AnyRenderReport {
  if (spec.type === 'dashboard') return renderDashboardToContext(target, spec);
  return renderChartToContext(target, spec, allCharts, drawDebugCanvas);
}

/**
 * {@link renderToContext} for a spec known to be a single chart. Callers that only
 * draw charts use it so that dashboards and the validator stay out of their bundle.
 * Without `drawDebug`, a spec with `debug` on is drawn as the chart it describes.
 */
export function renderChartToContext(target: HeadlessTarget, spec: ChartSpec, charts: ChartSet, drawDebug?: typeof drawDebugCanvas): RenderReport {
  return withLocale(spec.locale, () => withTextMeasurement(() => {
    resetTextMeasurements();
    const frame = prepareHeadlessFrame(target, spec, charts);
    const chart = spec.debug ? { ...frame.effectiveSpec, debug: false } as ChartSpec : frame.effectiveSpec;
    const report = dispatchHeadless(frame, target, frame.spec, chart) ?? buildHeadlessReport(frame, frame.spec);
    if (spec.debug && drawDebug) replaceWithDebug(frame, target, drawDebug);
    return report;
  }, target.marks));
}

function createHeadlessSurface(target: HeadlessTarget, size: Size): Surface {
  return {
    headless: true,
    width: size.width,
    height: size.height,
    dpr: 1,
    marks: { ctx: target.marks },
    interaction: { ctx: target.interaction ?? target.marks },
    labels: new LabelLedger(),
    evidence: new EvidenceLedger(),
  } as unknown as Surface;
}

function prepareHeadlessFrame(target: HeadlessTarget, spec: ChartSpec, charts: ChartSet): HeadlessFrame {
  const size: Size = { width: target.width, height: target.height };
  const tokens = headlessTokens(spec);
  const surface = createHeadlessSurface(target, size);
  const bg = spec.background ?? tokens.color.background;
  paintHeadlessBackground(target.marks, size, bg);
  // The same transforms and filters as the browser data-prep step.
  const store = seedHeadlessStore(target.store ?? createSelectionStore(), spec);
  const { base: baseData, rows: data, spec: drawn, additive } = new RowPipeline().resolve(spec, store);
  const colorDomain = CARTESIAN_TYPES.has(spec.type)
    ? seriesColorDomain({ ...drawn, data: baseData } as CartesianChartSpec)
    : undefined;
  const effectiveSpec = data === drawn.data ? drawn : ({ ...drawn, data } as ChartSpec);
  surface.evidence.reset(size, data.length, bg, target.clip, target.backingStore);
  return { charts, type: spec.type, ctx: target.marks, size, tokens, surface, bg, store, spec: drawn, additive, baseData, data, effectiveSpec, colorDomain };
}

function seedHeadlessStore(store: SelectionStore, spec: ChartSpec): SelectionStore {
  for (const param of spec.params ?? []) {
    if (param.select) store.define?.(param.name, param.select);
    if (param.value !== undefined && store.get(param.name) == null) store.set(param.name, param.value ?? null);
  }
  return store;
}

function paintHeadlessBackground(ctx: CanvasRenderingContext2D, size: Size, bg: string): void {
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.restore();
}

function dispatchHeadless(
  frame: HeadlessFrame,
  target: HeadlessTarget,
  spec: ChartSpec,
  effectiveSpec: ChartSpec,
): RenderReport | undefined {
  if (isFaceted(effectiveSpec)) {
    const report = renderHeadlessFacet(frame, effectiveSpec);
    if (report) return report;
  }
  if (CARTESIAN_TYPES.has(frame.type)) return renderHeadlessCartesian(frame, target, spec, effectiveSpec);
  renderHeadlessCustom(frame, target, spec, effectiveSpec);
  return undefined;
}

/** Paint the plain-text debug view over the chart, which was drawn for its report. */
function replaceWithDebug(frame: HeadlessFrame, target: HeadlessTarget, drawDebug: typeof drawDebugCanvas): void {
  frame.ctx.clearRect(0, 0, frame.size.width, frame.size.height);
  frame.surface.labels.clear();
  frame.surface.evidence.reset(frame.size, frame.data.length, frame.bg, target.clip, target.backingStore);
  paintHeadlessBackground(frame.ctx, frame.size, frame.bg);
  drawDebug(frame.surface, frame.effectiveSpec, frame.tokens, frame.size);
}

function renderHeadlessFacet(frame: HeadlessFrame, effectiveSpec: ChartSpec): RenderReport | undefined {
  const layout = buildFacetModels(effectiveSpec, frame.tokens, frame.size, frame.colorDomain);
  if (!layout) return undefined;
  applyFacetState(layout, resolveEmphasis(effectiveSpec.highlight, frame.store, DIM_ALPHA), frame.store);
  drawFacet(frame.surface, effectiveSpec, layout, frame.tokens, frame.charts);
  return facetReport(effectiveSpec, layout, frame.tokens, frame.size);
}

function renderHeadlessCartesian(frame: HeadlessFrame, target: HeadlessTarget, spec: ChartSpec, effectiveSpec: ChartSpec): RenderReport {
  const model = buildHeadlessCartesianModel(frame, target, spec, effectiveSpec);
  drawHeadlessCartesian(frame, model);
  return buildHeadlessReport(frame, spec, model);
}

function buildHeadlessCartesianModel(
  frame: HeadlessFrame,
  target: HeadlessTarget,
  spec: ChartSpec,
  effectiveSpec: ChartSpec,
): CartesianModel {
  const model = buildCartesianModel(effectiveSpec as CartesianChartSpec, frame.tokens, {
    ...frame.size, colorDomain: frame.colorDomain, view: target.view ?? sharedView(spec, frame.store), source: frame.baseData,
  });
  applyLegendVisibility(model, frame.store);
  model.emphasis = resolveEmphasis(spec.highlight, frame.store, DIM_ALPHA, frame.data);
  return model;
}

function drawHeadlessCartesian(frame: HeadlessFrame, model: CartesianModel): void {
  const renderer = frame.charts.cartesian[frame.type];
  paintCartesianPlot(frame.surface, model, () => renderer?.(frame.surface, model));
  drawCartesianText(frame.surface, model);
}

function renderHeadlessCustom(
  frame: HeadlessFrame,
  target: HeadlessTarget,
  spec: ChartSpec,
  effectiveSpec: ChartSpec,
): void {
  const renderer = frame.charts.custom[frame.type];
  if (!renderer) throw new Error(`Graphein: no renderer registered for chart type "${frame.type}".`);
  renderer(frame.surface, effectiveSpec, frame.tokens, frame.size, makeHeadlessContext(frame, target, spec));
}

function makeHeadlessContext(frame: HeadlessFrame, target: HeadlessTarget, spec: ChartSpec): RenderContext {
  return {
    emphasis: resolveEmphasis(spec.highlight, frame.store, DIM_ALPHA, frame.data),
    store: frame.store,
    params: clickParams(spec),
    sourceData: frame.baseData,
    framed: target.frame === true,
    view: target.view ?? sharedView(spec, frame.store),
    requestRedraw: () => {},
  };
}

function buildHeadlessReport(frame: HeadlessFrame, spec: ChartSpec, model?: CartesianModel): RenderReport {
  return buildRenderReport({
    type: frame.type,
    spec,
    data: frame.data,
    tokens: frame.tokens,
    size: frame.size,
    model,
    labels: frame.surface.labels.records,
    suppressedLabels: frame.surface.labels.suppressed,
    evidence: frame.surface.evidence.snapshot(),
    summary: summarizeRows(spec, frame.data, frame.additive),
  });
}
