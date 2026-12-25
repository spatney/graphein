import { diverging, divergingSchemes, oklabToRgb, rgbaToCss, rgbToOklab, sequential, type Interpolator } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { ellipsize, fontString, measureText } from '../render/text';
import type { BaseSpec, FieldDef, LegendConfig, ScaleConfig } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Rect, RGBA } from '../types';
import { lerp, unlerp } from '../util/math';
import { addOverlayText, resolveTitle } from './chrome';

/** Ends the name of a scheme that is adapted to a dark theme, so that whatever passes the name on gets the same colors. */
const ON_DARK = '@dark';
const plainName = (scheme: string): string => scheme.replace(ON_DARK, '').toLowerCase();

/** The name of a scheme for fields of color, such as the cells of a heatmap, as a theme shows it. */
export const themedScheme = (scheme: string | undefined, { dark }: ThemeTokens): string => (scheme ?? 'teal') + (dark ? ON_DARK : '');

export function isDiverging(scheme: string): boolean {
  return divergingSchemes.includes(plainName(scheme));
}

/** The interpolator behind a scheme name, sequential or diverging. */
export function schemeInterpolator(scheme: string): Interpolator {
  const name = plainName(scheme);
  const twoSided = isDiverging(name);
  const ramp = twoSided ? diverging(name) : sequential(name);
  if (!scheme.endsWith(ON_DARK)) return ramp;
  if (twoSided) return adaptRampForDark(ramp, 0.5);
  // A scheme that gets darker turns around, short of its palest colors, so that more still stands out more.
  return rgbToOklab(ramp(0)).L > rgbToOklab(ramp(1)).L ? (t) => ramp(1 - 0.92 * t) : ramp;
}

/**
 * On dark surfaces a ramp whose neutral end is near-white glares, and its most
 * intense end is darkest. Mirror lightness (keeping hue/chroma) so "more" reads
 * brighter and the neutral end sinks toward the background.
 */
export function adaptRampForDark(interpolator: Interpolator, neutralAt: number): Interpolator {
  const neutral = rgbToOklab(interpolator(neutralAt));
  if (neutral.L < 0.72) return interpolator;
  return (t: number): RGBA => {
    const color = interpolator(t);
    const lab = rgbToOklab(color);
    const L = Math.max(0.24, Math.min(0.9, 1.17 - 0.93 * lab.L));
    const chroma = Math.min(1, 0.35 + L);
    return oklabToRgb({ L, a: lab.a * chroma, b: lab.b * chroma }, color.a);
  };
}
/** How a chart turns values into colors along a named scheme. */
export interface ColorRamp {
  scheme: string;
  /** Values at the two ends. */
  domain: [number, number];
  /** The value at a diverging scheme's neutral middle; absent on a sequential one. */
  midpoint?: number;
  /** Where a value sits on the scheme, 0..1. Values past an end keep that end's color. */
  at(value: number): number;
  fill(value: number): RGBA;
  /** The color a fraction of the way from the first domain value to the last. */
  along(fraction: number): RGBA;
}

/**
 * Build the ramp for `scheme` over the data's `extent`. An explicit two-number
 * `scale.domain` pins its ends. A diverging scheme centers on `midpoint` (zero
 * when the data spans it) and, unless its ends are pinned, reaches equally far
 * both ways, so a value and its opposite look equally strong. `interpolate` stands
 * in for the scheme's own colors where they need adjusting.
 */
export function colorRamp(
  scheme: string,
  extent: [number, number],
  scale?: ScaleConfig,
  midpoint?: number,
  interpolate: Interpolator = schemeInterpolator(scheme),
): ColorRamp {
  const ends = scale?.domain;
  const pinned = Array.isArray(ends) && ends.length === 2 && typeof ends[0] === 'number' && typeof ends[1] === 'number' &&
    Number.isFinite(ends[0]) && Number.isFinite(ends[1]) ? [ends[0], ends[1]] as [number, number] : null;
  let [lo, hi] = pinned ?? extent;
  const flip = (scale?.reverse === true) !== (lo > hi);
  if (lo > hi) [lo, hi] = [hi, lo];
  const place = (t: number): number => {
    const clamped = Math.min(1, Math.max(0, t));
    return flip ? 1 - clamped : clamped;
  };

  if (!isDiverging(scheme)) {
    const at = (value: number): number => (lo === hi ? 0.5 : place(unlerp(lo, hi, value)));
    return { scheme, domain: [lo, hi], at, fill: (value) => interpolate(at(value)), along: (t) => interpolate(lo === hi ? 0.5 : place(t)) };
  }
  const middle = midpoint ?? (lo < 0 && hi > 0 ? 0 : (lo + hi) / 2);
  if (!pinned) {
    const reach = Math.max(Math.abs(lo - middle), Math.abs(hi - middle));
    [lo, hi] = [middle - reach, middle + reach];
  }
  const at = (value: number): number => {
    if (value < middle) return place(lo < middle ? 0.5 * Math.max(0, unlerp(lo, middle, value)) : 0.5);
    return place(hi > middle ? 0.5 + 0.5 * unlerp(middle, hi, value) : 0.5);
  };
  const fill = (value: number): RGBA => interpolate(at(value));
  return { scheme, domain: [lo, hi], midpoint: middle, at, fill, along: (t) => fill(lerp(lo, hi, t)) };
}

/** Color stops along a legend's bar: enough to follow any scheme's bends. */
const GRADIENT_STEPS = 24;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Fill a legend's bar with the colors along a ramp. */
export function fillRamp(ctx: CanvasRenderingContext2D, bar: Rect, colorAt: (fraction: number) => string): void {
  const gradient = ctx.createLinearGradient(bar.x, 0, bar.x + bar.width, 0);
  for (let i = 0; i <= GRADIENT_STEPS; i += 1) gradient.addColorStop(i / GRADIENT_STEPS, colorAt(i / GRADIENT_STEPS));
  ctx.fillStyle = gradient;
  ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
}

export function readableWithin(text: string, maxWidth: number, font: string): boolean {
  if (maxWidth <= 0) return false;
  if (measureText(text, font).width <= maxWidth) return true;
  return ellipsize(text, maxWidth, font).length / Math.max(1, text.length) >= 0.5;
}

/** Height a ramp legend needs: the bar, its end labels and some air. */
export function rampLegendHeight(tokens: ThemeTokens): number {
  return Math.ceil(tokens.font.size.small + 24);
}

/** Where a ramp legend goes, or null when it is off. The ramp is horizontal, so it goes above or (by default) below. */
export function rampLegendConfig(legend: LegendConfig | boolean | undefined, shown: boolean): { top: boolean } | null {
  const config = typeof legend === 'object' && legend ? legend : {};
  if (legend === false || config.show === false || (legend === undefined && !shown)) return null;
  return { top: config.position === 'top' };
}

/** What a color legend is titled: as asked, else by the channel's own title, unless the chart's title says it already. */
export function colorLegendTitle({ legend, title }: Pick<BaseSpec, 'legend' | 'title'>, color: FieldDef): string | undefined {
  const asked = typeof legend === 'object' ? legend.title : undefined;
  if (asked !== undefined) return asked || undefined;
  const said = resolveTitle(title).text?.toLowerCase().includes(color.title?.toLowerCase() ?? '');
  return said ? undefined : color.title || undefined;
}

export interface ColorRampLegendOptions {
  domain: [number, number];
  scheme: string;
  /** The chart's own ramp, when its colors aren't simply the scheme stretched over the domain. */
  ramp?: ColorRamp;
  /** What the colors measure; drawn beside the ramp where there is room. */
  title?: string;
  format?: string;
  /** Whether the ramp starts at the legend's left edge (after its title) or is centered (default). */
  align?: 'start' | 'center';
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
  const interp = options.ramp?.along ?? schemeInterpolator(options.scheme);
  const labelFont = fontString(
    tokens.font.size.small,
    tokens.font.family,
    tokens.font.weight.normal,
  );
  const barWidth = Math.floor(clamp(legend.width * options.widthRatio, options.minWidth, options.maxWidth));
  const barHeight = 10;
  const titleGap = 8;
  const titleRoom = options.title
    ? Math.min(Math.ceil(measureText(options.title, labelFont).width), Math.max(0, legend.width - barWidth - titleGap)) + titleGap
    : 0;
  const barX = Math.round(options.align === 'start' ? legend.x + titleRoom : legend.x + (legend.width - barWidth) / 2);
  const barY = Math.round(legend.y + 4);
  const sameDomain = options.domain[0] === options.domain[1];

  fillRamp(ctx, { x: barX, y: barY, width: barWidth, height: barHeight }, (t) => rgbaToCss(interp(sameDomain ? 0.5 : t)));

  ctx.strokeStyle = tokens.color.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(barX + 0.5, barY + 0.5, Math.max(0, barWidth - 1), Math.max(0, barHeight - 1));

  const labelTop = barY + barHeight + 3;
  const labelBudget = Math.max(0, barWidth / 2 - 4);
  const [min, max] = options.domain;
  const minLabel = endLabel(min, options);
  const maxLabel = endLabel(max, options);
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
  drawMidpointLabel(surface, tokens, options, { x: barX, y: labelTop, width: barWidth }, labelFont, [minLabel, maxLabel]);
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
  if (options.title) {
    const budget = barX - legend.x - titleGap;
    if (readableWithin(options.title, budget, labelFont)) {
      addOverlayText(surface, tokens, {
        left: options.align === 'start' ? legend.x : barX - titleGap,
        top: barY + barHeight / 2,
        text: options.title,
        color: tokens.color.text,
        size: tokens.font.size.small,
        transform: options.align === 'start' ? 'translateY(-50%)' : 'translate(-100%,-50%)',
        maxWidth: budget,
        role: 'legend',
      });
    } else surface.labels?.omit({ role: 'legend', reason: 'space', required: false, example: options.title, path: options.path });
  }
}

/** An end of the ramp as text. Without a format, it carries only the digits its range makes meaningful. */
function endLabel(value: number, { domain: [min, max], format }: ColorRampLegendOptions): string {
  if (format || min === max) return formatValue(value, format);
  const digits = Math.max(0, 2 - Math.floor(Math.log10(max - min)));
  return formatValue(digits > 12 ? value : Number(value.toFixed(digits)), ',');
}

/** The neutral value of a diverging ramp, under its place on the bar and clear of both end labels. */
function drawMidpointLabel(
  surface: Surface,
  tokens: ThemeTokens,
  options: ColorRampLegendOptions,
  bar: { x: number; y: number; width: number },
  font: string,
  [minLabel, maxLabel]: [string, string],
): void {
  const midpoint = options.ramp?.midpoint;
  if (midpoint === undefined) return;
  const [min, max] = options.domain;
  const text = endLabel(midpoint, options);
  const half = measureText(text, font).width / 2 + 6;
  const x = bar.x + unlerp(min, max, midpoint) * bar.width;
  if (x - half < bar.x + measureText(minLabel, font).width || x + half > bar.x + bar.width - measureText(maxLabel, font).width) return;
  addOverlayText(surface, tokens, {
    left: x,
    top: bar.y,
    text,
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    transform: 'translateX(-50%)',
    role: 'legend',
  });
}
