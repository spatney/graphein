import { useEffect, useRef, type RefObject } from 'react';
import type { DashboardInstance, DashboardSpec, RenderDashboardOptions, SelectionChangeListener, SelectionStore } from 'graphein';
import { sameSpec } from './sameSpec';

/** The core `renderDashboard()`, or one that `createRenderDashboard()` from `graphein/slim` returned. */
export type RenderDashboard = (target: HTMLElement | string, spec: DashboardSpec, options?: RenderDashboardOptions) => DashboardInstance;

export interface UseDashboardOptions {
  /** Called with the live instance after each mount and update. */
  onReady?: (instance: DashboardInstance) => void;
  /**
   * A shared selection bus. Omit to let the dashboard own one internally; pass
   * one (stable across renders) to drive it from React via {@link useSelection}
   * or to link it with standalone charts. Changing its identity remounts.
   */
  store?: SelectionStore;
  /** Called whenever any selection in the dashboard changes. */
  onSelectionChange?: SelectionChangeListener;
  /**
   * Publish each view's config (and the dashboard's) to `data-graphein-spec` DOM
   * attributes and re-render on external edits. Defaults to `true`; set `false` to
   * opt out for the whole dashboard. Read once at mount.
   */
  inspect?: boolean;
}

/** The lifecycle behind `useDashboard`, for any render function. `render` is read once, at mount. */
export function useMountedDashboard<T extends HTMLElement = HTMLDivElement>(
  render: RenderDashboard,
  spec: DashboardSpec,
  options: UseDashboardOptions = {},
): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const renderRef = useRef(render);
  const instanceRef = useRef<DashboardInstance | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const onReadyRef = useRef(options.onReady);
  onReadyRef.current = options.onReady;
  const onSelectionChangeRef = useRef(options.onSelectionChange);
  onSelectionChangeRef.current = options.onSelectionChange;
  const storeRef = useRef(options.store);
  storeRef.current = options.store;
  const inspectRef = useRef(options.inspect);
  inspectRef.current = options.inspect;
  // What the instance last drew. The row count is kept apart because rows pushed
  // onto the same array would otherwise look like no change.
  const drawnRef = useRef<{ spec: DashboardSpec; rows?: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mountedSpec = specRef.current;
    const instance = renderRef.current(el, mountedSpec, {
      store: storeRef.current,
      inspect: inspectRef.current,
    });
    instanceRef.current = instance;
    drawnRef.current = { spec: mountedSpec, rows: mountedSpec.data?.length };
    const offSelection = instance.on('selectionchange', (name, value) =>
      onSelectionChangeRef.current?.(name, value),
    );
    onReadyRef.current?.(instance);
    return () => {
      offSelection();
      instance.destroy();
      instanceRef.current = null;
      drawnRef.current = null;
    };
  }, [options.store]);

  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    const drawn = drawnRef.current;
    if (drawn?.spec === spec || (drawn?.rows === spec.data?.length && sameSpec(drawn?.spec, spec))) return;
    instance.update(spec);
    drawnRef.current = { spec, rows: spec.data?.length };
    onReadyRef.current?.(instance);
  }, [spec]);

  return ref;
}
