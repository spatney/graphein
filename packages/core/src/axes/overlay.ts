import type { Surface } from '../render/surface';
import { fontString } from '../render/text';
import { TICK_SIZE } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import { drawLegend } from './legend';
import { drawAxisTitles, drawTitle } from './title';
import { flatLabelBounds, placeXLabels, resolveXLabels, thinGutterTicks } from './tickLabels';
import { addText } from './text';

/** Draw all overlay text: tick labels, axis titles, chart title, legend. */
export function drawOverlay(surface: Surface, model: CartesianModel): void {
  drawGutterTickLabels(surface, model);
  drawBottomTickLabels(surface, model);
  drawAxisTitles(surface, model);
  drawTitle(surface, model.frame, model.spec, model.tokens);
  recordDroppedLegend(surface, model);
  if (model.frame.legendItems) drawLegend(surface, model.frame.legendItems, model);
}

/**
 * Draw the tick labels that live in the left gutter. Horizontal bar charts
 * swap category/value axes, so the required/axis metadata follows the model
 * orientation rather than a hard-coded x/y side.
 */
function drawGutterTickLabels(surface: Surface, model: CartesianModel): void {
  const { plot, tokens } = model;
  const f = tokens.font;
  const horizontal = model.orientation === 'horizontal';
  // Axis tick labels. In horizontal bar mode the category axis runs down the left
  // gutter and the value axis along the bottom, so the two label sets swap sides.
  const gutterTicks = horizontal ? model.xTicks : model.yTicks;
  const gutterLabelsOn = horizontal
    ? model.spec.axes?.x?.labels !== false && model.spec.axes?.x?.show !== false
    : model.spec.axes?.y?.labels !== false && model.spec.axes?.y?.show !== false;
  if (!gutterLabelsOn) return;

  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const gutterRight = plot.x - TICK_SIZE - 4;
  const kept = thinGutterTicks(gutterTicks, f.size.small);
  surface.labels?.omit({
    role: 'axis-label',
    reason: 'collision',
    required: horizontal && model.x.kind === 'band',
    count: gutterTicks.length - kept.length,
    axis: horizontal ? 'x' : 'y',
    path: horizontal ? '/axes/x' : '/axes/y',
  });
  for (const t of kept) {
    addText(surface, smallFont, {
      left: 0,
      top: t.pos,
      width: Math.max(0, gutterRight),
      text: t.label,
      color: tokens.color.textMuted,
      size: f.size.small,
      align: 'right',
      transform: 'translateY(-50%)',
      role: 'axis-label',
      axis: horizontal ? 'x' : 'y',
    });
  }
}

/**
 * Draw bottom tick labels after resolving which scale occupies the bottom edge.
 * The horizontal path lays out value ticks, while the vertical path lays out
 * category/time ticks and preserves rotated-label behavior.
 */
function drawBottomTickLabels(surface: Surface, model: CartesianModel): void {
  const horizontal = model.orientation === 'horizontal';
  // Bottom tick labels: category ticks (vertical) or value ticks (horizontal).
  // Resolve each to a measured box, clamp the first/last so they never overflow
  // the surface, then drop any that still collide â€” always preserving the final
  // (right-edge) label, which is the most informative on a time/linear axis.
  const bottomLabelsOn = horizontal
    ? model.spec.axes?.y?.labels !== false && model.spec.axes?.y?.show !== false
    : model.spec.axes?.x?.labels !== false && model.spec.axes?.x?.show !== false;
  if (!bottomLabelsOn) return;

  if (horizontal) drawHorizontalBottomLabels(surface, model);
  else drawVerticalBottomLabels(surface, model);
}

/** Bottom value-axis labels for horizontal bar charts. */
function drawHorizontalBottomLabels(surface: Surface, model: CartesianModel): void {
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
  for (const p of placed) {
    addText(surface, smallFont, {
      left: p.left,
      top,
      text: p.text,
      color: tokens.color.textMuted,
      size: f.size.small,
      transform: p.transform,
      maxWidth: frame.xLabelMaxWidth,
      role: 'axis-label',
      axis: 'y',
    });
  }
}

/** Bottom x-axis labels for the standard vertical cartesian orientation. */
function drawVerticalBottomLabels(surface: Surface, model: CartesianModel): void {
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
  for (const p of placed) {
    addText(surface, smallFont, {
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
    });
  }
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
