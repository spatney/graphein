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
import { applyTransforms } from '../spec/transform';
import { resolveTheme, withSketchFont } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import type { BackingStoreEvidence } from '../render/evidence';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec, type CartesianModel } from './cartesian';
import { buildRenderReport, type RenderReport, type DashboardRenderReport, type AnyRenderReport } from './report';
import { drawDebugCanvas } from './debug';
import { isFaceted, buildFacetModels, drawFacet, facetReport } from './facet';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { renderDashboardToContext } from './dashboardHeadless';
import type { DashboardSpec } from '../spec/dashboard';
import {
  CARTESIAN_TYPES,
  cartesianRenderers,
  customRenderers,
  drawAnnotations,
  drawAnnotationLabels,
  drawTrendlines,
  drawTrendlineLabels,
  type RenderContext,
} from '../charts';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { resolveFilterValues, resolveEmphasis, DIM_ALPHA } from '../interaction/select';
import { filterRows } from '../interaction/predicate';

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
  /** Optional backing-store evidence supplied by a headless canvas host. */
  backingStore?: BackingStoreEvidence;
  /** The composing host already provides card chrome (same convention as render options). */
  frame?: boolean;
}

interface HeadlessFrame {
  type: ChartSpec['type'];
  ctx: CanvasRenderingContext2D;
  size: Size;
  tokens: ReturnType<typeof headlessTokens>;
  surface: Surface;
  bg: string;
  store: SelectionStore;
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
  return renderHeadlessChart(target, spec);
}

function renderHeadlessChart(target: HeadlessTarget, spec: ChartSpec): RenderReport {
  const frame = prepareHeadlessFrame(target, spec);
  if (spec.debug) return renderHeadlessDebug(frame, target, spec);
  return dispatchHeadless(frame, target, spec, frame.effectiveSpec) ?? buildHeadlessReport(frame, spec);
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

function prepareHeadlessFrame(target: HeadlessTarget, spec: ChartSpec): HeadlessFrame {
  const size: Size = { width: target.width, height: target.height };
  const tokens = headlessTokens(spec);
  const surface = createHeadlessSurface(target, size);
  const bg = spec.background ?? tokens.color.background;
  paintHeadlessBackground(target.marks, size, bg);
  // Apply declarative transforms (same as the browser data-prep step), then any
  // shared selection filters before model construction.
  const src: Datum[] = spec.data ?? [];
  const baseData = spec.transform?.length ? applyTransforms(spec.transform, src) : src;
  const colorDomain = CARTESIAN_TYPES.has(spec.type)
    ? seriesColorDomain({ ...spec, data: baseData } as CartesianChartSpec)
    : undefined;
  const store = seedHeadlessStore(target.store ?? createSelectionStore(), spec);
  const filters = resolveFilterValues(spec.filter, store);
  const data = filters.length ? filterRows(baseData, filters) : baseData;
  const effectiveSpec = data === src ? spec : ({ ...spec, data } as ChartSpec);
  surface.evidence.reset(size, data.length, bg, target.clip, target.backingStore);
  return { type: spec.type, ctx: target.marks, size, tokens, surface, bg, store, baseData, data, effectiveSpec, colorDomain };
}

function seedHeadlessStore(store: SelectionStore, spec: ChartSpec): SelectionStore {
  for (const param of spec.params ?? []) {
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
  if (CARTESIAN_TYPES.has(frame.type)) return renderHeadlessCartesian(frame, spec, effectiveSpec);
  renderHeadlessCustom(frame, target, spec, effectiveSpec);
  return undefined;
}

function renderHeadlessDebug(frame: HeadlessFrame, target: HeadlessTarget, spec: ChartSpec): RenderReport {
  // Debug view has no DOM headless, so paint a plain-text dump after first
  // computing the real underlying chart report from the same staged dispatcher.
  const debugSpec = { ...frame.effectiveSpec, debug: false } as ChartSpec;
  const report = dispatchHeadless(frame, target, spec, debugSpec) ?? buildHeadlessReport(frame, spec);
  frame.ctx.clearRect(0, 0, frame.size.width, frame.size.height);
  frame.surface.labels.clear();
  frame.surface.evidence.reset(frame.size, frame.data.length, frame.bg, target.clip, target.backingStore);
  paintHeadlessBackground(frame.ctx, frame.size, frame.bg);
  drawDebugCanvas(frame.surface, frame.effectiveSpec, frame.tokens, frame.size);
  return report;
}

function renderHeadlessFacet(frame: HeadlessFrame, effectiveSpec: ChartSpec): RenderReport | undefined {
  const layout = buildFacetModels(effectiveSpec, frame.tokens, frame.size, frame.colorDomain);
  if (!layout) return undefined;
  drawFacet(frame.surface, effectiveSpec, layout, frame.tokens);
  return facetReport(effectiveSpec, layout, frame.tokens, frame.size);
}

function renderHeadlessCartesian(frame: HeadlessFrame, spec: ChartSpec, effectiveSpec: ChartSpec): RenderReport {
  const model = buildHeadlessCartesianModel(frame, spec, effectiveSpec);
  drawHeadlessCartesian(frame, model);
  return buildHeadlessReport(frame, spec, model);
}

function buildHeadlessCartesianModel(frame: HeadlessFrame, spec: ChartSpec, effectiveSpec: ChartSpec): CartesianModel {
  const model = buildCartesianModel(effectiveSpec as CartesianChartSpec, frame.tokens, {
    ...frame.size, colorDomain: frame.colorDomain,
  });
  model.emphasis = resolveEmphasis(spec.highlight, frame.store, DIM_ALPHA);
  return model;
}

function drawHeadlessCartesian(frame: HeadlessFrame, model: CartesianModel): void {
  const renderer = cartesianRenderers[frame.type];
  drawAxesUnderlay(frame.surface, model);
  if (renderer) renderer(frame.surface, model);
  drawTrendlines(frame.surface, model);
  drawAnnotations(frame.surface, model);
  drawOverlay(frame.surface, model);
  drawAnnotationLabels(frame.surface, model);
  drawTrendlineLabels(frame.surface, model);
}

function renderHeadlessCustom(
  frame: HeadlessFrame,
  target: HeadlessTarget,
  spec: ChartSpec,
  effectiveSpec: ChartSpec,
): void {
  const renderer = customRenderers[frame.type];
  if (!renderer) throw new Error(`Graphein: no renderer registered for chart type "${frame.type}".`);
  renderer(frame.surface, effectiveSpec, frame.tokens, frame.size, makeHeadlessContext(frame, target, spec));
}

function makeHeadlessContext(frame: HeadlessFrame, target: HeadlessTarget, spec: ChartSpec): RenderContext {
  return {
    emphasis: resolveEmphasis(spec.highlight, frame.store, DIM_ALPHA),
    store: frame.store,
    param: spec.params?.[0]?.name,
    def: spec.params?.[0]?.select,
    sourceData: frame.baseData,
    framed: target.frame === true,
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
  });
}
