/**
 * Combo / dual-axis renderer.
 *
 * A custom renderer (it owns its full layout): it resolves a {@link ComboModel},
 * paints the shared left/x axis chrome via the existing `drawAxesUnderlay` /
 * `drawOverlay`, draws each layer with its native mark renderer, then adds the
 * secondary (right) axis. Hover/selection reuse the primary layer's interaction.
 */

import type { Surface } from '../render/surface';
import type { Size } from '../types';
import type { ChartSpec, ComboSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import { buildCartesianInteraction } from '../interaction/cartesian';
import { ellipsize, fontString, measureText } from '../render/text';
import { crisp } from '../util/math';
import { TICK_SIZE } from '../layout';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { buildComboModel, type ComboLayerModel, type ComboModel } from '../runtime/combo';
import type { RenderContext } from './index';
import { drawLine } from './line';
import { drawArea } from './area';
import { drawBar } from './bar';
import { drawScatter } from './scatter';
import { addOverlayText } from './chrome';

const MARK_RENDERERS = {
  line: drawLine,
  area: drawArea,
  bar: drawBar,
  scatter: drawScatter,
} as const;

/** Subtle right-axis tick marks on the marks canvas. */
function drawRightAxisMarks(surface: Surface, model: ComboModel): void {
  if (!model.right) return;
  const ctx = surface.marks.ctx;
  const { plot, tokens } = model;
  const x = plot.x + plot.width;
  ctx.save();
  ctx.strokeStyle = tokens.color.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const t of model.right.ticks) {
    const y = crisp(t.pos);
    ctx.moveTo(x, y);
    ctx.lineTo(x + TICK_SIZE, y);
  }
  ctx.stroke();
  ctx.restore();
}

/** Right y-axis tick labels + axis title in the HTML overlay. */
function drawRightAxisLabels(surface: Surface, model: ComboModel): void {
  if (!model.right) return;
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const labelLeft = plot.x + plot.width + TICK_SIZE + 4;
  const labelBudget = Math.max(0, frame.originX + frame.width - labelLeft - 2);
  const readable = (text: string, maxWidth: number): boolean =>
    maxWidth > 0 &&
    (measureText(text, smallFont).width <= maxWidth ||
      ellipsize(text, maxWidth, smallFont).length / Math.max(1, text.length) >= 0.5);
  const ticks = model.right.ticks.filter((t) => readable(t.label, labelBudget));
  const minGap = f.size.small * 1.35;
  const keptTicks: typeof ticks = [];
  for (const t of ticks) {
    if (keptTicks.every((k) => Math.abs(k.pos - t.pos) >= minGap)) keptTicks.push(t);
  }

  for (const t of keptTicks) {
    addOverlayText(surface, tokens, {
      left: labelLeft,
      top: t.pos,
      text: t.label,
      color: tokens.color.textMuted,
      size: f.size.small,
      transform: 'translateY(-50%)',
      maxWidth: labelBudget,
      role: 'axis-label',
    });
  }

  if (model.right.title) {
    addOverlayText(surface, tokens, {
      left: frame.width - Math.round(f.size.base * 0.4),
      top: plot.y + plot.height / 2,
      text: model.right.title,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translate(-50%, -50%) rotate(90deg)',
      maxWidth: plot.height,
      role: 'axis-title',
    });
  }
}

function prepareAxisLabels(model: ComboModel): void {
  if (model.frame.density === 'compact') {
    model.base.spec.encoding.y.title = undefined;
    if (model.base.spec.axes?.y) model.base.spec.axes.y.title = undefined;
    if (model.right) model.right.title = undefined;
  }
  if (model.x.kind !== 'band' || model.xTicks.length <= 1) return;
  const { font, spacing } = model.tokens;
  const smallFont = fontString(font.size.small, font.family, font.weight.normal);
  const budget = Math.max(0, model.frame.xLabelMaxWidth);
  const readable = (text: string): boolean =>
    budget > 0 &&
    (measureText(text, smallFont).width <= budget ||
      ellipsize(text, budget, smallFont).length / Math.max(1, text.length) >= 0.5);
  model.xTicks = model.xTicks.filter((t) => readable(t.label));
  model.base.xTicks = model.xTicks;
  model.frame.xLabelAngle = 0;

  const widest = model.xTicks.reduce((m, t) => Math.max(m, measureText(t.label, smallFont).width), 0);
  const slot = model.plot.width / Math.max(1, model.xTicks.length);
  const minStep = Math.max(font.size.small * 1.35, widest + spacing.sm);
  if (slot < minStep) {
    const stride = Math.ceil(minStep / Math.max(slot, 1e-6));
    model.xTicks = model.xTicks.filter((_, i) => i % stride === 0);
    model.base.xTicks = model.xTicks;
  }
  for (const lm of model.layers) lm.model.xTicks = model.xTicks;
}

export function drawCombo(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  const model = buildComboModel(spec as ComboSpec, tokens, size);
  prepareAxisLabels(model);
  const emphasis = context?.emphasis ?? null;
  for (const lm of model.layers) lm.model.emphasis = emphasis;

  // Gridlines + x baseline/ticks (primary axis), then the secondary axis marks.
  drawAxesUnderlay(surface, model.base);
  drawRightAxisMarks(surface, model);

  // Layer marks, in declaration order (later layers paint on top).
  for (const lm of model.layers) renderLayer(surface, lm);

  // Axis/title/legend text (primary axis) + the secondary axis labels.
  drawOverlay(surface, model.base);
  drawRightAxisLabels(surface, model);

  // Hover/selection from the primary layer (shared-x crosshair).
  return buildCartesianInteraction(model.layers[0]?.model ?? model.base) ?? undefined;
}

function renderLayer(surface: Surface, lm: ComboLayerModel): void {
  MARK_RENDERERS[lm.mark](surface, lm.model);
}
