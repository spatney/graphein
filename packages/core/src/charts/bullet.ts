import { parseColor, rgbaToCss, readableTextColor } from '../color';
import { formatFigure, formatMeasure, word } from '../format';
import { aggregateValues } from '../pivot';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { BulletSpec, ChartSpec, ValueRef } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor } from '../util/data';
import { resolvePalette } from '../runtime/categories';
import type { InteractionModel, TooltipRow } from '../interaction/types';
import type { RenderContext } from './index';
import { addOverlayText, drawTitleBlock } from './chrome';
import { drawNoData } from './noData';
import { lerp, lerpRect, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function titleText(title: BulletSpec['title']): string | undefined {
  if (typeof title === 'string') return title;
  if (title && typeof title === 'object') return title.text;
  return undefined;
}

function valueField(ref: ValueRef): string | null {
  return typeof ref === 'number' ? null : ref.field;
}

function resolveValue(ref: ValueRef | undefined, data: readonly Datum[]): number | null {
  if (ref == null) return null;
  if (typeof ref === 'number') return Number.isFinite(ref) ? ref : null;
  return aggregateValues((data ?? []).map(accessor(ref.field)), ref.aggregate ?? 'sum');
}

export function bulletValueToX(value: number, min: number, max: number, track: Rect): number {
  if (max <= min) return track.x;
  return track.x + ((value - min) / (max - min)) * track.width;
}

function fillRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string): void {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stroke: string,
  width: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

/** Both ends, and zero (or else the middle) between them. */
function axisTicks(min: number, max: number): [number, number, number] {
  return [min, min < 0 && max > 0 ? 0 : min + (max - min) / 2, max];
}

interface BulletLayout {
  tokens: ThemeTokens;
  finiteRanges: number[];
  track: Rect;
  min: number;
  max: number;
  value: number;
  target: number | null;
  xOf: (v: number) => number;
  mixGrey: (t: number) => string;
  accentCss: string;
  barY: number;
  barH: number;
}

/**
 * A mark as drawn — a qualitative band (`range:<i>`), the measure bar (`value`)
 * or the target tick (`target`) — keyed so an update can carry it to its new
 * extent, color and value.
 */
interface BulletMark {
  key: string;
  /** Pixel extent; the target tick is a zero-width rect spanning the track. */
  rect: Rect;
  color: string;
  /** Pixel x the mark grows out of when it arrives and collapses onto when it leaves. */
  anchor: number;
  /** The value the mark encodes (the measure counts through a morph on its label). */
  value: number;
  /** Fade for marks arriving or leaving mid-morph. */
  alpha: number;
}

function bulletMarks(layout: BulletLayout): BulletMark[] {
  const { tokens, finiteRanges, track, min, max, value, target, xOf, mixGrey, accentCss, barY, barH } = layout;
  // New bands open out of (and surplus ones close into) the track's far end, so
  // the bands keep tiling the track while their count changes.
  const end = track.x + track.width;
  const marks: BulletMark[] = [];
  const bounds = [min, ...finiteRanges.filter((r) => r > min && r < max), max];
  if (bounds.length <= 2 && finiteRanges.length === 0) {
    marks.push({ key: 'range:0', rect: track, color: mixGrey(0.15), anchor: end, value: max, alpha: 1 });
  } else {
    for (let i = 0; i < bounds.length - 1; i++) {
      const x0 = xOf(bounds[i]);
      const x1 = xOf(bounds[i + 1]);
      const fill = mixGrey(bounds.length === 2 ? 0.15 : 0.15 + (i / Math.max(1, bounds.length - 2)) * 0.65);
      const rect = { x: x0, y: track.y, width: x1 - x0, height: track.height };
      marks.push({ key: `range:${i}`, rect, color: fill, anchor: end, value: bounds[i + 1], alpha: 1 });
    }
  }

  // The bar measures from zero, leftward for a negative value; a scale without
  // zero measures from its nearest end.
  const origin = xOf(clamp(0, min, max));
  const bar = { x: Math.min(origin, xOf(value)), y: barY, width: Math.abs(xOf(value) - origin), height: barH };
  marks.push({ key: 'value', rect: bar, color: accentCss, anchor: origin, value, alpha: 1 });

  if (target != null && Number.isFinite(target)) {
    const tx = xOf(target);
    const tick = { x: tx, y: track.y, width: 0, height: track.height };
    marks.push({ key: 'target', rect: tick, color: tokens.color.text, anchor: tx, value: target, alpha: 1 });
  }
  return marks;
}

/** `mark` grown to fraction `k` of its width, out of its anchor. */
function grownMark(mark: BulletMark, k: number, alpha: number): BulletMark {
  return { ...mark, rect: { ...mark.rect, x: lerp(mark.anchor, mark.rect.x, k), width: mark.rect.width * k }, alpha };
}

const BULLET_MORPH: MorphPlan<BulletMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    rect: lerpRect(a.rect, b.rect, t),
    color: mixColor(a.color, b.color, t),
    anchor: lerp(a.anchor, b.anchor, t),
    value: lerpValue(a.value, b.value, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => grownMark(b, t, t),
  exit: (a, t) => grownMark(a, 1 - t, a.alpha * (1 - t)),
};

const PAINT_LAYER: Record<string, number> = { value: 1, target: 2 };

/** Marks in paint order (bands, then the measure bar, then the target tick), leaving marks first. */
function layered(marks: BulletMark[]): BulletMark[] {
  return marks.sort((a, b) => (PAINT_LAYER[a.key] ?? 0) - (PAINT_LAYER[b.key] ?? 0));
}

/** Paint bands, measure bar and target tick; `track` (when set) gets its border on top. */
function paintBulletMarks(
  ctx: CanvasRenderingContext2D,
  pen: RoughPen | null,
  tokens: ThemeTokens,
  track: Rect | null,
  marks: readonly BulletMark[],
  plainTrack: boolean,
): void {
  ctx.save();
  for (const { key, rect, color, alpha } of marks) {
    if (alpha !== 1) ctx.globalAlpha = alpha;
    if (key === 'target') {
      const top = rect.y - 1;
      const bottom = rect.y + rect.height + 1;
      if (pen) pen.polyline([{ x: rect.x, y: top }, { x: rect.x, y: bottom }], { stroke: color, strokeWidth: 3 });
      else drawLine(ctx, rect.x, top, rect.x, bottom, color, 3);
    } else if (pen) {
      // A plain (range-less) sketched track keeps a border-colored outline.
      const stroke = plainTrack && key !== 'value' ? tokens.color.border : color;
      pen.rect(rect.x, rect.y, rect.width, rect.height, { fill: color, stroke });
    } else fillRect(ctx, rect.x, rect.y, rect.width, rect.height, color);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  if (!pen && track) {
    ctx.strokeStyle = tokens.color.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(track.x, track.y, track.width, track.height);
  }
  ctx.restore();
}

/** The measure label as shown: its (possibly mid-morph) value, anchor x, bar top and fade. */
interface BulletValueLabel {
  value: number;
  x: number;
  barY: number;
  opacity?: number;
}

function addBulletValueAndTicks(
  surface: Surface,
  tokens: ThemeTokens,
  content: Rect,
  track: Rect,
  label: BulletValueLabel,
  min: number,
  max: number,
  fmt: string | undefined,
  valueTextColor: string,
  accentCss: string,
  xOf: (v: number) => number,
): void {
  const valueFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const valueText = formatFigure(label.value, fmt);
  const valueLabelW = measureText(valueText, valueFont).width + 14;
  const valueLeft = clamp(label.x - valueLabelW / 2, content.x, content.x + content.width - valueLabelW);
  surface.evidence?.mark('value', valueLeft, Math.max(content.y, label.barY - tokens.font.size.small - 6),
    valueLabelW, tokens.font.size.small + 4, accentCss);
  addOverlayText(surface, tokens, {
    left: valueLeft,
    top: Math.max(content.y, label.barY - tokens.font.size.small - 6),
    text: valueText,
    color: valueTextColor,
    size: tokens.font.size.small,
    weight: tokens.font.weight.bold,
    pill: { background: accentCss, padX: 6, padY: 2 },
    opacity: label.opacity,
  });

  const ticks = axisTicks(min, max).map((tick) => {
    const text = formatMeasure(tick, fmt);
    const width = measureText(text, fontString(tokens.font.size.tiny, tokens.font.family)).width;
    const x = xOf(tick);
    return { x, text, width, left: clamp(x - width / 2, track.x, track.x + track.width - width) };
  });
  const [low, middle, high] = ticks;
  const crowded = middle.left < low.left + low.width + 6 || middle.left + middle.width > high.left - 6;
  if (crowded) surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false, count: 1, example: middle.text });
  for (const tick of crowded ? [low, high] : ticks) {
    drawLine(surface.marks.ctx, tick.x, track.y + track.height, tick.x, track.y + track.height + 4, tokens.color.textMuted, 1);
    addOverlayText(surface, tokens, {
      left: tick.left,
      top: track.y + track.height + 6,
      text: tick.text,
      color: tokens.color.textMuted,
      size: tokens.font.size.tiny,
      role: 'axis-label',
    });
  }
}

function buildBulletInteraction(
  content: Rect,
  track: Rect,
  caption: string,
  measureLabel: string,
  accentCss: string,
  valueText: string,
  target: number | null,
  fmt: string | undefined,
): InteractionModel {
  const inTrack = (px: number, py: number): boolean =>
    px >= track.x && px <= track.x + track.width && py >= track.y && py <= track.y + track.height;

  const tooltipRows = (): TooltipRow[] => {
    const rows: TooltipRow[] = [{ swatch: accentCss, label: measureLabel, value: valueText }];
    if (target != null && Number.isFinite(target)) {
      rows.push({ label: word('Target'), value: formatMeasure(target, fmt), muted: true });
    }
    return rows;
  };

  return {
    region: { x: content.x, y: content.y, width: content.width, height: content.height },
    hitTest: (px, py) => {
      if (!inTrack(px, py)) return null;
      return {
        key: 'value',
        anchorX: px,
        anchorY: py,
        content: {
          title: caption,
          rows: tooltipRows(),
        },
      };
    },
    pick: () => null,
  };
}

export function drawBullet(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  const bullet = spec as BulletSpec;
  surface.evidence?.begin(typeof bullet.value === 'number' ? 'literal' : 'aggregate');
  if (typeof bullet.value === 'number') surface.evidence?.data(0, 'literal');
  const ctx = surface.marks.ctx;
  const content = drawTitleBlock(surface, tokens, size, bullet.title, bullet.padding);
  const data = bullet.data ?? [];
  const value = resolveValue(bullet.value, data);
  const target = resolveValue(bullet.target, data);
  const caption = bullet.label ?? titleText(bullet.title) ?? valueField(bullet.value) ?? word('Value');
  const fmt = bullet.format;
  const finiteRanges = (bullet.ranges ?? []).filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  const marked = [value, target, ...finiteRanges].filter((v): v is number => v !== null);
  const min = bullet.min ?? Math.min(0, ...marked);
  let max = bullet.max ?? Math.max(min < 0 ? 0 : -Infinity, ...marked);
  if (value != null && Number.isFinite(min) && Number.isFinite(max) && max <= min) {
    const span = Math.max(1, Math.abs(value - min));
    max = min + span;
  }
  // Update morph: the bands, measure bar and target tick travel from the marks
  // on screen while the value label counts; caption and ticks are the new frame's.
  const morph = morphInput<BulletMark[]>(context);

  if (value == null || !Number.isFinite(min) || !Number.isFinite(max) || max <= min || content.width <= 0 || content.height <= 0) {
    const leaving = morph ? layered(morphKeyed(morph.from, [], morph.t, BULLET_MORPH).exits) : [];
    if (leaving.length) paintBulletMarks(ctx, null, tokens, null, leaving, false);
    stashMorphFrame(surface, 'bullet', leaving);
    drawNoData(surface, tokens, content, 'No values', typeof bullet.value === 'number' ? 'literal' : 'aggregate');
    return;
  }
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold);
  // Size the label gutter to the actual caption width (+ a small gap) so short labels
  // don't leave a huge void before the track; cap it so long labels still leave room.
  const labelW = clamp(measureText(caption, labelFont).width + 14, 44, Math.max(72, content.width * 0.4));
  const axisReserve = Math.max(24, tokens.font.size.tiny * 2);
  const availableTrackW = Math.max(0, content.width - labelW);
  const trackW = Math.max(0, availableTrackW - 4);
  const trackH = clamp(content.height * 0.22, 28, 40);
  const trackX = content.x + labelW + 4;
  const trackY = content.y + Math.max(0, (content.height - axisReserve - trackH) / 2);
  const track: Rect = { x: trackX, y: trackY, width: trackW, height: trackH };
  const barH = Math.max(6, trackH / 3);
  const barY = track.y + (track.height - barH) / 2;
  const accent = resolvePalette(bullet.palette, tokens)[0] ?? tokens.color.text;
  const accentRgba = parseColor(accent) ?? parseColor(tokens.color.text);
  const accentCss = accentRgba ? rgbaToCss(accentRgba) : accent;
  const valueTextColor = accentRgba ? rgbaToCss(readableTextColor(accentRgba)) : tokens.color.surface;
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  const greyStart = parseColor(tokens.color.surface) ?? { r: 245, g: 245, b: 245, a: 1 };
  const greyEnd = parseColor(tokens.color.border) ?? { r: 180, g: 180, b: 180, a: 1 };
  const mixGrey = (t: number): string =>
    rgbaToCss({
      r: greyStart.r + (greyEnd.r - greyStart.r) * t,
      g: greyStart.g + (greyEnd.g - greyStart.g) * t,
      b: greyStart.b + (greyEnd.b - greyStart.b) * t,
      a: 1,
    });
  const xOf = (v: number): number => clamp(bulletValueToX(v, min, max, track), track.x, track.x + track.width);

  addOverlayText(surface, tokens, {
    left: content.x,
    top: track.y + track.height / 2 - tokens.font.size.small / 2,
    width: Math.max(0, labelW - 8),
    text: caption,
    color: tokens.color.text,
    size: tokens.font.size.small,
    weight: tokens.font.weight.bold,
  });

  const finalMarks = bulletMarks({ tokens, finiteRanges, track, min, max, value, target, xOf, mixGrey, accentCss, barY, barH });
  const moved = morph ? morphKeyed(morph.from, finalMarks, morph.t, BULLET_MORPH) : null;
  const marks = moved ? layered([...moved.exits, ...moved.items]) : finalMarks;
  stashMorphFrame(surface, 'bullet', marks);
  paintBulletMarks(ctx, pen, tokens, track, marks, finiteRanges.length === 0);

  const shown = moved?.items.find((mark) => mark.key === 'value');
  const label: BulletValueLabel = shown
    ? {
        value: shown.value,
        x: shown.rect.x < shown.anchor - 0.5 ? shown.rect.x : shown.rect.x + shown.rect.width,
        barY: shown.rect.y,
        opacity: shown.alpha,
      }
    : { value, x: xOf(value), barY };
  addBulletValueAndTicks(surface, tokens, content, track, label, min, max, fmt, valueTextColor, accentCss, xOf);

  const measureLabel = valueField(bullet.value) ?? caption;
  return buildBulletInteraction(content, track, caption, measureLabel, accentCss, formatMeasure(value, fmt), target, fmt);
}
