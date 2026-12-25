import { figurePrinter, formatMeasure, formatNumber, formatValue, word } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, FunnelSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Point, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import type { RenderContext } from './index';
import { addOverlayText, drawTitleBlock } from './chrome';
import { spreadCenters } from './labelLayout';
import { categoryColorOf } from '../runtime/categories';
import { rowsAlpha } from './emphasis';
import { perDraw } from './memo';
import { addCenteredEmptyMessage } from './emptyOverlay';
import { lerp, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

export interface Stage {
  key: string;
  label: string;
  value: number;
  category: unknown;
  color: string;
  /** Highlight opacity: full when any of the stage's rows is selected. */
  alpha: number;
  sourceRows?: number;
}

/** Aggregate (sum) value by stage, preserving first-seen order. */
export function buildStages(spec: FunnelSpec, tokens: ThemeTokens, context?: RenderContext): Stage[] {
  const readStage = accessor(spec.encoding.stage.field);
  const readValue = accessor(spec.encoding.value.field);
  const colorOf = categoryColorOf(spec.palette, tokens, spec.encoding.stage.field, spec.data ?? [], context?.sourceData);
  const order: string[] = [];
  const totals = new Map<string, { category: unknown; value: number; rows: Datum[] }>();

  for (const row of spec.data ?? []) {
    const category = readStage(row);
    const key = toKey(category);
    const value = toNumber(readValue(row));
    if (!Number.isFinite(value)) continue;
    const cur = totals.get(key);
    if (cur) {
      cur.value += value;
      cur.rows.push(row);
    } else {
      totals.set(key, { category, value, rows: [row] });
      order.push(key);
    }
  }

  const stages: Stage[] = [];
  for (const key of order) {
    const { category, value, rows } = totals.get(key)!;
    if (value <= 0) continue;
    stages.push({
      key,
      label: formatValue(category, spec.encoding.stage.format) || word('(blank)'),
      value,
      category,
      color: colorOf(key),
      alpha: rowsAlpha(context?.emphasis, rows),
      sourceRows: rows.length,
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
  /** The center line the band is symmetric about. */
  cx: number;
}

/** A stage band as drawn, keyed by stage so an update carries it to its new slot and width. */
interface FunnelMorphBand {
  key: string;
  stage: Stage;
  band: FunnelBand;
  /** The retained share its percent pill shows. */
  pct: number;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for stages arriving or leaving mid-morph. */
  alpha: number;
}

/** `item` at fraction `k` of its height, grown out of (or collapsed onto) its midline. */
function heldBand(item: FunnelMorphBand, k: number, alpha: number): FunnelMorphBand {
  const { band } = item;
  const mid = (band.top + band.bottom) / 2;
  return { ...item, band: { ...band, top: lerp(mid, band.top, k), bottom: lerp(mid, band.bottom, k) }, alpha };
}

const FUNNEL_MORPH: MorphPlan<FunnelMorphBand> = {
  lerp: (a, b, t) => ({
    key: b.key,
    stage: { ...b.stage, value: lerpValue(a.stage.value, b.stage.value, t), color: mixColor(a.stage.color, b.stage.color, t) },
    band: {
      top: lerp(a.band.top, b.band.top, t),
      bottom: lerp(a.band.bottom, b.band.bottom, t),
      topHalf: lerp(a.band.topHalf, b.band.topHalf, t),
      botHalf: lerp(a.band.botHalf, b.band.botHalf, t),
      cx: lerp(a.band.cx, b.band.cx, t),
    },
    pct: lerp(a.pct, b.pct, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => heldBand(b, t, t),
  exit: (a, t) => heldBand(a, 1 - t, a.alpha * (1 - t)),
};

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
  addCenteredEmptyMessage(surface, tokens, content, word('No positive values'));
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
    // Never more than half a band, or many stages in a short chart would turn inside out.
    gap: Math.min(6, Math.max(2, content.height / n / 12), content.height / n / 2),
    bandH: content.height / n,
  };
}

function halfAtY(band: FunnelBand, y: number): number {
  const t = band.bottom === band.top ? 0 : (y - band.top) / (band.bottom - band.top);
  return band.topHalf + (band.botHalf - band.topHalf) * t;
}

function funnelBands(
  content: { x: number; y: number; width: number; height: number },
  stages: readonly Stage[],
  layout: FunnelLayout,
  maxValue: number,
): FunnelBand[] {
  const widthOf = (v: number): number => (Math.max(0, v) / maxValue) * layout.funnelW;
  return stages.map((s, i) => ({
    top: content.y + i * layout.bandH + layout.gap / 2,
    bottom: content.y + (i + 1) * layout.bandH - layout.gap / 2,
    topHalf: widthOf(s.value) / 2,
    botHalf: widthOf(i < stages.length - 1 ? stages[i + 1].value : s.value) / 2,
    cx: layout.cx,
  }));
}

function paintFunnelBands(surface: Surface, spec: ChartSpec, marks: readonly FunnelMorphBand[]): void {
  const ctx = surface.marks.ctx;
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;

  ctx.save();
  for (const { stage, band, emph, alpha: fade } of marks) {
    const { top, bottom, topHalf, botHalf, cx } = band;
    const pts: Point[] = [
      { x: cx - topHalf, y: top },
      { x: cx + topHalf, y: top },
      { x: cx + botHalf, y: bottom },
      { x: cx - botHalf, y: bottom },
    ];

    const alpha = emph * fade;
    ctx.globalAlpha = alpha;
    if (pen) {
      pen.polygon(pts, { fill: stage.color, stroke: stage.color });
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.closePath();
      ctx.fillStyle = stage.color;
      ctx.fill();
    }
    surface.evidence?.mark('stage', cx - Math.max(topHalf, botHalf), top, Math.max(topHalf, botHalf) * 2,
      bottom - top, stage.color, alpha, undefined, 1, undefined, alpha < 1);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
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
  const print = figurePrinter(ctx.stages.map(({ value }) => value), ctx.funnel.encoding.value.format);

  for (const i of labelOrder) {
    const s = ctx.stages[i];
    const band = ctx.bands[i];
    const bandMidY = (band.top + band.bottom) / 2;
    const midY = labelYByIndex.get(i) ?? bandMidY;
    const dim = ctx.alphaOf(s) !== 1;
    const labelTop = clamp(midY - labelBlockH / 2, ctx.content.y, ctx.content.y + ctx.content.height - labelBlockH);
    const valueText = print(s.value);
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
  const { cx } = ctx.bands[index];
  const innerHalf = halfAtY(ctx.bands[index], bandMidY);
  const fitsInside = badgeW + 8 <= innerHalf * 2;
  let badgeLeft = cx;
  let badgeTransform = 'translate(-50%,-50%)';
  if (!fitsInside) {
    badgeLeft = cx + innerHalf + 6;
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
  veilColor: string,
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
  // Focus recedes every stage but the hovered one (the stage itself is never repainted).
  const focusEnabled = hoverFocusEnabled(funnel);
  const funnelArea = { x: layout.funnelX, y: content.y, width: layout.funnelW, height: content.height };
  const focus = (ictx: CanvasRenderingContext2D, index: number, strength: number): void => {
    if (!focusEnabled) return;
    paintCutoutVeil(ictx, funnelArea, veilColor, FOCUS_VEIL * strength, (c) => {
      const b = bands[index];
      c.moveTo(layout.cx - b.topHalf, b.top);
      c.lineTo(layout.cx + b.topHalf, b.top);
      c.lineTo(layout.cx + b.botHalf, b.bottom);
      c.lineTo(layout.cx - b.botHalf, b.bottom);
      c.closePath();
    });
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
            { swatch: s.color, label: measureLabel, value: formatMeasure(s.value, valueFormat) },
            { label: word(mode === 'previous' ? 'vs previous' : 'vs first'), value: formatNumber(pctOf(i), '.1%'), muted: true },
          ],
        },
        paint: (ictx, state) => focus(ictx, i, state.focus),
        draw: (ictx) => focus(ictx, i, 1),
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
  const showLabels = funnel.labels !== false;
  const mode = funnel.percent === 'previous' ? 'previous' : 'first';

  const content = drawTitleBlock(surface, tokens, size, funnel.title, funnel.padding);
  const stages = perDraw(context, 'funnel', () => buildStages(funnel, tokens, context));
  const maxValue = stages.reduce((m, s) => Math.max(m, s.value), 0);

  if (stages.length === 0 || maxValue <= 0 || content.width <= 0 || content.height <= 0) {
    drawNoPositiveFunnel(surface, tokens, content);
    // Stages an update removed still collapse away over the empty message.
    const morph = morphInput<FunnelMorphBand[]>(context);
    const leaving = morph ? morphKeyed(morph.from, [], morph.t, FUNNEL_MORPH).exits : [];
    if (leaving.length > 0) paintFunnelBands(surface, spec, leaving);
    stashMorphFrame(surface, 'funnel', leaving);
    return;
  }

  // Left gutter holds the stage name + value (like a category axis).
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold);
  const layout = funnelLayout(content, stages, labelFont, showLabels);
  const percents = funnelPercents(stages, mode);
  const pctOf = (i: number): number => percents[i] ?? 0;
  surface.evidence?.data(stages.reduce((n, s) => n + (s.sourceRows ?? 0), 0), 'aggregate');
  const bands = funnelBands(content, stages, layout, maxValue);
  // Update morph: bands travel from the ones on screen (new stages grow out of
  // their midline, removed ones collapse onto it) while values and shares count.
  const finals = stages.map((stage, i): FunnelMorphBand =>
    ({ key: stage.key, stage, band: bands[i], pct: pctOf(i), emph: stage.alpha, alpha: 1 }));
  const morph = morphInput<FunnelMorphBand[]>(context);
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, FUNNEL_MORPH) : null;
  const shown = moved ? [...moved.exits, ...moved.items] : finals;
  paintFunnelBands(surface, spec, shown);
  stashMorphFrame(surface, 'funnel', shown);

  if (showLabels) {
    // A stage keeps its label while at least half shown: arrivals gain theirs
    // halfway in, leavers hold theirs until half collapsed.
    const labelled = shown.filter((item) => item.alpha >= 0.5);
    const emphOf = new Map(labelled.map((item) => [item.stage, item.emph]));
    drawFunnelLabels({
      surface, tokens, funnel, content, layout, labelFont,
      stages: labelled.map((item) => item.stage),
      bands: labelled.map((item) => item.band),
      alphaOf: (stage) => emphOf.get(stage) ?? 1,
      pctOf: (i) => labelled[i]?.pct ?? 0,
    });
  }

  return buildFunnelInteraction(content, funnel, stages, bands, layout, mode, pctOf, funnel.background ?? tokens.color.background);
}
