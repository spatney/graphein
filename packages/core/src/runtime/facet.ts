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

import type { Datum, FieldType, Rect, Size } from '../types';
import type { AxisConfig, ChartSpec, FacetConfig, FieldDef } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import type { ThemeTokens } from '../theme';
import type { Surface } from '../render/surface';
import { accessor, extent, extentOf, toKey } from '../util/data';
import { formatValue, word } from '../format';
import { computeFrame, NO_PADDING, type Frame, type FrameInput, type PositionedLegendItem, type TitleInput } from '../layout';
import {
  buildCartesianModel,
  legendHitRegions,
  rampLegend,
  type BuildOptions,
  type CartesianChartSpec,
  type CartesianModel,
  type SharedScales,
} from './cartesian';
import { categoryRecords, type CategoryRecord } from './categories';
import { placePanels, type PanelGridInput, type PanelPlace } from './facetGrid';
import { resolveContinuousDomain, tickNumbers } from './resolve';
import { applyLegendVisibility, type LegendSelectionConfig } from './runtimeShared';
import { naturalOrder } from '../pivot';
import {
  buildRenderReport,
  mergeRenderEvidence,
  type RenderDiagnostic,
  type RenderReport,
  type ReportSeverity,
} from './report';
import { EvidenceLedger, type RenderEvidence } from '../render/evidence';
import { LabelLedger, type LabelRecord, type SuppressedLabel } from '../render/labelLedger';
import { drawTitle, drawLegend } from '../axes';
import { drawAxisTitles } from '../axes/title';
import { fontString, measureText } from '../render/text';
import type { ChartSet } from '../charts/registry';
import { drawMeasureLegend } from '../charts/measureColors';
import { buildCartesianInteraction } from '../interaction/cartesian';
import { buildFacetInteraction } from '../interaction/facet';
import type { SelectionStore } from '../interaction/store';
import type { Emphasis, InteractionModel } from '../interaction/types';
import { drawCartesianText, paintCartesianPlot } from './cartesianFrame';

/** Cartesian chart kinds that can be split into a facet grid. */
export const FACETABLE_TYPES = chartTypesWhere((definition) => definition.facetable);

const SEVERITY_RANK: Record<ReportSeverity, number> = { error: 0, warning: 1, info: 2 };

/** One panel of a facet grid: its facet value plus the resolved model. */
export interface FacetPanel {
  /** The facet value as the panel's caption shows it. */
  value: string;
  /** The facet value as it appears in the data. */
  raw: unknown;
  /** The part of the grid this panel occupies. */
  cell: Rect;
  model: CartesianModel;
  report?: RenderReport;
  /** Axes it would label, had the panels been large enough. */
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
  /** The whole dataset's model in the outer frame: it owns the shared legend and its click targets. */
  header: CartesianModel;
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

/** Distinct facet values in render order; rows without one get the last panel. */
function facetValues(data: Datum[], facet: FacetConfig): CategoryRecord[] {
  const values = categoryRecords(data, facet.field).map(({ key, label, raw }) => ({
    key,
    label: key === '' ? word('(blank)') : facet.format ? formatValue(raw, facet.format) : label,
    raw,
  }));
  if (facet.sort === 'none') return values;
  const named = values.filter(({ key }) => key !== '');
  const compare = naturalOrder(named.map(({ raw }) => raw));
  named.sort((a, b) => compare(a.key, b.key));
  if (facet.sort === 'descending') named.reverse();
  return [...named, ...values.filter(({ key }) => key === '')];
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

/** A field definition read the way the whole dataset reads it, whatever a panel's few rows look like, and untitled. */
function panelChannel(def: FieldDef, type: FieldType | undefined): FieldDef {
  return { ...def, type: def.type ?? type, title: undefined };
}

/** Build a panel sub-spec: the facet value as the panel title, no legend, no axis titles (the grid has those). */
function panelSpec(spec: CartesianChartSpec, refModel: CartesianModel, data: Datum[], value: string): CartesianChartSpec {
  const { encoding, axes } = spec;
  const untitled = (axis: AxisConfig | undefined): AxisConfig | undefined => axis && { ...axis, title: undefined };
  return {
    ...spec,
    facet: undefined,
    transform: undefined,
    padding: undefined,
    data,
    title: value,
    legend: false,
    encoding: {
      ...encoding,
      x: panelChannel(encoding.x, refModel.x.type),
      y: panelChannel(encoding.y, undefined),
      ...(encoding.color ? { color: { ...encoding.color, type: encoding.color.type ?? (refModel.measureColors ? 'quantitative' : 'nominal') } } : {}),
    },
    axes: axes && { ...axes, x: untitled(axes.x), y: untitled(axes.y) },
  } as CartesianChartSpec;
}
function facetSubsets(data: Datum[], field: string, values: readonly CategoryRecord[]): Map<string, Datum[]> {
  const subsets = new Map<string, Datum[]>();
  const readFacet = accessor(field);
  for (const { key } of values) subsets.set(key, []);
  for (const row of data) subsets.get(toKey(readFacet(row)))?.push(row);
  return subsets;
}

function sharedFacetScales(
  spec: CartesianChartSpec,
  tokens: ThemeTokens,
  size: Size,
  subsets: ReadonlyMap<string, Datum[]>,
  colorDomain?: readonly string[],
): { refModel: CartesianModel; shared: SharedScales } {
  // Reference model over the FULL dataset → its scales/colors are the shared
  // state every panel reuses, so the panels stay directly comparable.
  const refSpec = { ...spec, facet: undefined } as CartesianChartSpec;
  const refModel = buildCartesianModel(refSpec, tokens, { ...size, colorDomain });
  const shared: SharedScales = {
    // A category axis ticks every category, so its ticks carry the display labels.
    categories: refModel.x.categories
      ? refModel.xTicks.map(({ value, label }) => ({ key: String(value), label, raw: value }))
      : undefined,
    xDomain: refModel.x.continuous
      ? [refModel.x.continuous.domain[0], refModel.x.continuous.domain[1]]
      : undefined,
    colorOf: (k) => refModel.colorOf(k),
    colorSpan: refModel.measureColors && (extent(spec.data ?? [], refModel.measureColors.field) ?? undefined),
    dates: refModel.dates,
    densityRows: extentOf([...subsets.values()].map((rows) => rows.length))?.[1],
  };
  if (spec.facet?.yScale !== 'independent') {
    const [y0, y1] = refModel.y.scale.domain;
    shared.yDomain = refModel.stacked ? stackedDomain(refSpec, tokens, size, subsets, shared) : [y0, y1];
  }
  return { refModel, shared };
}
/**
 * The reference model piles every panel's rows into one stack, far above what any
 * panel reaches. Stacked panels share the domain of the tallest one instead.
 */
function stackedDomain(
  refSpec: CartesianChartSpec,
  tokens: ThemeTokens,
  size: Size,
  subsets: ReadonlyMap<string, Datum[]>,
  shared: SharedScales,
): [number, number] {
  const reach = [...subsets.values()].flatMap((data) => [
    ...buildCartesianModel({ ...refSpec, data, legend: false }, tokens, { ...size, shared }).y.scale.domain,
  ]);
  return resolveContinuousDomain({
    data: [],
    field: refSpec.encoding.y.field,
    scale: refSpec.encoding.y.scale,
    rawDomain: extentOf(reach),
    tickCount: refSpec.axes?.y?.ticks,
    explicitTicks: tickNumbers(refSpec.axes?.y?.tickValues),
  }).domain;
}

/** The legend the panels share: their series, or the ramp their marks are shaded along. */
function sharedLegend(spec: CartesianChartSpec, refModel: CartesianModel): FrameInput['legend'] {
  const config = typeof spec.legend === 'object' ? spec.legend : {};
  if (refModel.measureColors) return rampLegend(spec, refModel.tokens);
  const captioned = spec.legend === undefined && refModel.seriesField === spec.facet?.field;
  if (spec.legend === false || config.show === false || captioned || (!refModel.seriesField && refModel.series.length < 2)) return undefined;
  const items = refModel.series.map((s) => ({ label: s.label, color: s.color, symbol: legendSymbol(spec.type) }));
  return { items, position: config.position ?? 'top', title: config.title };
}

/** The frame around the grid: the overall title, the shared legend and the axis titles, with the panels in its `plot`. */
function outerFrameOf(spec: CartesianChartSpec, tokens: ThemeTokens, size: Size, legend: FrameInput['legend'], rows: number): Frame {
  const input: FrameInput = {
    ...size, padding: { ...NO_PADDING, ...spec.padding }, font: tokens.font, title: titleInput(spec.title), legend,
  };
  let frame = computeFrame(input);
  // On very short panels, the automatic shared legend can consume more space than
  // the plots themselves. When the caller did not explicitly request a legend,
  // drop it and disclose that omission through the label ledger later.
  if (spec.legend === undefined && legend && frame.plot.height / rows < 48) {
    frame = computeFrame({ ...input, legend: undefined });
    frame.dropped.push('legend');
  }
  const { axes, encoding } = spec;
  const titled = (axis: 'x' | 'y'): boolean => axes?.[axis]?.show !== false && !!(axes?.[axis]?.title ?? encoding[axis].title);
  const [below, beside] = isHorizontal(spec) ? [titled('y'), titled('x')] : [titled('x'), titled('y')];
  const band = Math.round(tokens.font.size.base * 1.35) + 4;
  const { x, y, width, height } = frame.plot;
  const plot = { x: x + (beside ? band : 0), y, width: width - (beside ? band : 0), height: height - (below ? band : 0) };
  if (plot.height / rows >= 48 && plot.width >= 120) frame.plot = plot;
  else if (below || beside) frame.dropped.push('axis-titles');
  return frame;
}

function isHorizontal(spec: CartesianChartSpec): boolean {
  return spec.type === 'bar' && spec.orientation === 'horizontal';
}

/** Smallest plot (px) worth keeping axis labels for. */
const MIN_PANEL_PLOT = 36;
/** Shortest plot (px) worth keeping captions for. */
const MIN_CAPTIONED_PLOT = 8;
/** Space under a caption and between rows of panels: normally, and in a grid too small for axis labels. */
const ROOMY = { captionGap: 4, rowGap: 12 };
const TIGHT = { captionGap: 2, rowGap: 4 };

interface PanelsInput {
  spec: CartesianChartSpec;
  tokens: ThemeTokens;
  values: readonly CategoryRecord[];
  subsets: Map<string, Datum[]>;
  refModel: CartesianModel;
  shared: SharedScales;
  region: Rect;
  columns: number;
}

function buildFacetPanels(input: PanelsInput): FacetPanel[] {
  const { spec, values, region, columns, refModel } = input;
  // Only default axes can go. Explicit user axis configuration is authoritative
  // and must survive small-multiple layout.
  const optional = (['x', 'y'] as const).filter((axis) => spec.axes?.[axis] === undefined);
  const all = spec.facet?.axes === 'all';
  const free = spec.facet?.yScale === 'independent';
  const horizontal = isHorizontal(spec);
  const every = { left: all || (free && !horizontal), bottom: all || (free && horizontal) };
  // Labels under the last row only may take as much room as they would below a single chart.
  const share = every.bottom ? 1 / Math.ceil(values.length / columns) : 0.6;
  const size = { width: region.width / columns, height: Math.max(120, region.height * share) };
  let hidden: readonly ('x' | 'y')[] = [];
  let gaps = ROOMY;
  let room = panelRoom(input, { ...size, titleGap: gaps.captionGap }, hidden, free);
  const place = (): PanelPlace[] => placePanels({ region, count: values.length, columns, every, rowGap: gaps.rowGap, ...room });
  let places = place();
  if (optional.length && Math.min(places[0].plot.height, places[0].plot.width) < MIN_PANEL_PLOT) {
    hidden = optional;
    gaps = TIGHT;
    room = panelRoom(input, { ...size, titleGap: gaps.captionGap }, hidden, free);
    places = place();
  }
  if (places[0].plot.height < MIN_CAPTIONED_PLOT) {
    room.insets.top = 2;
    places = place();
  }

  return values.map(({ label: value, raw }, i) => {
    const { cell, plot, left, bottom } = places[i];
    const labels = horizontal ? { x: left, y: bottom } : { x: bottom, y: left };
    const at = { width: cell.width, height: cell.height, originX: cell.x, originY: cell.y, plot };
    const model = buildPanel(input, i, at, hidden, labels);
    const sizeField = spec.type === 'scatter' ? spec.encoding.size?.field : undefined;
    model.sizeDomain = sizeField ? (extent(refModel.spec.data ?? [], sizeField) ?? undefined) : undefined;
    return { value, raw, cell, model, compactAxes: hidden.filter((axis) => labels[axis]) };
  });
}

/** One panel's model. It carries its caption, and labels only the axes `labels` names. */
function buildPanel(
  { spec, tokens, values, subsets, refModel, shared }: PanelsInput,
  index: number,
  at: Partial<BuildOptions> & Size,
  hidden: readonly ('x' | 'y')[],
  labels: { x: boolean; y: boolean },
): CartesianModel {
  const { key, label } = values[index];
  const sub = panelSpec(spec, refModel, subsets.get(key) ?? [], label);
  const axis = (name: 'x' | 'y'): AxisConfig => ({
    ...sub.axes?.[name],
    ...(hidden.includes(name) ? { show: false } : labels[name] ? {} : { labels: false }),
  });
  sub.axes = { ...sub.axes, x: axis('x'), y: axis('y') };
  const caption = { ...tokens, font: { ...tokens.font, size: { ...tokens.font.size, title: tokens.font.size.base } } };
  return buildCartesianModel(sub, caption, { shared, ...at });
}

/** How much room a panel's caption and labels take around its plot, with every axis but the `hidden` ones labelled. */
function panelRoom(input: PanelsInput, size: Size & Pick<BuildOptions, 'titleGap'>, hidden: readonly ('x' | 'y')[], free: boolean): Pick<PanelGridInput, 'insets' | 'gutters' | 'overhang'> {
  const measured = input.values.slice(0, free ? undefined : 1).map((_, i) => buildPanel(input, i, size, hidden, { x: true, y: true }));
  const [{ plot, frame, orientation, xTicks, yTicks, x, tokens }] = measured;
  const below = orientation === 'horizontal' ? yTicks : xTicks;
  const flat = frame.xLabelAngle === 0 && !(orientation === 'vertical' && x.categories) && !hidden.includes(orientation === 'horizontal' ? 'y' : 'x');
  const first = below.reduce((a, b) => (b.pos < a.pos ? b : a), below[0]);
  const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  return {
    insets: {
      top: plot.y,
      left: Math.max(...measured.map((model) => model.plot.x)),
      right: Math.max(...measured.map(({ plot: { x: from, width } }) => size.width - from - width)),
      bottom: size.height - plot.y - plot.height,
    },
    gutters: free ? Array.from({ length: input.columns }, (_, column) => Math.max(...measured.filter((_, i) => i % input.columns === column).map((model) => model.plot.x))) : undefined,
    overhang: flat && first ? Math.ceil(measureText(first.label, font).width / 2) : 0,
  };
}

/**
 * Resolve a faceted spec into a grid of panel models sharing one set of scales.
 * Returns `null` when there is nothing to facet (no rows / no distinct values),
 * so the caller can fall back to the normal single-chart path.
 * Retained/unfiltered color keys seed the reference model's shared color map.
 */
export function buildFacetModels(
  chart: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  colorDomain?: readonly string[],
): FacetLayout | null {
  const spec = chart as CartesianChartSpec;
  const { facet } = spec;
  if (!facet) return null;
  const { field } = facet;
  const data: Datum[] = spec.data ?? [];
  const values = facetValues(data, facet);
  if (values.length === 0) return null;

  const subsets = facetSubsets(data, field, values);
  const { refModel, shared } = sharedFacetScales(spec, tokens, size, subsets, colorDomain);
  const legend = sharedLegend(spec, refModel);
  const n = values.length;
  const columns = Math.max(1, Math.min(facet.columns ?? autoColumns(n), n));
  const rows = Math.ceil(n / columns);
  const outerFrame = outerFrameOf(spec, tokens, size, legend, rows);
  const panels = buildFacetPanels({ spec, tokens, values, subsets, refModel, shared, region: outerFrame.plot, columns });

  return {
    field,
    columns,
    rows,
    outerFrame,
    panels,
    legendItems: outerFrame.legendItems,
    legendCount: legend?.items.length || (legend ? 1 : 0),
    header: {
      ...refModel,
      frame: outerFrame,
      plot: outerFrame.plot,
      legendHits: refModel.seriesField ? legendHitRegions(refModel.spec, outerFrame, refModel.series, tokens) : undefined,
    },
  };
}
/**
 * Carry the reader's selections into every panel: the active highlight, and the
 * series switched off in the shared legend. Call before {@link drawFacet}.
 */
export function applyFacetState(
  layout: FacetLayout,
  emphasis: Emphasis | null,
  store: SelectionStore,
): LegendSelectionConfig | null {
  const models = layout.panels.map((panel) => panel.model);
  for (const model of models) model.emphasis = emphasis;
  return applyLegendVisibility(layout.header, store, models);
}

/** Hit-testing for a drawn facet grid: each panel answers for its own marks. */
export function facetInteraction(layout: FacetLayout, charts: ChartSet): InteractionModel {
  return buildFacetInteraction({
    field: layout.field,
    region: layout.outerFrame.plot,
    legendHits: layout.header.legendHits,
    panels: layout.panels.map(({ value, raw, cell, model }) => {
      const custom = charts.interaction[model.spec.type];
      const interaction = custom ? custom(model) : buildCartesianInteraction(model);
      return { label: value, value: raw, cell, model, interaction: interaction ?? null };
    }),
  });
}

/**
 * Draw a faceted chart onto `surface`: the shared header (overall title + legend)
 * then every panel through the full cartesian pipeline. The background is assumed
 * already painted by the caller.
 */
export function drawFacet(
  surface: Surface,
  spec: ChartSpec,
  layout: FacetLayout,
  tokens: ThemeTokens,
  charts: ChartSet,
): void {
  const { header } = layout;
  drawTitle(surface, layout.outerFrame, spec as CartesianModel['spec'], tokens);
  drawAxisTitles(surface, header);
  if (layout.legendItems) drawLegend(surface, layout.legendItems, header);
  else if (header.measureColors) drawMeasureLegend(surface, header, header.measureColors);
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
    paintCartesianPlot(panelSurface, model, () => charts.cartesian[model.spec.type]?.(panelSurface, model));
    drawCartesianText(panelSurface, model);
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
