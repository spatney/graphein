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

export { drawAnnotations, drawAnnotationLabels } from './annotations';
export { drawTrendlines, drawTrendlineLabels } from './trendline';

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
}

export type CustomRenderer = (
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
) => InteractionModel | void;

export const CARTESIAN_TYPES: ReadonlySet<ChartType> = new Set<ChartType>([
  'line',
  'area',
  'bar',
  'scatter',
  'box',
]);

export const cartesianRenderers: Partial<Record<ChartType, CartesianRenderer>> = {
  line: drawLine,
  area: drawArea,
  bar: drawBar,
  scatter: drawScatter,
  box: drawBox,
};

/**
 * Cartesian charts whose hover semantics differ from the generic nearest-point
 * model (e.g. box plots surface quartile stats). When present, the runtime uses
 * this builder instead of `buildCartesianInteraction`.
 */
export const cartesianInteractionBuilders: Partial<Record<ChartType, CartesianInteractionBuilder>> = {
  box: buildBoxInteraction,
};

export const customRenderers: Partial<Record<ChartType, CustomRenderer>> = {
  heatmap: drawHeatmap,
  pie: drawPie,
  funnel: drawFunnel,
  kpi: drawKpi,
  treemap: drawTreemap,
  gauge: drawGauge,
  bullet: drawBullet,
  calendarHeatmap: drawCalendarHeatmap,
  waterfall: drawWaterfall,
  slope: drawSlope,
  dumbbell: drawDumbbell,
  combo: drawCombo,
  histogram: drawHistogram,
  sankey: drawSankey,
  choropleth: drawChoropleth,
  table: drawTable,
  matrix: drawMatrix,
  dropdown: drawDropdown,
  search: drawSearch,
  list: drawList,
  range: drawRange,
  dateRange: drawDateRange,
};
