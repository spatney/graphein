/**
 * Axis motion — gridlines, tick marks and tick labels glide with the scale.
 *
 * Each axis draw stashes what it drew (see render/chromeMotion). When a morph
 * redraws a chart on a tween view, the axis modules blend the outgoing frame
 * with the incoming one: a tick present in both glides between its positions,
 * a new tick slides in from where its value sat on the old scale while fading
 * in, and a tick that is gone slides toward where its value lands on the new
 * scale while fading out — so the axis moves exactly with the marks, which
 * interpolate between the same two pixel mappings.
 */

import type { Rect } from '../types';
import type { CartesianModel, Tick } from '../runtime/cartesian';
import type { Surface } from '../render/surface';
import { chromeMorph, stashChrome, visibleItems } from '../render/chromeMotion';
import { crisp } from '../util/math';

/** Chrome stash names shared by the axis, annotation and trendline modules. */
export const AXIS_SCALES = 'axes:scales';
export const AXIS_UNDERLAY = 'axes:underlay';
export const AXIS_LABELS = 'axes:labels';

export type TickValue = Tick['value'];

/** Value → pixel mappings of one drawn frame. */
export interface ScaleMaps {
  xAt(value: unknown): number | undefined;
  yAt(value: unknown): number | undefined;
}

/** A frame's plot rect and value → pixel mappings, for placing the other frame's ticks. */
export interface ScaleFrame extends ScaleMaps {
  plot: Rect;
  /**
   * The static frames this one mixes, with weights summing to 1. However many
   * morphs interrupt one another, a blend stays this flat list — never a chain
   * of nested closures — and frames whose weight has decayed away are dropped.
   */
  parts: ReadonlyArray<{ weight: number; maps: ScaleMaps }>;
}

/** Outgoing frames below this weight are dropped from a blend. */
const MIN_PART_WEIGHT = 1e-3;
/** Most static frames a blend mixes (rapid-fire updates keep the heaviest). */
const MAX_PARTS = 12;

/** One drawn axis element, keyed by its tick value. */
export interface AxisItem {
  key: string;
  value: TickValue;
  /** Pixel position along its axis. */
  pos: number;
  alpha: number;
}

/** The axis lines one frame drew (see drawAxesUnderlay). */
export interface UnderlayFrame {
  orientation: 'vertical' | 'horizontal';
  plot: Rect;
  /** Gridlines at value (y) ticks: horizontal lines, or vertical ones for horizontal bars. */
  valueGrid: AxisItem[];
  /** Vertical gridlines at the labelled x ticks (vertical orientation). */
  xGrid: AxisItem[];
  /** Tick marks on the category/x axis. */
  xMarks: AxisItem[];
  /** Whether the x baseline (or the horizontal-bar spine) is drawn. */
  axisLine: boolean;
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), width: lerp(a.width, b.width, t), height: lerp(a.height, b.height, t) };
}

/** A stable key for a tick value (numbers and strings never collide). */
export function tickKey(value: TickValue): string {
  return `${typeof value === 'number' ? 'n' : 's'}:${value}`;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/**
 * Blend two frames' items: shared ones (same key, and `same` agrees) glide and
 * keep the incoming item; new ones start where their value sat on the outgoing
 * scale and fade in; departing ones head to where their value lands on the
 * incoming scale and fade out. Departing items come first so they paint beneath.
 */
export function blendItems<T extends AxisItem>(
  from: readonly T[],
  to: readonly T[],
  t: number,
  fromAt: (value: TickValue) => number | undefined,
  toAt: (value: TickValue) => number | undefined,
  same: (a: T, b: T) => boolean = () => true,
): Array<{ item: T; pos: number; alpha: number }> {
  const byKey = new Map<string, T>();
  for (const a of from) byKey.set(a.key, a);
  const kept = new Set<T>();
  const entering: Array<{ item: T; pos: number; alpha: number }> = [];
  for (const b of to) {
    const a = byKey.get(b.key);
    if (a && !kept.has(a) && same(a, b)) {
      kept.add(a);
      entering.push({ item: b, pos: lerp(a.pos, b.pos, t), alpha: lerp(a.alpha, b.alpha, t) });
    } else {
      entering.push({ item: b, pos: lerp(finiteOr(fromAt(b.value), b.pos), b.pos, t), alpha: b.alpha * t });
    }
  }
  const leaving = from
    .filter((a) => !kept.has(a))
    .map((a) => ({ item: a, pos: lerp(a.pos, finiteOr(toAt(a.value), a.pos), t), alpha: a.alpha * (1 - t) }));
  return [...leaving, ...entering];
}

/**
 * A weighted mix of `parts`' mappings for one axis: every part that can place a
 * value contributes by weight; a value only some parts can place lands where
 * they put it, and one only weightless parts can place falls back to the newest.
 */
function mixedAt(parts: ScaleFrame['parts'], axis: 'xAt' | 'yAt'): (value: unknown) => number | undefined {
  if (parts.length === 1) return parts[0].maps[axis];
  return (value) => {
    let sum = 0;
    let total = 0;
    for (const { weight, maps } of parts) {
      if (!(weight > 0)) continue;
      const p = maps[axis](value);
      if (p === undefined || !Number.isFinite(p)) continue;
      sum += weight * p;
      total += weight;
    }
    if (total > 0) return sum / total;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i].maps[axis](value);
      if (p !== undefined && Number.isFinite(p)) return p;
    }
    return undefined;
  };
}

/** The current frame's mappings, as stashed for the next morph. */
export function scaleFrameOf(model: CartesianModel): ScaleFrame {
  const maps: ScaleMaps = { xAt: (v) => model.x.pixel(v), yAt: (v) => model.y.pixel(v) };
  return { plot: model.plot, xAt: maps.xAt, yAt: maps.yAt, parts: [{ weight: 1, maps }] };
}

/** `from` mixed `t` of the way into `model`'s mappings. */
export function blendScales(from: ScaleFrame, model: CartesianModel, t: number): ScaleFrame {
  const to = scaleFrameOf(model);
  const w = Math.min(1, Math.max(0, t));
  const incoming = { weight: w, maps: to.parts[0].maps };
  let outgoing = from.parts
    .map((part) => ({ weight: part.weight * (1 - w), maps: part.maps }))
    .filter((part) => part.weight >= MIN_PART_WEIGHT);
  if (outgoing.length > MAX_PARTS - 1) outgoing = outgoing.sort((a, b) => b.weight - a.weight).slice(0, MAX_PARTS - 1);
  const total = outgoing.reduce((sum, part) => sum + part.weight, incoming.weight);
  const parts = total > 0
    ? [...outgoing, incoming].map((part) => ({ weight: part.weight / total, maps: part.maps }))
    : [{ weight: 1, maps: incoming.maps }];
  return { plot: lerpRect(from.plot, to.plot, t), xAt: mixedAt(parts, 'xAt'), yAt: mixedAt(parts, 'yAt'), parts };
}

/**
 * Stash this frame's mappings and return the outgoing ones while morphing (null
 * otherwise). Call once per axis draw, before anything uses {@link morphedModel}.
 * `name` lets a secondary axis (combo's right axis) track its own scale.
 */
export function trackScales(surface: Surface, model: CartesianModel, name = AXIS_SCALES): { from: ScaleFrame; t: number } | null {
  const morph = chromeMorph<ScaleFrame>(surface, name);
  stashChrome(surface, name, morph ? blendScales(morph.from, model, morph.t) : scaleFrameOf(model));
  return morph;
}

/**
 * `model` with its plot and value → pixel mappings mixed from the outgoing
 * frame's while a morph is drawing (so annotations and trendlines move with the
 * axes); `model` itself otherwise.
 */
export function morphedModel(surface: Surface, model: CartesianModel): CartesianModel {
  const morph = chromeMorph<ScaleFrame>(surface, AXIS_SCALES);
  if (!morph) return model;
  const blended = blendScales(morph.from, model, morph.t);
  return {
    ...model,
    plot: blended.plot,
    x: { ...model.x, pixel: blended.xAt },
    y: {
      ...model.y,
      baseline: lerp(finiteOr(morph.from.yAt(0), model.y.baseline), model.y.baseline, morph.t),
      pixel: (v) => blended.yAt(v) ?? NaN,
    },
  };
}

/** The axis lines a static draw of `model` produces (`xPlaced` = the labelled x ticks). */
export function underlayFrameOf(
  model: CartesianModel,
  xPlaced: ReadonlyArray<{ value: TickValue; pos: number }>,
  grid: { x: boolean; y: boolean },
): UnderlayFrame {
  const item = (value: TickValue, pos: number): AxisItem => ({ key: tickKey(value), value, pos, alpha: 1 });
  const axisLine = model.spec.axes?.x?.show !== false;
  // A tick mark points at a label.
  const marked = axisLine && model.spec.axes?.x?.labels !== false;
  if (model.orientation === 'horizontal') {
    return {
      orientation: 'horizontal',
      plot: model.plot,
      valueGrid: grid.y ? model.yTicks.map((tick) => item(tick.value, tick.pos)) : [],
      xGrid: [],
      xMarks: marked ? model.xTicks.map((tick) => item(tick.value, tick.pos)) : [],
      axisLine,
    };
  }
  return {
    orientation: 'vertical',
    plot: model.plot,
    valueGrid: grid.y ? model.yTicks.map((tick) => item(tick.value, tick.pos)) : [],
    xGrid: grid.x ? xPlaced.map((p) => item(p.value, p.pos)) : [],
    xMarks: marked ? xPlaced.map((p) => item(p.value, p.pos)) : [],
    axisLine,
  };
}

/** `to` blended from `from`: what a tween frame paints (and stashes). */
export function blendUnderlay(from: UnderlayFrame, to: UnderlayFrame, t: number, scales: ScaleFrame, model: CartesianModel): UnderlayFrame {
  const xAt = (v: TickValue) => model.x.pixel(v);
  const yAt = (v: TickValue) => model.y.pixel(v);
  const settle = (items: Array<{ item: AxisItem; pos: number; alpha: number }>): AxisItem[] =>
    visibleItems(items.map(({ item, pos, alpha }) => ({ ...item, pos, alpha })));
  // A frame whose orientation flipped has nothing to glide from: cross-fade instead.
  const flipped = from.orientation !== to.orientation;
  const fromOf = (items: AxisItem[]) => (flipped ? [] : items);
  return {
    orientation: to.orientation,
    plot: lerpRect(from.plot, to.plot, t),
    valueGrid: settle(blendItems(fromOf(from.valueGrid), to.valueGrid, t, scales.yAt, yAt)),
    xGrid: settle(blendItems(fromOf(from.xGrid), to.xGrid, t, scales.xAt, xAt)),
    xMarks: settle(blendItems(fromOf(from.xMarks), to.xMarks, t, scales.xAt, xAt)),
    axisLine: to.axisLine,
  };
}

/**
 * Paint a blended underlay: gridlines clipped to the (moving) plot, each at its
 * own opacity, then the axis line and tick marks.
 */
export function paintUnderlay(ctx: CanvasRenderingContext2D, frame: UnderlayFrame, colors: { grid: string; axis: string }, tickSize: number): void {
  const { plot } = frame;
  const x0 = plot.x;
  const x1 = plot.x + plot.width;
  const y0 = plot.y;
  const y1 = plot.y + plot.height;
  const stroke = (alpha: number, color: string, path: () => void) => {
    if (!(alpha > 0.002)) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.strokeStyle = color;
    ctx.beginPath();
    path();
    ctx.stroke();
  };
  const horizontal = frame.orientation === 'horizontal';
  ctx.save();
  ctx.lineWidth = 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 - 0.5, y0 - 0.5, plot.width + 1, plot.height + 1);
  ctx.clip();
  for (const line of frame.valueGrid) {
    stroke(line.alpha, colors.grid, () => {
      if (horizontal) {
        ctx.moveTo(crisp(line.pos), y0);
        ctx.lineTo(crisp(line.pos), y1);
      } else {
        ctx.moveTo(x0, crisp(line.pos));
        ctx.lineTo(x1, crisp(line.pos));
      }
    });
  }
  for (const line of frame.xGrid) {
    stroke(line.alpha, colors.grid, () => {
      ctx.moveTo(crisp(line.pos), y0);
      ctx.lineTo(crisp(line.pos), y1);
    });
  }
  ctx.restore();
  if (frame.axisLine) {
    stroke(1, colors.axis, () => {
      if (horizontal) {
        ctx.moveTo(crisp(x0), y0);
        ctx.lineTo(crisp(x0), y1);
      } else {
        ctx.moveTo(x0, crisp(y1));
        ctx.lineTo(x1, crisp(y1));
      }
    });
    for (const mark of frame.xMarks) {
      // Tick marks sit outside the plot; keep the ones that have left its span hidden.
      const inside = horizontal ? mark.pos >= y0 - 1 && mark.pos <= y1 + 1 : mark.pos >= x0 - 1 && mark.pos <= x1 + 1;
      if (!inside) continue;
      stroke(mark.alpha, colors.axis, () => {
        if (horizontal) {
          ctx.moveTo(x0 - tickSize, crisp(mark.pos));
          ctx.lineTo(x0, crisp(mark.pos));
        } else {
          ctx.moveTo(crisp(mark.pos), y1);
          ctx.lineTo(crisp(mark.pos), y1 + tickSize);
        }
      });
    }
  }
  ctx.restore();
}
