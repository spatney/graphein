/**
 * Coloring marks by a measure: `encoding.color` on a numeric field shades points
 * and bars along a ramp, with a gradient legend, instead of splitting the rows
 * into one series per number.
 */

import type { FieldDef } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, RGBA } from '../types';
import { contrastRatio, interpolateRgb, parseColor, rgbaToCss, type Interpolator } from '../color';
import { formatMeasure } from '../format';
import { accessor, extent, toNumber } from '../util/data';
import { clamp, unlerp } from '../util/math';
import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import { colorRamp, drawColorRampLegend, isDiverging, schemeInterpolator, themedScheme, type ColorRamp } from './colorRamp';
import { compositeOver, contrastTarget } from './legibility';

const DEFAULT_SCHEME = 'teal';
/** Colors sampled from the ramp; the eye can't tell more apart, and marks share the strings. */
const SHADES = 256;
/** Contrast below which a mark gets lost on the plot's background. */
const MIN_CONTRAST = 1.6;
/** Opacity of shaded points: nearly solid, or their colors would not match the legend's. */
export const SHADED_OPACITY = 0.9;

export interface MeasureColors {
  field: string;
  title: string;
  ramp: ColorRamp;
  format?: string;
  /** The color of a row's mark; neutral when it has no value. */
  colorOf(row: Datum): string;
  /** The row's value as text, or null when it has none. */
  textOf(row: Datum): string | null;
}

interface MeasureColorOptions {
  scheme?: string;
  midpoint?: number;
  tokens: ThemeTokens;
  /** The plot's background, which every mark has to stand out from. */
  background: string;
  /** The values the ramp spans, when the rows here are only part of them. */
  domain?: [number, number];
}

export function resolveMeasureColors(def: FieldDef, rows: readonly Datum[], options: MeasureColorOptions): MeasureColors {
  const { scheme = DEFAULT_SCHEME, midpoint, tokens } = options;
  const read = accessor(def.field);
  const backdrop = parseColor(options.background) ?? parseColor(tokens.color.background)!;
  const span = options.domain ?? extent(rows, def.field) ?? [0, 0];
  const ramp = colorRamp(scheme, span, def.scale, midpoint, schemeOnPlot(scheme, backdrop, tokens));
  const neutral = rgbaToCss(firm(parseColor(tokens.color.axis) ?? backdrop, backdrop, tokens));
  const shades: string[] = [];
  const [lo, hi] = ramp.domain;
  return {
    field: def.field,
    title: def.title ?? def.field,
    ramp,
    format: def.format,
    colorOf(row) {
      const value = toNumber(read(row));
      if (!Number.isFinite(value)) return neutral;
      const step = Math.round((lo === hi ? 0.5 : clamp(unlerp(lo, hi, value), 0, 1)) * (SHADES - 1));
      return (shades[step] ??= rgbaToCss(ramp.along(step / (SHADES - 1))));
    },
    textOf(row) {
      const value = read(row);
      return Number.isFinite(toNumber(value)) ? formatMeasure(value, def.format) : null;
    },
  };
}

/** The gradient that says what the colors mean, in the band the frame kept for it. */
export function drawMeasureLegend(surface: Surface, model: CartesianModel, { ramp, title, format }: MeasureColors): void {
  const { legendRect } = model.frame;
  if (!legendRect) return;
  const { legend } = model.spec;
  drawColorRampLegend(surface, model.tokens, legendRect, {
    domain: ramp.domain,
    scheme: ramp.scheme,
    ramp,
    title: (typeof legend === 'object' ? legend.title : undefined) ?? title,
    format,
    align: 'start',
    widthRatio: 0.3,
    minWidth: 100,
    maxWidth: 200,
    path: '/legend',
  });
}

/**
 * A scheme for marks that sit on the plot rather than fill it. Its colors must
 * not fade into the background, so a sequential scheme loses the end that does
 * and a diverging one gets a firmer middle. On a dark plot, schemes that run from
 * light to dark turn around, so that more always stands out more.
 */
function schemeOnPlot(scheme: string, backdrop: RGBA, tokens: ThemeTokens): Interpolator {
  if (isDiverging(scheme)) {
    const twoSided = schemeInterpolator(themedScheme(scheme, tokens));
    return (t) => firm(twoSided(t), backdrop, tokens);
  }
  const base = schemeInterpolator(scheme);
  const contrast = (t: number): number => seenContrast(base(t), backdrop);
  let start = 0;
  let end = 1;
  while (start < 0.45 && contrast(start) < MIN_CONTRAST) start += 0.02;
  while (end > 0.55 && contrast(end) < MIN_CONTRAST) end -= 0.02;
  const darkPlot = contrastRatio(backdrop, { r: 255, g: 255, b: 255, a: 1 }) > contrastRatio(backdrop, { r: 0, g: 0, b: 0, a: 1 });
  if (darkPlot && contrast(0) > contrast(1)) [start, end] = [end, start];
  return (t) => base(start + (end - start) * t);
}

function seenContrast(color: RGBA, backdrop: RGBA): number {
  return contrastRatio(compositeOver(color, SHADED_OPACITY, backdrop), backdrop);
}

/** `color`, inked just enough to be seen on the plot. */
function firm(color: RGBA, backdrop: RGBA, tokens: ThemeTokens): RGBA {
  const inked = interpolateRgb(color, parseColor(contrastTarget(backdrop, tokens))!);
  let share = 0;
  while (share < 1 && seenContrast(inked(share), backdrop) < MIN_CONTRAST) share += 0.05;
  return inked(share);
}
