/**
 * Slope chart renderer.
 *
 * Draws one line per series across ordinal x positions, then adds direct labels
 * at the ends. Axis chrome is delegated to a synthetic cartesian base model.
 */

import type { Surface } from '../render/surface';
import type { Size } from '../types';
import type { ChartSpec, SlopeSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { addOverlayText } from './chrome';
import { formatValue, formatNumber } from '../format';
import { buildSlopeModel, type SlopeModel, type SlopePoint, type SlopeSeries } from '../runtime/slope';
import { lineStrokeWidth, markerRadius, markerStroke } from '../render/metrics';
import { fontString, measureText } from '../render/text';
import type { RenderContext } from './index';
import type { Emphasis } from '../interaction/types';
import { recordRuns } from '../render/evidence';
import { lerp, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

const HIT_RADIUS = 8;
const LABEL_GAP = 3;

/** A point as drawn, keyed by its x category within the series. */
interface SlopeMorphPoint extends SlopePoint {
  key: string;
  /** Marker fade for a vertex arriving or leaving within a persisting series. */
  fade: number;
}

/** A series as drawn, keyed so an update carries its line to the new values. */
interface SlopeMorphSeries {
  key: string;
  series: Omit<SlopeSeries, 'points'> & { points: SlopeMorphPoint[] };
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for series arriving or leaving mid-morph. */
  alpha: number;
}

/** An x-sorted polyline's y at `x`, holding its end values outside it (`fallback` when empty). */
function yOnLine(points: readonly SlopePoint[], x: number, fallback: number): number {
  let i = 0;
  while (i < points.length - 1 && points[i + 1].x <= x) i++;
  const p = points[i];
  const q = points[i + 1];
  if (!p) return fallback;
  if (!q || x <= p.x) return p.y;
  return q.x > p.x ? lerp(p.y, q.y, (x - p.x) / (q.x - p.x)) : q.y;
}

/**
 * One persisting series' vertices at `t`: shared categories glide, a new vertex
 * rises out of the outgoing line at its own x and a dropped one settles onto the
 * incoming line (their markers fading), so the path reshapes without snapping.
 */
function morphPoints(from: readonly SlopeMorphPoint[], to: readonly SlopeMorphPoint[], t: number): SlopeMorphPoint[] {
  const { items, exits } = morphKeyed(from, to, t, {
    lerp: (a, b, k) => ({
      ...b,
      x: lerp(a.x, b.x, k),
      y: lerp(a.y, b.y, k),
      value: lerpValue(a.value, b.value, k),
      fade: lerp(a.fade, b.fade, k),
    }),
    enter: (b, k) => ({ ...b, y: lerp(yOnLine(from, b.x, b.y), b.y, k), fade: k }),
    exit: (a, k) => ({ ...a, y: lerp(a.y, yOnLine(to, a.x, a.y), k), fade: a.fade * (1 - k) }),
  });
  return exits.length > 0 ? [...items, ...exits].sort((p, q) => p.x - q.x) : items;
}

const SLOPE_MORPH: MorphPlan<SlopeMorphSeries> = {
  lerp: (a, b, t) => ({
    key: b.key,
    series: { ...b.series, color: mixColor(a.series.color, b.series.color, t), points: morphPoints(a.series.points, b.series.points, t) },
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

interface LabelBlock<T> {
  item: T;
  desired: number;
  height: number;
}

interface PlacedBlock<T> extends LabelBlock<T> {
  top: number;
}

function fmtValue(v: number, format?: string): string {
  return format ? formatValue(v, format) : formatNumber(v, ',');
}

function retainsHalf(text: string, tokens: ThemeTokens, size: number, weight: number | string, budget: number): boolean {
  return measureText(text, fontString(size, tokens.font.family, weight)).width <= budget * 2;
}

function drawLines(
  surface: Surface,
  model: SlopeModel,
  alphaOf: (series: SlopeSeries) => number,
  fadeOf: (point: SlopePoint) => number,
): void {
  const ctx = surface.marks.ctx;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  // Adaptive: line weight + endpoint dots scale with the plot so a slope reads
  // strongly on a big card and stays neat when small.
  const strokeW = lineStrokeWidth(model.plot);
  const dotR = Math.min(6, markerRadius(model.plot, 2));
  const dotSW = markerStroke(dotR);

  ctx.save();
  ctx.beginPath();
  ctx.rect(model.plot.x, model.plot.y, model.plot.width, model.plot.height);
  ctx.clip();

  for (const series of model.series) {
    const points = series.points;
    if (points.length === 0) continue;
    recordRuns(surface.evidence, points, series.color, alphaOf(series), model.plot, strokeW, false, undefined, alphaOf(series) < 1);
    ctx.globalAlpha = alphaOf(series);
    if (pen && points.length >= 2) {
      pen.polyline(points, { stroke: series.color, strokeWidth: strokeW });
    } else if (points.length >= 2) {
      ctx.beginPath();
      ctx.strokeStyle = series.color;
      ctx.lineWidth = strokeW;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.moveTo(points[0].x, points[0].y);
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }

    for (const p of points) {
      surface.evidence?.mark('point', p.x - dotR, p.y - dotR, dotR * 2, dotR * 2,
        series.color, alphaOf(series), model.plot, 1, undefined, alphaOf(series) < 1);
      const fade = fadeOf(p);
      if (fade !== 1) ctx.globalAlpha = alphaOf(series) * fade;
      if (pen) {
        pen.circle(p.x, p.y, dotR, { fill: series.color, stroke: series.color });
      } else {
        ctx.beginPath();
        ctx.fillStyle = series.color;
        ctx.strokeStyle = model.tokens.color.background;
        ctx.lineWidth = dotSW;
        ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      if (fade !== 1) ctx.globalAlpha = alphaOf(series);
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function placeBlocks<T>(blocks: LabelBlock<T>[], minY: number, maxY: number): PlacedBlock<T>[] {
  const sorted = blocks.slice().sort((a, b) => a.desired - b.desired);
  if (sorted.length === 0 || maxY <= minY) return [];
  const height = Math.max(...sorted.map((b) => b.height));
  const capacity = Math.max(1, Math.floor((maxY - minY + LABEL_GAP) / (height + LABEL_GAP)));
  const candidates =
    sorted.length <= capacity
      ? sorted
      : sorted.filter((_b, i) => {
          if (capacity === 1) return i === Math.floor((sorted.length - 1) / 2);
          const pick = Math.round((i * (capacity - 1)) / (sorted.length - 1));
          return Math.round((pick * (sorted.length - 1)) / (capacity - 1)) === i;
        });

  let cursor = minY;
  const placed = candidates.map((block) => {
    const top = Math.max(cursor, Math.min(block.desired - block.height / 2, maxY - block.height));
    cursor = top + block.height + LABEL_GAP;
    return { ...block, top };
  });

  let bottom = maxY;
  for (let i = placed.length - 1; i >= 0; i--) {
    placed[i].top = Math.min(placed[i].top, bottom - placed[i].height);
    bottom = placed[i].top - LABEL_GAP;
  }
  return placed;
}

function drawEndLabels(surface: Surface, model: SlopeModel, alphaOf: (series: SlopeSeries) => number): void {
  if (!model.showLabels) return;
  const { tokens } = model;
  const labelSize = tokens.font.size.tiny;
  const valueSize = tokens.font.size.tiny;
  const leftW = model.leftLabelW;
  const rightW = model.rightLabelW;
  const minY = model.plot.y;
  const maxY = model.plot.y + model.plot.height;
  const leftLineH = labelSize * 1.2;
  const valueLineH = valueSize * 1.2;
  const namedSeries = model.series.filter((series) => series.points.length > 0);
  const showFirstValues = namedSeries.length * (leftLineH + valueLineH + 3 + LABEL_GAP) - LABEL_GAP <= maxY - minY;
  const leftBlocks: LabelBlock<SlopeSeries>[] = [];
  const rightBlocks: LabelBlock<SlopeSeries>[] = [];

  for (const series of model.series) {
    if (series.points.length === 0) continue;
    const first = series.points[0];
    const last = series.points[series.points.length - 1];
    leftBlocks.push({ item: series, desired: first.y, height: showFirstValues ? leftLineH + valueLineH + 3 : leftLineH });
    if (last !== first) rightBlocks.push({ item: series, desired: last.y, height: valueLineH });
  }

  const placedLeft = placeBlocks(leftBlocks, minY, maxY);
  surface.labels?.omit({ role: 'data-label', reason: 'space', required: true,
    count: leftBlocks.length - placedLeft.length, path: '/labels' });
  for (const block of placedLeft) {
    const series = block.item;
    const opacity = alphaOf(series) === 1 ? 1 : 0.5;
    const first = series.points[0];
    const left = Math.max(0, first.x - 8 - leftW);
    const budget = Math.max(0, first.x - 8 - left);
    if (budget < 12) {
      surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: series.label, path: '/labels' });
      continue;
    }

    if (retainsHalf(series.label, tokens, labelSize, tokens.font.weight.bold, budget)) {
      addOverlayText(surface, tokens, {
        left,
        top: block.top,
        width: budget,
        text: series.label,
        color: tokens.color.text,
        size: labelSize,
        weight: tokens.font.weight.bold,
        align: 'right',
        opacity,
        maxWidth: budget,
      });
    } else {
      surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true, example: series.label, path: '/labels' });
    }
    const firstValue = fmtValue(first.value, model.format);
    if (showFirstValues && retainsHalf(firstValue, tokens, valueSize, tokens.font.weight.normal, budget)) {
      addOverlayText(surface, tokens, {
        left,
        top: block.top + leftLineH + 3,
        width: budget,
        text: firstValue,
        color: tokens.color.textMuted,
        size: valueSize,
        align: 'right',
        opacity,
        maxWidth: budget,
      });
    } else {
      surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: false, example: firstValue, path: '/labels' });
    }
  }

  const placedRight = placeBlocks(rightBlocks, minY, maxY);
  surface.labels?.omit({ role: 'data-label', reason: 'space', required: false,
    count: model.series.length > 8 ? rightBlocks.length : rightBlocks.length - placedRight.length, path: '/labels' });
  for (const block of placedRight) {
    if (model.series.length > 8) break;
    const series = block.item;
    const opacity = alphaOf(series) === 1 ? 1 : 0.5;
    const last = series.points[series.points.length - 1];
    const lastValue = fmtValue(last.value, model.format);
    if (!retainsHalf(lastValue, tokens, valueSize, tokens.font.weight.medium, rightW)) {
      surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: false, example: lastValue, path: '/labels' });
      continue;
    }
    addOverlayText(surface, tokens, {
      left: last.x + 8,
      top: block.top,
      width: rightW,
      text: lastValue,
      color: tokens.color.textMuted,
      size: valueSize,
      weight: tokens.font.weight.medium,
      align: 'left',
      opacity,
      maxWidth: rightW,
    });
  }
}

function nearestPoint(model: SlopeModel, px: number, py: number): { series: SlopeSeries; point: SlopePoint } | null {
  let best: { series: SlopeSeries; point: SlopePoint; d2: number } | null = null;
  const maxD2 = HIT_RADIUS * HIT_RADIUS;
  for (const series of model.series) {
    for (const point of series.points) {
      const dx = px - point.x;
      const dy = py - point.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= maxD2 && (!best || d2 < best.d2)) best = { series, point, d2 };
    }
  }
  return best ? { series: best.series, point: best.point } : null;
}

export function drawSlope(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  const slope = spec as SlopeSpec;
  const model = buildSlopeModel(slope, tokens, size);
  surface.evidence?.data(model.series.reduce((n, s) => n + s.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).length, 0));
  if (slope.axes?.x?.show !== false && slope.axes?.x?.labels !== false && model.base.spec.axes?.x?.labels === false) {
    surface.labels?.omit({ role: 'axis-label', reason: 'unreadable', required: true,
      count: model.categories.length, axis: 'x', path: '/axes/x' });
  }
  const emphasis: Emphasis | null = context?.emphasis ?? null;
  const seriesField = slope.encoding.series.field;
  const alphaOf = (series: SlopeSeries): number =>
    emphasis ? (emphasis.match({ [seriesField]: series.value }) ? 1 : emphasis.dim) : 1;
  // Update morph: lines travel from the ones on screen over the final axes; new
  // series fade in where they land, removed ones fade out.
  const finals = model.series.map((series): SlopeMorphSeries => ({
    key: series.key,
    series: { ...series, points: series.points.map((p) => ({ ...p, key: p.catKey, fade: 1 })) },
    emph: alphaOf(series),
    alpha: 1,
  }));
  const morph = morphInput<SlopeMorphSeries[]>(context);
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, SLOPE_MORPH) : null;
  const shown = moved ? [...moved.exits, ...moved.items] : finals;
  stashMorphFrame(surface, 'slope', shown);
  const alphas = new Map<SlopeSeries, number>(shown.map((item) => [item.series, item.emph * item.alpha]));
  const fades = new Map<SlopePoint, number>();
  for (const item of shown) for (const p of item.series.points) if (p.fade !== 1) fades.set(p, p.fade);
  // A series keeps its end labels while at least half shown (arrivals from halfway in, leavers until half faded).
  const labelled = shown.filter((item) => item.alpha >= 0.5);
  const emphOf = new Map<SlopeSeries, number>(labelled.map((item) => [item.series, item.emph]));

  drawAxesUnderlay(surface, model.base);
  drawLines(surface, { ...model, series: shown.map((item) => item.series) }, (s) => alphas.get(s) ?? 1, (p) => fades.get(p) ?? 1);
  drawOverlay(surface, model.base);
  drawEndLabels(surface, { ...model, series: labelled.map((item) => item.series) }, (s) => emphOf.get(s) ?? 1);

  if (model.series.length === 0) return;

  const { plot } = model;
  return {
    region: { x: plot.x, y: plot.y, width: plot.width, height: plot.height },
    hitTest: (px, py) => {
      const hit = nearestPoint(model, px, py);
      if (!hit) return null;
      return {
        key: `${hit.series.key}:${hit.point.catKey}`,
        anchorX: hit.point.x,
        anchorY: hit.point.y,
        content: {
          title: hit.series.label,
          rows: [{ swatch: hit.series.color, label: hit.point.label, value: fmtValue(hit.point.value, model.format) }],
        },
      };
    },
    pick: (px, py) => {
      const hit = nearestPoint(model, px, py);
      if (!hit) return null;
      return { kind: 'point', fields: [seriesField], tuples: [[hit.series.value]] };
    },
  };
}
