/**
 * Chart runtime: the public `render(container, spec)` entry point.
 *
 * Mounts a hybrid canvas + HTML `Surface`, resolves the theme, dispatches to the
 * right chart renderer, and manages the lifecycle (update / resize / destroy)
 * plus a deterministic "ready" signal for screenshot harnesses. The staged
 * implementation lives in {@link ChartRuntime}; this module keeps the public API
 * facade small.
 */

import type { ChartSpec } from '../spec/types';
import type { SelectionValue } from '../spec/selection';
import type { SelectionStore } from '../interaction/store';
import { Surface } from '../render/surface';
import type { RenderReport } from './report';
import { ChartRuntime } from './chartRuntime';

/** A change to a named selection: the param name and its new value (or null). */
export type SelectionChangeListener = (name: string, value: SelectionValue | null) => void;

/** Options for {@link render}. */
export interface RenderOptions {
  /**
   * Paint final frames without entrance/update animation, preserving spec.animation.
   * Re-read on every draw so a scoped caller can restore this option after a pass.
   * Selection-driven redraws remain immediate in this mode; otherwise they are
   * coalesced to one redraw per microtask and flushed before reads.
   */
  synchronous?: boolean;
  /**
   * A shared selection bus. Pass the same store to multiple `render()` calls to
   * link them (cross-highlight / cross-filter). Omit to give the chart its own
   * private store.
   */
  store?: SelectionStore;
  /**
   * The chart is mounted inside a host that already provides card chrome (e.g. a
   * dashboard cell). Renderers that normally draw their own card (KPI) render
   * flat so the chrome isn't doubled. Optional; defaults to false.
   */
  frame?: boolean;
  /**
   * Publish the chart's effective config (spec minus all nested `data`) to a
   * `data-graphein-spec` DOM attribute on the root and re-render when an external
   * tool edits it (merging the edit with the chart's in-memory data). Lets browser
   * tools identify and live-edit the chart from the DOM. Optional; defaults to true.
   * Set `false` to opt out (no attribute, no observer).
   */
  inspect?: boolean;
}

export interface ChartInstance {
  /** Re-render with a new spec (data or config changes). No-op after destroy. */
  update(spec: ChartSpec): void;
  /** Re-measure the container (or use explicit dims) and redraw. No-op after destroy. */
  resize(width?: number, height?: number): void;
  /** Tear down DOM, observers, and listeners. Idempotent. */
  destroy(): void;
  /** The currently rendered spec (the last good spec after destroy). */
  readonly spec: ChartSpec;
  /** The mounted surface (advanced/imperative use). Removed from the DOM on destroy. */
  readonly surface: Surface;
  /**
   * Machine-readable diagnostics from the most recent render: mark count,
   * clipped axis labels, legend overflow, low-contrast colors, degenerate axes,
   * and out-of-bounds marks. Lets an agent verify the chart "looks right"
   * without vision. Computed purely from the resolved model, so it works
   * identically in the browser and headless. Flushes any coalesced selection
   * redraw before reading; after destroy it returns the last report.
   */
  report(): RenderReport;
  /** The selection bus this chart is bound to (advanced/linking use). */
  readonly store: SelectionStore;
  /** Read a param's current value, or a snapshot of all params when omitted. Flushes pending redraws. */
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  /** Set a param's value (drives highlight/filter across linked visuals). No-op after destroy. */
  setSelection(name: string, value: SelectionValue | null): void;
  /** Clear one param, or every param when `name` is omitted. No-op after destroy. */
  clearSelection(name?: string): void;
  /** Subscribe to selection changes; returns an unsubscribe function. */
  on(event: 'selectionchange', listener: SelectionChangeListener): () => void;
  /** Remove a previously-registered selection listener. */
  off(event: 'selectionchange', listener: SelectionChangeListener): void;
}

declare global {
  var __GRAPHEIN_READY: number | undefined;
  // Global kill-switch for entrance animations (screenshot/automation harnesses).
  var __GRAPHEIN_DISABLE_ANIM: boolean | undefined;
}

function resolveContainer(target: HTMLElement | string): HTMLElement {
  if (typeof target !== 'string') return target;
  const el = document.querySelector(target);
  if (!el) throw new Error(`Graphein: no element matches selector "${target}"`);
  return el as HTMLElement;
}

/**
 * Render a chart into a DOM element or selector and return its imperative
 * lifecycle facade. The facade delegates to a staged runtime object so updates,
 * resizes, selection changes, DPR changes and inspector edits all go through the
 * same draw pipeline.
 */
export function render(
  target: HTMLElement | string,
  spec: ChartSpec,
  options?: RenderOptions,
): ChartInstance {
  return new ChartRuntime(resolveContainer(target), spec, options).instance();
}
