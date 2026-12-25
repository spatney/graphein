import { formatNumber } from './format';
import type { ContinuousScale } from './types';
import { ticks as linearTicks } from '../ticks';

export interface LogScaleOptions {
  domain: [number, number];
  range: [number, number];
  base?: number;
  clamp?: boolean;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function assertDomain(domain: [number, number], base: number): void {
  if (base <= 0 || base === 1 || !Number.isFinite(base)) {
    throw new Error('logScale base must be a finite positive number other than 1');
  }

  if (
    !domain.every(Number.isFinite) ||
    domain[0] === 0 ||
    domain[1] === 0 ||
    Math.sign(domain[0]) !== Math.sign(domain[1])
  ) {
    throw new Error('logScale domain must be strictly positive or strictly negative and finite');
  }
}

function transform(value: number, sign: number, base: number): number {
  return sign * (Math.log(Math.abs(value)) / Math.log(base));
}

function untransform(value: number, sign: number, base: number): number {
  return sign > 0 ? base ** value : -(base ** -value);
}

function orderLogTicks(values: number[], sign: number, reverse: boolean): number[] {
  const signed = sign > 0 ? values : values.map((value) => -value).reverse();
  return reverse ? signed.reverse() : signed;
}

function limitTickCount(values: number[], count: number): number[] {
  const limit = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 10;
  if (values.length <= limit) return values;
  if (limit === 1) return [values[0]];
  const out: number[] = [];
  const last = values.length - 1;
  for (let i = 0; i < limit; i++) {
    const value = values[Math.round((i * last) / (limit - 1))];
    if (out[out.length - 1] !== value) out.push(value);
  }
  return out;
}

/** Evenly spaced round values within the domain, for spans too short to label by magnitude. */
function evenTicks(min: number, max: number, count: number): number[] {
  for (let steps = count; steps > 0; steps--) {
    const values = linearTicks(min, max, steps).filter((value) => value > 0 && value >= min && value <= max);
    if (values.length > 1 && values.length <= count + 1) return values;
  }
  return [min, max];
}

/** Steps to label within each decade, most detailed first. */
function preferredMultiples(base: number): number[][] {
  if (Math.abs(base - 10) < 1e-12) return [[1, 2, 5], [1, 3]];
  if (Number.isInteger(base) && base > 2 && base <= 36) {
    return [Array.from({ length: base - 1 }, (_, i) => i + 1)];
  }
  return [[1]];
}

/** Every `multiple × baseⁿ` from `min` to `max`, ascending. */
function multiplesWithin(min: number, max: number, base: number, multiples: number[]): number[] {
  const values: number[] = [];
  const last = Math.ceil(Math.log(max) / Math.log(base));
  for (let exp = Math.floor(Math.log(min) / Math.log(base)); exp <= last; exp++) {
    for (const multiple of multiples) {
      const value = multiple * base ** exp;
      if (value >= min - 1e-12 && value <= max + 1e-12 && Number.isFinite(value)) values.push(value);
    }
  }
  return [...new Set(values)].sort((a, b) => a - b);
}

function logTicks(domain: [number, number], base: number, count: number): number[] {
  base = base < 1 ? 1 / base : base;
  const sign = domain[0] < 0 ? -1 : 1;
  const reverse = domain[1] < domain[0];
  const min = Math.min(Math.abs(domain[0]), Math.abs(domain[1]));
  const max = Math.max(Math.abs(domain[0]), Math.abs(domain[1]));
  if (min === max) return [domain[0]];
  const intervals = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 10;
  const minLog = Math.log(min) / Math.log(base);
  const maxLog = Math.log(max) / Math.log(base);
  const minDecade = Math.floor(minLog + 1e-12);
  const maxDecade = Math.floor(maxLog + 1e-12);
  if (minDecade === maxDecade) return orderLogTicks(evenTicks(min, max, intervals), sign, reverse);

  const first = Math.ceil(Math.log(min) / Math.log(base) - 1e-12);
  const last = Math.floor(Math.log(max) / Math.log(base) + 1e-12);
  const powers: number[] = [];
  const stride = Math.max(1, Math.ceil((last - first) / intervals));

  for (let offset = 0; offset <= Math.floor((last - first) / stride); offset += 1) {
    const value = base ** (first + offset * stride);
    if (Number.isFinite(value) && value !== 0 && powers[powers.length - 1] !== value)
      powers.push(value);
  }
  // Two or three labels leave an axis nearly bare, so fill in the decades if there is room.
  if (powers.length < 4) {
    const filled = preferredMultiples(base).map((multiples) => multiplesWithin(min, max, base, multiples));
    const fits = filled.find((values) => values.length <= intervals && values.length > Math.max(2, powers.length));
    if (fits) return orderLogTicks(fits, sign, reverse);
    // Barely crossing a power of the base leaves one or two of these, too few to read values from.
    if (powers.length < 2) {
      return orderLogTicks(filled[0].length > 2 ? limitTickCount(filled[0], intervals) : evenTicks(min, max, intervals), sign, reverse);
    }
  }
  return orderLogTicks(powers, sign, reverse);
}

function niceLogDomain(domain: [number, number], base: number): [number, number] {
  base = base < 1 ? 1 / base : base;
  const sign = domain[0] < 0 ? -1 : 1;
  const reverse = domain[1] < domain[0];
  const min = Math.min(Math.abs(domain[0]), Math.abs(domain[1]));
  const max = Math.max(Math.abs(domain[0]), Math.abs(domain[1]));
  const lower = base ** Math.floor(Math.log(min) / Math.log(base) + 1e-12);
  const upper = base ** Math.ceil(Math.log(max) / Math.log(base) - 1e-12);
  const niceMin = sign * (lower > 0 && Number.isFinite(lower) ? lower : min);
  const niceMax = sign * (upper > 0 && Number.isFinite(upper) ? upper : max);

  if (sign < 0) {
    return reverse ? [niceMin, niceMax] : [niceMax, niceMin];
  }

  return reverse ? [niceMax, niceMin] : [niceMin, niceMax];
}

export function logScale(opts: LogScaleOptions): ContinuousScale {
  const domain: [number, number] = [opts.domain[0], opts.domain[1]];
  const range: [number, number] = [opts.range[0], opts.range[1]];
  const base = opts.base ?? 10;
  const clamp = opts.clamp === true;
  assertDomain(domain, base);

  const sign = domain[0] < 0 ? -1 : 1;
  const transformedDomain: [number, number] = [
    transform(domain[0], sign, base),
    transform(domain[1], sign, base),
  ];

  const scale: ContinuousScale = {
    get domain() {
      return domain;
    },
    get range() {
      return range;
    },
    map(value: number): number {
      const [d0, d1] = transformedDomain;
      const [r0, r1] = range;
      // A log scale is only defined for finite values on the same side of zero
      // as its domain; a zero, non-finite, or wrong-sign value has no image here.
      if (!Number.isFinite(value) || value * sign <= 0) return NaN;
      // Degenerate domain (min === max): every in-sign value maps to the start.
      if (d0 === d1) {
        return clamp ? clampValue(r0, Math.min(r0, r1), Math.max(r0, r1)) : r0;
      }
      const transformed = transform(value, sign, base);
      const mapped = r0 + ((transformed - d0) / (d1 - d0)) * (r1 - r0);
      return clamp ? clampValue(mapped, Math.min(r0, r1), Math.max(r0, r1)) : mapped;
    },
    invert(pixel: number): number {
      const [d0, d1] = transformedDomain;
      const [r0, r1] = range;
      // Degenerate domain: the inverse of a constant scale is that constant.
      if (d0 === d1) return domain[0];
      const input = clamp ? clampValue(pixel, Math.min(r0, r1), Math.max(r0, r1)) : pixel;
      return untransform(d0 + ((input - r0) / (r1 - r0)) * (d1 - d0), sign, base);
    },
    ticks(count = 10): number[] {
      return logTicks(domain, base, count);
    },
    tickFormat(): (v: number) => string {
      return (value: number) => formatNumber(value, 12);
    },
    nice(): ContinuousScale {
      return logScale({ domain: niceLogDomain(domain, base), range, base, clamp });
    },
    copy(): ContinuousScale {
      return logScale({ domain, range, base, clamp });
    },
  };

  return scale;
}
