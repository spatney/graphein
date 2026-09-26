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
  const available = Math.max(0, frame.originX + frame.width - labelLeft - 2);
  const labelBudget = Math.max(0, Math.min(available, frame.y2LabelMaxWidth ?? available));
  const layerIndex = model.layers.findIndex((layer) => layer.side === 'right');
  const axisPath = `/layers/${layerIndex}/encoding/y`;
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
  surface.labels?.omit({ role: 'axis-label', reason: 'unreadable', required: keptTicks.length === 0,
    count: model.right.ticks.length - ticks.length, axis: 'y', path: axisPath });
  surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false,
    count: ticks.length - keptTicks.length, axis: 'y', path: axisPath });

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
      axis: 'y',
      path: axisPath,
    });
  }

  if (model.right.title && frame.dropped.includes('axis-titles')) {
    surface.labels?.omit({ role: 'axis-title', reason: 'frame', required: true,
      example: model.right.title, path: `/layers/${layerIndex}` });
  } else if (model.right.title) {
    addOverlayText(surface, tokens, {
      left: frame.originX + frame.width - Math.round(f.size.base * 0.4),
      top: plot.y + plot.height / 2,
      text: model.right.title,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translate(-50%, -50%) rotate(90deg)',
      maxWidth: plot.height,
      role: 'axis-title',
      axis: 'y',
      path: `/layers/${layerIndex}`,
    });
  }
}

function prepareAxisLabels(model: ComboModel): void {
  if (model.wrappedXLabels) return;
  if (model.spec.axes?.x?.labelAngle !== undefined) return;
  if (model.x.kind !== 'band' || model.xTicks.length <= 1) return;
  const { font } = model.tokens;
  const smallFont = fontString(font.size.small, font.family, font.weight.normal);
  const budget = Math.max(0, model.frame.xLabelMaxWidth);
  const readable = (text: string): boolean =>
    budget > 0 &&
    (measureText(text, smallFont).width <= budget ||
      ellipsize(text, budget, smallFont).length / Math.max(1, text.length) >= 0.5);
  model.xTicks = model.xTicks.filter((t) => readable(t.label));
  model.base.xTicks = model.xTicks;
  for (const lm of model.layers) lm.model.xTicks = model.xTicks;
}

export function drawCombo(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('derived');
  const model = buildComboModel(spec as ComboSpec, tokens, size);
  const beforeLabels = model.xTicks.length;
  prepareAxisLabels(model);
  if (model.base.spec.axes?.x?.labels !== false && model.base.spec.axes?.x?.show !== false) {
    surface.labels?.omit({ role: 'axis-label', reason: 'unreadable', required: true,
      count: beforeLabels - model.xTicks.length, axis: 'x', path: '/axes/x' });
  }
  const emphasis = context?.emphasis ?? null;
  for (const lm of model.layers) lm.model.emphasis = emphasis;
  const axisModel = model.wrappedXLabels ? { ...model.base,
    xTicks: model.base.xTicks.map((tick) => ({ ...tick, label: '' })),
    spec: { ...model.base.spec, axes: { ...model.base.spec.axes, x: { ...model.base.spec.axes?.x, labels: false } } },
  } : model.base;

  // Gridlines + x baseline/ticks (primary axis), then the secondary axis marks.
  drawAxesUnderlay(surface, axisModel);
  drawRightAxisMarks(surface, model);

  // Layer marks, in declaration order (later layers paint on top).
  const labelAngle = model.frame.xLabelAngle;
  for (const lm of model.layers) renderLayer(surface, lm);
  model.frame.xLabelAngle = labelAngle;
  // Rows can participate in several differently-bound layers; summing them is not source-row coverage.
  surface.evidence?.unknownData('derived');

  // Axis/title/legend text (primary axis) + the secondary axis labels.
  drawOverlay(surface, axisModel);
  if (model.wrappedXLabels) {
    const width = Math.max(0, model.plot.width / model.xTicks.length - 8);
    const lineHeight = Math.ceil(tokens.font.size.small * 1.2 + 2);
    model.wrappedXLabels.forEach((lines, i) => {
      for (let line = 0; line < lines.length; line++) {
        const element = addOverlayText(surface, tokens, {
          left: model.xTicks[i].pos, top: model.plot.y + model.plot.height + TICK_SIZE + 3 + line * lineHeight,
          text: lines[line], color: tokens.color.textMuted, size: tokens.font.size.small,
          maxWidth: width, transform: 'translateX(-50%)', role: 'axis-label', axis: 'x', path: '/encoding/x',
        });
        if (element) element.title = model.xTicks[i].label;
      }
    });
  }
  drawRightAxisLabels(surface, model);

  const interactions = model.layers
    .map((layer) => buildCartesianInteraction(layer.model))
    .filter((interaction): interaction is InteractionModel => interaction != null);
  if (interactions.length === 0) return undefined;
  return {
    region: model.plot,
    hitTest: (px, py) => {
      const hits = interactions.map((interaction) => interaction.hitTest(px, py)).filter((hit) => hit != null);
      if (hits.length === 0) return null;
      const first = hits[0]!;
      return {
        ...first,
        content: {
          title: first.content.title,
          rows: hits.flatMap((hit) => hit!.content.rows),
        },
        draw: (ctx) => {
          for (const hit of hits) hit!.draw?.(ctx);
        },
      };
    },
    pick: (px, py) => {
      for (const interaction of interactions) {
        const pick = interaction.pick?.(px, py);
        if (pick) return pick;
      }
      return null;
    },
    legendHits: interactions.flatMap((interaction) => interaction.legendHits ?? []),
  };
}

function renderLayer(surface: Surface, lm: ComboLayerModel): void {
  if (lm.mark !== 'bar') {
    MARK_RENDERERS[lm.mark](surface, lm.model);
    return;
  }
  const model = lm.model;
  drawBar(surface, { ...model, frame: { ...model.frame }, spec: {
    ...model.spec, axes: { ...model.spec.axes, x: { ...model.spec.axes?.x, labels: false } },
  } });
}
