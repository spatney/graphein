import { ordinalColorScale, rgbaToCss } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, FunnelSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Point, RGBA, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { addOverlayText, CHROME_PAD, drawTitleBlock } from './chrome';
import { spreadCenters } from './labelLayout';

export interface Stage {
  key: string;
  label: string;
  value: number;
  category: unknown;
  color: string;
  rgba: RGBA;
  sourceRows?: number;
}

/** Aggregate (sum) value by stage, preserving first-seen order. */
export function buildStages(spec: FunnelSpec, palette: string[]): Stage[] {
  const readStage = accessor(spec.encoding.stage.field);
  const readValue = accessor(spec.encoding.value.field);
  const colorScale = ordinalColorScale({ palette });
  const order: string[] = [];
  const totals = new Map<string, { category: unknown; value: number; count: number }>();

  for (const row of spec.data ?? []) {
    const category = readStage(row);
    const key = toKey(category);
    const value = toNumber(readValue(row));
    if (!Number.isFinite(value)) continue;
    const cur = totals.get(key);
    if (cur) { cur.value += value; cur.count++; }
    else {
      totals.set(key, { category, value, count: 1 });
      order.push(key);
    }
  }

  const stages: Stage[] = [];
  for (const key of order) {
    const { category, value, count } = totals.get(key)!;
    if (value <= 0) continue;
    const rgba = colorScale.map(key);
    stages.push({
      key,
      label: key === '' ? '(blank)' : key,
      value,
      category,
      color: rgbaToCss(rgba),
      rgba,
      sourceRows: count,
    });
  }
  return stages;
}

function safeRatio(numerator: number, denominator: number): number {
  return Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0 ? numerator / denominator : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function funnelPercents(stages: Pick<Stage, 'value'>[], mode: 'first' | 'previous' = 'first'): number[] {
  return stages.map((stage, i) => {
    if (mode === 'previous') return i === 0 ? 1 : safeRatio(stage.value, stages[i - 1].value);
    return safeRatio(stage.value, stages[0]?.value ?? 0);
  });
}

interface FunnelBand {
  top: number;
  bottom: number;
  topHalf: number;
  botHalf: number;
}

interface FunnelLayout {
  labelW: number;
  funnelX: number;
  funnelW: number;
  cx: number;
  bandH: number;
  gap: number;
}

interface FunnelLabelContext {
  surface: Surface;
  tokens: ThemeTokens;
  funnel: FunnelSpec;
  content: { x: number; y: number; width: number; height: number };
  stages: Stage[];
  bands: FunnelBand[];
  layout: FunnelLayout;
  labelFont: string;
  alphaOf: (stage: Stage) => number;
  pctOf: (index: number) => number;
}

function drawNoPositiveFunnel(
  surface: Surface,
  tokens: ThemeTokens,
  content: { x: number; y: number; width: number; height: number },
): void {
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text: 'No positive values',
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

function funnelLayout(
  content: { x: number; y: number; width: number; height: number },
  stages: readonly Stage[],
  labelFont: string,
  showLabels: boolean,
): FunnelLayout {
  let labelW = 0;
  if (showLabels) {
    for (const s of stages) labelW = Math.max(labelW, measureText(s.label, labelFont).width);
    labelW = Math.min(content.width * 0.34, labelW + 14);
  }
  const funnelX = content.x + labelW;
  const funnelW = content.width - labelW;
  const n = stages.length;
  return {
    labelW,
    funnelX,
    funnelW,
    cx: funnelX + funnelW / 2,
    gap: Math.min(6, Math.max(2, content.height / n / 12)),
    bandH: content.height / n,
  };
}

function halfAtY(band: FunnelBand, y: number): number {
  const t = band.bottom === band.top ? 0 : (y - band.top) / (band.bottom - band.top);
  return band.topHalf + (band.botHalf - band.topHalf) * t;
}

function drawFunnelBands(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  content: { x: number; y: number; width: number; height: number },
  stages: Stage[],
  layout: FunnelLayout,
  maxValue: number,
  alphaOf: (stage: Stage) => number,
): FunnelBand[] {
  const ctx = surface.marks.ctx;
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  const widthOf = (v: number): number => (Math.max(0, v) / maxValue) * layout.funnelW;
  const bands: FunnelBand[] = [];

  ctx.save();
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    const top = content.y + i * layout.bandH + layout.gap / 2;
    const bottom = content.y + (i + 1) * layout.bandH - layout.gap / 2;
    const topHalf = widthOf(s.value) / 2;
    const nextValue = i < stages.length - 1 ? stages[i + 1].value : s.value;
    const botHalf = widthOf(nextValue) / 2;
    bands.push({ top, bottom, topHalf, botHalf });

    const pts: Point[] = [
      { x: layout.cx - topHalf, y: top },
      { x: layout.cx + topHalf, y: top },
      { x: layout.cx + botHalf, y: bottom },
      { x: layout.cx - botHalf, y: bottom },
    ];

    const alpha = alphaOf(s);
    ctx.globalAlpha = alpha;
    if (pen) {
      pen.polygon(pts, { fill: s.color, stroke: s.color });
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.closePath();
      ctx.fillStyle = s.color;
      ctx.fill();
    }
    surface.evidence?.mark('stage', layout.cx - Math.max(topHalf, botHalf), top, Math.max(topHalf, botHalf) * 2,
      bottom - top, s.color, alpha, undefined, 1, undefined, alpha < 1);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  return bands;
}

function labelledStageIndexes(ctx: FunnelLabelContext, labelBlockH: number): number[] {
  const labelBudget = Math.max(0, ctx.layout.labelW - 8);
  const capacity = Math.max(1, Math.floor(ctx.content.height / Math.max(labelBlockH, ctx.tokens.font.size.small * 1.2)));
  const candidates = ctx.stages
    .map((stage, i) => ({ i, value: stage.value }))
    .filter(
      ({ i }) =>
        labelBudget >= 8 &&
        measureText(ctx.stages[i].label, ctx.labelFont).width <= labelBudget * 2,
    );
  const labelled = new Set(
    (candidates.length <= capacity
      ? candidates.map((item) => item.i)
      : candidates
          .sort((a, b) => b.value - a.value || a.i - b.i)
          .slice(0, capacity)
          .map((item) => item.i)
    ).sort((a, b) => a - b),
  );
  ctx.surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true,
    count: ctx.stages.length - labelled.size, path: '/labels' });
  return [...labelled];
}

function drawFunnelLabelRows(ctx: FunnelLabelContext, labelOrder: number[], labelYs: number[], labelBlockH: number, valuesFitVertically: boolean): void {
  const rowGap = 2;
  const valueFont = fontString(ctx.tokens.font.size.tiny, ctx.tokens.font.family, ctx.tokens.font.weight.normal);
  const labelBudget = Math.max(0, ctx.layout.labelW - 8);
  const labelYByIndex = new Map(labelOrder.map((i, k) => [i, labelYs[k]]));

  for (const i of labelOrder) {
    const s = ctx.stages[i];
    const band = ctx.bands[i];
    const bandMidY = (band.top + band.bottom) / 2;
    const midY = labelYByIndex.get(i) ?? bandMidY;
    const dim = ctx.alphaOf(s) !== 1;
    const labelTop = clamp(midY - labelBlockH / 2, ctx.content.y, ctx.content.y + ctx.content.height - labelBlockH);
    const valueText = formatValue(s.value, ctx.funnel.encoding.value.format);
    // Stage name + value in the left gutter.
    addOverlayText(ctx.surface, ctx.tokens, {
      left: ctx.content.x,
      top: labelTop,
      text: s.label,
      color: ctx.tokens.color.text,
      size: ctx.tokens.font.size.small,
      weight: ctx.tokens.font.weight.bold,
      opacity: dim ? 0.5 : 1,
      maxWidth: labelBudget,
    });
    if (valuesFitVertically && measureText(valueText, valueFont).width <= labelBudget) addOverlayText(ctx.surface, ctx.tokens, {
      left: ctx.content.x,
      top: labelTop + ctx.tokens.font.size.small * 1.2 + rowGap,
      text: valueText,
      color: ctx.tokens.color.textMuted,
      size: ctx.tokens.font.size.tiny,
      opacity: dim ? 0.5 : 1,
      maxWidth: labelBudget,
    });
    else ctx.surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, example: valueText, path: '/labels' });

    drawFunnelPercentPill(ctx, i, midY, bandMidY, dim);
  }
}

function drawFunnelPercentPill(ctx: FunnelLabelContext, index: number, midY: number, bandMidY: number, dim: boolean): void {
  // Retained % in a themed pill so it reads identically on every fill. When
  // the pill is wider than the segment at this row, place it just outside to
  // the right instead of letting the text spill over the narrow band.
  const pctText = `${Math.round(ctx.pctOf(index) * 100)}%`;
  const padX = 7;
  const badgeW = Math.ceil(measureText(pctText, ctx.labelFont).width) + padX * 2 + 2;
  const innerHalf = halfAtY(ctx.bands[index], bandMidY);
  const fitsInside = badgeW + 8 <= innerHalf * 2;
  let badgeLeft = ctx.layout.cx;
  let badgeTransform = 'translate(-50%,-50%)';
  if (!fitsInside) {
    badgeLeft = ctx.layout.cx + innerHalf + 6;
    const maxLeft = ctx.content.x + ctx.content.width - badgeW;
    if (badgeLeft > maxLeft) badgeLeft = maxLeft;
    badgeTransform = 'translate(0,-50%)';
  }
  addOverlayText(ctx.surface, ctx.tokens, {
    left: badgeLeft,
    top: midY,
    text: pctText,
    color: ctx.tokens.color.text,
    size: ctx.tokens.font.size.small,
    weight: ctx.tokens.font.weight.bold,
    opacity: dim ? 0.55 : 1,
    transform: badgeTransform,
    pill: { background: ctx.tokens.color.surface, border: ctx.tokens.color.border, padX },
    maxWidth: badgeW,
  });
}

function drawFunnelLabels(ctx: FunnelLabelContext): void {
  const rowGap = 2;
  const fullBlockH = ctx.tokens.font.size.small * 1.2 + rowGap + ctx.tokens.font.size.tiny * 1.2;
  const valuesFitVertically = ctx.layout.bandH >= fullBlockH;
  const labelBlockH = valuesFitVertically ? fullBlockH : ctx.tokens.font.size.small * 1.2;
  const labelOrder = labelledStageIndexes(ctx, labelBlockH);
  const labelYs = spreadCenters(
    labelOrder.map((i) => (ctx.bands[i].top + ctx.bands[i].bottom) / 2),
    labelBlockH,
    ctx.content.y + labelBlockH / 2,
    ctx.content.y + ctx.content.height - labelBlockH / 2,
  );
  drawFunnelLabelRows(ctx, labelOrder, labelYs, labelBlockH, valuesFitVertically);
}

function buildFunnelInteraction(
  content: { x: number; y: number; width: number; height: number },
  funnel: FunnelSpec,
  stages: Stage[],
  bands: FunnelBand[],
  layout: FunnelLayout,
  mode: 'first' | 'previous',
  pctOf: (index: number) => number,
): InteractionModel {
  const stageField = funnel.encoding.stage.field;
  const valueFormat = funnel.encoding.value.format;
  const measureLabel = funnel.encoding.value.title ?? funnel.encoding.value.field;
  const hitIndex = (px: number, py: number): number => {
    for (let i = 0; i < stages.length; i++) {
      const b = bands[i];
      if (py < b.top || py > b.bottom) continue;
      if (Math.abs(px - layout.cx) <= halfAtY(b, py)) return i;
    }
    return -1;
  };

  return {
    region: { x: content.x, y: content.y, width: content.width, height: content.height },
    hitTest: (px, py) => {
      const i = hitIndex(px, py);
      if (i < 0) return null;
      const s = stages[i];
      return {
        key: s.key,
        anchorX: px,
        anchorY: py,
        content: {
          title: s.label,
          rows: [
            { swatch: s.color, label: measureLabel, value: formatValue(s.value, valueFormat) },
            { label: mode === 'previous' ? 'vs previous' : 'vs first', value: `${(pctOf(i) * 100).toFixed(1)}%`, muted: true },
          ],
        },
      };
    },
    pick: (px, py) => {
      const i = hitIndex(px, py);
      if (i < 0) return null;
      return { kind: 'point', fields: [stageField], tuples: [[stages[i].category]] };
    },
  };
}

export function drawFunnel(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const funnel = spec as FunnelSpec;
  const stageField = funnel.encoding.stage.field;
  const showLabels = funnel.labels !== false;
  const mode = funnel.percent === 'previous' ? 'previous' : 'first';
  const emphasis = context?.emphasis ?? null;

  const content = drawTitleBlock(surface, tokens, size, funnel.title);
  const stages = buildStages(funnel, tokens.color.palette);
  const maxValue = stages.reduce((m, s) => Math.max(m, s.value), 0);

  if (stages.length === 0 || maxValue <= 0 || content.width <= 0 || content.height <= 0) {
    drawNoPositiveFunnel(surface, tokens, content);
    return;
  }

  // Left gutter holds the stage name + value (like a category axis).
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold);
  const layout = funnelLayout(content, stages, labelFont, showLabels);
  const alphaOf = (s: Stage): number =>
    emphasis ? (emphasis.match({ [stageField]: s.category }) ? 1 : emphasis.dim) : 1;
  const percents = funnelPercents(stages, mode);
  const pctOf = (i: number): number => percents[i] ?? 0;
  surface.evidence?.data(stages.reduce((n, s) => n + (s.sourceRows ?? 0), 0), 'aggregate');
  const bands = drawFunnelBands(surface, spec, tokens, content, stages, layout, maxValue, alphaOf);

  if (showLabels) {
    drawFunnelLabels({ surface, tokens, funnel, content, stages, bands, layout, labelFont, alphaOf, pctOf });
  }

  return buildFunnelInteraction(content, funnel, stages, bands, layout, mode, pctOf);
}
