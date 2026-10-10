/**
 * Staggered entrance timing.
 *
 * A staggered entrance drives every item from one raw (linear) clock but starts
 * each item a little later than the previous one, so marks arrive as a wave
 * rather than all at once. Item `index` of `count` begins at
 * `stagger * index / (count - 1)` of the clock and runs for the remaining
 * `1 - stagger`, eased individually. The clock reaching 1 always yields exactly
 * 1 for every item, so the final frame is the static draw.
 */

import type { EasingFunction } from './easing';

const MAX_STAGGER = 0.9;

export function staggerProgress(
  raw: number,
  index: number,
  count: number,
  stagger: number,
  ease?: EasingFunction,
): number {
  if (raw >= 1) return 1;
  if (raw <= 0) return 0;
  const spread = Math.min(MAX_STAGGER, Math.max(0, stagger));
  const offset = count > 1 ? (spread * Math.min(index, count - 1)) / (count - 1) : 0;
  const local = Math.min(1, Math.max(0, (raw - offset) / (1 - spread)));
  return ease ? ease(local) : local;
}
