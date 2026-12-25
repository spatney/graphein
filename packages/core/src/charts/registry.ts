/**
 * Which chart types a page can draw. The full package has them all; the slim entry
 * takes only the ones an app names, so that the others stay out of its bundle.
 * Nothing here may import a renderer.
 */

import type { Surface } from '../render/surface';
import type { Datum, Size } from '../types';
import type { ChartSpec, ChartType } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import type { ThemeTokens } from '../theme';
import type { CartesianModel } from '../runtime/cartesian';
import type { Emphasis, InteractionModel } from '../interaction/types';
import type { SelectionStore } from '../interaction/store';
import type { SelectionParam } from '../spec/selection';
import type { PieSliceState } from './pieState';

export const CARTESIAN_TYPES = chartTypesWhere((definition) => definition.family === 'cartesian');

export type CartesianRenderer = (surface: Surface, model: CartesianModel) => void;
export type CartesianInteractionBuilder = (model: CartesianModel) => InteractionModel | void;

/**
 * Optional per-frame interactivity context handed to custom renderers. Lets a
 * chart dim non-selected marks (`emphasis`), publish its own selection to the
 * shared bus (`store` + `params`), and request a redraw when its internal
 * state changes (slicers). All fields are optional — a renderer that ignores the
 * context behaves exactly as before.
 */
export interface RenderContext {
  /** Active highlight for this frame, or null when nothing is selected. */
  emphasis?: Emphasis | null;
  /** Shared selection bus when this chart is linked to others. */
  store?: SelectionStore;
  /** The params a click on this visual publishes to. */
  params?: readonly SelectionParam[];
  /**
   * The visual's *unfiltered* source rows. Slicers derive their option lists from
   * this (so a slicer never hides its own choices by filtering itself), while the
   * `spec.data` handed to the renderer may already be cross-filtered.
   */
  sourceData?: Datum[];
  /**
   * Bumped by every `update()`. Renderers that cache work per rows array key it on
   * this too, because an update may reuse an array whose rows were edited in place.
   */
  revision?: number;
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
   * release them on abort, or keep them on `surface.control` when they should
   * survive redraws. After 'destroy' nothing may publish. Headless rendering has
   * no DOM lifecycle and may omit this signal.
   */
  readonly signal?: AbortSignal;
  /** The part of the x-axis to show, for a renderer that supports `zoom`. */
  view?: readonly [number, number] | null;
  /** Ask the runtime to redraw the marks layer (used by DOM slicers). */
  requestRedraw?: () => void;
  /**
   * Results shared by every frame of one draw — the static frame and the entrance
   * or update animation that follows it (see `charts/memo.ts`).
   */
  memo?: Map<string, unknown>;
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

/** How one chart type is drawn. */
export type ChartRenderer = { readonly type: ChartType } & (
  | {
      readonly kind: 'cartesian';
      /** Draws the marks of a prebuilt model; the runtime adds axes, legend and labels. */
      readonly draw: CartesianRenderer;
      /** Hit-testing for charts whose hover differs from the generic nearest-point model. */
      readonly interaction?: CartesianInteractionBuilder;
    }
  | {
      readonly kind: 'custom';
      /** Lays out and draws the whole chart. */
      readonly draw: CustomRenderer;
    }
);

/** The chart types a runtime can draw. */
export interface ChartSet {
  readonly cartesian: Partial<Record<ChartType, CartesianRenderer>>;
  readonly interaction: Partial<Record<ChartType, CartesianInteractionBuilder>>;
  readonly custom: Partial<Record<ChartType, CustomRenderer>>;
}

export function chartSet(renderers: readonly ChartRenderer[]): ChartSet {
  const set: { [K in keyof ChartSet]: ChartSet[K] } = { cartesian: {}, interaction: {}, custom: {} };
  for (const renderer of renderers) {
    if (renderer.kind === 'custom') set.custom[renderer.type] = renderer.draw;
    else {
      set.cartesian[renderer.type] = renderer.draw;
      if (renderer.interaction) set.interaction[renderer.type] = renderer.interaction;
    }
  }
  return set;
}
