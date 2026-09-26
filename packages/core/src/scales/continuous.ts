import type { ContinuousScale } from './types';
import { clamp, lerp, unlerp } from '../util/math';

export interface ContinuousCoreOptions {
  domain: [number, number];
  range: [number, number];
  clamp?: boolean;
  ticks: (domain: readonly [number, number], count: number) => number[];
  tickFormat: (domain: readonly [number, number], count: number) => (v: number) => string;
  nice: (domain: readonly [number, number], count: number) => [number, number] | null;
  copy: (domain: [number, number], range: [number, number], clamp: boolean) => ContinuousScale;
}

export function continuousScaleCore(opts: ContinuousCoreOptions): ContinuousScale {
  const domain: [number, number] = [opts.domain[0], opts.domain[1]];
  const range: [number, number] = [opts.range[0], opts.range[1]];
  const shouldClamp = opts.clamp === true;

  return {
    get domain() {
      return domain;
    },
    get range() {
      return range;
    },
    map(value: number): number {
      const [d0, d1] = domain;
      const [r0, r1] = range;
      if (d0 === d1) return r0;
      const mapped = lerp(r0, r1, unlerp(d0, d1, value));
      return shouldClamp ? clamp(mapped, Math.min(r0, r1), Math.max(r0, r1)) : mapped;
    },
    invert(pixel: number): number {
      const [d0, d1] = domain;
      const [r0, r1] = range;
      if (r0 === r1) return d0;
      const input = shouldClamp ? clamp(pixel, Math.min(r0, r1), Math.max(r0, r1)) : pixel;
      return lerp(d0, d1, unlerp(r0, r1, input));
    },
    ticks(count = 10): number[] {
      return opts.ticks(domain, count);
    },
    tickFormat(count = 10): (v: number) => string {
      return opts.tickFormat(domain, count);
    },
    nice(count = 10): ContinuousScale {
      const niceDomain = opts.nice(domain, count);
      return opts.copy(niceDomain ?? domain, range, shouldClamp);
    },
    copy(): ContinuousScale {
      return opts.copy(domain, range, shouldClamp);
    },
  };
}
