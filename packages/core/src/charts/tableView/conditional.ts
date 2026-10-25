import type { ConditionalFormat } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { RGBA } from '../../types';
import {
  contrastRatio,
  diverging as namedDiverging,
  divergingColorScale,
  divergingSchemes,
  oklabToRgb,
  parseColor,
  rampFromStops,
  readableTextColor,
  rgbaToCss,
  rgbToOklab,
  sequential,
  sequentialColorScale,
  sequentialSchemes,
  toHex,
  type Interpolator,
} from '../../color';
import { lerp, unlerp } from '../../util/math';
import { evalRules, iconForValue, toneColor } from '../condFormat';

/** How a single cell is painted beyond its plain formatted value. */
export interface CellPaint {
  background?: string;
  color?: string;
  weight?: number;
  icon?: string;
  iconColor?: string;
  iconPosition?: 'left' | 'right';
  /** False hides the formatted value (bar-only cells). */
  showValue?: boolean;
  bar?: BarPaint;
}

/** A data bar as fractions of its column's bar track. */
export interface BarPaint {
  from: number;
  to: number;
  /** Zero baseline for diverging bars (fraction of the track). */
  zero?: number;
  color: string;
}

export interface FormatCell {
  value: unknown;
  raw: number | string | null;
}

export type ColumnFormatter = (cell: FormatCell) => CellPaint | null;

/** Fill alpha for bars that sit beside their value, and for bars drawn under text in narrow columns. */
export const BAR_LANE_ALPHA = 0.88;
export const BAR_OVERLAY_ALPHA = 0.26;
/** Narrowest bar track worth drawing beside the value; below it the bar sits under the text. */
export const MIN_BAR_LANE = 28;
export const BAR_GAP = 8;

export function resolveConditionalDomain(
  conditionalFormat: ConditionalFormat | undefined,
  values: readonly (number | null | undefined)[],
): [number, number] | null {
  if (!conditionalFormat) return null;
  if ('domain' in conditionalFormat && conditionalFormat.domain) return conditionalFormat.domain;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min === Infinity ? null : [min, max];
}

/**
 * Compile a column's conditional format once: color ramps, domains and theme
 * adaptations are resolved here so each visible cell only maps its value.
 */
export function buildColumnFormatter(
  cf: ConditionalFormat | undefined,
  domain: [number, number] | null,
  tokens: ThemeTokens,
  background: string,
): ColumnFormatter | null {
  if (!cf) return null;
  if (cf.type === 'rules') return rulesFormatter(cf, tokens);
  if (cf.type === 'icon') return iconFormatter(cf, domain, tokens);
  if (!domain) return null;
  if (cf.type === 'colorScale') return colorScaleFormatter(cf, domain, tokens, background);
  if (cf.type === 'bar') return barFormatter(cf, domain, tokens);
  return null;
}

function finiteRaw(cell: FormatCell): number | null {
  return typeof cell.raw === 'number' && Number.isFinite(cell.raw) ? cell.raw : null;
}

function rulesFormatter(cf: Extract<ConditionalFormat, { type: 'rules' }>, tokens: ThemeTokens): ColumnFormatter {
  return (cell) => {
    const style = evalRules(cell.raw ?? String(cell.value ?? ''), cf.rules);
    if (!style.background && !style.color && !style.weight && !style.icon) return null;
    return {
      background: style.background,
      color: style.color,
      weight: style.weight === 'bold' ? tokens.font.weight.bold : style.weight === 'normal' ? tokens.font.weight.normal : undefined,
      icon: style.icon,
      iconColor: style.color,
      iconPosition: 'left',
    };
  };
}

function iconFormatter(
  cf: Extract<ConditionalFormat, { type: 'icon' }>,
  domain: [number, number] | null,
  tokens: ThemeTokens,
): ColumnFormatter {
  const palette = semanticTonePalette(tokens);
  return (cell) => {
    const raw = finiteRaw(cell);
    if (raw == null) return null;
    const semantic = iconForValue(cf.set, raw, domain, cf.rules);
    if (!semantic) return null;
    return { icon: semantic.icon, iconColor: toneColor(semantic.tone, palette), iconPosition: cf.position ?? 'left' };
  };
}

function colorScaleFormatter(
  cf: Extract<ConditionalFormat, { type: 'colorScale' }>,
  domain: [number, number],
  tokens: ThemeTokens,
  background: string,
): ColumnFormatter {
  const divergent = cf.diverging === true || cf.midpoint !== undefined;
  let interpolator = divergent ? divergingRamp(cf.scheme) : sequential(cf.scheme ?? 'blues');
  if (tokens.dark) interpolator = adaptRampForDark(interpolator, divergent ? 0.5 : 0);
  const midpoint = cf.midpoint ?? lerp(domain[0], domain[1], 0.5);
  const scale = divergent
    ? divergingColorScale({ domain: [domain[0], midpoint, domain[1]], interpolator })
    : sequentialColorScale({ domain, interpolator });
  const bg = parseColor(background) ?? { r: 255, g: 255, b: 255, a: 1 };
  const light: RGBA = { r: 255, g: 255, b: 255, a: 1 };
  const dark = parseColor(tokens.dark ? '#0b1220' : tokens.color.text) ?? { r: 0, g: 0, b: 0, a: 1 };
  const black: RGBA = { r: 0, g: 0, b: 0, a: 1 };
  const cache = new Map<number, CellPaint>();
  return (cell) => {
    const raw = finiteRaw(cell);
    if (raw == null) return null;
    const hit = cache.get(raw);
    if (hit) return hit;
    const color = scale.map(raw);
    // Prefer the theme's ink; mid-tone fills fall back to pure black/white for 4.5:1 text.
    const ink = readableTextColor(color, { light, dark });
    const text = contrastRatio(ink, color) >= 4.5 ? ink : readableTextColor(color, { light, dark: black });
    const paint: CellPaint = cf.target === 'text'
      ? { color: rgbaToCss(ensureContrast(color, bg, 4.5)) }
      : { background: rgbaToCss(color), color: rgbaToCss(text) };
    if (cache.size < 4096) cache.set(raw, paint);
    return paint;
  };
}

function barFormatter(
  cf: Extract<ConditionalFormat, { type: 'bar' }>,
  domain: [number, number],
  tokens: ThemeTokens,
): ColumnFormatter {
  const explicit = Array.isArray(cf.domain);
  // Honest magnitude by default: an inferred domain includes zero unless the
  // author opts into a min-anchored range with baseline:'min'.
  const range: [number, number] = explicit || cf.baseline === 'min'
    ? domain
    : [Math.min(0, domain[0]), Math.max(0, domain[1])];
  const divergent = cf.negativeColor !== undefined || cf.baseline === 'zero' || (cf.baseline !== 'min' && range[0] < 0);
  const zero = divergent ? normalized(0, range) : 0;
  const positive = cf.color ?? tokens.color.accent;
  const negative = cf.negativeColor ?? tokens.color.negative;
  const showValue = cf.showValue !== false;
  return (cell) => {
    const raw = finiteRaw(cell);
    if (raw == null) return null;
    const v = normalized(raw, range);
    const from = divergent ? Math.min(zero, v) : 0;
    const to = divergent ? Math.max(zero, v) : v;
    return {
      showValue,
      bar: { from, to, ...(divergent ? { zero } : {}), color: raw < 0 ? negative : positive },
    };
  };
}

/** Bar track geometry inside a cell, relative to the cell's left edge. */
export interface BarTrack {
  left: number;
  width: number;
  /** True when the bar sits under the value text (narrow columns). */
  overlay: boolean;
}

export function barTrack(
  cellWidth: number,
  paddingX: number,
  valueWidth: number,
  align: 'left' | 'center' | 'right',
  showValue: boolean,
): BarTrack {
  const inner = Math.max(0, cellWidth - paddingX * 2);
  if (!showValue) return { left: paddingX, width: inner, overlay: false };
  const lane = inner - valueWidth - BAR_GAP;
  if (align === 'center' || lane < MIN_BAR_LANE) return { left: paddingX, width: inner, overlay: true };
  if (align === 'left') return { left: paddingX + valueWidth + BAR_GAP, width: lane, overlay: false };
  return { left: paddingX, width: lane, overlay: false };
}

const DIVERGING_NEGATIVE = '#b2182b';
const DIVERGING_NEUTRAL = '#f7f7f7';

/**
 * A named diverging ramp, or — for a sequential scheme name such as `teal` — a
 * red → neutral → scheme ramp, so `diverging:true` keeps the author's hue.
 */
function divergingRamp(scheme: string | undefined): Interpolator {
  const name = (scheme ?? 'redblue').toLowerCase();
  if (divergingSchemes.includes(name) || !sequentialSchemes.includes(name)) return namedDiverging(name);
  const high = toHex(sequential(name)(0.85));
  return rampFromStops([DIVERGING_NEGATIVE, DIVERGING_NEUTRAL, high]);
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

/** Nudge a text color's lightness until it reaches `min` contrast on `bg`. */
export function ensureContrast(color: RGBA, bg: RGBA, min: number): RGBA {
  if (contrastRatio(color, bg) >= min) return color;
  const lab = rgbToOklab(color);
  const step = rgbToOklab(bg).L > 0.6 ? -0.04 : 0.04;
  let candidate = color;
  for (let i = 1; i <= 25; i++) {
    const L = Math.max(0, Math.min(1, lab.L + step * i));
    candidate = oklabToRgb({ L, a: lab.a, b: lab.b }, color.a);
    if (contrastRatio(candidate, bg) >= min) return candidate;
  }
  return candidate;
}

export function semanticTonePalette(tokens: { dark?: boolean; color: { positive: string; negative: string } }): { up: string; mid: string; down: string } {
  return tokens.dark
    ? { up: tokens.color.positive, mid: '#fbbf24', down: tokens.color.negative }
    : { up: '#15803d', mid: '#92400e', down: '#b91c1c' };
}

export function isNegative(value: unknown): boolean {
  const raw = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(raw) && raw < 0;
}

/** Text color for a value whose column paints negatives red. */
export function negativeTextColor(
  value: unknown,
  column: { negativeStyle?: 'sign' | 'parens' | 'red' | 'parens-red' },
  fallback: string,
  negative: string,
): string {
  if ((column.negativeStyle === 'red' || column.negativeStyle === 'parens-red') && isNegative(value)) return negative;
  return fallback;
}

/** Translucent CSS color for a bar fill. */
export function barFill(color: string, alpha: number): string {
  const c = parseColor(color);
  if (!c) return color;
  return rgbaToCss({ ...c, a: Math.min(c.a, alpha) });
}

export function normalized(value: number, domain: [number, number]): number {
  const [min, max] = domain;
  if (!(max > min)) return 1;
  const t = unlerp(min, max, value);
  return t < 0 ? 0 : t > 1 ? 1 : Number.isFinite(t) ? t : 0;
}
