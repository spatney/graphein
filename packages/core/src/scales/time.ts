import { timeTickFormat, timeTicks } from '../ticks';
import type { ContinuousScale } from './types';
import { continuousScaleCore } from './continuous';

export interface TimeScaleOptions {
  domain: [number, number] | [Date, Date];
  range: [number, number];
  clamp?: boolean;
}

function toMillis(value: number | Date): number {
  return value instanceof Date ? value.getTime() : value;
}

export function timeScale(opts: TimeScaleOptions): ContinuousScale {
  const domain: [number, number] = [toMillis(opts.domain[0]), toMillis(opts.domain[1])];
  return continuousScaleCore({
    domain,
    range: opts.range,
    clamp: opts.clamp,
    ticks: (d, count) => timeTicks(d[0], d[1], count),
    tickFormat: (d, count) => timeTickFormat(timeTicks(d[0], d[1], count)),
    nice: (d, count) => {
      const values = timeTicks(d[0], d[1], count);
      return values.length === 0 ? null : [values[0], values[values.length - 1]];
    },
    copy: (nextDomain, range, clamp) => timeScale({ domain: nextDomain, range, clamp }),
  });
}
