import type { ScaleConfig } from '../spec/types';
import { continuousScale, type ContinuousScale } from '../scales';

/**
 * The numeric scale of an axis a chart owns itself (slope, dumbbell, candlestick
 * prices, map colors), as its channel's `scale` configures it. `domain` comes from
 * `resolveContinuousDomain`, which returns it ascending: an axis runs backwards
 * when `reverse` is set or its own domain descends, and forwards when both are.
 */
export function valueScale(
  config: ScaleConfig | undefined,
  domain: [number, number],
  range: [number, number],
): ContinuousScale {
  const asked = config?.domain;
  const descending = asked?.length === 2 && asked[0] > asked[1];
  const type = config?.type === 'time' ? 'linear' : config?.type;
  return continuousScale({ ...config, type, domain, range, reverse: (config?.reverse === true) !== descending });
}
