/**
 * Chart runtime: the public `render(container, spec)` entry point.
 *
 * Mounts a hybrid canvas + HTML `Surface`, resolves the theme, dispatches to the
 * right chart renderer, and manages the lifecycle (update / resize / destroy)
 * plus a deterministic "ready" signal for screenshot harnesses. The staged
 * implementation lives in {@link ChartRuntime}; this module keeps the public API
 * facade small.
 */

import type { Datum } from '../types';
import type { ChartSpec } from '../spec/types';
import type { SelectionValue } from '../spec/selection';
import type { SelectionStore } from '../interaction/store';
import type { SelectionInput } from '../interaction/select';
import { Surface } from '../render/surface';
import type { RenderReport } from './report';
import type { PngOptions, SvgOptions } from './export';
import { allCharts } from '../charts';
import type { ChartSet } from '../charts/registry';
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

/** Options for a live chart's `append()`. */
export interface AppendOptions {
  /** Drop the oldest rows beyond this many. */
  maxRows?: number;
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
  /**
   * Add rows to the end of the chart's data, for live feeds. Calls in quick
   * succession are drawn together, once per frame, so it is safe to append every
   * message as it arrives. `maxRows` keeps only the latest rows. No-op after destroy.
   */
  append(rows: readonly Datum[], options?: AppendOptions): void;
  /**
   * Show part of a chart whose spec allows `zoom`: `[from, to]` in x values
   * (numbers, dates or date strings), or `null` for all of it. No-op after destroy.
   */
  zoomTo(range: readonly [number | string | Date, number | string | Date] | null): void;
  /**
   * The chart as it is now, as a standalone SVG document. Current selections and
   * zoom are kept; hover state and animations are not. Sized like the chart by default.
   */
  toSVG(options?: Omit<SvgOptions, 'store' | 'view'>): string;
  /** The chart as it is now, as a PNG image (twice the chart's size in pixels by default). */
  toPNG(options?: PngOptions): Promise<Blob>;
  /** The rows the chart shows, after transforms and filters, as CSV. */
  toCSV(): string;
  /** The selection bus this chart is bound to (advanced/linking use). */
  readonly store: SelectionStore;
  /** Read a param's current value, or a snapshot of all params when omitted. Flushes pending redraws. */
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  /** Set a param's value (drives highlight/filter across linked visuals). No-op after destroy. */
  setSelection(name: string, value: SelectionValue | null): void;
  /**
   * Set several params as one change. Each entry is a selection, `null` to clear, or a
   * bare array: the values to select (`{ region: ['West'] }`), `[min, max]` for a
   * `range`/`dateRange` slicer, or `[query]` for a `search` slicer. Bare values apply to
   * the first field the param is keyed by, or to a field named like the param. Params
   * that aren't mentioned keep their value.
   */
  setSelection(values: Record<string, SelectionInput>): void;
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
  return mountChart(target, spec, allCharts, options);
}

/** {@link render} for a page that only loads some chart types. */
export function mountChart(target: HTMLElement | string, spec: ChartSpec, charts: ChartSet, options?: RenderOptions): ChartInstance {
  return new ChartRuntime(resolveContainer(target), spec, charts, options).instance();
}
