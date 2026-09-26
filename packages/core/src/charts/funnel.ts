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

function spreadCenters(ideal: number[], minGap: number, top: number, bottom: number): number[] {
  const ordered = ideal.map((y, i) => ({ i, y })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i].y < ordered[i - 1].y + minGap) ordered[i].y = ordered[i - 1].y + minGap;
  }
  const last = ordered[ordered.length - 1];
  if (last && last.y > bottom) {
    const shift = last.y - bottom;
    for (const item of ordered) item.y -= shift;
  }
  if (ordered.length && ordered[0].y < top) {
    let prev = top - minGap;
    for (const item of ordered) {
      item.y = Math.max(item.y, prev + minGap);
      prev = item.y;
    }
  }
  const out = new Array<number>(ideal.length);
  for (const item of ordered) out[item.i] = item.y;
  return out;
}

export function funnelPercents(stages: Pick<Stage, 'value'>[], mode: 'first' | 'previous' = 'first'): number[] {
  return stages.map((stage, i) => {
    if (mode === 'previous') return i === 0 ? 1 : safeRatio(stage.value, stages[i - 1].value);
    return safeRatio(stage.value, stages[0]?.value ?? 0);
  });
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
  const ctx = surface.marks.ctx;
  const stageField = funnel.encoding.stage.field;
  const valueFormat = funnel.encoding.value.format;
  const showLabels = funnel.labels !== false;
  const mode = funnel.percent === 'previous' ? 'previous' : 'first';
  const emphasis = context?.emphasis ?? null;

  const content = drawTitleBlock(surface, tokens, size, funnel.title);
  const stages = buildStages(funnel, tokens.color.palette);
  const maxValue = stages.reduce((m, s) => Math.max(m, s.value), 0);

  if (stages.length === 0 || maxValue <= 0 || content.width <= 0 || content.height <= 0) {
    addOverlayText(surface, tokens, {
      left: content.x,
      top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
      width: content.width,
      text: 'No positive values',
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      align: 'center',
    });
    return;
  }

  // Left gutter holds the stage name + value (like a category axis).
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold);
  let labelW = 0;
  if (showLabels) {
    for (const s of stages) labelW = Math.max(labelW, measureText(s.label, labelFont).width);
    labelW = Math.min(content.width * 0.34, labelW + 14);
  }

  const funnelX = content.x + labelW;
  const funnelW = content.width - labelW;
  const cx = funnelX + funnelW / 2;
  const n = stages.length;
  const gap = Math.min(6, Math.max(2, content.height / n / 12));
  const bandH = content.height / n;
  const widthOf = (v: number): number => (Math.max(0, v) / maxValue) * funnelW;

  const alphaOf = (s: Stage): number =>
    emphasis ? (emphasis.match({ [stageField]: s.category }) ? 1 : emphasis.dim) : 1;
  const percents = funnelPercents(stages, mode);
  const pctOf = (i: number): number => percents[i] ?? 0;

  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  const bands: { top: number; bottom: number; topHalf: number; botHalf: number }[] = [];
  surface.evidence?.data(stages.reduce((n, s) => n + (s.sourceRows ?? 0), 0), 'aggregate');

  ctx.save();
  for (let i = 0; i < n; i++) {
    const s = stages[i];
    const top = content.y + i * bandH + gap / 2;
    const bottom = content.y + (i + 1) * bandH - gap / 2;
    const topHalf = widthOf(s.value) / 2;
    const nextValue = i < n - 1 ? stages[i + 1].value : s.value;
    const botHalf = widthOf(nextValue) / 2;
    bands.push({ top, bottom, topHalf, botHalf });

    const pts: Point[] = [
      { x: cx - topHalf, y: top },
      { x: cx + topHalf, y: top },
      { x: cx + botHalf, y: bottom },
      { x: cx - botHalf, y: bottom },
    ];

    ctx.globalAlpha = alphaOf(s);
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
    surface.evidence?.mark('stage', cx - Math.max(topHalf, botHalf), top, Math.max(topHalf, botHalf) * 2,
      bottom - top, s.color, alphaOf(s), undefined, 1, undefined, alphaOf(s) < 1);
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  const halfAtY = (band: { top: number; bottom: number; topHalf: number; botHalf: number }, y: number): number => {
    const t = band.bottom === band.top ? 0 : (y - band.top) / (band.bottom - band.top);
    return band.topHalf + (band.botHalf - band.topHalf) * t;
  };

  if (showLabels) {
    const rowGap = 2;
    const valueFont = fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.normal);
    const fullBlockH = tokens.font.size.small * 1.2 + rowGap + tokens.font.size.tiny * 1.2;
    const valuesFitVertically = bandH >= fullBlockH;
    const labelBlockH = valuesFitVertically ? fullBlockH : tokens.font.size.small * 1.2;
    const capacity = Math.max(1, Math.floor(content.height / Math.max(labelBlockH, tokens.font.size.small * 1.2)));
    const labelBudget = Math.max(0, labelW - 8);
    const candidates = stages
      .map((stage, i) => ({ i, value: stage.value }))
      .filter(
        ({ i }) =>
          labelBudget >= 8 &&
          measureText(stages[i].label, labelFont).width <= labelBudget * 2,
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
    const labelOrder = [...labelled];
    surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true, count: n - labelled.size, path: '/labels' });
    const labelYs = spreadCenters(
      labelOrder.map((i) => (bands[i].top + bands[i].bottom) / 2),
      labelBlockH,
      content.y + labelBlockH / 2,
      content.y + content.height - labelBlockH / 2,
    );
    const labelYByIndex = new Map(labelOrder.map((i, k) => [i, labelYs[k]]));

    for (let i = 0; i < n; i++) {
      if (!labelled.has(i)) continue;
      const s = stages[i];
      const band = bands[i];
      const bandMidY = (band.top + band.bottom) / 2;
      const midY = labelYByIndex.get(i) ?? bandMidY;
      const dim = alphaOf(s) !== 1;

      // Stage name + value in the left gutter.
      const labelTop = clamp(midY - labelBlockH / 2, content.y, content.y + content.height - labelBlockH);
      const valueText = formatValue(s.value, valueFormat);
      addOverlayText(surface, tokens, {
        left: content.x,
        top: labelTop,
        text: s.label,
        color: tokens.color.text,
        size: tokens.font.size.small,
        weight: tokens.font.weight.bold,
        opacity: dim ? 0.5 : 1,
        maxWidth: labelBudget,
      });
      if (valuesFitVertically && measureText(valueText, valueFont).width <= labelBudget) addOverlayText(surface, tokens, {
        left: content.x,
        top: labelTop + tokens.font.size.small * 1.2 + rowGap,
        text: valueText,
        color: tokens.color.textMuted,
        size: tokens.font.size.tiny,
        opacity: dim ? 0.5 : 1,
        maxWidth: labelBudget,
      });
      else surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, example: valueText, path: '/labels' });

      // Retained % in a themed pill so it reads identically on every fill. When
      // the pill is wider than the segment at this row, place it just outside to
      // the right instead of letting the text spill over the narrow band.
      const pct = pctOf(i);
      const pctText = `${Math.round(pct * 100)}%`;
      const padX = 7;
      const badgeW = Math.ceil(measureText(pctText, labelFont).width) + padX * 2 + 2;
      const innerHalf = halfAtY(band, bandMidY);
      const fitsInside = badgeW + 8 <= innerHalf * 2;
      let badgeLeft = cx;
      let badgeTransform = 'translate(-50%,-50%)';
      if (!fitsInside) {
        badgeLeft = cx + innerHalf + 6;
        const maxLeft = content.x + content.width - badgeW;
        if (badgeLeft > maxLeft) badgeLeft = maxLeft;
        badgeTransform = 'translate(0,-50%)';
      }
      addOverlayText(surface, tokens, {
        left: badgeLeft,
        top: midY,
        text: pctText,
        color: tokens.color.text,
        size: tokens.font.size.small,
        weight: tokens.font.weight.bold,
        opacity: dim ? 0.55 : 1,
        transform: badgeTransform,
        pill: { background: tokens.color.surface, border: tokens.color.border, padX },
        maxWidth: badgeW,
      });
    }
  }

  const measureLabel = funnel.encoding.value.title ?? funnel.encoding.value.field;
  const hitIndex = (px: number, py: number): number => {
    for (let i = 0; i < n; i++) {
      const b = bands[i];
      if (py < b.top || py > b.bottom) continue;
      if (Math.abs(px - cx) <= halfAtY(b, py)) return i;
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
