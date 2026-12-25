import type { Surface } from '../render/surface';
import { fontString } from '../render/text';
import type { Frame } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import type { ThemeTokens } from '../theme';
import { addText } from './text';

/**
 * Precomputed axis-title placement facts. Both orientations use the same title
 * strings and anchors; only which title goes bottom vs. left changes.
 */
interface AxisTitleState {
  xTitle?: string;
  yTitle?: string;
  baseFont: string;
  titleHeight: number;
  bottomTitleTop: number;
  leftTitleAnchor: number;
}

export function drawAxisTitles(surface: Surface, model: CartesianModel): void {
  const state = axisTitleState(model);
  if (model.frame.dropped?.includes('axis-titles')) {
    omitDroppedAxisTitles(surface, model, state);
    return;
  }

  if (model.orientation === 'horizontal') {
    drawHorizontalAxisTitles(surface, model, state);
    return;
  }
  drawVerticalAxisTitles(surface, model, state);
}

/** Resolve title text and chrome-aware anchors once for both orientations. */
function axisTitleState(model: CartesianModel): AxisTitleState {
  const { tokens, frame } = model;
  const f = tokens.font;
  const titleHeight = Math.round(f.size.base * 1.35);
  const chromeGap = frame.density === 'compact' ? 8 : f.size.base;
  return {
    xTitle: model.spec.axes?.x?.show === false
      ? undefined
      : (model.spec.axes?.x?.title ?? model.spec.encoding.x.title),
    yTitle: model.spec.axes?.y?.show === false
      ? undefined
      : (model.spec.axes?.y?.title ?? model.spec.encoding.y.title),
    baseFont: fontString(f.size.base, f.family, f.weight.medium),
    titleHeight,
    bottomTitleTop: frame.legendRect && frame.legendPosition === 'bottom'
      ? frame.legendRect.y - chromeGap - titleHeight
      : frame.content.y + frame.content.height - titleHeight,
    leftTitleAnchor: frame.legendRect && frame.legendPosition === 'left'
      ? frame.legendRect.x + frame.legendRect.width + chromeGap
      : frame.content.x,
  };
}

/**
 * Frame compaction can drop axis-title chrome before drawing. Suppressed-title
 * records keep reports honest about identifying text that did not fit.
 */
function omitDroppedAxisTitles(surface: Surface, model: CartesianModel, state: AxisTitleState): void {
  if (state.xTitle) {
    surface.labels?.omit({
      role: 'axis-title',
      reason: 'frame',
      required: true,
      example: state.xTitle,
      axis: 'x',
      path: model.spec.axes?.x?.title != null ? '/axes/x/title' : '/encoding/x/title',
    });
  }
  if (state.yTitle) {
    surface.labels?.omit({
      role: 'axis-title',
      reason: 'frame',
      required: true,
      example: state.yTitle,
      axis: 'y',
      path: model.spec.axes?.y?.title != null ? '/axes/y/title' : '/encoding/y/title',
    });
  }
}

/** In horizontal mode, y is the bottom value axis and x is the left category axis. */
function drawHorizontalAxisTitles(surface: Surface, model: CartesianModel, state: AxisTitleState): void {
  // Value title along the bottom; category title down the left, rotated.
  if (state.yTitle) drawBottomAxisTitle(surface, model, state, state.yTitle, 'y');
  if (state.xTitle) drawLeftAxisTitle(surface, model, state, state.xTitle, 'x');
}

/** In standard vertical mode, x is bottom and y is the rotated left title. */
function drawVerticalAxisTitles(surface: Surface, model: CartesianModel, state: AxisTitleState): void {
  if (state.xTitle) drawBottomAxisTitle(surface, model, state, state.xTitle, 'x');
  if (state.yTitle) drawLeftAxisTitle(surface, model, state, state.yTitle, 'y');
}

/** Draw a centered title below the plot, optionally above a bottom legend. */
function drawBottomAxisTitle(
  surface: Surface,
  model: CartesianModel,
  state: AxisTitleState,
  text: string,
  axis: 'x' | 'y',
): void {
  const { plot, tokens } = model;
  const f = tokens.font;
  addText(surface, state.baseFont, {
    left: plot.x + plot.width / 2,
    top: state.bottomTitleTop,
    text,
    color: tokens.color.text,
    size: f.size.base,
    weight: f.weight.medium,
    transform: 'translateX(-50%)',
    maxWidth: plot.width,
    role: 'axis-title',
    axis,
  });
}

/** Draw a rotated title in the left gutter beside the plot. */
function drawLeftAxisTitle(
  surface: Surface,
  model: CartesianModel,
  state: AxisTitleState,
  text: string,
  axis: 'x' | 'y',
): void {
  const { plot, tokens } = model;
  const f = tokens.font;
  addText(surface, state.baseFont, {
    left: state.leftTitleAnchor + Math.round(f.size.base * 0.4),
    top: plot.y + plot.height / 2,
    text,
    color: tokens.color.text,
    size: f.size.base,
    weight: f.weight.medium,
    transform: 'translate(-50%, -50%) rotate(-90deg)',
    maxWidth: plot.height,
    role: 'axis-title',
    axis,
  });
}

export function drawTitle(
  surface: Surface,
  frame: Frame,
  spec: CartesianModel['spec'],
  tokens: ThemeTokens,
): void {
  const f = tokens.font;
  const title = typeof spec.title === 'string' ? { text: spec.title } : (spec.title ?? {});
  if (!frame.titleRect) {
    if (title.text)
      surface.labels?.omit({
        role: 'title',
        reason: 'frame',
        required: true,
        example: title.text,
        path: '/title',
      });
    if (title.subtitle)
      surface.labels?.omit({
        role: 'subtitle',
        reason: 'frame',
        required: true,
        example: title.subtitle,
        path: '/title/subtitle',
      });
    return;
  }
  if (title.subtitle && !frame.subtitleRect)
    surface.labels?.omit({
      role: 'subtitle',
      reason: 'frame',
      required: true,
      example: title.subtitle,
      path: '/title/subtitle',
    });
  const align = (typeof spec.title === 'object' && spec.title?.align) || 'left';
  const titleFont = fontString(f.size.title, f.family, f.weight.bold);
  addText(surface, titleFont, {
    left: frame.titleRect.x,
    top: frame.titleRect.y,
    width: frame.titleRect.width,
    text: title.text ?? '',
    color: tokens.color.text,
    size: f.size.title,
    weight: f.weight.bold,
    align,
    role: 'title',
  });
  if (frame.subtitleRect && title.subtitle) {
    addText(surface, fontString(f.size.small, f.family, f.weight.normal), {
      left: frame.subtitleRect.x,
      top: frame.subtitleRect.y,
      width: frame.subtitleRect.width,
      text: title.subtitle,
      color: tokens.color.textMuted,
      size: f.size.small,
      align,
      role: 'subtitle',
    });
  }
}
