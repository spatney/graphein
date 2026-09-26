/**
 * Chart runtime: the public `render(container, spec)` entry point.
 *
 * The implementation lives in {@link ChartRuntime}; this module keeps the stable
 * API surface small and delegates lifecycle, dispatch, interaction and reporting
 * to explicit runtime stages.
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
  /** Paint final frames without entrance/update animation, preserving spec.animation. */
  synchronous?: boolean;
  /** Shared selection bus for linked charts; omitted charts get a private store. */
  store?: SelectionStore;
  /** The chart is mounted inside a host that already provides card chrome. */
  frame?: boolean;
  /** Publish config to DOM and observe external config edits; defaults to true. */
  inspect?: boolean;
}

export interface ChartInstance {
  update(spec: ChartSpec): void;
  resize(width?: number, height?: number): void;
  destroy(): void;
  readonly spec: ChartSpec;
  readonly surface: Surface;
  report(): RenderReport;
  readonly store: SelectionStore;
  getSelection(name?: string): SelectionValue | null | Record<string, SelectionValue | null>;
  setSelection(name: string, value: SelectionValue | null): void;
  clearSelection(name?: string): void;
  on(event: 'selectionchange', listener: SelectionChangeListener): () => void;
  off(event: 'selectionchange', listener: SelectionChangeListener): void;
}

declare global {
  var __GRAPHEIN_READY: number | undefined;
  var __GRAPHEIN_DISABLE_ANIM: boolean | undefined;
}

function resolveContainer(target: HTMLElement | string): HTMLElement {
  if (typeof target !== 'string') return target;
  const el = document.querySelector(target);
  if (!el) throw new Error(`Graphein: no element matches selector "${target}"`);
  return el as HTMLElement;
}

export function render(
  target: HTMLElement | string,
  spec: ChartSpec,
  options?: RenderOptions,
): ChartInstance {
  return new ChartRuntime(resolveContainer(target), spec, options).instance();
}
