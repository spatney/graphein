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
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { parseColor, rgbaToCss } from '../color';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { addOverlayText } from './chrome';
import { figurePrinter, formatMeasure, word } from '../format';
import { fontString, measureText } from '../render/text';
import { buildWaterfallModel, type WaterfallBar, type WaterfallConnector, type WaterfallModel } from '../runtime/waterfall';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';
import { inkOn } from './legibility';
import { toKey } from '../util/data';
import { lerp, lerpRect, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, switchAt, type MorphPlan } from './morphFrame';

/** A bar as drawn, keyed by stage so an update can carry it to its new level. */
interface WaterfallMorphBar {
  key: string;
  bar: WaterfallBar;
  /** Pixel y of the baseline edge a bar grows from / collapses onto. */
  baseY: number;
  /** Pixel y of the running level the bar ends at (where its connector leaves). */
  endY: number;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for bars arriving or leaving mid-morph. */
  alpha: number;
}

function waterfallMorphBars(model: WaterfallModel, emphAlpha: (bar: WaterfallBar) => number): WaterfallMorphBar[] {
  const { plot } = model;
  const edge = (level: number): number => clamp(model.base.y.scale.map(level), plot.y, plot.y + plot.height);
  return model.bars.map((bar) => ({
    key: bar.sourceIndex === undefined ? '\u0000total' : toKey(bar.stageValue),
    bar,
    baseY: edge(bar.base),
    endY: edge(bar.cumulative),
    emph: emphAlpha(bar),
    alpha: 1,
  }));
}

/** `item` grown to fraction `k` of its height, out of its baseline edge. */
function grownBar(item: WaterfallMorphBar, k: number, alpha: number): WaterfallMorphBar {
  const { rect } = item.bar;
  return {
    ...item,
    bar: { ...item.bar, rect: { x: rect.x, width: rect.width, y: lerp(item.baseY, rect.y, k), height: rect.height * k } },
    endY: lerp(item.baseY, item.endY, k),
    alpha,
  };
}

const WATERFALL_MORPH: MorphPlan<WaterfallMorphBar> = {
  lerp: (a, b, t) => ({
    key: b.key,
    bar: {
      ...b.bar,
      rect: lerpRect(a.bar.rect, b.bar.rect, t),
      color: mixColor(a.bar.color, b.bar.color, t),
      delta: lerpValue(a.bar.delta, b.bar.delta, t),
      displayValue: lerpValue(a.bar.displayValue, b.bar.displayValue, t),
      cumulative: lerpValue(a.bar.cumulative, b.bar.cumulative, t),
      kind: switchAt(a.bar.kind, b.bar.kind, t),
    },
    baseY: lerp(a.baseY, b.baseY, t),
    endY: lerp(a.endY, b.endY, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => grownBar(b, t, t),
  exit: (a, t) => grownBar(a, 1 - t, a.alpha * (1 - t)),
};

/** Connectors between consecutive bars of a morph frame, from their running levels. */
function morphConnectors(items: readonly WaterfallMorphBar[]): WaterfallConnector[] {
  const out: WaterfallConnector[] = [];
  for (let i = 0; i < items.length - 1; i++) {
    const a = items[i].bar;
    const b = items[i + 1].bar;
    if (a.rect.width === 0 || b.rect.width === 0) continue;
    out.push({ x1: a.rect.x + a.rect.width, x2: b.rect.x, y: items[i].endY });
  }
  return out;
}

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

/** What a bar stands for: a step's signed change, a total's level. */
function barText(bar: WaterfallBar, print: (value: number) => string): string {
  if (bar.kind === 'total') return print(bar.displayValue);
  const body = print(bar.delta);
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
  // Bars closer together than a line of text could only carry a stray few labels.
  if (plot.width / Math.max(1, model.slotKeys.length) < size) {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, count: model.bars.length, path: '/labels' });
    return;
  }
  const lineH = size * 1.2;
  const font = fontString(size, tokens.font.family, tokens.font.weight.medium);
  const placed: { x: number; y: number; width: number; height: number }[] = [];
  const print = figurePrinter(model.bars.map((bar) => (bar.kind === 'total' ? bar.displayValue : bar.delta)), model.format);
  for (const bar of model.bars) {
    if (bar.rect.width <= 0 || bar.rect.height <= 0) continue;
    const text = barText(bar, print);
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
    // Above the bar, else inside its top edge, else below a bar too short for that.
    const above = bar.rect.y - lineH - 3;
    const inside = above < plot.y && bar.rect.height >= lineH + 4;
    const top = above >= plot.y ? above : inside ? bar.rect.y + 2 : Math.min(bar.rect.y + bar.rect.height + 3, plot.y + plot.height - lineH);
    const fill = inside ? parseColor(bar.color) : null;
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
      color: fill ? inkOn(fill, tokens) : tokens.color.text,
      background: fill ? rgbaToCss(fill) : undefined,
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
  const represented = model.bars.filter((bar) => bar.sourceIndex !== undefined && bar.rect.height > 0).length;
  surface.evidence?.data(represented, 'derived');
  const emphasis = context?.emphasis ?? null;
  const stageField = waterfall.encoding.stage.field;
  const rows = waterfall.data ?? [];
  const emphAlpha = (bar: WaterfallBar): number => (bar.sourceIndex === undefined ? 1 : rowAlpha(emphasis, rows[bar.sourceIndex]));
  // Update morph: bars travel from the ones on screen (new stages grow out of
  // their baseline, removed ones collapse onto it) over the final axes, and a
  // changed highlight fades rather than snapping.
  const finalBars = waterfallMorphBars(model, emphAlpha);
  const morph = morphInput<WaterfallMorphBar[]>(context);
  const moved = morph ? morphKeyed(morph.from, finalBars, morph.t, WATERFALL_MORPH) : null;
  const alphas = new Map<WaterfallBar, number>();
  for (const item of moved ? [...moved.exits, ...moved.items] : []) alphas.set(item.bar, item.emph * item.alpha);
  stashMorphFrame(surface, 'waterfall', moved ? [...moved.exits, ...moved.items] : finalBars);
  const frame: WaterfallModel = moved
    ? { ...model, bars: [...moved.exits, ...moved.items].map((item) => item.bar) }
    : model;
  // Connector i leaves bar i, so it reads that bar's opacity; leaving bars have none.
  const linked: WaterfallModel = moved
    ? { ...model, bars: moved.items.map((item) => item.bar), connectors: morphConnectors(moved.items) }
    : model;
  const labelled: WaterfallModel = moved
    ? { ...model, bars: moved.items.filter((item) => item.alpha >= 0.5).map((item) => item.bar) }
    : model;
  const alphaOf = (bar: WaterfallBar): number => alphas.get(bar) ?? emphAlpha(bar);

  drawAxesUnderlay(surface, model.base);
  drawConnectors(surface, linked, alphaOf);
  drawBars(surface, frame, alphaOf);
  drawLabels(surface, labelled);
  drawOverlay(surface, model.base);

  if (model.bars.length === 0) {
    addOverlayText(surface, tokens, {
      left: model.plot.x,
      top: model.plot.y + Math.max(0, (model.plot.height - tokens.font.size.small * 1.2) / 2),
      width: model.plot.width,
      text: word('No values'),
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      align: 'center',
      role: 'other',
    });
    return;
  }

  const { plot, format } = model;
  const valueLabel = waterfall.encoding.value.title ?? waterfall.encoding.value.field;
  const fmtNum = (v: number): string => formatMeasure(v, format);

  const hitBar = (px: number, py: number): WaterfallBar | null => {
    for (const bar of model.bars) {
      const r = bar.rect;
      if (r.width <= 0 || r.height <= 0) continue;
      if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) return bar;
    }
    return null;
  };
  // Focus recedes every other step of the bridge; the hovered bar stays put.
  const veilColor = waterfall.background ?? tokens.color.background;
  const focusEnabled = hoverFocusEnabled(waterfall);
  const focusBar = (ictx: CanvasRenderingContext2D, bar: WaterfallBar, strength: number): void => {
    if (!focusEnabled) return;
    paintCutoutVeil(ictx, plot, veilColor, FOCUS_VEIL * strength, (c) =>
      c.rect(bar.rect.x - 1, bar.rect.y - 1, bar.rect.width + 2, bar.rect.height + 2));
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
              { swatch: bar.color, label: word('Change'), value: barText(bar, fmtNum) },
              { label: word('Running total'), value: fmtNum(bar.cumulative), muted: true },
            ];
      return {
        key: bar.key,
        anchorX: bar.rect.x + bar.rect.width / 2,
        anchorY: bar.rect.y,
        content: { title: bar.label, rows },
        paint: (ictx, state) => focusBar(ictx, bar, state.focus),
        draw: (ictx) => focusBar(ictx, bar, 1),
      };
    },
    pick: (px, py) => {
      const bar = hitBar(px, py);
      if (!bar || bar.stageValue === undefined) return null;
      return { kind: 'point', fields: [stageField], tuples: [[bar.stageValue]] };
    },
  };
}
