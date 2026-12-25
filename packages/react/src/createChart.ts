import {
  createElement,
  forwardRef,
  useCallback,
  type CSSProperties,
  type ForwardRefExoticComponent,
  type HTMLAttributes,
  type MutableRefObject,
  type ReactElement,
  type RefAttributes,
} from 'react';
import type { ChartSpec } from 'graphein';
import { useMountedChart, type RenderChart, type UseChartOptions } from './useMountedChart';

export interface ChartProps extends UseChartOptions, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The Graphein chart spec to render. */
  spec: ChartSpec;
}

const FILL: CSSProperties = { width: '100%', height: '100%' };

/** A `<Chart>` that draws with `render`. */
export function createChart(render: RenderChart): ForwardRefExoticComponent<ChartProps & RefAttributes<HTMLDivElement>> {
  return forwardRef<HTMLDivElement, ChartProps>(function Chart({
    spec,
    onReady,
    store,
    onSelectionChange,
    inspect,
    style,
    ...divProps
  }, forwardedRef): ReactElement {
    const ref = useMountedChart<HTMLDivElement>(render, spec, { onReady, store, onSelectionChange, inspect });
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
}
