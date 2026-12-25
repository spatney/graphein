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
import type { DashboardSpec } from 'graphein';
import { useMountedDashboard, type RenderDashboard, type UseDashboardOptions } from './useMountedDashboard';

export interface DashboardProps extends UseDashboardOptions, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The Graphein dashboard spec to render. */
  spec: DashboardSpec;
}

const FILL: CSSProperties = { width: '100%' };

/** A `<Dashboard>` that draws with `render`. */
export function createDashboard(render: RenderDashboard): ForwardRefExoticComponent<DashboardProps & RefAttributes<HTMLDivElement>> {
  return forwardRef<HTMLDivElement, DashboardProps>(function Dashboard({
    spec,
    onReady,
    store,
    onSelectionChange,
    inspect,
    style,
    ...divProps
  }, forwardedRef): ReactElement {
    const ref = useMountedDashboard<HTMLDivElement>(render, spec, { onReady, store, onSelectionChange, inspect });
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
