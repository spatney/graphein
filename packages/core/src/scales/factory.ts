import { linearScale } from './linear';
import { logScale } from './log';
import { powScale } from './power';
import { symlogScale } from './symlog';
import { timeScale } from './time';
import type { ContinuousScale } from './types';

export type ContinuousScaleType = 'linear' | 'log' | 'pow' | 'sqrt' | 'symlog' | 'time';

export interface ContinuousScaleOptions {
  /** Defaults to `linear`, as do the discrete names (`band`, `point`) a spec may carry on continuous data. */
  type?: ContinuousScaleType | 'band' | 'point';
  domain: [number, number];
  range: [number, number];
  /** `log` base (default 10). */
  base?: number;
  /** `pow` exponent (default 1). */
  exponent?: number;
  /** `symlog` linear-region half-width (default 1). */
  constant?: number;
  clamp?: boolean;
  /** Swap the range ends: the domain minimum maps to `range[1]`. */
  reverse?: boolean;
}

/** One entry point for every continuous scale a spec's `scale` config can describe. */
export function continuousScale(opts: ContinuousScaleOptions): ContinuousScale {
  const { domain, clamp } = opts;
  const range: [number, number] = opts.reverse ? [opts.range[1], opts.range[0]] : opts.range;
  switch (opts.type) {
    case 'log':
      return logScale({ domain, range, base: opts.base, clamp });
    case 'sqrt':
      return powScale({ domain, range, exponent: 0.5, clamp });
    case 'pow':
      return powScale({ domain, range, exponent: opts.exponent, clamp });
    case 'symlog':
      return symlogScale({ domain, range, constant: opts.constant, clamp });
    case 'time':
      return timeScale({ domain, range, clamp });
    default:
      return linearScale({ domain, range, clamp });
  }
}
