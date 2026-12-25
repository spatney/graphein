/**
 * Range slicer — a numeric min/max filter over a quantitative field.
 *
 * Emits a `range` selection (`{ field, min, max }`). Bounds default to the data
 * extent of `field`; a value spanning the full extent publishes nothing (i.e.
 * "no constraint"). Uses the dependency-free dual-thumb slider.
 */

import type { Surface } from '../../render/surface';
import type { Datum, Size } from '../../types';
import type { ChartSpec, RangeSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { RenderContext } from '../index';
import { columnFormat } from '../../util/columnFormat';
import { extent, toNumber } from '../../util/data';
import { formatValue, inLocale } from '../../format';
import { SLIDER_HEIGHT } from '../../render/controls';
import { fontString } from '../../render/text';
import { roundedRect } from '../../shape';
import { RowsMemo } from '../rowsMemo';
import { currentValue, drawSlicerLabel, paintSlicerText, slicerSource } from './common';
import { drawSlicer, type SlicerMount, type SlicerWidget } from './control';
import { buildSlider, sliderRange, type SliderRange } from './slider';

export function drawRange(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as RangeSlicerSpec;
  if (surface.headless) drawRangeCanvas(surface, s, tokens, size, context);
  else drawSlicer({ surface, spec: s, tokens, size, context }, SLIDER_HEIGHT, buildRange);
}

const noticeOf = (spec: RangeSlicerSpec): string => `No numeric range for "${spec.field}".`;

function buildRange(mount: SlicerMount<RangeSlicerSpec>): SlicerWidget<RangeSlicerSpec> {
  const { spec } = mount.frame;
  const memo = new RowsMemo<[number, number] | null>();
  const format = columnFormat(spec.data ?? [], spec.field, spec.format);
  return buildSlider(mount, {
    step: spec.step,
    format: inLocale((value) => formatValue(value, format)),
    toBound: (value) => value,
    notice: noticeOf(spec),
    read: (frame) => readRange(frame.spec, frame.context, (rows) =>
      memo.get(rows, '', frame.context?.revision, () => extent(rows, spec.field))),
  });
}

function readRange(
  spec: RangeSlicerSpec,
  context?: RenderContext,
  extentOf = (rows: readonly Datum[]): [number, number] | null => extent(rows, spec.field),
): SliderRange | null {
  // With nothing left to cascade from, the full range still says what the field holds.
  const data = extentOf(slicerSource(spec, context)) ?? (spec.cascade ? extent(context?.sourceData ?? [], spec.field) : null);
  const current = currentValue(spec, context);
  const bound = (value: number | string | undefined): number => (value == null ? NaN : toNumber(value));
  return sliderRange(spec, [spec.min ?? data?.[0] ?? 0, spec.max ?? data?.[1] ?? 1],
    current?.kind === 'range' ? { min: bound(current.min), max: bound(current.max) } : { min: NaN, max: NaN });
}

function drawRangeCanvas(
  surface: Surface,
  s: RangeSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const rect = drawSlicerLabel(surface, s, tokens, size, SLIDER_HEIGHT);
  const range = readRange(s, context);
  if (!range) {
    paintSlicerText(surface, {
      x: rect.x,
      y: rect.y,
      text: noticeOf(s),
      font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      baseline: 'top',
    });
    return;
  }
  const format = columnFormat(s.data ?? [], s.field, s.format);
  paintSliderSnapshot(surface, tokens, rect, range.min, range.max, range.low, range.high, (value) => formatValue(value, format));
}

function paintSliderSnapshot(
  surface: Surface,
  tokens: ThemeTokens,
  rect: { x: number; y: number; width: number; height: number },
  min: number,
  max: number,
  low: number,
  high: number,
  format: (v: number) => string,
): void {
  const ctx = surface.marks.ctx;
  const span = Math.max(1e-9, max - min);
  const trackX = rect.x + 8;
  const trackW = Math.max(0, rect.width - 16);
  const midY = rect.y + Math.min(Math.max(rect.height * 0.58, 34), Math.max(34, rect.height - 14));
  const lowX = trackX + ((low - min) / span) * trackW;
  const highX = trackX + ((high - min) / span) * trackW;
  const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium);
  surface.evidence?.mark('control', trackX - 8, rect.y, trackW + 16, midY + 8 - rect.y, tokens.color.accent);

  paintSlicerText(surface, {
    x: rect.x,
    y: rect.y,
    text: format(low),
    font,
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    baseline: 'top',
  });
  paintSlicerText(surface, {
    x: rect.x + rect.width,
    y: rect.y,
    text: format(high),
    font,
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'right',
    baseline: 'top',
  });

  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, trackX, midY - 2, trackW, 4, 2);
  ctx.fillStyle = tokens.color.border;
  ctx.fill();
  ctx.beginPath();
  roundedRect(ctx, lowX, midY - 2, Math.max(0, highX - lowX), 4, 2);
  ctx.fillStyle = tokens.color.accent;
  ctx.fill();
  for (const x of [lowX, highX]) {
    ctx.beginPath();
    ctx.arc(x, midY, 8, 0, Math.PI * 2);
    ctx.fillStyle = tokens.color.surface;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = tokens.color.accent;
    ctx.stroke();
  }
  ctx.restore();
}
