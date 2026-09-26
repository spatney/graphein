import type { Surface } from '../render/surface';
import { fontString } from '../render/text';
import type { Frame } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import type { ThemeTokens } from '../theme';
import { addText } from './text';

export function drawAxisTitles(surface: Surface, model: CartesianModel): void {
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const baseFont = fontString(f.size.base, f.family, f.weight.medium);
  const titleHeight = Math.round(f.size.base * 1.35);
  const chromeGap = frame.density === 'compact' ? 8 : f.size.base;
  const bottomTitleTop =
    frame.legendRect && frame.legendPosition === 'bottom'
      ? frame.legendRect.y - chromeGap - titleHeight
      : frame.originY + frame.height - titleHeight;
  const leftTitleAnchor =
    frame.legendRect && frame.legendPosition === 'left'
      ? frame.legendRect.x + frame.legendRect.width + chromeGap
      : frame.originX;

  const xTitle =
    model.spec.axes?.x?.show === false
      ? undefined
      : (model.spec.axes?.x?.title ?? model.spec.encoding.x.title);
  const yTitle =
    model.spec.axes?.y?.show === false
      ? undefined
      : (model.spec.axes?.y?.title ?? model.spec.encoding.y.title);
  if (frame.dropped?.includes('axis-titles')) {
    if (xTitle)
      surface.labels?.omit({
        role: 'axis-title',
        reason: 'frame',
        required: true,
        example: xTitle,
        axis: 'x',
        path: model.spec.axes?.x?.title != null ? '/axes/x/title' : '/encoding/x/title',
      });
    if (yTitle)
      surface.labels?.omit({
        role: 'axis-title',
        reason: 'frame',
        required: true,
        example: yTitle,
        axis: 'y',
        path: model.spec.axes?.y?.title != null ? '/axes/y/title' : '/encoding/y/title',
      });
    return;
  }

  if (model.orientation === 'horizontal') {
    // Value title along the bottom; category title down the left, rotated.
    if (yTitle) {
      addText(surface, baseFont, {
        left: plot.x + plot.width / 2,
        top: bottomTitleTop,
        text: yTitle,
        color: tokens.color.text,
        size: f.size.base,
        weight: f.weight.medium,
        transform: 'translateX(-50%)',
        maxWidth: plot.width,
        role: 'axis-title',
        axis: 'y',
      });
    }
    if (xTitle) {
      addText(surface, baseFont, {
        left: leftTitleAnchor + Math.round(f.size.base * 0.4),
        top: plot.y + plot.height / 2,
        text: xTitle,
        color: tokens.color.text,
        size: f.size.base,
        weight: f.weight.medium,
        transform: 'translate(-50%, -50%) rotate(-90deg)',
        maxWidth: plot.height,
        role: 'axis-title',
        axis: 'x',
      });
    }
    return;
  }

  if (xTitle) {
    addText(surface, baseFont, {
      left: plot.x + plot.width / 2,
      top: bottomTitleTop,
      text: xTitle,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translateX(-50%)',
      maxWidth: plot.width,
      role: 'axis-title',
      axis: 'x',
    });
  }
  if (yTitle) {
    addText(surface, baseFont, {
      left: leftTitleAnchor + Math.round(f.size.base * 0.4),
      top: plot.y + plot.height / 2,
      text: yTitle,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translate(-50%, -50%) rotate(-90deg)',
      maxWidth: plot.height,
      role: 'axis-title',
      axis: 'y',
    });
  }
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

