/**
 * As many ticks as an axis has room for. Dropping labels that don't fit leaves
 * uneven gaps and unlabelled gridlines, so a crowded axis asks for fewer, rounder
 * ticks instead.
 */

import type { AxisConfig } from '../spec/types';
import type { ThemeTokens } from '../theme';
import { fontString, widestText } from '../render/text';

/** Whether ticks at these places, as shares of the axis, have room for themselves and the labels they get. */
export type TicksFit = (places: readonly number[], labels: readonly string[]) => boolean;

/** Lines of text between the gridlines of a value axis, below which they read as a texture. */
const UPRIGHT_PITCH = 2;
/** Clear space (px) between two labels side by side. */
const ACROSS_GAP = 12;

/** The smallest step between neighbouring places; infinite for fewer than two. */
function closest(places: readonly number[]): number {
  return places.reduce((least, place, i) => (i ? Math.min(least, Math.abs(place - places[i - 1])) : least), Infinity);
}

/** Room for ticks up the side of a plot of this height. */
export function fitsUpright(height: number, { font }: ThemeTokens): TicksFit {
  return (places) => closest(places) * height >= font.size.small * UPRIGHT_PITCH;
}

/** Room for ticks side by side below a plot of this width. */
export function fitsAcross(width: number, { font }: ThemeTokens): TicksFit {
  return (places, labels) =>
    closest(places) * width >= widestText(labels, fontString(font.size.small, font.family, font.weight.normal)) + ACROSS_GAP;
}

/** Whether the spec leaves the ticks of an axis to us. */
export function choosesTicks(axis: AxisConfig | undefined): boolean {
  return axis?.ticks === undefined && !axis?.tickValues?.length;
}

interface TickedAxis {
  /** Where its ticks sit, from 0 to 1. */
  places: readonly number[];
  labels: readonly string[];
}

/**
 * Resolve an axis and lay out the frame around its labels. When the plot in there has
 * no room for all of its ticks, do both again with fewer.
 */
export function fitAxis<A extends TickedAxis, F>(resolve: (fits?: TicksFit) => A, frameFor: (axis: A) => F, room: (frame: F) => TicksFit | undefined): { axis: A; frame: F } {
  const axis = resolve();
  const frame = frameFor(axis);
  const fits = room(frame);
  if (!fits || fits(axis.places, axis.labels)) return { axis, frame };
  const fewer = resolve(fits);
  return { axis: fewer, frame: frameFor(fewer) };
}
