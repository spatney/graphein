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

const HIT_RADIUS = 8;
const LABEL_GAP = 3;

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

function drawLines(surface: Surface, model: SlopeModel, alphaOf: (series: SlopeSeries) => number): void {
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

  const overflow = placed.length ? placed[placed.length - 1].top + placed[placed.length - 1].height - maxY : 0;
  if (overflow > 0) {
    for (const block of placed) block.top = Math.max(minY, block.top - overflow);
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
  const leftBlocks: LabelBlock<SlopeSeries>[] = [];
  const rightBlocks: LabelBlock<SlopeSeries>[] = [];

  for (const series of model.series) {
    if (series.points.length === 0) continue;
    const first = series.points[0];
    const last = series.points[series.points.length - 1];
    leftBlocks.push({ item: series, desired: first.y, height: leftLineH + valueLineH + 3 });
    if (last !== first) rightBlocks.push({ item: series, desired: last.y, height: valueLineH });
  }

  for (const block of placeBlocks(leftBlocks, minY, maxY)) {
    const series = block.item;
    const opacity = alphaOf(series) === 1 ? 1 : 0.5;
    const first = series.points[0];
    const left = Math.max(0, first.x - 8 - leftW);
    const budget = Math.max(0, first.x - 8 - left);
    if (budget < 12) continue;

    if (retainsHalf(series.label, tokens, labelSize, tokens.font.weight.bold, budget)) {
      addOverlayText(surface, tokens, {
        left,
        top: block.top,
        width: budget,
        text: series.label,
        color: series.color,
        size: labelSize,
        weight: tokens.font.weight.bold,
        align: 'right',
        opacity,
        maxWidth: budget,
      });
    }
    const firstValue = fmtValue(first.value, model.format);
    if (retainsHalf(firstValue, tokens, valueSize, tokens.font.weight.normal, budget)) {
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
    }
  }

  for (const block of placeBlocks(rightBlocks, minY, maxY)) {
    if (model.series.length > 8) break;
    const series = block.item;
    const opacity = alphaOf(series) === 1 ? 1 : 0.5;
    const last = series.points[series.points.length - 1];
    const lastValue = fmtValue(last.value, model.format);
    if (!retainsHalf(lastValue, tokens, valueSize, tokens.font.weight.medium, rightW)) continue;
    addOverlayText(surface, tokens, {
      left: last.x + 8,
      top: block.top,
      width: rightW,
      text: lastValue,
      color: series.color,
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
  const slope = spec as SlopeSpec;
  const model = buildSlopeModel(slope, tokens, size);
  const emphasis: Emphasis | null = context?.emphasis ?? null;
  const seriesField = slope.encoding.series.field;
  const alphaOf = (series: SlopeSeries): number =>
    emphasis ? (emphasis.match({ [seriesField]: series.value }) ? 1 : emphasis.dim) : 1;

  drawAxesUnderlay(surface, model.base);
  drawLines(surface, model, alphaOf);
  drawOverlay(surface, model.base);
  drawEndLabels(surface, model, alphaOf);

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
