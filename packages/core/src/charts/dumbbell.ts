import { formatNumber, formatValue } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { bandScale, linearScale } from '../scales';
import type { ChartSpec, DumbbellSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Rect, Size } from '../types';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { ticks as numericTicks } from '../ticks';
import { buildDumbbellModel, formatDumbbellValue, type DumbbellDot, type DumbbellGroup, type DumbbellModel, type DumbbellRow } from '../runtime/dumbbell';
import { addOverlayText, CHROME_PAD, drawCategoricalLegend, drawTitleBlock, type LegendEntry } from './chrome';
import { rowAlpha } from './emphasis';

interface PixelDot extends DumbbellDot {
  x: number;
  y: number;
  color: string;
  label: string;
}

interface PixelRow extends DumbbellRow {
  y: number;
  pixelDots: PixelDot[];
}

function measureMax(labels: readonly string[], font: string): number {
  let max = 0;
  for (const label of labels) max = Math.max(max, measureText(label, font).width);
  return max;
}

function valueLabel(value: number, format?: string): string {
  return format ? formatValue(value, format) : formatNumber(value, ',');
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function drawConnector(ctx: CanvasRenderingContext2D, pen: RoughPen | null, x1: number, x2: number, y: number, width: number, tokens: ThemeTokens): void {
  if (pen) {
    pen.polyline(
      [
        { x: x1, y },
        { x: x2, y },
      ],
      { stroke: tokens.color.axis, roughness: 0.65 },
    );
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = tokens.color.axis;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawDot(ctx: CanvasRenderingContext2D, pen: RoughPen | null, x: number, y: number, r: number, color: string, tokens: ThemeTokens): void {
  if (pen) {
    pen.circle(x, y, r + 1.5, { fill: tokens.color.background, stroke: tokens.color.background });
    pen.circle(x, y, r, { fill: color, stroke: tokens.color.background });
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, r * 0.3);
  ctx.strokeStyle = tokens.color.background;
  ctx.stroke();
  ctx.restore();
}

function layoutPlot(content: Rect, labelWidth: number, rightReserve: number, tokens: ThemeTokens): { plot: Rect; leftGutter: number; axisHeight: number } {
  const leftGutter = Math.ceil(Math.min(content.width * 0.3, Math.max(42, labelWidth + tokens.spacing.sm)));
  const axisHeight = 28;
  const topPad = Math.min(6, CHROME_PAD.top / 2);
  const rightPad = Math.max(8, Math.ceil(rightReserve));
  return {
    leftGutter,
    axisHeight,
    plot: {
      x: content.x + leftGutter,
      y: content.y + topPad,
      width: Math.max(0, content.width - leftGutter - rightPad),
      height: Math.max(0, content.height - axisHeight - topPad),
    },
  };
}

function drawNoDumbbellValues(surface: Surface, tokens: ThemeTokens, content: Rect): void {
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text: 'No values',
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

function contentWithLegend(surface: Surface, tokens: ThemeTokens, size: Size, dumbbell: DumbbellSpec, model: DumbbellModel): Rect {
  let content = drawTitleBlock(surface, tokens, size, dumbbell.title);
  const activeGroups = new Set(model.rows.flatMap((row) => row.dots.map((dot) => dot.groupKey)));
  const legendEntries: LegendEntry[] = model.groups.filter((group) => activeGroups.has(group.key))
    .map((group) => ({ label: group.label, color: group.color, symbol: 'circle' }));
  if (dumbbell.legend !== false && !(typeof dumbbell.legend === 'object' && dumbbell.legend.show === false)) {
    const position = typeof dumbbell.legend === 'object' ? dumbbell.legend.position ?? 'top' : 'top';
    content = drawCategoricalLegend(surface, tokens, content, legendEntries, position);
  }
  return content;
}

function valueReserveWidth(dumbbell: DumbbellSpec, model: DumbbellModel, content: Rect, tokens: ThemeTokens): number {
  if (!dumbbell.labels) return 0;
  const valueFont = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.normal);
  const widestValue = measureMax(
    model.rows.flatMap((row) => row.dots.map((dot) => formatDumbbellValue(dot.value, model.format))),
    valueFont,
  );
  return Math.min(content.width * 0.2, widestValue + 9);
}

function drawDumbbellAxis(
  surface: Surface,
  tokens: ThemeTokens,
  size: Size,
  plot: Rect,
  domain: [number, number],
  format: string | undefined,
  mapX: (value: number) => number,
): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.strokeStyle = tokens.color.grid;
  ctx.lineWidth = 1;
  let tickRight = -Infinity;
  const tickFont = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.normal);
  for (const tick of numericTicks(domain[0], domain[1], 6)) {
    const x = mapX(tick);
    ctx.beginPath();
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.height);
    ctx.stroke();
    const text = valueLabel(tick, format);
    const textW = measureText(text, tickFont).width;
    const budget = Math.min(86, Math.max(0, plot.x + plot.width - plot.x));
    const left = clamp(x - budget / 2, 0, size.width - budget);
    if (budget < 12 || textW > budget || left < tickRight + 4) {
      surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false, example: text, path: '/format' });
      continue;
    }
    addOverlayText(surface, tokens, {
      left,
      top: plot.y + plot.height + 6,
      width: budget,
      text,
      color: tokens.color.textMuted,
      size: tokens.font.size.tiny,
      align: 'center',
      maxWidth: budget,
    });
    tickRight = left + Math.min(textW, budget);
  }
  ctx.restore();
}

interface DumbbellRowsContext {
  surface: Surface;
  dumbbell: DumbbellSpec;
  model: DumbbellModel;
  tokens: ThemeTokens;
  size: Size;
  content: Rect;
  plot: Rect;
  leftGutter: number;
  categoryField: string;
  emphasis: RenderContext['emphasis'] | null;
  x: (value: number) => number;
  yBand: ReturnType<typeof bandScale>;
  groupByKey: Map<string, DumbbellGroup>;
  pen: RoughPen | null;
}

function addDumbbellRowLabels(ctx: DumbbellRowsContext, row: PixelRow, rowIndex: number, rowLabelEvery: number, labelFont: string): void {
  const { surface, tokens, content, leftGutter } = ctx;
  if (rowIndex % rowLabelEvery === 0) {
    const labelWidth = Math.max(0, leftGutter - tokens.spacing.sm);
    if (labelWidth >= 12 && measureText(row.catLabel, labelFont).width <= labelWidth * 2) {
      addOverlayText(surface, tokens, {
        left: content.x,
        top: row.y,
        width: labelWidth,
        text: row.catLabel,
        color: tokens.color.text,
        size: tokens.font.size.small,
        align: 'right',
        transform: 'translateY(-50%)',
        maxWidth: labelWidth,
      });
    } else {
      surface.labels?.omit({ role: 'axis-label', reason: 'unreadable', required: true, example: row.catLabel, path: '/encoding/category' });
    }
  } else {
    surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: true, example: row.catLabel, path: '/encoding/category' });
  }
}

function addDumbbellValueLabels(ctx: DumbbellRowsContext, pixelDots: PixelDot[], cy: number, dotR: number): void {
  if (!ctx.dumbbell.labels) return;
  const labelGap = Math.round(dotR + 4);
  const valueFont = fontString(ctx.tokens.font.size.tiny, ctx.tokens.font.family, ctx.tokens.font.weight.normal);
  for (let i = 0; i < pixelDots.length; i++) {
    const dot = pixelDots[i];
    const text = formatDumbbellValue(dot.value, ctx.model.format);
    const textW = measureText(text, valueFont).width;
    const preferLeft = i === 0 && pixelDots.length > 1;
    const leftSpace = Math.max(0, dot.x - labelGap);
    const rightSpace = Math.max(0, ctx.size.width - dot.x - labelGap);
    const atLeft = preferLeft ? leftSpace >= 14 || leftSpace >= rightSpace : rightSpace < 14 && leftSpace > rightSpace;
    const budget = Math.min(64, atLeft ? leftSpace : rightSpace);
    if (budget < 12 || (textW > budget && budget < textW * 0.45)) {
      ctx.surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: false, example: text, path: '/labels' });
      continue;
    }
    addOverlayText(ctx.surface, ctx.tokens, {
      left: atLeft ? dot.x - labelGap : dot.x + labelGap,
      top: cy,
      width: budget,
      text,
      color: ctx.tokens.color.textMuted,
      size: ctx.tokens.font.size.tiny,
      align: atLeft ? 'right' : 'left',
      transform: atLeft ? 'translate(-100%,-50%)' : 'translateY(-50%)',
      maxWidth: budget,
    });
  }
}

function drawDumbbellRows(ctx: DumbbellRowsContext): PixelRow[] {
  const pixelRows: PixelRow[] = [];
  const draw = ctx.surface.marks.ctx;
  // Size dots (and their connector) to the row band so sparse, tall charts read
  // as substantial rather than a few small dots lost in whitespace.
  const dotR = Math.max(4, Math.min(13, ctx.yBand.bandwidth * 0.16));
  const connectorW = Math.max(3, Math.min(9, dotR * 0.7));
  const rowLabelEvery = Math.max(1, Math.ceil((ctx.tokens.font.size.small * 1.2 + 2) / Math.max(1, ctx.yBand.step)));
  const labelFont = fontString(ctx.tokens.font.size.small, ctx.tokens.font.family, ctx.tokens.font.weight.normal);
  for (const row of ctx.model.rows) {
    const bandTop = ctx.yBand.map(row.catKey);
    if (bandTop === undefined) continue;
    const cy = bandTop + ctx.yBand.bandwidth / 2;
    const pixelDots = row.dots.map((dot) => {
      const group = ctx.groupByKey.get(dot.groupKey);
      return { ...dot, x: ctx.x(dot.value), y: cy, color: group?.color ?? ctx.tokens.color.text, label: group?.label ?? dot.groupKey };
    }).sort((a, b) => a.x - b.x);
    if (pixelDots.length === 0) continue;

    pixelRows.push({ ...row, y: cy, pixelDots });
    const alpha = rowAlpha(ctx.emphasis, { [ctx.categoryField]: row.catRawValue });
    draw.globalAlpha = alpha;
    drawConnector(draw, ctx.pen, pixelDots[0].x, pixelDots[pixelDots.length - 1].x, cy, connectorW, ctx.tokens);
    for (const dot of pixelDots) {
      drawDot(draw, ctx.pen, dot.x, cy, dotR, dot.color, ctx.tokens);
      ctx.surface.evidence?.mark('point', dot.x - dotR, cy - dotR, dotR * 2, dotR * 2, dot.color, alpha, undefined, 1, undefined, alpha < 1);
    }
    if (pixelDots.length > 1) ctx.surface.evidence?.mark('comparison', pixelDots[0].x, cy - connectorW / 2,
      pixelDots[pixelDots.length - 1].x - pixelDots[0].x, connectorW, undefined, alpha);
    draw.globalAlpha = 1;

    addDumbbellRowLabels(ctx, pixelRows[pixelRows.length - 1], pixelRows.length - 1, rowLabelEvery, labelFont);
    addDumbbellValueLabels(ctx, pixelDots, cy, dotR);
  }
  return pixelRows;
}

function nearestDumbbellDot(pixelRows: readonly PixelRow[], px: number, py: number): { row: PixelRow; dot: PixelDot; dist2: number } | null {
  let best: { row: PixelRow; dot: PixelDot; dist2: number } | null = null;
  for (const row of pixelRows) {
    for (const dot of row.pixelDots) {
      const dx = px - dot.x;
      const dy = py - dot.y;
      const dist2 = dx * dx + dy * dy;
      if (dist2 <= 64 && (!best || dist2 < best.dist2)) best = { row, dot, dist2 };
    }
  }
  return best;
}

function buildDumbbellInteraction(plot: Rect, pixelRows: PixelRow[], model: DumbbellModel, categoryField: string): InteractionModel {
  return {
    region: plot,
    hitTest: (px, py) => {
      const hit = nearestDumbbellDot(pixelRows, px, py);
      if (!hit) return null;
      const gap = hit.row.max - hit.row.min;
      return {
        key: `${hit.row.catKey}/${hit.dot.groupKey}`,
        anchorX: hit.dot.x,
        anchorY: hit.dot.y,
        content: {
          title: hit.row.catLabel,
          rows: [
            ...hit.row.pixelDots.map((dot) => ({
              swatch: dot.color,
              label: dot.label,
              value: valueLabel(dot.value, model.format),
              strong: dot.groupKey === hit.dot.groupKey,
            })),
            ...(hit.row.pixelDots.length > 1 ? [{ label: 'gap', value: valueLabel(gap, model.format), muted: true }] : []),
          ],
        },
      };
    },
    pick: (px, py) => {
      const hit = nearestDumbbellDot(pixelRows, px, py);
      if (!hit) return null;
      return { kind: 'point', fields: [categoryField], tuples: [[hit.row.catRawValue]] };
    },
  };
}

export function drawDumbbell(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const dumbbell = spec as DumbbellSpec;
  const model = buildDumbbellModel(dumbbell, tokens, size);
  const ctx = surface.marks.ctx;
  const emphasis = context?.emphasis ?? null;
  const categoryField = dumbbell.encoding.category.field;

  const content = contentWithLegend(surface, tokens, size, dumbbell, model);

  if (model.rows.length === 0 || model.groups.length === 0 || content.width <= 0 || content.height <= 0) {
    drawNoDumbbellValues(surface, tokens, content);
    return;
  }

  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const widestCategory = measureMax(model.rows.map((row) => row.catLabel), labelFont);
  const valueReserve = valueReserveWidth(dumbbell, model, content, tokens);
  const { plot, leftGutter } = layoutPlot(content, widestCategory, valueReserve, tokens);
  if (plot.width <= 8 || plot.height <= 8) return;

  const xScale = linearScale({ domain: model.valueDomain, range: [plot.x, plot.x + plot.width] });
  const yBand = bandScale({ domain: model.categories, range: [plot.y, plot.y + plot.height], paddingInner: 0.45, paddingOuter: 0.25 });
  const groupByKey = new Map<string, DumbbellGroup>(model.groups.map((group) => [group.key, group]));
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;

  drawDumbbellAxis(surface, tokens, size, plot, model.valueDomain, model.format, (value) => xScale.map(value));
  const pixelRows = drawDumbbellRows({
    surface, dumbbell, model, tokens, size, content, plot, leftGutter,
    categoryField, emphasis, x: (value) => xScale.map(value), yBand, groupByKey, pen,
  });

  surface.evidence?.data(pixelRows.reduce((n, row) => n + row.pixelDots.length, 0));
  return buildDumbbellInteraction(plot, pixelRows, model, categoryField);
}