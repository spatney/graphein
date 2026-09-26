import { niceDomain, tickStep, ticks } from '../ticks';
import { formatNumber, precisionFromStep } from './format';
import type { ContinuousScale } from './types';
import { continuousScaleCore } from './continuous';

export interface LinearScaleOptions {
  domain: [number, number];
  range: [number, number];
  clamp?: boolean;
}

export function linearScale(opts: LinearScaleOptions): ContinuousScale {
  return continuousScaleCore({
    domain: opts.domain,
    range: opts.range,
    clamp: opts.clamp,
    ticks: (domain, count) => ticks(domain[0], domain[1], count),
    tickFormat: (domain, count) => {
      const step = tickStep(domain[0], domain[1], count);
      const precision = precisionFromStep(step);
      return (value: number) => formatNumber(value, precision);
    },
    nice: (domain, count) => niceDomain(domain[0], domain[1], count),
    copy: (domain, range, clamp) => linearScale({ domain, range, clamp }),
  });
}
