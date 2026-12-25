/**
 * The visible part of a zoomable x-axis.
 *
 * All arithmetic happens in pixels of the scale on screen, so linear, log and
 * time axes zoom about the pointer in the same way, and the result is turned
 * back into data values at the end.
 */

import type { Rect } from '../types';
import type { ContinuousScale } from '../scales';
import type { ChartSpec, ZoomConfig } from '../spec/types';
import type { RangeSelection, SelectionValue } from '../spec/selection';
import type { SelectionStore } from '../interaction/store';
import { toTime } from '../util/data';
import type { XModel } from './cartesian';

/** A range of a continuous axis: numbers, or epoch milliseconds on a temporal one. */
export type View = [number, number];

/** The x-axis on screen, as far as zooming it is concerned. */
export interface ZoomAxis extends Pick<XModel, 'kind' | 'field' | 'full' | 'latest'> {
  /** Pixels for numbers, epoch milliseconds, or the places of a band axis's categories (0, 1, 2…). */
  scale: ContinuousScale;
  /** Where gestures happen. */
  region: Rect;
  /** The place of a category on a band axis, or -1. */
  place?(value: unknown): number;
}

/** The settled `zoom` option, or null when the chart has none. */
export function zoomOptions(spec: ChartSpec): ZoomConfig | null {
  const { zoom } = spec as { zoom?: boolean | ZoomConfig };
  return zoom ? (typeof zoom === 'object' ? zoom : {}) : null;
}

/** An axis zoomed or panned by a gesture: `from`/`to` are pixels of the new range on the current scale. */
function viewBetween(x: ZoomAxis, from: number, to: number, rows: number): View | null {
  const { scale } = x;
  const full = x.full ?? (scale.domain as View);
  // The whole axis, in pixels of the current scale. A reversed axis runs backwards.
  const [a, b] = [scale.map(full[0]), scale.map(full[1])];
  const [start, end] = [Math.min(a, b), Math.max(a, b)];
  const whole = end - start;
  // Zooming past a handful of rows would only show empty space between them.
  const narrowest = whole / Math.max(10, rows / 5);
  const middle = (from + to) / 2;
  const width = Math.max(narrowest, to - from);
  if (!(whole > 0) || width >= whole * 0.999) return null;
  const left = Math.min(end - width, Math.max(start, middle - width / 2));
  const [lo, hi] = [scale.invert(left), scale.invert(left + width)];
  return lo <= hi ? [lo, hi] : [hi, lo];
}

function pixelRange(x: ZoomAxis): View {
  const [a, b] = x.scale.range;
  return [Math.min(a, b), Math.max(a, b)];
}

/** Enlarge the axis by `factor` around pixel `at` (below 1 zooms out). Null shows all of it. */
export function zoomed(x: ZoomAxis, factor: number, at: number, rows: number): View | null {
  const [from, to] = pixelRange(x);
  return viewBetween(x, at - (at - from) / factor, at + (to - at) / factor, rows);
}

/** Keep a zoomed range inside the axis it is part of, or null when nothing of it is left to show. */
export function clampView(view: readonly [number, number], full: readonly [number, number]): View | null {
  const [lo, hi] = [Math.min(...full), Math.max(...full)];
  const from = Math.max(lo, Math.min(...view));
  const to = Math.min(hi, Math.max(...view));
  if (!(to > from) || (from <= lo && to >= hi)) return null;
  return full[0] <= full[1] ? [from, to] : [to, from];
}

/** Move the axis by `dx` pixels, so content follows a drag. */
export function panned(x: ZoomAxis, dx: number, rows: number): View | null {
  const [from, to] = pixelRange(x);
  return viewBetween(x, from - dx, to - dx, rows);
}

/** Keep a view that reaches the latest x there when a newer one arrives. */
export function followed(view: View, latest: number, next: number): View {
  const width = view[1] - view[0];
  return next > latest && view[1] >= latest - width * 0.001 ? [next - width, next] : view;
}

/** The view a chart follows through its `zoom.param`, if it has one. */
export function sharedView(spec: ChartSpec, store: SelectionStore): View | null {
  const param = zoomOptions(spec)?.param;
  const field = (spec as { encoding?: { x?: { field?: string } } }).encoding?.x?.field;
  return param && field ? selectedView(store.get(param), field) : null;
}

/** A view as a selection other charts can filter by, and back. */
export function viewSelection(x: Pick<XModel, 'field' | 'kind'>, view: View | null): RangeSelection | null {
  if (!view) return null;
  const write = (value: number): number | string => (x.kind === 'time' ? new Date(value).toISOString() : value);
  return { kind: 'range', field: x.field, min: write(view[0]), max: write(view[1]) };
}

export function selectedView(value: SelectionValue | null, field: string): View | null {
  if (value?.kind !== 'range' || value.field !== field) return null;
  const read = (bound: unknown): number => (typeof bound === 'number' ? bound : toTime(bound));
  const [min, max] = [read(value.min), read(value.max)];
  return min < max ? [min, max] : null;
}
