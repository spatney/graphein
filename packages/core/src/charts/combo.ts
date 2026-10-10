/**
 * Combo / dual-axis renderer.
 *
 * A custom renderer (it owns its full layout): it resolves a {@link ComboModel},
 * paints the shared left/x axis chrome via the existing `drawAxesUnderlay` /
 * `drawOverlay`, draws each layer with its native mark renderer, then adds the
 * secondary (right) axis. Hover/selection reuse the primary layer's interaction.
 */

import type { Surface } from '../render/surface';
import type { Rect, Size } from '../types';
import type { ChartSpec, ComboSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import type { CartesianModel } from '../runtime/cartesian';
import { buildCartesianInteraction } from '../interaction/cartesian';
import { ellipsize, fontString, measureText } from '../render/text';
import { CHROME_VISIBLE, chromeMorph, stashChrome, visibleItems } from '../render/chromeMotion';
import { crisp } from '../util/math';
import { TICK_SIZE } from '../layout';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { blendItems, lerpRect, morphedModel, tickKey, trackScales, type AxisItem, type TickValue } from '../axes/morph';
import { buildComboModel, type ComboLayerModel, type ComboModel } from '../runtime/combo';
import { planGeometryMorph } from '../runtime/morph';
import type { RenderContext } from './index';
import { drawLine, layoutLine } from './line';
import { drawArea, layoutArea } from './area';
import { drawBar, layoutBars } from './bar';
import { drawScatter, layoutScatter } from './scatter';
import { paintGeometry, type CartesianGeometry } from './geometry';
import { addOverlayText } from './chrome';
import { morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

const MARK_RENDERERS = {
  line: drawLine,
  area: drawArea,
  bar: drawBar,
  scatter: drawScatter,
} as const;

/** Each mark renderer's layout pass: the geometry it would paint, without painting it. */
const MARK_LAYOUTS = {
  line: layoutLine,
  area: layoutArea,
  bar: layoutBars,
  scatter: layoutScatter,
} as const;

/** A layer's marks as drawn, keyed by mark + measure so an update carries each layer to its new data. */
interface ComboMorphLayer {
  key: string;
  geometry: CartesianGeometry;
  /** The model the geometry paints with (kept so a removed layer can still fade out). */
  model: CartesianModel;
}

/** `geometry` without marks, so a whole layer grows in or shrinks away like its own new/removed marks. */
function emptied(geometry: CartesianGeometry): CartesianGeometry {
  switch (geometry.kind) {
    case 'bar':
      return { ...geometry, marks: [] };
    case 'line':
      return { ...geometry, series: [] };
    case 'area':
      return { ...geometry, bands: [] };
    case 'scatter':
      return { ...geometry, points: [] };
    default:
      return geometry;
  }
}

/** The cartesian geometry morph from `from` to `to` at `t`, snapping when the pair can't morph. */
function tween(from: CartesianGeometry, to: CartesianGeometry, t: number): CartesianGeometry {
  return planGeometryMorph(from, to)?.at(t) ?? to;
}

const COMBO_MORPH: MorphPlan<ComboMorphLayer> = {
  lerp: (a, b, t) => ({ ...b, geometry: tween(a.geometry, b.geometry, t) }),
  enter: (b, t) => ({ ...b, geometry: tween(emptied(b.geometry), b.geometry, t) }),
  exit: (a, t) => ({ ...a, geometry: tween(a.geometry, emptied(a.geometry), t) }),
};

/** Chrome stash names for the secondary (right) axis: its scale, and the ticks it drew. */
const RIGHT_SCALES = 'combo:right-scales';
const RIGHT_AXIS = 'combo:right-axis';

/** A right-axis tick as drawn (mark or label), keyed by value so a morph can glide it. */
interface RightTick extends AxisItem {
  label: string;
}

/** What one frame drew on the right axis. */
interface RightAxisFrame {
  marks: RightTick[];
  labels: RightTick[];
}

/** The right axis mid-morph: the outgoing frame, its scale, and where the plot is. */
interface RightAxisMotion {
  from: RightAxisFrame;
  t: number;
  fromAt: (value: TickValue) => number | undefined;
  toAt: (value: TickValue) => number | undefined;
  plot: Rect;
}

/**
 * Track the right axis's scale (like the left one) and, while a morph draws,
 * return what it needs to glide: ticks keep their values, so a shared tick moves
 * between scales, a new one slides in from where its value sat on the old scale,
 * and a departing one heads to its place on the new scale while fading.
 */
function trackRightAxis(surface: Surface, model: ComboModel): RightAxisMotion | null {
  const layer = model.right ? model.layers.find((lm) => lm.side === 'right') : undefined;
  if (!layer) return null;
  const scales = trackScales(surface, layer.model, RIGHT_SCALES);
  const morph = scales && !model.sketch ? chromeMorph<RightAxisFrame>(surface, RIGHT_AXIS) : null;
  if (!scales || !morph) return null;
  return {
    from: morph.from,
    t: scales.t,
    fromAt: scales.from.yAt,
    toAt: (v) => layer.model.y.pixel(v),
    plot: lerpRect(scales.from.plot, model.plot, scales.t),
  };
}

const rightTick = (t: { value: TickValue; pos: number; label: string }): RightTick =>
  ({ key: tickKey(t.value), value: t.value, pos: t.pos, alpha: 1, label: t.label });

/** `to` blended from `motion`'s outgoing ticks, or `to` itself outside a morph. */
function blendRightTicks(from: readonly RightTick[], to: readonly RightTick[], motion: RightAxisMotion): RightTick[] {
  return visibleItems(blendItems(from, to, motion.t, motion.fromAt, motion.toAt, (a, b) => a.label === b.label)
    .map(({ item, pos, alpha }) => ({ ...item, pos, alpha })));
}

/** Subtle right-axis tick marks on the marks canvas. Returns the ticks drawn (for the next morph). */
function drawRightAxisMarks(surface: Surface, model: ComboModel, motion: RightAxisMotion | null): RightTick[] {
  if (!model.right) return [];
  const ctx = surface.marks.ctx;
  const { tokens } = model;
  const current = model.right.ticks.map(rightTick);
  if (motion) {
    const drawn = blendRightTicks(motion.from.marks, current, motion);
    const { plot } = motion;
    const x = plot.x + plot.width;
    ctx.save();
    ctx.strokeStyle = tokens.color.axis;
    ctx.lineWidth = 1;
    for (const t of drawn) {
      // Tick marks that have left the plot's span stay hidden, like the gridlines.
      if (t.pos < plot.y - 1 || t.pos > plot.y + plot.height + 1) continue;
      ctx.globalAlpha = Math.min(1, t.alpha);
      ctx.beginPath();
      ctx.moveTo(x, crisp(t.pos));
      ctx.lineTo(x + TICK_SIZE, crisp(t.pos));
      ctx.stroke();
    }
    ctx.restore();
    return drawn;
  }
  const { plot } = model;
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
  return current;
}

/** Right y-axis tick labels + axis title in the HTML overlay. Returns the labels drawn (for the next morph). */
function drawRightAxisLabels(surface: Surface, model: ComboModel, motion: RightAxisMotion | null): RightTick[] {
  if (!model.right) return [];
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

  const current = keptTicks.map(rightTick);
  // Mid-morph the labels glide with their ticks and sit just right of the moving plot.
  const drawn = motion ? blendRightTicks(motion.from.labels, current, motion) : current;
  const at = motion ? motion.plot : plot;
  const left = at.x + at.width + TICK_SIZE + 4;
  for (const t of drawn) {
    const fade = motion ? t.alpha * Math.max(0, 1 - Math.max(at.y - t.pos, t.pos - (at.y + at.height), 0) / 10) : 1;
    if (motion && !(fade > CHROME_VISIBLE)) continue;
    addOverlayText(surface, tokens, {
      left,
      top: t.pos,
      text: t.label,
      color: tokens.color.textMuted,
      size: f.size.small,
      transform: 'translateY(-50%)',
      maxWidth: labelBudget,
      role: 'axis-label',
      axis: 'y',
      path: axisPath,
      ...(fade < 1 ? { opacity: fade } : {}),
    });
  }

  if (model.right.title && frame.dropped.includes('axis-titles')) {
    surface.labels?.omit({ role: 'axis-title', reason: 'frame', required: true,
      example: model.right.title, path: `/layers/${layerIndex}` });
  } else if (model.right.title) {
    addOverlayText(surface, tokens, {
      left: frame.originX + frame.width - Math.round(f.size.base * 0.4),
      top: at.y + at.height / 2,
      text: model.right.title,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translate(-50%, -50%) rotate(90deg)',
      maxWidth: at.height,
      role: 'axis-title',
      axis: 'y',
      path: `/layers/${layerIndex}`,
    });
  }
  return drawn;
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
  const rightMotion = trackRightAxis(surface, model);
  drawAxesUnderlay(surface, axisModel);
  const rightMarks = drawRightAxisMarks(surface, model, rightMotion);

  // Layer marks, in declaration order (later layers paint on top).
  const labelAngle = model.frame.xLabelAngle;
  stashMorphFrame(surface, 'combo', drawLayers(surface, model.layers, context));
  model.frame.xLabelAngle = labelAngle;
  // Rows can participate in several differently-bound layers; summing them is not source-row coverage.
  surface.evidence?.unknownData('derived');

  // Axis/title/legend text (primary axis) + the secondary axis labels.
  drawOverlay(surface, axisModel);
  if (model.wrappedXLabels) {
    const width = Math.max(0, model.plot.width / model.xTicks.length - 8);
    const lineHeight = Math.ceil(tokens.font.size.small * 1.2 + 2);
    // Mid-morph, wrapped category names ride the blended x scale like the other tick labels.
    const moving = morphedModel(surface, axisModel);
    model.wrappedXLabels.forEach((lines, i) => {
      const tick = model.xTicks[i];
      const left = moving === axisModel ? tick.pos : moving.x.pixel(tick.value) ?? tick.pos;
      const top = moving.plot.y + moving.plot.height + TICK_SIZE + 3;
      for (let line = 0; line < lines.length; line++) {
        const element = addOverlayText(surface, tokens, {
          left, top: top + line * lineHeight,
          text: lines[line], color: tokens.color.textMuted, size: tokens.font.size.small,
          maxWidth: width, transform: 'translateX(-50%)', role: 'axis-label', axis: 'x', path: '/encoding/x',
        });
        if (element) element.title = tick.label;
      }
    });
  }
  const rightLabels = drawRightAxisLabels(surface, model, rightMotion);
  if (model.right) stashChrome(surface, RIGHT_AXIS, { marks: rightMarks, labels: rightLabels } satisfies RightAxisFrame);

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

/** The model a layer draws with (bar layers paint on a copy without their own x labels). */
function layerModel(lm: ComboLayerModel): CartesianModel {
  if (lm.mark !== 'bar') return lm.model;
  const model = lm.model;
  return { ...model, frame: { ...model.frame }, spec: {
    ...model.spec, axes: { ...model.spec.axes, x: { ...model.spec.axes?.x, labels: false } },
  } };
}

/**
 * Draw every layer with its mark renderer and return what was painted. During
 * an update morph each layer instead travels from its marks on screen (keyed
 * by mark + measure) via the cartesian geometry morphs: bars grow and slide,
 * lines reshape, points glide; added layers grow in and removed ones fade out.
 */
function drawLayers(surface: Surface, layers: readonly ComboLayerModel[], context?: RenderContext): ComboMorphLayer[] {
  const morph = morphInput<ComboMorphLayer[]>(context);
  const drawn: ComboMorphLayer[] = [];
  for (const lm of layers) {
    const model = layerModel(lm);
    if (morph) model.geometry = MARK_LAYOUTS[lm.mark](model) ?? undefined;
    else MARK_RENDERERS[lm.mark](surface, model);
    if (model.geometry) drawn.push({ key: `${lm.mark}:${model.y.field ?? ''}`, geometry: model.geometry, model });
  }
  if (!morph) return drawn;
  const moved = morphKeyed(morph.from, drawn, morph.t, COMBO_MORPH);
  const frame = [...moved.exits, ...moved.items];
  for (const layer of frame) paintGeometry(surface, layer.model, layer.geometry);
  return frame;
}
