/**
 * Headless rendering — paint a chart onto any caller-supplied 2D context
 * (e.g. `@napi-rs/canvas`, `node-canvas`, an `OffscreenCanvas`) with **no DOM**.
 *
 * This is the server-side half of the critique loop: it reuses the exact same
 * model build + mark renderers as the browser, but routes overlay text through
 * the canvas text path (see `render/overlayText.ts`) instead of the HTML overlay.
 * It is dependency-free — the caller owns canvas creation and PNG/SVG encoding,
 * so `graphein` itself stays zero-dependency. The companion `@graphein/node`
 * package wires this to `@napi-rs/canvas`.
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
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec } from './cartesian';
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
  /** The composing host already provides card chrome (same convention as render options). */
  frame?: boolean;
}

/**
 * `dashboard` composes its child views onto the canvas itself (see
 * {@link renderDashboardToContext}); every other kind paints through the cartesian
 * or custom renderers, so no chart type is DOM-only on the headless path anymore.
 */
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
 * Supports every canvas-backed chart: line, area, bar, scatter, box, pie,
 * heatmap, sankey, choropleth, combo, histogram, funnel — plus the (formerly
 * DOM-only) kpi, table, matrix, slicers and dashboard, which now paint a static
 * canvas snapshot so the whole catalog validates server-side.
 */
export function renderToContext(target: HeadlessTarget, spec: DashboardSpec): DashboardRenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec): RenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec | DashboardSpec): AnyRenderReport;
export function renderToContext(target: HeadlessTarget, spec: ChartSpec | DashboardSpec): AnyRenderReport {
  if (spec.type === 'dashboard') return renderDashboardToContext(target, spec);
  const type = spec.type;

  const ctx = target.marks;
  const size: Size = { width: target.width, height: target.height };
  const tokens = headlessTokens(spec);

  const surface = {
    headless: true,
    width: size.width,
    height: size.height,
    dpr: 1,
    marks: { ctx },
    interaction: { ctx: target.interaction ?? ctx },
    labels: new LabelLedger(),
    evidence: new EvidenceLedger(),
  } as unknown as Surface;

  // Background.
  const bg = spec.background ?? tokens.color.background;
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.restore();

  // Apply declarative transforms (same as the browser data-prep step).
  const src: Datum[] = spec.data ?? [];
  const baseData: Datum[] = spec.transform?.length ? applyTransforms(spec.transform, src) : src;
  const colorDomain = CARTESIAN_TYPES.has(type)
    ? seriesColorDomain({ ...spec, data: baseData } as CartesianChartSpec)
    : undefined;
  const store = target.store ?? createSelectionStore();
  for (const param of spec.params ?? []) {
    if (param.value !== undefined && store.get(param.name) == null) store.set(param.name, param.value ?? null);
  }
  const filters = resolveFilterValues(spec.filter, store);
  const data = filters.length ? filterRows(baseData, filters) : baseData;
  const effectiveSpec = data === src ? spec : ({ ...spec, data } as ChartSpec);
  surface.evidence.reset(size, data.length, bg, target.clip);

  // Debug view: no DOM headless, so paint a plain-text dump (type + validation
  // summary + spec JSON). The report still describes the underlying chart.
  if (spec.debug) {
    const debugSpec = { ...effectiveSpec, debug: false } as ChartSpec;
    let debugReportModel;
    let debugReport: RenderReport;
    if (isFaceted(debugSpec)) {
      const layout = buildFacetModels(debugSpec, tokens, size, colorDomain);
      if (layout) {
        drawFacet(surface, debugSpec, layout, tokens);
        debugReport = facetReport(debugSpec, layout, tokens, size);
      } else {
        debugReport = buildRenderReport({ type, spec, data, tokens, size });
      }
    } else if (CARTESIAN_TYPES.has(type)) {
      const renderer = cartesianRenderers[type];
      const model = buildCartesianModel(debugSpec as CartesianChartSpec, tokens, { ...size, colorDomain });
      model.emphasis = resolveEmphasis(spec.highlight, store, DIM_ALPHA);
      debugReportModel = model;
      drawAxesUnderlay(surface, model);
      if (renderer) renderer(surface, model);
      drawTrendlines(surface, model);
      drawAnnotations(surface, model);
      drawOverlay(surface, model);
      drawAnnotationLabels(surface, model);
      drawTrendlineLabels(surface, model);
      debugReport = buildRenderReport({
        type,
        spec,
        data,
        tokens,
        size,
        model: debugReportModel,
        labels: surface.labels.records,
        suppressedLabels: surface.labels.suppressed,
        evidence: surface.evidence.snapshot(),
      });
    } else {
      const renderer = customRenderers[type];
      if (!renderer) {
        throw new Error(`Graphein: no renderer registered for chart type "${type}".`);
      }
      renderer(surface, debugSpec, tokens, size, {
        emphasis: resolveEmphasis(spec.highlight, store, DIM_ALPHA),
        store,
        param: spec.params?.[0]?.name,
        def: spec.params?.[0]?.select,
        sourceData: baseData,
        framed: target.frame === true,
        requestRedraw: () => {},
      });
      debugReport = buildRenderReport({
        type,
        spec,
        data,
        tokens,
        size,
        labels: surface.labels.records,
        suppressedLabels: surface.labels.suppressed,
        evidence: surface.evidence.snapshot(),
      });
    }
    ctx.clearRect(0, 0, size.width, size.height);
    surface.labels.clear();
    surface.evidence.reset(size, data.length, bg, target.clip);
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.restore();
    drawDebugCanvas(surface, effectiveSpec, tokens, size);
    return debugReport;
  }

  // Faceting: a trellis grid of comparable panels on one canvas.
  if (isFaceted(effectiveSpec)) {
    const layout = buildFacetModels(effectiveSpec, tokens, size, colorDomain);
    if (layout) {
      drawFacet(surface, effectiveSpec, layout, tokens);
      return facetReport(effectiveSpec, layout, tokens, size);
    }
  }

  let reportModel;
  if (CARTESIAN_TYPES.has(type)) {
    const renderer = cartesianRenderers[type];
    const model = buildCartesianModel(effectiveSpec as CartesianChartSpec, tokens, { ...size, colorDomain });
    model.emphasis = resolveEmphasis(spec.highlight, store, DIM_ALPHA);
    reportModel = model;
    drawAxesUnderlay(surface, model);
    if (renderer) renderer(surface, model);
    drawTrendlines(surface, model);
    drawAnnotations(surface, model);
    drawOverlay(surface, model);
    drawAnnotationLabels(surface, model);
    drawTrendlineLabels(surface, model);
  } else {
    const renderer = customRenderers[type];
    if (!renderer) {
      throw new Error(`Graphein: no renderer registered for chart type "${type}".`);
    }
    // No signal: headless rendering has no DOM frame lifecycle or destroy hook.
    const rctx: RenderContext = {
      emphasis: resolveEmphasis(spec.highlight, store, DIM_ALPHA),
      store,
      param: spec.params?.[0]?.name,
      def: spec.params?.[0]?.select,
      sourceData: baseData,
      framed: target.frame === true,
      requestRedraw: () => {},
    };
    renderer(surface, effectiveSpec, tokens, size, rctx);
  }

  return buildRenderReport({
    type,
    spec,
    data,
    tokens,
    size,
    model: reportModel,
    labels: surface.labels.records,
    suppressedLabels: surface.labels.suppressed,
    evidence: surface.evidence.snapshot(),
  });
}
