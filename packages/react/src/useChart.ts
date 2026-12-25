import type { RefObject } from 'react';
import { render, type ChartSpec } from 'graphein';
import { useMountedChart, type UseChartOptions } from './useMountedChart';

export type { UseChartOptions };

/**
 * Mount an Graphein chart into a DOM node and keep it in sync with `spec`.
 *
 * Returns a ref to attach to the container element. The chart is created on
 * mount, re-rendered via `instance.update()` whenever `spec` changes (an equal
 * spec is left alone, so inline objects are fine), and torn down on unmount. The effect lifecycle is StrictMode-safe (double
 * mount → destroy → mount produces no leaked instances or duplicate renders).
 *
 * ```tsx
 * const ref = useChart(spec);
 * return <div ref={ref} style={{ width: '100%', height: 360 }} />;
 * ```
 */
export function useChart<T extends HTMLElement = HTMLDivElement>(
  spec: ChartSpec,
  options: UseChartOptions = {},
): RefObject<T | null> {
  return useMountedChart<T>(render, spec, options);
}
