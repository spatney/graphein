import { niceDomain, ticks } from '../ticks';
import { continuousScaleCore } from './continuous';
import { formatNumber } from './format';
import type { ContinuousScale } from './types';

export interface PowScaleOptions {
  domain: [number, number];
  range: [number, number];
  /** Positive power applied to the magnitude; 0.5 is a square-root scale. Default 1 (linear). */
  exponent?: number;
  clamp?: boolean;
}

/** Power scale that keeps the sign, so domains may span zero. */
export function powScale(opts: PowScaleOptions): ContinuousScale {
  const exponent = opts.exponent ?? 1;
  if (!(exponent > 0) || !Number.isFinite(exponent)) {
    throw new Error('powScale exponent must be a finite positive number');
  }
  const signedPower = (value: number, power: number): number => Math.sign(value) * Math.abs(value) ** power;
  return continuousScaleCore({
    domain: opts.domain,
    range: opts.range,
    clamp: opts.clamp,
    warp: { forward: (value) => signedPower(value, exponent), inverse: (value) => signedPower(value, 1 / exponent) },
    ticks: (domain, count) => ticks(domain[0], domain[1], count),
    tickFormat: () => (value) => formatNumber(value),
    nice: (domain, count) => niceDomain(domain[0], domain[1], count),
    copy: (domain, range, clamp) => powScale({ domain, range, exponent, clamp }),
  });
}
