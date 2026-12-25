/**
 * What box plots and violins share: raw observations grouped into one slot per
 * category and series, the quartile summary of each group, and the hover and
 * selection that read a group back.
 */

import type { CartesianModel, ResolvedSeries } from '../runtime/cartesian';
import type { Datum, Rect } from '../types';
import type { InteractionModel, TooltipRow } from '../interaction/types';
import type { ChartSpec } from '../spec/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { formatMeasure, formatValue, word } from '../format';
import { accessor, toKey, toNumber } from '../util/data';
import { quantileSorted, sortedFinite } from '../util/math';
import { rowsAlpha } from './emphasis';

export interface BoxStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  outliers: number[];
  count: number;
}

/** Quartiles (type-7), whisker ends and the observations beyond them. */
export function computeStats(values: ArrayLike<number>, whisker: 'tukey' | 'minMax'): BoxStats | null {
  const sorted = sortedFinite(values);
  if (sorted.length === 0) return null;
  const q1 = quantileSorted(sorted, 0.25);
  const median = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  const dataMin = sorted[0];
  const dataMax = sorted[sorted.length - 1];
  const outliers: number[] = [];
  let lo = dataMin;
  let hi = dataMax;

  if (whisker === 'tukey') {
    const iqr = q3 - q1;
    const fenceLo = q1 - 1.5 * iqr;
    const fenceHi = q3 + 1.5 * iqr;
    let wLo = Infinity;
    let wHi = -Infinity;
    for (const v of sorted) {
      if (v < fenceLo || v > fenceHi) {
        outliers.push(v);
        continue;
      }
      if (v < wLo) wLo = v;
      if (v > wHi) wHi = v;
    }
    lo = wLo === Infinity ? q1 : wLo;
    hi = wHi === -Infinity ? q3 : wHi;
  }

  return { min: lo, q1, median, q3, max: hi, outliers, count: sorted.length };
}

/** The observations of one category (and series), and the slot their mark is drawn in. */
export interface DistributionGroup {
  /** Category key, joined with the series key when categories hold several series. */
  key: string;
  title: string;
  color: string;
  /** Raw category and series values, for selections (`seriesValue` only when grouped). */
  xValue: unknown;
  seriesValue: unknown;
  /** Pixel center and width of the slot. */
  cx: number;
  slot: number;
  values: number[];
  /** Highlight opacity: full when any of the group's rows is selected. */
  alpha: number;
}

/** Rows of one series by category, in first-seen order. */
function byCategory(series: Pick<ResolvedSeries, 'rows'>, xField: string, yField: string, keepRows: boolean) {
  const readX = accessor(xField);
  const readY = accessor(yField);
  const groups = new Map<string, { value: unknown; values: number[]; rows: Datum[] }>();
  for (const row of series.rows) {
    const y = toNumber(readY(row));
    if (!Number.isFinite(y)) continue;
    const value = readX(row);
    const key = toKey(value);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { value, values: [], rows: [] }));
    group.values.push(y);
    if (keepRows) group.rows.push(row);
  }
  return groups;
}

/** Drawing, hit-testing and evidence all start from the same groups; a model lives for one frame. */
const GROUPS = new WeakMap<CartesianModel, DistributionGroup[]>();

export function distributionGroups(model: CartesianModel): DistributionGroup[] {
  let groups = GROUPS.get(model);
  if (!groups) GROUPS.set(model, (groups = resolveGroups(model)));
  return groups;
}

function resolveGroups(model: CartesianModel): DistributionGroup[] {
  if (model.x.kind !== 'band' || model.x.bandwidth <= 0) return [];
  const { bandwidth } = model.x;
  const emphasis = model.emphasis ?? null;
  const grouped = model.series.length > 1;
  const subWidth = bandwidth / model.series.length;
  const gap = grouped ? Math.min(8, subWidth * 0.18) : 0;
  const xFormat = model.spec.encoding.x.format;
  return model.series.flatMap((series, index) => {
    const out: DistributionGroup[] = [];
    for (const [key, { value, values, rows }] of byCategory(series, model.x.field, model.y.field ?? '', emphasis !== null)) {
      const center = model.x.pixel(value);
      if (center == null) continue;
      const name = formatValue(value, xFormat) || word('(blank)');
      out.push({
        key: grouped ? `${key}\u0000${series.key}` : key,
        title: grouped ? `${name} · ${series.label}` : name,
        color: series.color,
        xValue: value,
        seriesValue: grouped ? series.value : undefined,
        cx: center - bandwidth / 2 + (index + 0.5) * subWidth,
        slot: Math.max(3, subWidth - gap),
        values,
        alpha: rowsAlpha(emphasis, rows),
      });
    }
    return out;
  });
}

/** Whether a chart is a box plot that leaves out the points beyond its whiskers. */
export function hidesOutliers(spec: ChartSpec): boolean {
  return spec.type === 'box' && spec.outliers === false && spec.whisker !== 'minMax';
}

/**
 * [min, max] the whiskers reach. A box plot that {@link hidesOutliers} scales to
 * this, rather than leaving room for points it doesn't draw.
 */
export function whiskerExtent(series: readonly ResolvedSeries[], xField: string, yField: string): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    for (const { values } of byCategory(s, xField, yField, false).values()) {
      const stats = computeStats(values, 'tukey')!;
      lo = Math.min(lo, stats.min);
      hi = Math.max(hi, stats.max);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** Five-number tooltip lines plus the group's size. */
export function quartileRows(stats: BoxStats, range: { min: number; max: number }, color: string, format?: string): TooltipRow[] {
  const fmt = (v: number): string => formatMeasure(v, format);
  return [
    { label: word('Max'), value: fmt(range.max) },
    { swatch: color, label: word('Q3'), value: fmt(stats.q3) },
    { label: word('Median'), value: fmt(stats.median) },
    { swatch: color, label: word('Q1'), value: fmt(stats.q1) },
    { label: word('Min'), value: fmt(range.min) },
    { label: 'n', value: formatMeasure(stats.count), muted: true },
  ];
}

/** One group's drawn mark, as hovering and clicking see it. */
export interface DistributionTarget {
  group: DistributionGroup;
  /** Pixel y the tooltip points at. */
  top: number;
  /** Everything the mark paints; focus keeps this clear while the rest recedes. */
  bounds: Rect;
  hit(px: number, py: number): boolean;
  rows(): TooltipRow[];
  /** Emphasis when focus is off (`tooltip.focus: false`, or a hand-drawn chart). */
  outline(ctx: CanvasRenderingContext2D): void;
}

export function distributionInteraction(model: CartesianModel, targets: readonly DistributionTarget[]): InteractionModel | void {
  if (targets.length === 0) return;
  const { spec, plot } = model;
  const veil = spec.background ?? model.tokens.color.background;
  const focusOn = hoverFocusEnabled(spec);
  // Narrow side-by-side marks have overlapping reach; the nearest center wins.
  const at = (px: number, py: number): DistributionTarget | undefined => {
    let best: DistributionTarget | undefined;
    for (const target of targets) {
      if (!target.hit(px, py)) continue;
      if (!best || Math.abs(target.group.cx - px) < Math.abs(best.group.cx - px)) best = target;
    }
    return best;
  };
  const emphasize = (ctx: CanvasRenderingContext2D, { bounds, outline }: DistributionTarget, strength: number): void => {
    if (focusOn) paintCutoutVeil(ctx, plot, veil, FOCUS_VEIL * strength, (c) => c.rect(bounds.x, bounds.y, bounds.width, bounds.height));
    else outline(ctx);
  };
  return {
    region: plot,
    hitTest: (px, py) => {
      const target = at(px, py);
      if (!target) return null;
      return {
        key: target.group.key,
        anchorX: target.group.cx,
        anchorY: target.top,
        content: { title: target.group.title, rows: target.rows() },
        paint: (ctx, state) => emphasize(ctx, target, state.focus),
        draw: (ctx) => emphasize(ctx, target, 1),
      };
    },
    pick: (px, py) => {
      const group = at(px, py)?.group;
      if (!group) return null;
      if (model.seriesField && group.seriesValue !== undefined) {
        return { kind: 'point', fields: [model.x.field, model.seriesField], tuples: [[group.xValue, group.seriesValue]] };
      }
      return { kind: 'point', fields: [model.x.field], tuples: [[group.xValue]] };
    },
  };
}
