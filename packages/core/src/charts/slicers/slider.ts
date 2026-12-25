/** The dual-thumb control behind the `range` and `dateRange` slicers. */

import type { DateRangeSlicerSpec, RangeSlicerSpec } from '../../spec/types';
import { makeDualSlider, type DualSliderOptions } from '../../render/controls';
import { emptyNotice } from './common';
import type { SlicerFrame, SlicerMount, SlicerWidget } from './control';

type SliderSpec = RangeSlicerSpec | DateRangeSlicerSpec;

/** The track's extent and where the thumbs sit on it. */
export interface SliderRange {
  min: number;
  max: number;
  low: number;
  high: number;
}

export interface SliderConfig<S extends SliderSpec> extends Pick<DualSliderOptions, 'step' | 'format' | 'snap' | 'stepValue'> {
  /** This frame's range, or null when there is nothing to slide over. */
  read(frame: SlicerFrame<S>): SliderRange | null;
  /** How a thumb position is published. */
  toBound(value: number): number | string;
  notice: string;
  /** Shortcuts to show above the track; `set` moves the thumbs and publishes. */
  presets?(track: () => SliderRange, set: (low: number, high: number) => void): SliderPresets<S>;
}

export interface SliderPresets<S extends SliderSpec> {
  el: HTMLElement;
  /** Adapt the buttons to a frame. False when it has no room for them. */
  fit(frame: SlicerFrame<S>): boolean;
}

/**
 * The span of the available values and, inside it, the selection. A cascade narrows
 * the track, but never past the selection it has to show.
 */
export function sliderRange(
  spec: SliderSpec,
  extent: readonly [number, number] | null,
  selected: { min: number; max: number },
): SliderRange | null {
  if (!extent) return null;
  let [min, max] = extent;
  if (spec.cascade) {
    if (selected.min < min) min = selected.min;
    if (selected.max > max) max = selected.max;
  }
  if (!(max > min)) return null;
  const low = Number.isNaN(selected.min) ? min : Math.max(min, Math.min(max, selected.min));
  const high = Number.isNaN(selected.max) ? max : Math.max(low, Math.min(max, selected.max));
  return { min, max, low, high };
}

export function buildSlider<S extends SliderSpec>({ frame, shell, publish }: SlicerMount<S>, config: SliderConfig<S>): SlicerWidget<S> {
  const { spec, tokens } = frame;
  let track: SliderRange = { min: 0, max: 1, low: 0, high: 1 };
  const refreshClear = (): void => {
    const constrained = track.low > track.min || track.high < track.max;
    shell.setClear(constrained ? () => set(track.min, track.max) : null);
  };
  const emit = (low: number, high: number): void => {
    track = { ...track, low, high };
    // A range covering the full extent is "no constraint".
    const fromStart = low <= track.min;
    const toEnd = high >= track.max;
    // A cascading track may grow back, so only publish the ends that were moved.
    const min = fromStart && spec.cascade ? {} : { min: config.toBound(low) };
    const max = toEnd && spec.cascade ? {} : { max: config.toBound(high) };
    publish(fromStart && toEnd ? null : { kind: 'range', field: spec.field, ...min, ...max });
    refreshClear();
  };
  const slider = makeDualSlider(tokens, { ...track, ...config, onChange: emit });
  const set = (low: number, high: number): void => {
    slider.set(low, high);
    emit(low, high);
  };
  const presets = config.presets?.(() => track, set);
  const notice = emptyNotice(config.notice, tokens.color.textMuted);

  return {
    sync(next) {
      const range = config.read(next);
      const shown = !range ? [notice] : presets?.fit(next) ? [presets.el, slider.el] : [slider.el];
      if (shown[0] !== shell.body.firstChild) shell.body.replaceChildren(...shown);
      if (!range) return shell.setClear(null);
      track = range;
      slider.setBounds(range.min, range.max);
      slider.set(range.low, range.high);
      refreshClear();
    },
    controls: () => (slider.el.parentNode ? [slider.el] : []),
    dispose: () => slider.dispose(),
  };
}
