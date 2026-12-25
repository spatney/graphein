import { useEffect, useRef, type RefObject } from 'react';
import type { ChartInstance, ChartSpec, RenderOptions, SelectionChangeListener, SelectionStore } from 'graphein';
import { sameSpec } from './sameSpec';

/** The core `render()`, or one that `createRender()` from `graphein/slim` returned. */
export type RenderChart = (target: HTMLElement | string, spec: ChartSpec, options?: RenderOptions) => ChartInstance;

export interface UseChartOptions {
  /** Called with the live instance after each mount and update. */
  onReady?: (instance: ChartInstance) => void;
  /**
   * A shared selection bus. Pass the same store to several charts (or a
   * dashboard) to link them — cross-highlight / cross-filter. Should be stable
   * across renders (e.g. `useMemo(() => createSelectionStore(), [])`); changing
   * its identity remounts the chart.
   */
  store?: SelectionStore;
  /** Called whenever any selection this chart is bound to changes. */
  onSelectionChange?: SelectionChangeListener;
  /**
   * Publish the chart's config to a `data-graphein-spec` DOM attribute and
   * re-render when an external tool edits it. Defaults to `true`; set `false` to
   * opt out. Read once at mount.
   */
  inspect?: boolean;
}

/** The lifecycle behind `useChart`, for any render function. `render` is read once, at mount. */
export function useMountedChart<T extends HTMLElement = HTMLDivElement>(
  render: RenderChart,
  spec: ChartSpec,
  options: UseChartOptions = {},
): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const renderRef = useRef(render);
  const instanceRef = useRef<ChartInstance | null>(null);
  // Hold the latest spec / callback in refs so the mount effect (which runs
  // once) always reads current values without re-subscribing.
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
  const drawnRef = useRef<{ spec: ChartSpec; rows?: number } | null>(null);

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
