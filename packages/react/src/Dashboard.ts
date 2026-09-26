import {
  createElement,
  forwardRef,
  useCallback,
  type CSSProperties,
  type HTMLAttributes,
  type MutableRefObject,
  type ReactElement,
} from 'react';
import type { DashboardSpec } from 'graphein';
import { useDashboard, type UseDashboardOptions } from './useDashboard';

export interface DashboardProps extends UseDashboardOptions, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The Graphein dashboard spec to render. */
  spec: DashboardSpec;
}

const FILL: CSSProperties = { width: '100%' };

/**
 * Declarative React wrapper around the Graphein dashboard runtime.
 *
 * Renders a container `<div>` (full width by default; height comes from the
 * dashboard's grid rows) and draws `spec` into it. Pass a new `spec` to update;
 * unmounting tears it down. Auto-wires cross-interaction unless `spec` opts out.
 *
 * ```tsx
 * <Dashboard spec={{ type: 'dashboard', data, views, interactions: 'auto' }} />
 * ```
 */
export const Dashboard = forwardRef<HTMLDivElement, DashboardProps>(function Dashboard({
  spec,
  onReady,
  store,
  onSelectionChange,
  inspect,
  style,
  ...divProps
}, forwardedRef): ReactElement {
  const ref = useDashboard<HTMLDivElement>(spec, { onReady, store, onSelectionChange, inspect });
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
