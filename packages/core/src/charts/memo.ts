import type { RenderContext } from './index';

/**
 * `derive()`'s result, computed once per draw. An entrance or value roll-up
 * re-runs the renderer every frame over the same rows, so anything read from the
 * data (a sum, a series, a layout's groups) belongs here; the next draw, including
 * an `update()` with the same mutated array, starts over.
 */
export function perDraw<T>(context: RenderContext | undefined, key: string, derive: () => T): T {
  const memo = context?.memo;
  if (!memo) return derive();
  if (!memo.has(key)) memo.set(key, derive());
  return memo.get(key) as T;
}
