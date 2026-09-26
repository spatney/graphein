/**
 * Faceting / small multiples.
 *
 * A faceted chart splits into a trellis grid of panels — one per distinct value
 * of a field — all sharing identical x/y/color scales so the panels are directly
 * comparable. Each panel is a full {@link CartesianModel} laid out into its grid
 * cell (via the frame's origin offset), drawn with the very same cartesian
 * pipeline (underlay → marks → trendline → annotations → overlay) on a single
 * canvas. That means faceting works identically headless, preserving the
 * critique-loop moat.
 *
 * The shared scales are derived from a *reference model* built over the full
 * dataset: its domains and color map ARE the shared state every panel reuses, so
 * a series keeps its color and position in every panel even when a panel's subset
 * is missing some categories or series.
 */

import type { Datum, Size } from '../types';
import type { ChartSpec, FacetConfig } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import type { ThemeTokens } from '../theme';
import type { Surface } from '../render/surface';
import { accessor } from '../util/data';
import {
  computeFrame,
  type Frame,
  type FrameInput,
  type LegendItem,
  type PositionedLegendItem,
  type TitleInput,
} from '../layout';
import {
  buildCartesianModel,
  type CartesianChartSpec,
  type CartesianModel,
  type SharedScales,
} from './cartesian';
import {
  buildRenderReport,
  mergeRenderEvidence,
  type RenderDiagnostic,
  type RenderReport,
  type ReportSeverity,
} from './report';
import { EvidenceLedger, type RenderEvidence } from '../render/evidence';
import { LabelLedger, type LabelRecord, type SuppressedLabel } from '../render/labelLedger';
import { drawAxesUnderlay, drawOverlay, drawTitle, drawLegend } from '../axes';
import {
  cartesianRenderers,
  drawAnnotations,
  drawAnnotationLabels,
  drawTrendlines,
  drawTrendlineLabels,
} from '../charts';

/** Cartesian chart kinds that can be split into a facet grid. */
export const FACETABLE_TYPES = chartTypesWhere((definition) => definition.facetable);

const FACET_GAP = 16;
const FACET_PADDING = { top: 0, right: 0, bottom: 0, left: 0 };
const SEVERITY_RANK: Record<ReportSeverity, number> = { error: 0, warning: 1, info: 2 };

/** One panel of a facet grid: its facet value plus the resolved model. */
export interface FacetPanel {
  value: string;
  model: CartesianModel;
  report?: RenderReport;
  compactAxes?: Array<'x' | 'y'>;
}

/** The resolved layout of a faceted chart — the header frame plus panel models. */
export interface FacetLayout {
  field: string;
  columns: number;
  rows: number;
  /** Outer frame: reserves the overall title + shared legend; its plot is the grid region. */
  outerFrame: Frame;
  panels: FacetPanel[];
  /** Positioned shared legend items (multi-series only). */
  legendItems?: PositionedLegendItem[];
  legendCount?: number;
  /** A representative panel model (panels[0]) for token/legend draw. */
  repModel: CartesianModel;
  labels?: LabelRecord[];
  suppressedLabels?: SuppressedLabel[];
  evidence?: RenderEvidence;
}

/** True when `spec` declares a usable facet on a facet-eligible cartesian type. */
export function isFaceted(spec: ChartSpec): boolean {
  const facet = (spec as { facet?: FacetConfig }).facet;
  return (
    !!facet &&
    typeof facet.field === 'string' &&
    facet.field !== '' &&
    FACETABLE_TYPES.has(spec.type)
  );
}

function facetKey(v: unknown): string {
  return v == null ? '' : String(v);
}

/** Distinct facet values in render order. */
function facetValues(
  data: Datum[],
  field: string,
  sort: 'ascending' | 'descending' | 'none',
): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const read = accessor(field);
  for (const row of data) {
    const key = facetKey(read(row));
    if (!seen.has(key)) {
      seen.add(key);
      order.push(key);
    }
  }
  if (sort === 'none') return order;
  const numeric = order.length > 0 && order.every((s) => s !== '' && Number.isFinite(Number(s)));
  const sorted = [...order].sort((a, b) =>
    numeric ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0,
  );
  if (sort === 'descending') sorted.reverse();
  return sorted;
}

/** Default column count ≈ √n, capped so columns never get unreadably thin. */
function autoColumns(n: number): number {
  return Math.min(6, Math.max(1, Math.ceil(Math.sqrt(n))));
}

function legendSymbol(type: string): 'square' | 'line' | 'circle' {
  return type === 'scatter' ? 'circle' : type === 'line' ? 'line' : 'square';
}

function titleInput(title: ChartSpec['title']): TitleInput | undefined {
  if (!title) return undefined;
  return typeof title === 'string' ? { text: title } : (title as TitleInput);
}

/** Build a panel sub-spec: the facet value as the panel title, no legend, no axis titles. */
function panelSpec(spec: ChartSpec, data: Datum[], value: string): CartesianChartSpec {
  const base = spec as unknown as Record<string, unknown>;
  const enc = (base.encoding ?? {}) as Record<string, { title?: string } | undefined>;
  const sub: Record<string, unknown> = {
    ...base,
    facet: undefined,
    transform: undefined,
    data,
    title: value,
    legend: false,
    encoding: {
      ...enc,
      x: enc.x ? { ...enc.x, title: undefined } : enc.x,
      y: enc.y ? { ...enc.y, title: undefined } : enc.y,
    },
  };
  const axes = base.axes as { x?: object; y?: object } | undefined;
  if (axes) {
    sub.axes = {
      ...axes,
      x: axes.x ? { ...axes.x, title: undefined } : axes.x,
      y: axes.y ? { ...axes.y, title: undefined } : axes.y,
    };
  }
  return sub as unknown as CartesianChartSpec;
}

function facetSubsets(data: Datum[], field: string, values: readonly string[]): Map<string, Datum[]> {
  const subsets = new Map<string, Datum[]>();
  const readFacet = accessor(field);
  for (const v of values) subsets.set(v, []);
  for (const row of data) subsets.get(facetKey(readFacet(row)))?.push(row);
  return subsets;
}

function sharedFacetScales(
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  colorDomain?: readonly string[],
): { refModel: CartesianModel; shared: SharedScales } {
  // Reference model over the FULL dataset → its scales/colors are the shared
  // state every panel reuses, so the panels stay directly comparable.
  const refSpec = { ...(spec as object), facet: undefined } as CartesianChartSpec;
  const refModel = buildCartesianModel(refSpec, tokens, { ...size, colorDomain });
  return {
    refModel,
    shared: {
      categories: refModel.x.categories ? [...refModel.x.categories] : undefined,
      xDomain: refModel.x.continuous
        ? [refModel.x.continuous.domain[0], refModel.x.continuous.domain[1]]
        : undefined,
      yDomain: [refModel.y.scale.domain[0], refModel.y.scale.domain[1]],
      colorOf: (k) => refModel.colorOf(k),
    },
  };
}

function facetHeaderLegend(spec: ChartSpec, refModel: CartesianModel): LegendItem[] | undefined {
  const multiSeries = !!refModel.seriesField || refModel.series.length > 1;
  const legendEnabled =
    spec.legend !== false &&
    !(typeof spec.legend === 'object' && spec.legend.show === false) &&
    !(spec.legend === undefined && refModel.seriesField === (spec as { facet?: FacetConfig }).facet?.field);
  return multiSeries && legendEnabled
    ? refModel.series.map((s) => ({ label: s.label, color: s.color, symbol: legendSymbol(spec.type) }))
    : undefined;
}

function facetOuterFrame(
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  headerLegend: LegendItem[] | undefined,
  rows: number,
): Frame {
  // Outer frame reserves the overall title + shared legend; its plot is the grid region.
  const outerInput: FrameInput = {
    width: size.width,
    height: size.height,
    padding: FACET_PADDING,
    font: tokens.font,
    title: titleInput(spec.title),
    legend: headerLegend
      ? { items: headerLegend, position: typeof spec.legend === 'object' ? (spec.legend.position ?? 'top') : 'top' }
      : undefined,
  };
  let outerFrame = computeFrame(outerInput);
  // On very short panels, the automatic shared legend can consume more space than
  // the plots themselves. When the caller did not explicitly request a legend,
  // drop it and disclose that omission through the label ledger later.
  if (spec.legend === undefined && headerLegend && outerFrame.plot.height / rows < 48) {
    outerFrame = computeFrame({ ...outerInput, legend: undefined });
    outerFrame.dropped.push('legend');
  }
  return outerFrame;
}

function buildFacetPanels(input: {
  spec: ChartSpec;
  tokens: ThemeTokens;
  values: readonly string[];
  subsets: Map<string, Datum[]>;
  shared: SharedScales;
  outerFrame: Frame;
  columns: number;
  rows: number;
}): FacetPanel[] {
  const { spec, tokens, values, subsets, shared, outerFrame, columns, rows } = input;
  const region = outerFrame.plot;
  const gap = region.height / rows < 100 ? 4 : FACET_GAP;
  const cellW = Math.max(1, (region.width - gap * (columns - 1)) / columns);
  const cellH = Math.max(1, (region.height - gap * (rows - 1)) / rows);
  const compact = cellH < 100;
  const panelTokens: ThemeTokens = compact
    ? { ...tokens, font: { ...tokens.font, size: { ...tokens.font.size, title: tokens.font.size.base } } }
    : tokens;
  return values.map((value, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const sub = panelSpec(spec, subsets.get(value) ?? [], value);
    const compactAxes: Array<'x' | 'y'> = [];
    // Compact panels hide default axes only. Explicit user axis configuration is
    // authoritative and must survive small-multiple layout.
    if (compact) {
      for (const axis of ['x', 'y'] as const) {
        if ((spec as CartesianChartSpec).axes?.[axis] !== undefined) continue;
        sub.axes = { ...sub.axes, [axis]: { show: false } };
        compactAxes.push(axis);
      }
    }
    const model = buildCartesianModel(sub, panelTokens, {
      width: cellW,
      height: cellH,
      originX: region.x + col * (cellW + gap),
      originY: region.y + row * (cellH + gap),
      shared,
      ...(compact ? { titleGap: 2, minimumPlotSize: 8 } : {}),
    });
    return { value, model, compactAxes };
  });
}

/**
 * Resolve a faceted spec into a grid of panel models sharing one set of scales.
 * Returns `null` when there is nothing to facet (no rows / no distinct values),
 * so the caller can fall back to the normal single-chart path.
 * Retained/unfiltered color keys seed the reference model's shared color map.
 */
export function buildFacetModels(
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  colorDomain?: readonly string[],
): FacetLayout | null {
  const facet = (spec as { facet?: FacetConfig }).facet;
  if (!facet) return null;
  const field = facet.field;
  const data: Datum[] = spec.data ?? [];
  const values = facetValues(data, field, facet.sort ?? 'ascending');
  if (values.length === 0) return null;

  const subsets = facetSubsets(data, field, values);
  const { refModel, shared } = sharedFacetScales(spec, tokens, size, colorDomain);
  const headerLegend = facetHeaderLegend(spec, refModel);
  const n = values.length;
  const columns = Math.max(1, Math.min(facet.columns ?? autoColumns(n), n));
  const rows = Math.ceil(n / columns);
  const outerFrame = facetOuterFrame(spec, tokens, size, headerLegend, rows);
  const panels = buildFacetPanels({ spec, tokens, values, subsets, shared, outerFrame, columns, rows });

  return {
    field,
    columns,
    rows,
    outerFrame,
    panels,
    legendItems: outerFrame.legendItems,
    legendCount: headerLegend?.length ?? 0,
    repModel: panels[0].model,
  };
}

/**
 * Draw a faceted chart onto `surface`: the shared header (overall title + legend)
 * then every panel through the full cartesian pipeline. Static — no interaction
 * in v1. The background is assumed already painted by the caller.
 */
export function drawFacet(
  surface: Surface,
  spec: ChartSpec,
  layout: FacetLayout,
  tokens: ThemeTokens,
): void {
  drawTitle(surface, layout.outerFrame, spec as CartesianModel['spec'], tokens);
  if (layout.legendItems)
    drawLegend(surface, layout.legendItems, { ...layout.repModel, frame: layout.outerFrame });
  if (layout.outerFrame.dropped?.includes('legend'))
    surface.labels?.omit({
      role: 'legend',
      reason: 'frame',
      required: true,
      count: layout.legendCount ?? 0,
      path: '/legend',
    });
  for (const panel of layout.panels) {
    const { model } = panel;
    const panelSurface = Object.create(surface) as Surface;
    const labels = new LabelLedger();
    const evidence = new EvidenceLedger();
    evidence.reset(
      { width: surface.width, height: surface.height },
      model.spec.data?.length ?? 0,
      surface.evidence?.background,
      surface.evidence?.visibleViewport(),
    );
    Object.defineProperties(panelSurface, {
      labels: { value: labels },
      evidence: { value: evidence },
    });
    for (const axis of panel.compactAxes ?? []) {
      const count = axis === 'x' ? model.xTicks.length : model.yTicks.length;
      if (count)
        labels.omit({
          role: 'axis-label',
          reason: 'space',
          required: true,
          count,
          axis,
          path: `/axes/${axis}`,
        });
    }
    drawAxesUnderlay(panelSurface, model);
    const renderer = cartesianRenderers[model.spec.type];
    if (renderer) renderer(panelSurface, model);
    drawTrendlines(panelSurface, model);
    drawAnnotations(panelSurface, model);
    drawOverlay(panelSurface, model);
    drawAnnotationLabels(panelSurface, model);
    drawTrendlineLabels(panelSurface, model);
    panel.report = buildRenderReport({
      type: model.spec.type,
      spec: model.spec,
      data: model.spec.data ?? [],
      tokens: model.tokens,
      size: { width: surface.width, height: surface.height },
      model,
      labels: labels.records,
      suppressedLabels: labels.suppressed,
      evidence: evidence.snapshot(),
    });
    for (const label of labels.records) surface.labels?.add(label);
    for (const omitted of labels.suppressed) surface.labels?.omit(omitted);
  }
  layout.labels = surface.labels?.records;
  layout.suppressedLabels = surface.labels?.suppressed;
  layout.evidence = mergeRenderEvidence(
    layout.panels.flatMap((p) => (p.report?.evidence ? [p.report.evidence] : [])),
    spec.data?.length ?? 0,
  );
  if (layout.panels.every((p) => p.report?.evidence?.coverage.data === 'complete')) {
    const represented = layout.panels.reduce(
      (n, p) => n + (p.report?.evidence?.data.representedRows ?? 0),
      0,
    );
    layout.evidence.data = {
      inputRows: spec.data?.length ?? 0,
      representation: 'rows',
      representedRows: represented,
      omittedRows: Math.max(0, (spec.data?.length ?? 0) - represented),
    };
    layout.evidence.coverage.data = 'complete';
  }
}

/**
 * Merge per-panel render reports into one report for the faceted chart: mark
 * counts sum, series/color counts take the panel maximum, diagnostics aggregate
 * by code with affected panel values retained, and `ok` holds only if every
 * panel is ok.
 */
export function facetReport(
  spec: ChartSpec,
  layout: FacetLayout,
  tokens: ThemeTokens,
  size: Size,
): RenderReport {
  let markCount = 0;
  let seriesCount = 0;
  let colorCount = 0;
  let ok = true;
  const byCode = new Map<string, RenderDiagnostic>();
  for (const { model, value, report } of layout.panels) {
    const r =
      report ??
      buildRenderReport({
        type: model.spec.type,
        spec: model.spec as ChartSpec,
        data: model.spec.data ?? [],
        tokens,
        size,
        model,
      });
    markCount += r.markCount;
    seriesCount = Math.max(seriesCount, r.seriesCount);
    colorCount = Math.max(colorCount, r.colorCount);
    ok = ok && r.ok;
    for (const d of r.diagnostics) {
      if (
        [
          'label-collision',
          'text-clipped',
          'text-occluded',
          'labels-suppressed',
          'low-contrast-text',
          'low-contrast-mark',
        ].includes(d.code) &&
        layout.labels
      )
        continue;
      const existing = byCode.get(d.code);
      if (!existing) {
        byCode.set(d.code, {
          ...d,
          details: { ...d.details, count: 1, facets: [value], facetField: layout.field },
        });
      } else {
        const facets = Array.isArray(existing.details?.facets) ? existing.details.facets as unknown[] : [];
        if (!facets.includes(value)) facets.push(value);
        byCode.set(d.code, {
          ...existing,
          severity: SEVERITY_RANK[d.severity] < SEVERITY_RANK[existing.severity] ? d.severity : existing.severity,
          message: `${facets.length} facet panels reported ${d.code}.`,
          details: {
            ...existing.details,
            count: Number(existing.details?.count ?? 1) + 1,
            facets,
            facetField: layout.field,
          },
        });
      }
    }
  }
  const overall = buildRenderReport({
    type: spec.type,
    spec,
    data: spec.data ?? [],
    tokens,
    size,
    labels: layout.labels,
    suppressedLabels: layout.suppressedLabels,
    evidence: layout.evidence,
  });
  for (const d of overall.diagnostics) if (!byCode.has(d.code)) byCode.set(d.code, d);
  const diagnostics = [...byCode.values()].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );
  return {
    type: spec.type,
    size,
    plot: layout.outerFrame.plot,
    markCount,
    seriesCount,
    colorCount,
    ok: ok && overall.ok,
    diagnostics,
    summary: `${layout.panels.length} panels faceted by ${layout.field}`,
    evidence: overall.evidence,
  };
}
