import type { RGBA } from '../types';
import { parseColor } from './parse';
import { categorical } from './palettes';
import { extendedPalette } from './extend';
import type { Interpolator } from './interpolate';
import { unlerp } from '../util/math';

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export interface ColorScale<T> {
  map(value: T): RGBA;
}

/** Map a continuous numeric domain through a sequential interpolator. */
export function sequentialColorScale(opts: {
  domain: [number, number];
  interpolator: Interpolator;
  clamp?: boolean;
}): ColorScale<number> {
  const [d0, d1] = opts.domain;
  return {
    map(value: number): RGBA {
      let t = d0 === d1 ? 0.5 : unlerp(d0, d1, value);
      if (opts.clamp !== false) t = clamp01(t);
      return opts.interpolator(t);
    },
  };
}

/** Map a [min, mid, max] domain symmetrically through a diverging interpolator. */
export function divergingColorScale(opts: {
  domain: [number, number, number];
  interpolator: Interpolator;
  clamp?: boolean;
}): ColorScale<number> {
  const [d0, dm, d1] = opts.domain;
  return {
    map(value: number): RGBA {
      let t: number;
      if (value <= dm) {
        t = dm === d0 ? 0 : 0.5 * unlerp(d0, dm, value);
      } else {
        t = d1 === dm ? 1 : 0.5 + 0.5 * unlerp(dm, d1, value);
      }
      if (opts.clamp !== false) t = clamp01(t);
      return opts.interpolator(t);
    },
  };
}

/**
 * Map categorical keys to palette colors by first-seen index. Keys beyond a
 * palette of eight or more colors get generated, distinct hues; a shorter palette
 * repeats.
 */
export function ordinalColorScale(opts: {
  domain?: string[];
  palette?: string[];
}): ColorScale<string> {
  if (opts.palette?.length === 0) {
    throw new Error('Graphein: a categorical palette must contain at least one color.');
  }
  const palette = (opts.palette ?? categorical()).map((c) => {
    const rgba = parseColor(c);
    if (!rgba) throw new Error(`Graphein: invalid palette color ${c}`);
    return rgba;
  });
  const index = new Map<string, number>();
  for (const key of opts.domain ?? []) {
    if (!index.has(key)) index.set(key, index.size);
  }
  let next = index.size;
  return {
    map(value: string): RGBA {
      let i = index.get(value);
      if (i === undefined) {
        i = next++;
        index.set(value, i);
      }
      if (i < palette.length) return palette[i];
      const colors = extendedPalette(palette);
      return colors[i % colors.length];
    },
  };
}
