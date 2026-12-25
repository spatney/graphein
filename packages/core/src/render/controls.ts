/**
 * Zero-dependency, themed DOM control toolkit for slicer visuals.
 *
 * Slicers (dropdown / search / list / range / dateRange) are *interactive* DOM
 * widgets rather than canvas marks, so — like the table renderer — they live in
 * the surface's HTML `overlay`. That overlay is `pointer-events:none` by default
 * (so canvas charts get raw pointer events); every slicer therefore mounts a
 * host whose `pointerEvents` is restored to `auto`.
 *
 * The kit is intentionally small and self-contained: native focusable inputs for
 * accessibility, inline styles from {@link ThemeTokens} (no global stylesheet),
 * and a hand-rolled dual-thumb range slider (no `<input type=range>` because its
 * thumb can't be themed without a stylesheet). All factories return real
 * elements the caller wires up.
 */

import type { Surface } from './surface';
import type { ThemeTokens } from '../theme';
import type { Insets, Rect, Size } from '../types';
import type { BaseSlicerSpec } from '../spec/types';
import { fontString, measureText } from './text';
import { readableShade } from '../color/readable';
import { CHROME_PAD, resolveTitle } from '../charts/chrome';
import { word } from '../format';

/** The accent color for text buttons, darkened where the plain accent would be hard to read. */
export function accentTextColor({ color }: ThemeTokens): string {
  return readableShade(color.accent, color.text, color.surface);
}

/** The elements of a control a keyboard user can land on. */
export const FOCUSABLE = 'button, input, [tabindex="0"]';

/** A mounted slicer frame: an interactive host with a header and a body. */
export interface SlicerShell {
  /** The pointer-enabled host filling the surface (appended to the overlay). */
  host: HTMLDivElement;
  /** The scrollable body where the control's guts go. */
  body: HTMLDivElement;
  /** Height the body has to itself, in px. */
  space: number;
  /** Set/replace the clear button, which follows the label (or the control, when that sits beside the label). */
  setClear(onClear: (() => void) | null): void;
}

/** Height of a one-line control, in px. */
export const CONTROL_HEIGHT = 32;
/** Height of a range slider with the labels above its track. */
export const SLIDER_HEIGHT = 36;
/** Height of the preset buttons above a date slider and the gap below them. */
export const PRESETS_HEIGHT = 28;

/** What a slicer's title, or the smaller label it has without one, takes above its control, including the gap. */
const labelHeight = ({ font, spacing }: ThemeTokens, title: unknown): number =>
  Math.round((resolveTitle(title).text ? font.size.large : font.size.small) * 1.35) + spacing.sm;

/** The least height at which a slicer's label fits above a control of this height. */
export const slicerHeight = (tokens: ThemeTokens, controlHeight: number, title: unknown): number => labelHeight(tokens, title) + controlHeight;

/** The room between a slicer's paddings. */
export function slicerArea(size: Size, padding?: Partial<Insets>): Rect {
  const pad = { ...CHROME_PAD, ...padding };
  return {
    x: pad.left, y: pad.top,
    width: Math.max(0, size.width - pad.left - pad.right), height: Math.max(0, size.height - pad.top - pad.bottom),
  };
}

/** Whether a slicer is too short to fit its label above a control of this height. The label then goes beside it. */
export function isShortSlicer(tokens: ThemeTokens, size: Size, controlHeight: number, { padding, title }: Pick<BaseSlicerSpec, 'padding' | 'title'>): boolean {
  return slicerArea(size, padding).height < slicerHeight(tokens, controlHeight, title);
}

/** How much of a short slicer's width the label may use. */
export const SHORT_LABEL_SHARE = 0.4;

/**
 * Mount a standard slicer frame into the overlay: a titled, padded, pointer-
 * enabled card with a label above (or, when `short`, beside) a flexible body. The
 * label is the slicer's `title`, falling back to `label`; a clear button is
 * added on demand via {@link SlicerShell.setClear}.
 */
export function mountSlicerShell(
  surface: Surface,
  tokens: ThemeTokens,
  size: Size,
  opts: { title?: unknown; label?: string; padding?: Partial<Insets>; short?: boolean } = {},
): SlicerShell {
  const c = tokens.color;
  const pad = { ...CHROME_PAD, ...opts.padding };
  const host = document.createElement('div');
  Object.assign(host.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${size.width}px`,
    maxWidth: '100%',
    height: `${size.height}px`,
    boxSizing: 'border-box',
    padding: `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`,
    display: 'flex',
    flexDirection: 'column',
    gap: `${tokens.spacing.sm}px`,
    pointerEvents: 'auto',
    color: c.text,
    font: fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal),
  } as Partial<CSSStyleDeclaration>);

  const title = resolveTitle(opts.title);
  const labelText = title.text ?? opts.label;

  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: `${tokens.spacing.sm}px`,
    flex: '0 0 auto',
    minHeight: '0',
  } as Partial<CSSStyleDeclaration>);

  const labelEl = document.createElement('div');
  labelEl.textContent = labelText ?? '';
  Object.assign(labelEl.style, {
    font: fontString(
      title.text ? tokens.font.size.large : tokens.font.size.small,
      tokens.font.family,
      title.text ? tokens.font.weight.bold : tokens.font.weight.medium,
    ),
    color: title.text ? c.text : c.textMuted,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } as Partial<CSSStyleDeclaration>);
  if (title.subtitle) labelEl.title = title.subtitle;

  const clearSlot = document.createElement('div');
  clearSlot.style.flex = '0 0 auto';

  const body = document.createElement('div');
  Object.assign(body.style, {
    flex: '1 1 auto',
    minHeight: '0',
    display: 'flex',
    flexDirection: 'column',
    gap: `${tokens.spacing.xs}px`,
  } as Partial<CSSStyleDeclaration>);

  let handleClear: (() => void) | null = null;
  const clearButton = document.createElement('button');
  const clearFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium);
  clearButton.type = 'button';
  clearButton.textContent = word('Clear');
  clearButton.setAttribute('aria-label', word('Clear selection'));
  Object.assign(clearButton.style, {
    appearance: 'none',
    border: 'none',
    background: 'transparent',
    color: accentTextColor(tokens),
    cursor: 'pointer',
    padding: '0',
    font: clearFont,
  } as Partial<CSSStyleDeclaration>);
  clearButton.addEventListener('click', () => handleClear?.());

  if (opts.short) {
    Object.assign(host.style, { flexDirection: 'row', alignItems: 'center', gap: `${tokens.spacing.md}px` });
    Object.assign(labelEl.style, { flex: '0 0 auto', maxWidth: `${SHORT_LABEL_SHARE * 100}%` });
    Object.assign(body.style, { flex: '1 1 0', minWidth: '0', alignSelf: 'stretch', justifyContent: 'center' });
    // Reserved, so the control doesn't resize under the pointer when the button appears.
    clearSlot.style.minWidth = `${Math.ceil(measureText(word('Clear'), clearFont).width)}px`;
    host.append(labelEl, body, clearSlot);
  } else {
    header.append(labelEl, clearSlot);
    if (labelText) host.appendChild(header);
    host.appendChild(body);
  }
  surface.overlay.appendChild(host);

  return {
    host,
    body,
    space: slicerArea(size, opts.padding).height - (opts.short ? 0 : labelHeight(tokens, opts.title)),
    setClear(onClear) {
      handleClear = onClear;
      if (onClear) {
        if (!clearButton.parentNode) clearSlot.appendChild(clearButton);
        return;
      }
      // Using "Clear" removes it; hand its focus to the control it belongs to.
      const focused = document.activeElement === clearButton;
      clearButton.remove();
      if (focused) body.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    },
  };
}

/** Common visual reset + focus ring shared by inputs and buttons. */
function applyFieldStyle(el: HTMLElement, tokens: ThemeTokens): void {
  const c = tokens.color;
  Object.assign(el.style, {
    appearance: 'none',
    boxSizing: 'border-box',
    width: '100%',
    background: c.background,
    color: c.text,
    border: `1px solid ${c.border}`,
    borderRadius: `${tokens.radius.md}px`,
    padding: `${tokens.spacing.xs + 2}px ${tokens.spacing.sm}px`,
    font: fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal),
    outline: 'none',
  } as Partial<CSSStyleDeclaration>);
  el.addEventListener('focus', () => {
    el.style.borderColor = c.accent;
    el.style.boxShadow = `0 0 0 2px ${withAlpha(c.accent, 0.25)}`;
  });
  el.addEventListener('blur', () => {
    el.style.borderColor = c.border;
    el.style.boxShadow = 'none';
  });
}

/** A themed single-line text input. */
export function makeTextInput(
  tokens: ThemeTokens,
  opts: { placeholder?: string; value?: string; type?: string } = {},
): HTMLInputElement {
  const input = document.createElement('input');
  input.type = opts.type ?? 'text';
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.value != null) input.value = opts.value;
  applyFieldStyle(input, tokens);
  return input;
}

/**
 * A themed "select" trigger (the closed dropdown button). It looks like a field
 * and shows a caret; the caller opens a popover on click.
 */
export function makeSelectButton(tokens: ThemeTokens, label: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  applyFieldStyle(btn, tokens);
  Object.assign(btn.style, {
    cursor: 'pointer',
    textAlign: 'left',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: `${tokens.spacing.sm}px`,
  } as Partial<CSSStyleDeclaration>);
  const text = document.createElement('span');
  text.textContent = label;
  Object.assign(text.style, {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>);
  const caret = document.createElement('span');
  caret.textContent = '▾';
  caret.style.color = tokens.color.textMuted;
  caret.style.flex = '0 0 auto';
  btn.appendChild(text);
  btn.appendChild(caret);
  return btn;
}

/**
 * A themed floating popover surface (for dropdown menus).
 *
 * Positioned `fixed` and portaled to `document.body` by the caller, so it floats
 * above any `overflow:hidden` ancestor (e.g. a dashboard view cell) instead of
 * being clipped to the slicer's own small card.
 */
export function makePopover(tokens: ThemeTokens): HTMLDivElement {
  const c = tokens.color;
  const pop = document.createElement('div');
  Object.assign(pop.style, {
    position: 'fixed',
    zIndex: '2147483000',
    background: c.surface,
    border: `1px solid ${c.border}`,
    borderRadius: `${tokens.radius.md}px`,
    boxShadow: tokens.dark
      ? '0 8px 24px rgba(0,0,0,0.5)'
      : '0 8px 24px rgba(15,23,42,0.16)',
    padding: `${tokens.spacing.xs}px`,
    overflowY: 'auto',
    pointerEvents: 'auto',
  } as Partial<CSSStyleDeclaration>);
  return pop;
}

/** One selectable row inside a popover/list. Update it with {@link setOptionSelected}. */
export function makeOptionRow(
  tokens: ThemeTokens,
  opts: {
    label: string;
    selected: boolean;
    checkbox?: boolean;
    onToggle: () => void;
  },
): HTMLElement {
  const c = tokens.color;
  const row = document.createElement(opts.checkbox ? 'label' : 'div');
  Object.assign(row.style, {
    display: 'flex',
    alignItems: 'center',
    gap: `${tokens.spacing.sm}px`,
    padding: `${tokens.spacing.xs + 1}px ${tokens.spacing.sm}px`,
    borderRadius: `${tokens.radius.sm}px`,
    cursor: 'pointer',
    color: c.text,
    whiteSpace: 'nowrap',
    userSelect: 'none',
  } as Partial<CSSStyleDeclaration>);
  row.addEventListener('mouseenter', () => {
    row.style.background = withAlpha(c.accent, tokens.dark ? 0.18 : 0.1);
  });
  row.addEventListener('mouseleave', () => {
    row.style.background = restingBackground(row, tokens);
  });

  if (opts.checkbox) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.style.accentColor = c.accent;
    box.style.flex = '0 0 auto';
    box.style.margin = '0';
    box.addEventListener('change', () => opts.onToggle());
    row.appendChild(box);
  } else {
    row.setAttribute('role', 'option');
    row.addEventListener('click', () => opts.onToggle());
  }
  setOptionSelected(row, tokens, opts.selected);

  const text = document.createElement('span');
  text.textContent = opts.label;
  Object.assign(text.style, {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } as Partial<CSSStyleDeclaration>);
  row.appendChild(text);
  return row;
}

/** Check or tint an option row in place, keeping the focus it may have. */
export function setOptionSelected(row: HTMLElement, tokens: ThemeTokens, selected: boolean): void {
  if (row.getAttribute('role') === 'option') row.setAttribute('aria-selected', String(selected));
  const box = row.querySelector('input');
  if (box) box.checked = selected;
  else row.style.background = restingBackground(row, tokens);
}

/** Checkbox rows show their state in the box; plain ones by a tint. */
function restingBackground(row: HTMLElement, tokens: ThemeTokens): string {
  const tinted = row.getAttribute('aria-selected') === 'true' && !row.querySelector('input');
  return tinted ? withAlpha(tokens.color.accent, 0.14) : 'transparent';
}

/** A small pill button used for relative presets (e.g. "Last 7 days"). */
export function makeChip(tokens: ThemeTokens, label: string, active = false): HTMLButtonElement {
  const c = tokens.color;
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.textContent = label;
  Object.assign(chip.style, {
    appearance: 'none',
    cursor: 'pointer',
    borderRadius: `${tokens.radius.sm}px`,
    border: `1px solid ${active ? c.accent : c.border}`,
    background: active ? withAlpha(c.accent, 0.16) : 'transparent',
    color: active ? c.accent : c.textMuted,
    padding: `${tokens.spacing.xs}px ${tokens.spacing.sm}px`,
    font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>);
  return chip;
}

export interface DualSlider {
  /** The slider element to append. */
  el: HTMLDivElement;
  /** Move the thumbs without firing `onChange`. Ignored while one is being dragged. */
  set(low: number, high: number): void;
  /** Change the extent (and its default step), keeping the thumbs inside it. */
  setBounds(min: number, max: number): void;
  /** End a drag without publishing. */
  dispose(): void;
}

export interface DualSliderOptions {
  min: number;
  max: number;
  step?: number;
  low: number;
  high: number;
  format?: (v: number) => string;
  snap?: (v: number) => number;
  stepValue?: (v: number, steps: number) => number;
  onInput?: (low: number, high: number) => void;
  onChange: (low: number, high: number) => void;
}

/**
 * A hand-rolled dual-thumb range slider over `[min, max]`. Thumbs are focusable
 * (`role=slider`, arrow-key steppable) and drag with a pointer; `onInput` fires
 * continuously (for live labels), `onChange` on release / keypress (to publish).
 * `format` renders the live value labels above the thumbs.
 */
export function makeDualSlider(
  tokens: ThemeTokens,
  opts: DualSliderOptions,
): DualSlider {
  let { min, max } = opts;
  const span = (): number => Math.max(1e-9, max - min);
  const step = (): number => (opts.step && opts.step > 0 ? opts.step : span() / 100);
  const fmt = opts.format ?? ((v: number) => String(Math.round(v)));
  let low = clamp(opts.low, min, max);
  let high = clamp(opts.high, low, max);
  let endDrag: ((publish: boolean) => void) | null = null;

  const parts = makeDualSliderElements(tokens);
  const { wrap, track, fill, lowLabel, highLabel, thumbLow, thumbHigh } = parts;

  const pct = (v: number): number => ((v - min) / span()) * 100;
  const paint = (): void => {
    for (const thumb of [thumbLow, thumbHigh]) {
      thumb.setAttribute('aria-valuemin', String(min));
      thumb.setAttribute('aria-valuemax', String(max));
    }
    const lo = pct(low);
    const hi = pct(high);
    thumbLow.style.left = thumbLeftCss(lo);
    thumbHigh.style.left = thumbLeftCss(hi);
    fill.style.left = `${lo}%`;
    fill.style.width = `${Math.max(0, hi - lo)}%`;
    lowLabel.textContent = fmt(low);
    highLabel.textContent = fmt(high);
    thumbLow.setAttribute('aria-valuenow', String(low));
    thumbHigh.setAttribute('aria-valuenow', String(high));
    thumbLow.setAttribute('aria-valuetext', fmt(low));
    thumbHigh.setAttribute('aria-valuetext', fmt(high));
  };
  paint();

  const quantize = (v: number): number => {
    if (opts.snap) return clamp(opts.snap(v), min, max);
    const snapped = Math.round((v - min) / step()) * step() + min;
    return clamp(snapped, min, max);
  };

  const dragThumb = (grabbed: 'low' | 'high', startEvent: PointerEvent): void => {
    startEvent.preventDefault();
    endDrag?.(false);
    // Stacked thumbs hide one another, so the first movement decides which one it is.
    let which = low === high ? null : grabbed;
    const thumb = grabbed === 'low' ? thumbLow : thumbHigh;
    try {
      thumb.setPointerCapture(startEvent.pointerId);
    } catch {
      // Not all DOM implementations support pointer capture.
    }

    const start = { low, high };
    const rect = track.getBoundingClientRect();
    const move = (e: PointerEvent): void => {
      const ratio = rect.width <= 0 ? 0 : (e.clientX - rect.left) / rect.width;
      const v = quantize(min + ratio * span());
      if (which === null) {
        if (v === low) return;
        which = v < low ? 'low' : 'high';
      }
      if (which === 'low') low = clamp(v, min, high);
      else high = clamp(v, low, max);
      paint();
      opts.onInput?.(low, high);
    };
    const cleanup = (publish: boolean): void => {
      endDrag = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      thumb.removeEventListener('lostpointercapture', cancel);
      if (publish) return opts.onChange(low, high);
      ({ low, high } = start);
      paint();
    };
    const up = (): void => cleanup(true);
    const cancel = (): void => cleanup(false);
    endDrag = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    thumb.addEventListener('lostpointercapture', cancel);
  };

  thumbLow.addEventListener('pointerdown', (e) => dragThumb('low', e));
  thumbHigh.addEventListener('pointerdown', (e) => dragThumb('high', e));

  const key = (which: 'low' | 'high') => (e: KeyboardEvent): void => {
    const dir = sliderKeyDelta(e.key);
    const endpoint = e.key === 'Home' ? 'min' : e.key === 'End' ? 'max' : null;
    if (dir === 0 && endpoint == null) return;
    e.preventDefault();
    const stepValue = opts.stepValue ?? ((v: number, steps: number) => v + steps * step());
    if (which === 'low') {
      const next = endpoint === 'min' ? min : endpoint === 'max' ? high : quantize(stepValue(low, dir));
      low = clamp(next, min, high);
    } else {
      const next = endpoint === 'min' ? low : endpoint === 'max' ? max : quantize(stepValue(high, dir));
      high = clamp(next, low, max);
    }

    function sliderKeyDelta(key: string): number {
      if (key === 'ArrowRight' || key === 'ArrowUp') return 1;
      if (key === 'ArrowLeft' || key === 'ArrowDown') return -1;
      if (key === 'PageUp') return 10;
      if (key === 'PageDown') return -10;
      return 0;
    }
    paint();
    opts.onInput?.(low, high);
    opts.onChange(low, high);
  };
  thumbLow.addEventListener('keydown', key('low'));
  thumbHigh.addEventListener('keydown', key('high'));

  return {
    el: wrap,
    set(nextLow, nextHigh) {
      if (endDrag) return;
      low = clamp(nextLow, min, max);
      high = clamp(nextHigh, low, max);
      paint();
    },
    setBounds(nextMin, nextMax) {
      if (nextMin === min && nextMax === max) return;
      min = nextMin;
      max = nextMax;
      low = clamp(low, min, max);
      high = clamp(high, low, max);
      paint();
    },
    dispose() {
      endDrag?.(false);
    },
  };
}

/** Thumb diameter, in px. */
const THUMB = 20;

interface DualSliderElements {
      wrap: HTMLDivElement;
      track: HTMLDivElement;
      fill: HTMLDivElement;
      lowLabel: HTMLSpanElement;
      highLabel: HTMLSpanElement;
      thumbLow: HTMLDivElement;
      thumbHigh: HTMLDivElement;
}

function makeDualSliderElements(tokens: ThemeTokens): DualSliderElements {
      const c = tokens.color;
      const wrap = document.createElement('div');
      Object.assign(wrap.style, {
        position: 'relative',
        width: '100%',
        paddingTop: `${tokens.font.size.small + 5}px`,
        height: `${tokens.font.size.small + 5 + THUMB}px`,
        boxSizing: 'border-box',
      } as Partial<CSSStyleDeclaration>);
      const track = document.createElement('div');
      Object.assign(track.style, {
        position: 'absolute',
        left: `${THUMB / 2}px`,
        right: `${THUMB / 2}px`,
        top: `${tokens.font.size.small + 5 + THUMB / 2 - 2}px`,
        height: '4px',
        borderRadius: '2px',
        background: c.border,
      } as Partial<CSSStyleDeclaration>);
      const fill = document.createElement('div');
      Object.assign(fill.style, {
        position: 'absolute',
        top: '0',
        height: '4px',
        borderRadius: '2px',
        background: c.accent,
      } as Partial<CSSStyleDeclaration>);
      track.appendChild(fill);
      const labels = makeDualSliderLabels(tokens);
      const lowLabel = document.createElement('span');
      const highLabel = document.createElement('span');
      labels.appendChild(lowLabel);
      labels.appendChild(highLabel);
      const thumbLow = makeDualSliderThumb(tokens, 'Minimum');
      const thumbHigh = makeDualSliderThumb(tokens, 'Maximum');
      wrap.appendChild(track);
      wrap.appendChild(labels);
      wrap.appendChild(thumbLow);
      wrap.appendChild(thumbHigh);
      return { wrap, track, fill, lowLabel, highLabel, thumbLow, thumbHigh };
}

function makeDualSliderLabels(tokens: ThemeTokens): HTMLDivElement {
      const labels = document.createElement('div');
      Object.assign(labels.style, {
        position: 'absolute',
        left: '0',
        right: '0',
        top: '0',
        display: 'flex',
        justifyContent: 'space-between',
        font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
        color: tokens.color.textMuted,
      } as Partial<CSSStyleDeclaration>);
      return labels;
}

function makeDualSliderThumb(tokens: ThemeTokens, label: string): HTMLDivElement {
      const c = tokens.color;
      const t = document.createElement('div');
      t.tabIndex = 0;
      t.setAttribute('role', 'slider');
      t.setAttribute('aria-label', label);
      Object.assign(t.style, {
        position: 'absolute',
        top: `${tokens.font.size.small + 5}px`,
        width: `${THUMB}px`,
        height: `${THUMB}px`,
        boxSizing: 'border-box',
        marginLeft: `${-THUMB / 2}px`,
        borderRadius: '50%',
        background: c.background,
        border: `2px solid ${c.accent}`,
        boxShadow: tokens.dark ? '0 1px 3px rgba(0,0,0,0.6)' : '0 1px 3px rgba(15,23,42,0.25)',
        cursor: 'pointer',
        touchAction: 'none',
        outline: 'none',
      } as Partial<CSSStyleDeclaration>);
      t.addEventListener('focus', () => {
        t.style.boxShadow = `0 0 0 3px ${withAlpha(c.accent, 0.3)}`;
      });
      t.addEventListener('blur', () => {
        t.style.boxShadow = tokens.dark ? '0 1px 3px rgba(0,0,0,0.6)' : '0 1px 3px rgba(15,23,42,0.25)';
      });
      return t;
}

/**
 * Position a `fixed` popover under `anchor` in viewport coordinates.
 *
 * The popover is portaled to `document.body`, so it positions against the
 * viewport (never a clipping ancestor): it drops below the trigger, flips above
 * when the space below is cramped, and caps its height to the available room so
 * a long option list scrolls instead of overflowing the screen.
 */
export function positionPopover(pop: HTMLDivElement, anchor: HTMLElement): void {
  const a = anchor.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  const margin = 8;
  const gap = 4;

  pop.style.width = `${a.width}px`;
  const left = Math.min(Math.max(margin, a.left), Math.max(margin, vw - a.width - margin));
  pop.style.left = `${left}px`;

  const spaceBelow = vh - a.bottom - margin;
  const spaceAbove = a.top - margin;
  // Prefer dropping below; flip up only when below is cramped yet above has more room.
  if (spaceBelow >= 160 || spaceBelow >= spaceAbove) {
    pop.style.top = `${a.bottom + gap}px`;
    pop.style.bottom = '';
    pop.style.maxHeight = `${Math.max(80, spaceBelow - gap)}px`;
  } else {
    pop.style.top = '';
    pop.style.bottom = `${vh - a.top + gap}px`;
    pop.style.maxHeight = `${Math.max(80, spaceAbove - gap)}px`;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * CSS `left` for a dual-slider thumb whose center sits at `pct` (0–100) along a track
 * inset by half a thumb on each side; a negative margin centers the thumb there.
 *
 * The multiplier MUST be a unitless `<number>` — `calc(<percentage> * <length>)`
 * is invalid CSS and would be silently dropped, collapsing both thumbs to the
 * left edge (so the slider appears to have a single handle). Exported so this
 * contract can be unit-tested without a DOM.
 */
export function thumbLeftCss(pct: number): string {
  const fraction = clamp(pct, 0, 100) / 100;
  return `calc(${THUMB / 2}px + ${fraction} * (100% - ${THUMB}px))`;
}

/** Apply an alpha to a #rgb/#rrggbb color, returning an rgba() string. */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.trim();
  const m3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex);
  const m6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  let r = 0;
  let g = 0;
  let b = 0;
  if (m6) {
    r = parseInt(m6[1], 16);
    g = parseInt(m6[2], 16);
    b = parseInt(m6[3], 16);
  } else if (m3) {
    r = parseInt(m3[1] + m3[1], 16);
    g = parseInt(m3[2] + m3[2], 16);
    b = parseInt(m3[3] + m3[3], 16);
  } else {
    return color;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export type { Rect };
