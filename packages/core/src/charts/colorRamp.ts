import { rgbaToCss, sequential } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { ellipsize, fontString, measureText } from '../render/text';
import type { ThemeTokens } from '../theme';
import type { Rect } from '../types';
import { addOverlayText } from './chrome';

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function readableWithin(text: string, maxWidth: number, font: string): boolean {
  if (maxWidth <= 0) return false;
  if (measureText(text, font).width <= maxWidth) return true;
  return ellipsize(text, maxWidth, font).length / Math.max(1, text.length) >= 0.5;
}

export interface ColorRampLegendOptions {
  domain: [number, number];
  scheme: string;
  format?: string;
  widthRatio: number;
  minWidth: number;
  maxWidth: number;
  path?: string;
}

export function drawColorRampLegend(
  surface: Surface,
  tokens: ThemeTokens,
  legend: Rect,
  options: ColorRampLegendOptions,
): void {
  if (legend.width <= 0 || legend.height <= 0) return;

  const ctx = surface.marks.ctx;
  const interp = sequential(options.scheme);
  const barWidth = Math.floor(clamp(legend.width * options.widthRatio, options.minWidth, options.maxWidth));
  const barHeight = 10;
  const barX = Math.round(legend.x + (legend.width - barWidth) / 2);
  const barY = Math.round(legend.y + 4);
  const sameDomain = options.domain[0] === options.domain[1];

  for (let i = 0; i < barWidth; i += 1) {
    const t = sameDomain ? 0.5 : barWidth <= 1 ? 0 : i / (barWidth - 1);
    ctx.fillStyle = rgbaToCss(interp(t));
    ctx.fillRect(barX + i, barY, 1, barHeight);
  }

  ctx.strokeStyle = tokens.color.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(barX + 0.5, barY + 0.5, Math.max(0, barWidth - 1), Math.max(0, barHeight - 1));

  const labelTop = barY + barHeight + 3;
  const labelBudget = Math.max(0, barWidth / 2 - 4);
  const labelFont = fontString(
    tokens.font.size.small,
    tokens.font.family,
    tokens.font.weight.normal,
  );
  const [min, max] = options.domain;
  const minLabel = formatValue(min, options.format);
  const maxLabel = formatValue(max, options.format);
  if (readableWithin(minLabel, labelBudget, labelFont)) {
    addOverlayText(surface, tokens, {
      left: barX,
      top: labelTop,
      text: minLabel,
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      maxWidth: labelBudget,
      role: 'legend',
    });
  } else {
    surface.labels?.omit({
      role: 'legend',
      reason: 'unreadable',
      required: true,
      example: minLabel,
      path: options.path,
    });
  }
  if (readableWithin(maxLabel, labelBudget, labelFont)) {
    addOverlayText(surface, tokens, {
      left: barX + barWidth,
      top: labelTop,
      text: maxLabel,
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      transform: 'translateX(-100%)',
      maxWidth: labelBudget,
      role: 'legend',
    });
  } else {
    surface.labels?.omit({
      role: 'legend',
      reason: 'unreadable',
      required: true,
      example: maxLabel,
      path: options.path,
    });
  }
}
