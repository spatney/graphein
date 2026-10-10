/**
 * Chart registry.
 *
 * Cartesian charts (line/area/bar/scatter) consume a prebuilt `CartesianModel`
 * and only draw marks. Custom charts (heatmap/pie/kpi/table/matrix) own their
 * full layout and draw directly onto the surface. The runtime dispatches here.
 */

import type { Surface } from '../render/surface';
import type { Datum, Size } from '../types';
import type { ChartSpec, ChartType } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import type { ThemeTokens } from '../theme';
import type { CartesianModel } from '../runtime/cartesian';
import type { Emphasis, InteractionModel } from '../interaction/types';
import type { SelectionStore } from '../interaction/store';
import type { SelectionDef } from '../spec/selection';
import { drawLine } from './line';
import { drawArea } from './area';
import { drawBar } from './bar';
import { drawScatter } from './scatter';
import { drawBox, buildBoxInteraction } from './box';
import { drawHeatmap } from './heatmap';
import { drawPie } from './pie';
import type { PieSliceState } from './pieState';
import { drawFunnel } from './funnel';
import { drawKpi } from './kpi';
import { drawSankey } from './sankey';
import { drawChoropleth } from './choropleth';
import { drawTable } from './table';
import { drawMatrix } from './matrix';
import { drawDropdown, drawSearch, drawList, drawRange, drawDateRange } from './slicers';
import { drawCombo } from './combo';
import { drawHistogram } from './histogram';
import { drawTreemap } from './treemap';
import { drawGauge } from './gauge';
import { drawBullet } from './bullet';
import { drawCalendarHeatmap } from './calendarHeatmap';
import { drawWaterfall } from './waterfall';
import { drawSlope } from './slope';
import { drawDumbbell } from './dumbbell';
import { drawRadar } from './radar';
import { drawGantt } from './gantt';
import { drawSunburst } from './sunburst';
import { drawCandlestick } from './candlestick';
import { drawBubbleMap } from './bubbleMap';
import { drawRadialBar } from './radialBar';

export { drawAnnotations, drawAnnotationLabels } from './annotations';
export { drawTrendlines, drawTrendlineLabels } from './trendline';
export type { CartesianGeometry } from './geometry';
export type { BarGeometry, BarMark } from './bar';
export type { KeyedPoint, LineGeometry, LineMetrics, MarkerMode, SeriesPoints } from './line';
export type { AreaGeometry, AreaMetrics, BandPoints, KeyedAreaPoint } from './area';
export type { ScatterGeometry, ScatterPoint } from './scatter';
export type { BoxGeometry, BoxMark } from './box';
export type { PieSliceState } from './pieState';
export type { SeriesEmphasisMode } from './emphasis';

export type CartesianRenderer = (surface: Surface, model: CartesianModel) => void;
export type CartesianInteractionBuilder = (model: CartesianModel) => InteractionModel | void;

/**
 * Optional per-frame interactivity context handed to custom renderers. Lets a
 * chart dim non-selected marks (`emphasis`), publish its own selection to the
 * shared bus (`store` + `param`/`def`), and request a redraw when its internal
 * state changes (slicers). All fields are optional — a renderer that ignores the
 * context behaves exactly as before.
 */
export interface RenderContext {
  /** Active highlight for this frame, or null when nothing is selected. */
  emphasis?: Emphasis | null;
  /** Shared selection bus when this chart is linked to others. */
  store?: SelectionStore;
  /** The param this chart publishes selections to (usually `spec.params[0]`). */
  param?: string;
  /** The selection definition backing `param`. */
  def?: SelectionDef;
  /**
   * The visual's *unfiltered* source rows. Slicers derive their option lists from
   * this (so a slicer never hides its own choices by filtering itself), while the
   * `spec.data` handed to the renderer may already be cross-filtered.
   */
  sourceData?: Datum[];
  /**
   * The host already provides card chrome (e.g. a dashboard cell), so renderers
   * that normally draw their own card (KPI) should render flat to avoid doubling
   * the border/background.
   */
  framed?: boolean;
  /**
   * Aborted when this draw frame is superseded by a redraw
   * (`signal.reason === 'redraw'`) or when the chart is destroyed
   * (`signal.reason === 'destroy'`). Renderers that create resources outliving
   * the frame (portals, document/window listeners, timers, observers) must
   * release them on abort. On 'redraw' a renderer may flush pending user input
   * (for example a debounced search) before releasing resources; on 'destroy'
   * nothing may publish afterwards. Headless rendering has no DOM lifecycle and
   * may omit this signal.
   */
  readonly signal?: AbortSignal;
  /** Ask the runtime to redraw the marks layer (used by DOM slicers). */
  requestRedraw?: () => void;
  /**
   * Entrance progress (0..1) for the number roll-up on value charts (`kpi`).
   * When set below 1 the renderer displays an interpolated value instead of the
   * final one; absent means "show the final value" (the static, pixel-identical
   * state). The interpolation baseline is {@link valueFrom} (default 0).
   */
  valueProgress?: number;
  /**
   * Entrance progress (0..1) for arc-sweep charts (`pie`/`gauge`): wedges/needle
   * sweep in as it climbs 0→1. Absent or 1 means fully drawn. The interpolation
   * baseline is {@link valueFrom} (default the gauge `min`).
   */
  sweepProgress?: number;
  /**
   * Entrance progress (0..1) for custom charts whose marks grow in (radar
   * polygons unfold from the center, gantt bars extend from their start, candles
   * rise, bubbles pop). Absent or 1 means fully drawn — the static,
   * pixel-identical state.
   */
  entranceProgress?: number;
  /**
   * Value the number roll-up / arc sweep interpolates *from*. On entrance this is
   * unset (count-up starts at 0 / sweep at the gauge `min`). On a data `update()`
   * the runtime sets it to the previously-displayed value so the number/needle
   * animates from the old value to the new one instead of restarting from 0.
   */
  valueFrom?: number;
  /**
   * Value the gauge comparison ("prior period") arc interpolates *from*. Mirrors
   * {@link valueFrom} for the secondary arc: unset on entrance (sweeps from the
   * gauge `min`), set to the previously-displayed compare on a data `update()` so
   * the inner arc tweens between the two instead of re-sweeping from `min`.
   */
  compareFrom?: number;
  /**
   * Previous sparkline series for a `kpi` on a data `update()`, so its trend line
   * can morph point-by-point from the old shape into the new one (paired with
   * {@link valueProgress} as the tween clock) instead of snapping. Unset on
   * entrance, where the line unfolds from a flat baseline instead.
   */
  sparklineFrom?: number[];
  /**
   * Update-morph progress (0..1) for custom charts that re-render each frame
   * while their marks travel to the new data (pie slices re-balance; bars,
   * tiles, cells, nodes and links glide from {@link morphFrom}). Unset or 1 is
   * the static draw.
   */
  morphProgress?: number;
  /**
   * The slices on screen when a pie/donut update began, so slices can
   * re-balance their angles from them (paired with {@link morphProgress}).
   */
  sliceFrom?: readonly PieSliceState[];
  /**
   * The keyed marks a custom chart last stashed (see `charts/morphFrame.ts`)
   * when an update began; the renderer interpolates from them toward its new
   * marks at {@link morphProgress}. Its shape is private to each renderer.
   */
  morphFrom?: unknown;
}

export type CustomRenderer = (
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
) => InteractionModel | void;

type RendererRegistration =
  | { readonly kind: 'cartesian'; readonly draw: CartesianRenderer; readonly interaction?: CartesianInteractionBuilder }
  | { readonly kind: 'custom'; readonly draw: CustomRenderer };

const chartRendererDefinitions = Object.freeze({
  line: { kind: 'cartesian', draw: drawLine },
  area: { kind: 'cartesian', draw: drawArea },
  bar: { kind: 'cartesian', draw: drawBar },
  scatter: { kind: 'cartesian', draw: drawScatter },
  combo: { kind: 'custom', draw: drawCombo },
  histogram: { kind: 'custom', draw: drawHistogram },
  pie: { kind: 'custom', draw: drawPie },
  heatmap: { kind: 'custom', draw: drawHeatmap },
  funnel: { kind: 'custom', draw: drawFunnel },
  kpi: { kind: 'custom', draw: drawKpi },
  treemap: { kind: 'custom', draw: drawTreemap },
  gauge: { kind: 'custom', draw: drawGauge },
  bullet: { kind: 'custom', draw: drawBullet },
  calendarHeatmap: { kind: 'custom', draw: drawCalendarHeatmap },
  waterfall: { kind: 'custom', draw: drawWaterfall },
  slope: { kind: 'custom', draw: drawSlope },
  dumbbell: { kind: 'custom', draw: drawDumbbell },
  table: { kind: 'custom', draw: drawTable },
  matrix: { kind: 'custom', draw: drawMatrix },
  box: { kind: 'cartesian', draw: drawBox, interaction: buildBoxInteraction },
  sankey: { kind: 'custom', draw: drawSankey },
  choropleth: { kind: 'custom', draw: drawChoropleth },
  radar: { kind: 'custom', draw: drawRadar },
  gantt: { kind: 'custom', draw: drawGantt },
  sunburst: { kind: 'custom', draw: drawSunburst },
  candlestick: { kind: 'custom', draw: drawCandlestick },
  bubbleMap: { kind: 'custom', draw: drawBubbleMap },
  radialBar: { kind: 'custom', draw: drawRadialBar },
  dropdown: { kind: 'custom', draw: drawDropdown },
  search: { kind: 'custom', draw: drawSearch },
  list: { kind: 'custom', draw: drawList },
  range: { kind: 'custom', draw: drawRange },
  dateRange: { kind: 'custom', draw: drawDateRange },
} satisfies { readonly [K in ChartType]: RendererRegistration });

export const CARTESIAN_TYPES = chartTypesWhere((definition) => definition.family === 'cartesian');

const makeCartesianRenderers = (): Partial<Record<ChartType, CartesianRenderer>> => {
  const out: Partial<Record<ChartType, CartesianRenderer>> = {};
  for (const type of Object.keys(chartRendererDefinitions) as ChartType[]) {
    const definition = chartRendererDefinitions[type];
    if (definition.kind === 'cartesian') out[type] = definition.draw;
  }
  return out;
};

export const cartesianRenderers: Partial<Record<ChartType, CartesianRenderer>> = makeCartesianRenderers();

/**
 * Cartesian charts whose hover semantics differ from the generic nearest-point
 * model (e.g. box plots surface quartile stats). When present, the runtime uses
 * this builder instead of `buildCartesianInteraction`.
 */
const makeCartesianInteractionBuilders = (): Partial<Record<ChartType, CartesianInteractionBuilder>> => {
  const out: Partial<Record<ChartType, CartesianInteractionBuilder>> = {};
  for (const type of Object.keys(chartRendererDefinitions) as ChartType[]) {
    const definition = chartRendererDefinitions[type];
    if (definition.kind === 'cartesian' && 'interaction' in definition && definition.interaction) out[type] = definition.interaction;
  }
  return out;
};

export const cartesianInteractionBuilders: Partial<Record<ChartType, CartesianInteractionBuilder>> =
  makeCartesianInteractionBuilders();

const makeCustomRenderers = (): Partial<Record<ChartType, CustomRenderer>> => {
  const out: Partial<Record<ChartType, CustomRenderer>> = {};
  for (const type of Object.keys(chartRendererDefinitions) as ChartType[]) {
    const definition = chartRendererDefinitions[type];
    if (definition.kind === 'custom') out[type] = definition.draw;
  }
  return out;
};

export const customRenderers: Partial<Record<ChartType, CustomRenderer>> = makeCustomRenderers();
