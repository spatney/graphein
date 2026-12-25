import { niceDomain, ticks as linearTicks } from '../ticks';
import { continuousScaleCore } from './continuous';
import { formatNumber } from './format';
import type { ContinuousScale } from './types';

export interface SymlogScaleOptions {
  domain: [number, number];
  range: [number, number];
  /** Half-width of the near-linear region around zero. Default 1. */
  constant?: number;
  clamp?: boolean;
}

const powerOfTen = (exponent: number): number => Number(`1e${exponent}`);

/** Exponents of the powers of ten between the linear region and `max`, thinned from the top. */
function decades(constant: number, max: number, stride: number): number[] {
  const out: number[] = [];
  if (!(max > 0)) return out;
  const lowest = Math.ceil(Math.log10(constant) - 1e-9);
  for (let exponent = Math.floor(Math.log10(max) + 1e-9); exponent >= lowest; exponent -= stride) out.push(exponent);
  return out;
}

/** Zero plus powers of ten on each side: linear steps would crowd into the outermost decade. */
function symlogTicks(domain: readonly [number, number], constant: number, count: number): number[] {
  const lo = Math.min(domain[0], domain[1]);
  const hi = Math.max(domain[0], domain[1]);
  const total = decades(constant, hi, 1).length + decades(constant, -lo, 1).length + 1;
  const stride = Math.max(1, Math.ceil(total / Math.max(1, Number.isFinite(count) ? count : 10)));
  const values = [
    ...decades(constant, -lo, stride).map((exponent) => -powerOfTen(exponent)),
    0,
    ...decades(constant, hi, stride).map(powerOfTen).reverse(),
  ].filter((value) => value >= lo && value <= hi);
  const chosen = values.length >= 3 ? values : linearTicks(lo, hi, count);
  return domain[1] < domain[0] ? chosen.reverse() : chosen;
}

/**
 * Symmetric log scale: linear within ±`constant` of zero and logarithmic beyond,
 * so data that spans decades may still include zero and negative values.
 */
export function symlogScale(opts: SymlogScaleOptions): ContinuousScale {
  const constant = opts.constant ?? 1;
  if (!(constant > 0) || !Number.isFinite(constant)) {
    throw new Error('symlogScale constant must be a finite positive number');
  }
  const outward = (value: number): number =>
    Math.abs(value) > constant ? Math.sign(value) * powerOfTen(Math.ceil(Math.log10(Math.abs(value)) - 1e-9)) : value;
  return continuousScaleCore({
    domain: opts.domain,
    range: opts.range,
    clamp: opts.clamp,
    warp: {
      forward: (value) => Math.sign(value) * Math.log1p(Math.abs(value) / constant),
      inverse: (value) => Math.sign(value) * Math.expm1(Math.abs(value)) * constant,
    },
    ticks: (domain, count) => symlogTicks(domain, constant, count),
    tickFormat: () => (value) => formatNumber(value),
    nice: ([start, stop], count) =>
      Math.max(Math.abs(start), Math.abs(stop)) > constant ? [outward(start), outward(stop)] : niceDomain(start, stop, count),
    copy: (domain, range, clamp) => symlogScale({ domain, range, constant, clamp }),
  });
}
