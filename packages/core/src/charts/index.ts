/**
 * Chart registry.
 *
 * Cartesian charts (line/area/bar/scatter) consume a prebuilt `CartesianModel`
 * and only draw marks. Custom charts (heatmap/pie/kpi/table/matrix) own their
 * full layout and draw directly onto the surface. The runtime dispatches here.
 */

import type { ChartType } from '../spec/types';
import { chartSet, type CartesianInteractionBuilder, type CartesianRenderer, type ChartRenderer, type ChartSet, type CustomRenderer } from './registry';
import * as renderers from './renderers';

export type { CartesianGeometry } from './geometry';
export type { BarGeometry, BarMark } from './bar';
export type { KeyedPoint, LineGeometry, LineMetrics, MarkerMode, SeriesPoints } from './line';
export type { AreaGeometry, AreaMetrics, BandPoints, KeyedAreaPoint } from './area';
export type { ScatterGeometry, ScatterPoint } from './scatter';
export type { BoxGeometry, BoxMark } from './box';
export type { ViolinGeometry, ViolinMark } from './violin';
export type { PieSliceState } from './pieState';
export type { SeriesEmphasis, SeriesEmphasisMode, Span } from './emphasis';
export type { ColorRamp } from './colorRamp';
export type { MeasureColors } from './measureColors';
export {
  CARTESIAN_TYPES,
  type CartesianInteractionBuilder,
  type CartesianRenderer,
  type ChartRenderer,
  type ChartSet,
  type CustomRenderer,
  type RenderContext,
} from './registry';

/** Every chart type. */
export const allCharts: ChartSet = chartSet(Object.values(renderers satisfies { readonly [K in ChartType]: ChartRenderer }));

export const cartesianRenderers: Partial<Record<ChartType, CartesianRenderer>> = allCharts.cartesian;
export const cartesianInteractionBuilders: Partial<Record<ChartType, CartesianInteractionBuilder>> = allCharts.interaction;
export const customRenderers: Partial<Record<ChartType, CustomRenderer>> = allCharts.custom;
