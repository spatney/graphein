/**
 * Waterfall renderer.
 *
 * A custom renderer (it owns its layout): it resolves a {@link WaterfallModel},
 * paints the shared axis chrome via `drawAxesUnderlay` / `drawOverlay`, then draws
 * connector lines and one floating bar per stage. Increases, decreases, and total
 * bars are colored distinctly; per-bar value labels show the signed step (or the
 * absolute level for total bars).
 */

import type { Surface } from '../render/surface';
import type { Size } from '../types';
import type { ChartSpec, WaterfallSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { addOverlayText } from './chrome';
import { formatValue, formatNumber } from '../format';
import { fontString, measureText } from '../render/text';
import { buildWaterfallModel, type WaterfallBar, type WaterfallModel } from '../runtime/waterfall';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';

/** Connector lines joining the top of one bar to the start of the next. */
function drawConnectors(
  surface: Surface,
  model: WaterfallModel,
  alphaOf: (bar: WaterfallBar) => number,
): void {
  if (model.connectors.length === 0) return;
  const ctx = surface.marks.ctx;
  const color = model.tokens.color.axis;

  if (model.sketch) {
    const pen = new RoughPen(ctx, model.sketch);
    for (let i = 0; i < model.connectors.length; i += 1) {
      const c = model.connectors[i];
      ctx.globalAlpha = alphaOf(model.bars[i]);
      pen.polyline(
        [
          { x: c.x1, y: c.y },
          { x: c.x2, y: c.y },
        ],
        { stroke: color },
      );
      ctx.globalAlpha = 1;
    }
    return;
  }

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  for (let i = 0; i < model.connectors.length; i += 1) {
    const c = model.connectors[i];
    const y = Math.round(c.y) + 0.5;
    ctx.globalAlpha = alphaOf(model.bars[i]);
    ctx.beginPath();
    ctx.moveTo(c.x1, y);
    ctx.lineTo(c.x2, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** Paint the floating bars (rounded, colored by step direction / total). */
function drawBars(
  surface: Surface,
  model: WaterfallModel,
  alphaOf: (bar: WaterfallBar) => number,
): void {
  const ctx = surface.marks.ctx;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  for (const bar of model.bars) {
    const { rect } = bar;
    if (rect.width <= 0 || rect.height <= 0) continue;
    surface.evidence?.mark(
      'bar',
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      bar.color,
      alphaOf(bar),
      undefined,
      1,
      undefined,
      alphaOf(bar) < 1,
    );
    ctx.globalAlpha = alphaOf(bar);
    if (pen) {
      pen.rect(rect.x, rect.y, rect.width, rect.height, { stroke: bar.color, fill: bar.color });
      ctx.globalAlpha = 1;
      continue;
    }
    const r = Math.min(model.cornerRadius, rect.width / 2, rect.height / 2);
    ctx.beginPath();
    roundedRect(ctx, rect.x, rect.y, rect.width, rect.height, [r, r, r, r]);
    ctx.fillStyle = bar.color;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

/** The signed value label for a bar (steps show ±delta, totals show the level). */
function barLabelText(bar: WaterfallBar, format?: string): string {
  if (bar.kind === 'total') {
    return format ? formatValue(bar.displayValue, format) : formatNumber(bar.displayValue, ',');
  }
  const body = format ? formatValue(bar.delta, format) : formatNumber(bar.delta, ',');
  // formatValue already carries a leading '-' for negatives; only add '+' for rises.
  return bar.delta > 0 ? `+${body}` : body;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x + a.width > b.x + 2 &&
    b.x + b.width > a.x + 2 &&
    a.y + a.height > b.y + 2 &&
    b.y + b.height > a.y + 2
  );
}

/** Per-bar value labels, centered just above each bar's top edge. */
function drawLabels(surface: Surface, model: WaterfallModel): void {
  if (!model.showLabels) return;
  const { tokens, plot } = model;
  const size = tokens.font.size.tiny;
  const lineH = size * 1.2;
  const font = fontString(size, tokens.font.family, tokens.font.weight.medium);
  const placed: { x: number; y: number; width: number; height: number }[] = [];
  for (const bar of model.bars) {
    if (bar.rect.width <= 0 || bar.rect.height <= 0) continue;
    const text = barLabelText(bar, model.format);
    const textW = measureText(text, font).width;
    const budget = Math.min(Math.max(0, bar.rect.width + 12), Math.max(0, surface.width - 2));
    if (budget < 12 || (textW > budget && budget < textW * 0.5)) {
      surface.labels?.omit({
        role: 'data-label',
        reason: 'unreadable',
        required: false,
        example: text,
        path: '/labels',
      });
      continue;
    }
    const left = clamp(bar.rect.x + bar.rect.width / 2 - budget / 2, 1, surface.width - budget - 1);
    const above = bar.rect.y - lineH - 3;
    const top =
      above >= plot.y ? above : clamp(bar.rect.y + 2, plot.y, plot.y + plot.height - lineH);
    const box = { x: left, y: top, width: Math.min(textW, budget), height: lineH };
    if (placed.some((p) => boxesOverlap(p, box))) {
      surface.labels?.omit({
        role: 'data-label',
        reason: 'collision',
        required: false,
        example: text,
        path: '/labels',
      });
      continue;
    }
    placed.push(box);
    addOverlayText(surface, tokens, {
      left,
      top,
      width: budget,
      text,
      color: tokens.color.text,
      size,
      weight: tokens.font.weight.medium,
      align: 'center',
      maxWidth: budget,
    });
  }
}

export function drawWaterfall(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('derived');
  const waterfall = spec as WaterfallSpec;
  const model = buildWaterfallModel(waterfall, tokens, size);
  const represented = model.bars.filter((bar) => bar.sourceIndex !== undefined).length;
  surface.evidence?.data(represented, 'derived');
  const emphasis = context?.emphasis ?? null;
  const stageField = waterfall.encoding.stage.field;
  const alphaOf = (bar: WaterfallBar): number =>
    bar.stageValue === undefined ? 1 : rowAlpha(emphasis, { [stageField]: bar.stageValue });

  drawAxesUnderlay(surface, model.base);
  drawConnectors(surface, model, alphaOf);
  drawBars(surface, model, alphaOf);
  drawLabels(surface, model);
  drawOverlay(surface, model.base);

  if (model.bars.length === 0) {
    addOverlayText(surface, tokens, {
      left: model.plot.x,
      top: model.plot.y + Math.max(0, (model.plot.height - tokens.font.size.small * 1.2) / 2),
      width: model.plot.width,
      text: 'No usable changes',
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      align: 'center',
      role: 'other',
    });
    return;
  }

  const { plot, format } = model;
  const valueLabel = waterfall.encoding.value.title ?? waterfall.encoding.value.field;
  const fmtNum = (v: number): string => (format ? formatValue(v, format) : formatNumber(v, ','));

  const hitBar = (px: number, py: number): WaterfallBar | null => {
    for (const bar of model.bars) {
      const r = bar.rect;
      if (r.width <= 0 || r.height <= 0) continue;
      if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) return bar;
    }
    return null;
  };

  return {
    region: { x: plot.x, y: plot.y, width: plot.width, height: plot.height },
    hitTest: (px, py) => {
      const bar = hitBar(px, py);
      if (!bar) return null;
      const rows =
        bar.kind === 'total'
          ? [{ swatch: bar.color, label: valueLabel, value: fmtNum(bar.displayValue) }]
          : [
              { swatch: bar.color, label: 'change', value: barLabelText(bar, format) },
              { label: 'running total', value: fmtNum(bar.cumulative), muted: true },
            ];
      return {
        key: bar.key,
        anchorX: bar.rect.x + bar.rect.width / 2,
        anchorY: bar.rect.y,
        content: { title: bar.label, rows },
      };
    },
    pick: (px, py) => {
      const bar = hitBar(px, py);
      if (!bar || bar.stageValue === undefined) return null;
      return { kind: 'point', fields: [stageField], tuples: [[bar.stageValue]] };
    },
  };
}
