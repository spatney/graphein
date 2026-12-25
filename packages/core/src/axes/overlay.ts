import type { Surface } from '../render/surface';
import type { Rect } from '../types';
import { fontString } from '../render/text';
import { TICK_SIZE } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import { CHROME_VISIBLE, chromeMorph, stashChrome, visibleItems } from '../render/chromeMotion';
import { drawMeasureLegend } from '../charts/measureColors';
import { drawLegend } from './legend';
import { drawAxisTitles, drawTitle } from './title';
import { flatLabelBounds, placeXLabels, resolveXLabels, thinGutterTicks } from './tickLabels';
import { addText, type TextOptions } from './text';
import { AXIS_LABELS, AXIS_SCALES, blendItems, lerpRect, morphedModel, tickKey, type AxisItem, type ScaleFrame } from './morph';

/** A tick label as drawn, keyed by its tick value so a morph can carry it to its new place. */
interface LabelItem extends AxisItem {
  /** The axis whose scale places the label's value. */
  axis: 'x' | 'y';
  /** The text-box coordinate that moves with the tick. */
  along: 'left' | 'top';
  /** The plot the label was laid out against (its gutter edge / baseline). */
  plot: Rect;
  font: string;
  opts: TextOptions;
}

/** Draw all overlay text: tick labels, axis titles, chart title, legend. */
export function drawOverlay(surface: Surface, model: CartesianModel): void {
  drawTickLabels(surface, model, [...gutterTickLabels(surface, model), ...bottomTickLabels(surface, model)]);
  // While a morph draws, axis titles stay centred on the moving plot.
  drawAxisTitles(surface, morphedModel(surface, model));
  drawTitle(surface, model.frame, model.spec, model.tokens);
  recordDroppedLegend(surface, model);
  if (model.frame.legendItems) drawLegend(surface, model.frame.legendItems, model);
  else if (model.measureColors) drawMeasureLegend(surface, model, model.measureColors);
}

/**
 * Paint tick labels. While a morph is drawing, labels glide with their ticks:
 * shared labels move between positions, new ones slide in from where their value
 * sat on the outgoing scale while fading in, and gone ones fade out toward the
 * new scale. Across the axis they follow the moving plot edge, so a gutter that
 * widens (say "3" → "3,000") or a baseline that rises carries the labels along.
 */
function drawTickLabels(surface: Surface, model: CartesianModel, items: LabelItem[]): void {
  const morph = model.sketch ? null : chromeMorph<LabelItem[]>(surface, AXIS_LABELS);
  const scales = morph ? chromeMorph<ScaleFrame>(surface, AXIS_SCALES) : null;
  if (!morph || !scales) {
    for (const item of items) addText(surface, item.font, item.opts);
    stashChrome(surface, AXIS_LABELS, items);
    return;
  }
  const same = (a: LabelItem, b: LabelItem) => a.along === b.along && a.opts.text === b.opts.text;
  const blendAxis = (axis: 'x' | 'y') => blendItems(
    morph.from.filter((item) => item.axis === axis),
    items.filter((item) => item.axis === axis),
    morph.t,
    axis === 'x' ? scales.from.xAt : scales.from.yAt,
    axis === 'x' ? (v) => model.x.pixel(v) : (v) => model.y.pixel(v),
    same,
  );
  // Ticks sliding in from beyond the plot (or out past it) stay hidden there, as
  // their clipped gridlines do, instead of drifting over the legend or title.
  const plot = lerpRect(scales.from.plot, model.plot, morph.t);
  const within = (item: LabelItem, pos: number): number => {
    const [lo, hi] = item.along === 'top' ? [plot.y, plot.y + plot.height] : [plot.x, plot.x + plot.width];
    const outside = pos < lo ? lo - pos : pos > hi ? pos - hi : 0;
    return Math.max(0, 1 - outside / 10);
  };
  /** The label's cross-axis coordinate, moved from its own plot edge to the blended one. */
  const across = (item: LabelItem): Partial<TextOptions> => {
    if (item.along === 'left') return { top: (item.opts.top ?? 0) + (plot.y + plot.height) - (item.plot.y + item.plot.height) };
    // Gutter labels are right-aligned against the plot's left edge.
    const shift = plot.x - item.plot.x;
    return item.opts.align === 'right' && item.opts.width !== undefined
      ? { width: Math.max(0, item.opts.width + shift) }
      : { left: (item.opts.left ?? 0) + shift };
  };
  const drawn = visibleItems([...blendAxis('y'), ...blendAxis('x')].map(({ item, pos, alpha }): LabelItem => ({
    ...item,
    pos,
    alpha,
    plot,
    opts: { ...item.opts, ...across(item), [item.along]: (item.opts[item.along] ?? 0) + (pos - item.pos), opacity: alpha * within(item, pos) },
  })));
  for (const item of drawn) if ((item.opts.opacity ?? 1) > CHROME_VISIBLE) addText(surface, item.font, item.opts);
  stashChrome(surface, AXIS_LABELS, drawn);
}

/**
 * The tick labels that live in the left gutter. Horizontal bar charts swap
 * category/value axes, so the required/axis metadata follows the model
 * orientation rather than a hard-coded x/y side.
 */
function gutterTickLabels(surface: Surface, model: CartesianModel): LabelItem[] {
  const { plot, tokens } = model;
  const f = tokens.font;
  const horizontal = model.orientation === 'horizontal';
  // Axis tick labels. In horizontal bar mode the category axis runs down the left
  // gutter and the value axis along the bottom, so the two label sets swap sides.
  const gutterTicks = horizontal ? model.xTicks : model.yTicks;
  const gutterLabelsOn = horizontal
    ? model.spec.axes?.x?.labels !== false && model.spec.axes?.x?.show !== false
    : model.spec.axes?.y?.labels !== false && model.spec.axes?.y?.show !== false;
  if (!gutterLabelsOn) return [];

  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const { originX } = model.frame;
  const gutterRight = plot.x - TICK_SIZE - 4;
  const kept = thinGutterTicks(gutterTicks, f.size.small);
  const axis = horizontal ? 'x' : 'y';
  surface.labels?.omit({
    role: 'axis-label',
    reason: 'collision',
    required: horizontal && model.x.kind === 'band',
    count: gutterTicks.length - kept.length,
    axis,
    path: horizontal ? '/axes/x' : '/axes/y',
  });
  return kept.map((t) => ({
    key: tickKey(t.value),
    value: t.value,
    pos: t.pos,
    alpha: 1,
    axis,
    along: 'top',
    plot,
    font: smallFont,
    opts: {
      left: originX,
      top: t.pos,
      width: Math.max(0, gutterRight - originX),
      text: t.label,
      color: tokens.color.textMuted,
      size: f.size.small,
      align: 'right',
      transform: 'translateY(-50%)',
      role: 'axis-label',
      axis,
    },
  }));
}

/**
 * Bottom tick labels after resolving which scale occupies the bottom edge.
 * The horizontal path lays out value ticks, while the vertical path lays out
 * category/time ticks and preserves rotated-label behavior.
 */
function bottomTickLabels(surface: Surface, model: CartesianModel): LabelItem[] {
  const horizontal = model.orientation === 'horizontal';
  // Bottom tick labels: category ticks (vertical) or value ticks (horizontal).
  // Resolve each to a measured box, clamp the first/last so they never overflow
  // the surface, then drop any that still collide — always preserving the final
  // (right-edge) label, which is the most informative on a time/linear axis.
  const bottomLabelsOn = horizontal
    ? model.spec.axes?.y?.labels !== false && model.spec.axes?.y?.show !== false
    : model.spec.axes?.x?.labels !== false && model.spec.axes?.x?.show !== false;
  if (!bottomLabelsOn) return [];

  return horizontal ? horizontalBottomLabels(surface, model) : verticalBottomLabels(surface, model);
}

/** Bottom value-axis labels for horizontal bar charts. */
function horizontalBottomLabels(surface: Surface, model: CartesianModel): LabelItem[] {
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const top = plot.y + plot.height + TICK_SIZE + 3;
  const bounds = flatLabelBounds(frame);
  const placed = placeXLabels(model.yTicks, bounds.originX, bounds.width, smallFont);
  surface.labels?.omit({
    role: 'axis-label',
    reason: 'collision',
    required: false,
    count: model.yTicks.length - placed.length,
    axis: 'y',
    path: '/axes/y',
  });
  return placed.map((p) => ({
    key: tickKey(p.value),
    value: p.value,
    pos: p.pos,
    alpha: 1,
    axis: 'y',
    along: 'left',
    plot,
    font: smallFont,
    opts: {
      left: p.left,
      top,
      text: p.text,
      color: tokens.color.textMuted,
      size: f.size.small,
      transform: p.transform,
      maxWidth: frame.xLabelMaxWidth,
      role: 'axis-label',
      axis: 'y',
    },
  }));
}

/** Bottom x-axis labels for the standard vertical cartesian orientation. */
function verticalBottomLabels(surface: Surface, model: CartesianModel): LabelItem[] {
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const top = plot.y + plot.height + TICK_SIZE + 3;
  const rotated = frame.xLabelAngle > 0;
  const placed = resolveXLabels(model);
  surface.labels?.omit({
    role: 'axis-label',
    reason: 'collision',
    required: model.x.kind === 'band',
    count: model.xTicks.length - placed.length,
    axis: 'x',
    path: '/axes/x',
  });
  return placed.map((p) => ({
    key: tickKey(p.value),
    value: p.value,
    pos: p.pos,
    alpha: 1,
    axis: 'x',
    along: 'left',
    plot,
    font: smallFont,
    opts: {
      left: p.left,
      top,
      text: p.text,
      color: tokens.color.textMuted,
      size: f.size.small,
      align: rotated ? 'right' : undefined,
      transform: p.transform,
      transformOrigin: rotated ? '100% 0%' : undefined,
      maxWidth: frame.xLabelMaxWidth,
      role: 'axis-label',
      axis: 'x',
    },
  }));
}

/**
 * If frame compaction dropped the legend entirely, record that omission so
 * reports still explain why identifying series text is missing.
 */
function recordDroppedLegend(surface: Surface, model: CartesianModel): void {
  const { frame } = model;
  if (
    frame.dropped?.includes('legend') &&
    model.spec.legend !== false &&
    !(typeof model.spec.legend === 'object' && model.spec.legend.show === false)
  ) {
    surface.labels?.omit({
      role: 'legend',
      reason: 'frame',
      required: true,
      count: model.series.length,
      path: '/legend',
    });
  }
}
