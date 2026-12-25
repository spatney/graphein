/**
 * The lifecycle every slicer shares. Its elements are built once and then follow
 * redraws in place, so an `update()`, a resize or a selection made elsewhere never
 * costs the user their focus, caret, scroll position or open menu.
 */

import type { Datum, Size } from '../../types';
import type { BaseSlicerSpec, SlicerSpec } from '../../spec/types';
import type { SelectionValue } from '../../spec/selection';
import type { ThemeTokens } from '../../theme';
import type { Surface, SurfaceControl } from '../../render/surface';
import type { RenderContext } from '../index';
import { FOCUSABLE, isShortSlicer, mountSlicerShell, type SlicerShell } from '../../render/controls';
import { sameValue } from '../../interaction/store';
import { RowsMemo } from '../rowsMemo';
import { currentValue, distinctOptions, observeSlicer, publish, slicerChoices, slicerLabel, type SlicerChoices, type SlicerOption } from './common';

/** What one draw hands a slicer. */
export interface SlicerFrame<S extends SlicerSpec> {
  surface: Surface;
  spec: S;
  tokens: ThemeTokens;
  size: Size;
  context?: RenderContext;
}

/** What a slicer type is built from. */
export interface SlicerMount<S extends SlicerSpec> {
  frame: SlicerFrame<S>;
  shell: SlicerShell;
  publish(value: SelectionValue | null): void;
}

/** What a slicer type provides. */
export interface SlicerWidget<S extends SlicerSpec> {
  /** Show this frame's options and selection. Also called right after building. */
  sync(frame: SlicerFrame<S>): void;
  /** The elements a render report counts as controls. */
  controls(): ArrayLike<HTMLElement>;
  /** The element that scrolls them, if any. */
  scroller?: HTMLElement;
  /** Release what outlives the elements: portals, document listeners, timers. */
  dispose?(): void;
}

class SlicerControl<S extends SlicerSpec> implements SurfaceControl {
  readonly type: string;
  readonly host: HTMLElement;
  private readonly widget: SlicerWidget<S>;
  /** The value on display, so the slicer's own publishing doesn't redraw it. */
  private shown: SelectionValue | null = null;
  private disposed = false;

  constructor(readonly key: string, private frame: SlicerFrame<S>, short: boolean, build: (mount: SlicerMount<S>) => SlicerWidget<S>) {
    const { surface, spec, tokens, size } = frame;
    const shell = mountSlicerShell(surface, tokens, size, { title: spec.title, label: slicerLabel(spec), padding: spec.padding, short });
    this.type = spec.type;
    this.host = shell.host;
    this.widget = build({ frame, shell, publish: (value) => this.publish(value) });
  }

  sync(frame: SlicerFrame<S>): void {
    this.frame = frame;
    this.shown = currentValue(frame.spec, frame.context);
    this.host.style.width = `${frame.size.width}px`;
    this.host.style.height = `${frame.size.height}px`;
    this.widget.sync(frame);
    observeSlicer(frame.surface, this.host, () => this.widget.controls(), frame.tokens, frame.size, frame.spec.title, this.widget.scroller);
  }

  shows(_param: string, value: SelectionValue | null): boolean {
    return sameValue(value, this.shown);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.widget.dispose?.();
  }

  private publish(value: SelectionValue | null): void {
    if (this.disposed) return;
    this.shown = value;
    publish(this.frame.spec, this.frame.context, value);
  }
}

/**
 * Mount a slicer, or bring the mounted one up to date when only its data or selection
 * changed. `controlHeight` is the least its control needs to fit under the label.
 */
export function drawSlicer<S extends SlicerSpec>(
  frame: SlicerFrame<S>, controlHeight: number, build: (mount: SlicerMount<S>) => SlicerWidget<S>,
): void {
  const { surface, spec, tokens, size, context } = frame;
  const short = isShortSlicer(tokens, size, controlHeight, spec);
  // A short slicer is laid out for the height it has.
  const key = `${configKey(spec)}${short ? size.height : ''}`;
  let control = surface.control as SlicerControl<S> | undefined;
  if (control?.key !== key) {
    const focus = control ? focusedControl(control.host) : null;
    if (control) surface.releaseControl();
    control = surface.control = new SlicerControl(key, frame, short, build);
    control.sync(frame);
    focus?.(control.host);
  } else control.sync(frame);
  const mounted = control;
  context?.signal?.addEventListener('abort', () => {
    if (context.signal?.reason !== 'redraw') mounted.dispose();
  }, { once: true });
}

/** Everything that shapes a slicer's elements; rows and selections flow through `sync`. */
function configKey(spec: BaseSlicerSpec): string {
  return JSON.stringify({ ...spec, data: 0, transform: 0, filter: 0, highlight: 0, params: 0 });
}

/** Remember which control has the focus (and caret), to restore it in rebuilt elements. */
function focusedControl(host: HTMLElement): ((next: HTMLElement) => void) | null {
  const active = document.activeElement;
  if (!active || !host.contains(active)) return null;
  const index = [...host.querySelectorAll(FOCUSABLE)].indexOf(active);
  const caret = active instanceof HTMLInputElement && active.type === 'search' ? [active.selectionStart, active.selectionEnd] : null;
  return (next) => {
    const target = next.querySelectorAll<HTMLElement>(FOCUSABLE)[index];
    if (!target || target.tagName !== active.tagName) return;
    target.focus({ preventScroll: true });
    if (caret) (target as HTMLInputElement).setSelectionRange(caret[0], caret[1]);
  };
}

/** Reads a slicer's choices, rescanning the rows only when they changed. */
export function choiceReader(): (spec: BaseSlicerSpec, context?: RenderContext) => SlicerChoices {
  const source = new RowsMemo<SlicerOption[]>();
  const available = new RowsMemo<SlicerOption[]>();
  return (spec, context) => {
    const distinct = (rows: readonly Datum[]): SlicerOption[] => (rows === context?.sourceData ? source : available)
      .get(rows, spec.field, context?.revision, () => distinctOptions(rows, spec.field));
    return slicerChoices(spec, context, distinct);
  };
}
