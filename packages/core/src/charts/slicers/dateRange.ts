/**
 * Date-range slicer — a temporal min/max filter with relative presets.
 *
 * Emits a `range` selection whose bounds are ISO date strings (`YYYY-MM-DD`), so
 * the value stays JSON-friendly and round-trips through the predicate engine
 * (which parses date strings). Presets ("Last 7 / 30 / 90 days") set the range
 * relative to the data's latest date.
 */

import type { Surface } from '../../render/surface';
import type { Datum, Size } from '../../types';
import type { ChartSpec, DateRangeSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { RenderContext } from '../index';
import { isShortSlicer, makeChip, PRESETS_HEIGHT, SLIDER_HEIGHT, slicerArea } from '../../render/controls';
import { accessor, toTime } from '../../util/data';
import { addLocalDays, formatLocalISODate, startOfLocalDay, temporalRangeBound } from '../../util/calendar';
import { formatDuration, formatValue, inLocale, word } from '../../format';
import { ellipsize, fontString, measureText } from '../../render/text';
import { roundedRect } from '../../shape';
import { RowsMemo } from '../rowsMemo';
import { currentValue, drawSlicerLabel, paintSlicerText, slicerSource } from './common';
import { drawSlicer, type SlicerMount, type SlicerWidget } from './control';
import { buildSlider, sliderRange, type SliderPresets, type SliderRange } from './slider';

const DAY_MS = 86_400_000;

function dateExtent(rows: readonly Datum[], field: string): [number, number] | null {
  const read = accessor(field);
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const t = toTime(read(row));
    if (t < min) min = t;
    if (t > max) max = t;
  }
  return min === Infinity ? null : [min, max];
}

/** Epoch ms → local `YYYY-MM-DD` (matches the local parsing of bare ISO dates). */
const toISODate = (ms: number): string => formatLocalISODate(new Date(ms));
const toDay = (ms: number): number => startOfLocalDay(new Date(ms)).getTime();
/** `days` calendar days later, whatever daylight saving does to their length. */
const shiftDays = (ms: number, days: number): number => addLocalDays(startOfLocalDay(new Date(ms)), days).getTime();
const formatDay = (ms: number, format?: string): string => formatValue(startOfLocalDay(new Date(ms)), format);

export function drawDateRange(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as DateRangeSlicerSpec;
  if (surface.headless) drawDateRangeCanvas(surface, s, tokens, size, context);
  else drawSlicer({ surface, spec: s, tokens, size, context }, SLIDER_HEIGHT, buildDateRange);
}

const noticeOf = (spec: DateRangeSlicerSpec): string => `No date range for "${spec.field}".`;

function buildDateRange(mount: SlicerMount<DateRangeSlicerSpec>): SlicerWidget<DateRangeSlicerSpec> {
  const { spec, tokens } = mount.frame;
  const memo = new RowsMemo<[number, number] | null>();
  return buildSlider(mount, {
    step: DAY_MS,
    format: inLocale((value) => formatDay(value, spec.format)),
    snap: toDay,
    stepValue: shiftDays,
    toBound: toISODate,
    notice: noticeOf(spec),
    read: (frame) => readDateRange(frame.spec, frame.context, (rows) =>
      memo.get(rows, '', frame.context?.revision, () => dateExtent(rows, spec.field))),
    presets: spec.presets === false ? undefined : (track, set) => makePresets(tokens, (days) => {
      const { min, max } = track();
      set(days === null ? min : Math.max(min, shiftDays(max, 1 - days)), max);
    }),
  });
}

function readDateRange(
  spec: DateRangeSlicerSpec,
  context?: RenderContext,
  extentOf = (rows: readonly Datum[]): [number, number] | null => dateExtent(rows, spec.field),
): SliderRange | null {
  // With nothing left to cascade from, the full range still says what the field holds.
  const data = extentOf(slicerSource(spec, context)) ?? (spec.cascade ? dateExtent(context?.sourceData ?? [], spec.field) : null);
  const current = currentValue(spec, context);
  // A bound may name a whole period ("2024-03"); the thumb sits on its first or last day.
  const bound = (value: number | string | undefined, side: 'min' | 'max'): number => {
    if (value == null) return NaN;
    const { time, exclusive } = temporalRangeBound(value, side);
    return Number.isNaN(time) ? NaN : toDay(exclusive ? time - 1 : time);
  };
  return sliderRange(spec, data && [toDay(data[0]), toDay(data[1])], current?.kind === 'range'
    ? { min: bound(current.min, 'min'), max: bound(current.max, 'max') } : { min: NaN, max: NaN });
}

/** Chips for the trailing N days (counting the latest one), and for everything (`null`), on one line. */
function makePresets(tokens: ThemeTokens, pick: (days: number | null) => void): SliderPresets<DateRangeSlicerSpec> {
  const { font, spacing } = tokens;
  const el = document.createElement('div');
  Object.assign(el.style, { display: 'flex', gap: `${spacing.xs}px`, flex: '0 0 auto', overflow: 'hidden' } as Partial<CSSStyleDeclaration>);
  const chips = [7, 30, 90, null].map((days) => {
    const name = days === null ? word('All') : word('Last {n}d', { n: days });
    const chip = makeChip(tokens, name);
    chip.addEventListener('click', () => pick(days));
    el.appendChild(chip);
    return { chip, name, brief: days === null ? name : formatDuration(days, 'day').short };
  });
  const chipFont = fontString(font.size.small, font.family, font.weight.medium);
  const needed = chips.reduce((sum, { name }) => sum + Math.ceil(measureText(name, chipFont).width) + spacing.sm * 2 + 2 + spacing.xs, -spacing.xs);
  return {
    el,
    fit({ spec, size }) {
      // Without room for both, the slider matters more than its shortcuts.
      if (isShortSlicer(tokens, size, PRESETS_HEIGHT + SLIDER_HEIGHT, spec)) return false;
      const crowded = needed > slicerArea(size, spec.padding).width;
      for (const { chip, name, brief } of chips) {
        chip.textContent = crowded ? brief : name;
        chip.title = crowded ? name : '';
        chip.setAttribute('aria-label', name);
      }
      return true;
    },
  };
}


function drawDateRangeCanvas(
  surface: Surface,
  s: DateRangeSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const rect = drawSlicerLabel(surface, s, tokens, size, SLIDER_HEIGHT);
  const range = readDateRange(s, context);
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
  paintDateFields(surface, tokens, rect, formatDay(range.low, s.format), formatDay(range.high, s.format));
}
function paintDateFields(
  surface: Surface,
  tokens: ThemeTokens,
  rect: { x: number; y: number; width: number; height: number },
  low: string,
  high: string,
): void {
  const ctx = surface.marks.ctx;
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium);
  const valueFont = fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal);
  const gap = tokens.spacing.sm;
  const labelH = tokens.font.size.small + 4;
  const fieldH = Math.max(24, Math.min(36, rect.height - labelH));
  const arrowW = 18;
  const inlineWidth = Math.max(0, (rect.width - gap * 2 - arrowW) / 2);
  const neededWidth = Math.max(measureText(low, valueFont).width, measureText(high, valueFont).width) + gap * 2;
  const stacked = neededWidth > inlineWidth && rect.height >= (labelH + fieldH) * 2 + gap;
  const fieldW = stacked ? rect.width : inlineWidth;
  const totalH = stacked ? (labelH + fieldH) * 2 + gap : labelH + fieldH;
  const y = rect.y + Math.max(0, (rect.height - totalH) * 0.12);
  surface.evidence?.mark('control', rect.x, y, rect.width, totalH, tokens.color.text);

  const paintField = (x: number, top: number, label: string, value: string): void => {
    paintSlicerText(surface, {
      x,
      y: top,
      text: label,
      font: labelFont,
      color: tokens.color.textMuted,
      size: tokens.font.size.small,
      baseline: 'top',
    });
    const fy = top + labelH;
    ctx.save();
    ctx.beginPath();
    roundedRect(ctx, x, fy, fieldW, fieldH, tokens.radius.md);
    ctx.fillStyle = tokens.color.surface;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = tokens.color.border;
    ctx.stroke();
    ctx.beginPath();
    ctx.rect(x + tokens.spacing.sm, fy, Math.max(0, fieldW - tokens.spacing.sm * 2), fieldH);
    ctx.clip();
    const budget = Math.max(0, fieldW - tokens.spacing.sm * 2);
    const text = ellipsize(value, budget, valueFont);
    if (!text && value) surface.labels?.omit({
      role: 'data-label', reason: 'space', required: true, example: value, path: '/field',
    });
    paintSlicerText(surface, {
      x: x + tokens.spacing.sm,
      y: fy + fieldH / 2,
      text,
      font: valueFont,
      color: tokens.color.text,
      size: tokens.font.size.base,
      baseline: 'middle',
    }, { background: tokens.color.surface, fullText: value, budget,
      clip: { x: x + tokens.spacing.sm, y: fy, width: budget, height: fieldH } });
    ctx.restore();
  };

  paintField(rect.x, y, word('From'), low);
  if (stacked) {
    paintField(rect.x, y + labelH + fieldH + gap, word('To'), high);
    surface.labels?.omit({ role: 'other', reason: 'space', required: false, example: '→', path: '/dimensions' });
    return;
  }
  paintSlicerText(surface, {
    x: rect.x + fieldW + gap + arrowW / 2,
    y: y + labelH + fieldH / 2,
    text: '→',
    font: valueFont,
    color: tokens.color.textMuted,
    size: tokens.font.size.base,
    align: 'center',
    baseline: 'middle',
  });
  paintField(rect.x + fieldW + gap * 2 + arrowW, y, word('To'), high);
}
