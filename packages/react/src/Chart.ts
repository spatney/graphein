import {
  createElement,
  forwardRef,
  useCallback,
  type CSSProperties,
  type HTMLAttributes,
  type MutableRefObject,
  type ReactElement,
} from 'react';
import type { ChartSpec } from 'graphein';
import { useChart, type UseChartOptions } from './useChart';

export interface ChartProps extends UseChartOptions, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The Graphein chart spec to render. */
  spec: ChartSpec;
}

const FILL: CSSProperties = { width: '100%', height: '100%' };

/**
 * Declarative React wrapper around the Graphein core runtime.
 *
 * Renders a container `<div>` that fills its parent (override via `style`) and
 * draws `spec` into it. Pass a new `spec` to update; unmounting tears the chart
 * down. Give the parent an explicit size for best results.
 *
 * ```tsx
 * <div style={{ height: 360 }}>
 *   <Chart spec={{ type: 'line', data, encoding: { x, y } }} />
 * </div>
 * ```
 */
export const Chart = forwardRef<HTMLDivElement, ChartProps>(function Chart({
  spec,
  onReady,
  store,
  onSelectionChange,
  inspect,
  style,
  ...divProps
}, forwardedRef): ReactElement {
  const ref = useChart<HTMLDivElement>(spec, { onReady, store, onSelectionChange, inspect });
  const attachRef = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) (forwardedRef as MutableRefObject<HTMLDivElement | null>).current = node;
  }, [forwardedRef, ref]);
  return createElement('div', {
    ...divProps,
    ref: attachRef,
    style: style ? { ...FILL, ...style } : FILL,
  });
});
