/**
 * Shared helpers for slicer renderers.
 *
 * Slicers are {@link CustomRenderer}s that publish a {@link SelectionValue} to a
 * named param on the shared store. These helpers resolve the param name, the
 * unfiltered option source, and the current value, and centralize publishing so
 * every slicer behaves consistently.
 */

import type { Datum, Rect, Size } from '../../types';
import type { RenderContext } from '../index';
import type { BaseSlicerSpec } from '../../spec/types';
import type { SelectionValue } from '../../spec/selection';
import { slicerParamName } from '../../spec/selectionFields';
import { accessor, toKey, toTime } from '../../util/data';
import { isTemporalValue } from '../../util/calendar';
import { foldText } from '../../util/text';
import type { Surface } from '../../render/surface';
import type { ThemeTokens } from '../../theme';
import { isShortSlicer, SHORT_LABEL_SHARE, slicerArea } from '../../render/controls';
import { paintCanvasText, type CanvasTextCmd } from '../../render/overlayText';
import { recordCanvasLabel, recordDomLabels } from '../../render/labelLedger';
import { ellipsize, fontString, measureText } from '../../render/text';
import { roundedRect } from '../../shape';
import { drawTitleBlock, resolveTitle } from '../chrome';

/** The accessible/display label for a slicer's control. */
export function slicerLabel(spec: BaseSlicerSpec): string {
  if (spec.label) return spec.label;
  if (typeof spec.title === 'string') return spec.title;
  if (spec.title && typeof spec.title === 'object' && spec.title.text) return spec.title.text;
  return spec.field;
}

/**
 * The rows a slicer derives its options/bounds from: the *unfiltered* source, so the
 * slicer doesn't hide its own choices (or collapse its range), unless it cascades.
 * Then `spec.data` holds what the other slicers leave. Falls back to the spec's own
 * data when no context is given.
 */
export function slicerSource(spec: BaseSlicerSpec, context?: RenderContext): Datum[] {
  return (spec.cascade ? spec.data : context?.sourceData ?? spec.data) ?? [];
}

export interface SlicerOption {
  /** Canonical data identity. */
  key: string;
  value: unknown;
}

/** Distinct values of `field`, in first-seen order. */
export function distinctOptions(rows: readonly Datum[], field: string): SlicerOption[] {
  const read = accessor(field);
  const seen = new Map<string, SlicerOption>();
  for (const row of rows) {
    const value = read(row);
    const key = toKey(value);
    if (!seen.has(key)) seen.set(key, { key, value });
  }
  return [...seen.values()];
}

export interface SlicerChoices {
  options: SlicerOption[];
  /** Keys of the picked options. */
  selected: Set<string>;
}

/**
 * The options to offer and which of them are picked. A picked value stays in the list
 * even when the rows no longer contain it, so an active filter can always be seen and
 * undone. Dates match by instant, as they do when filtering.
 */
export function slicerChoices(
  spec: BaseSlicerSpec,
  context: RenderContext | undefined,
  distinct: (rows: readonly Datum[]) => SlicerOption[] = (rows) => distinctOptions(rows, spec.field),
): SlicerChoices {
  const all = distinct(context?.sourceData ?? spec.data ?? []);
  const current = currentValue(spec, context);
  const picked = current?.kind === 'set' ? current.values : [];
  const known = new Set(all.map((option) => option.key));
  let byInstant: Map<number, string> | undefined;
  const selected = new Set<string>();
  const missing: SlicerOption[] = [];
  for (const value of picked) {
    let key = toKey(value);
    if (!known.has(key)) {
      if (isTemporalValue(value)) {
        byInstant ??= new Map(all.filter((option) => isTemporalValue(option.value)).map((option) => [toTime(option.value), option.key]));
        key = byInstant.get(toTime(value)) ?? key;
      }
      if (!known.has(key) && !selected.has(key)) missing.push({ key, value });
    }
    selected.add(key);
  }
  let options = all;
  if (spec.cascade) {
    const available = new Set(distinct(spec.data ?? []).map((option) => option.key));
    options = all.filter((option) => available.has(option.key) || selected.has(option.key));
  }
  return { options: missing.length ? [...options, ...missing] : options, selected };
}

export function optionMatches(label: string, query: string): boolean {
  return foldText(label).includes(foldText(query));
}

/** The slicer's current published value (from the store), or null. */
export function currentValue(spec: BaseSlicerSpec, context?: RenderContext): SelectionValue | null {
  return context?.store?.get(slicerParamName(spec)) ?? null;
}

/** Publish a new value to the slicer's param (null clears it). */
export function publish(
  spec: BaseSlicerSpec,
  context: RenderContext | undefined,
  value: SelectionValue | null,
): void {
  context?.store?.set(slicerParamName(spec), value);
}

/** A small notice shown in place of the control when there is nothing to slice. */
export function emptyNotice(message: string, color: string): HTMLElement {
  const note = document.createElement('div');
  note.textContent = message;
  note.style.color = color;
  note.style.fontStyle = 'italic';
  return note;
}

/**
 * The label of a static slicer, above its control or, in a short slicer, beside it.
 * Returns the space left for the control.
 */
export function drawSlicerLabel(surface: Surface, spec: BaseSlicerSpec, tokens: ThemeTokens, size: Size, controlHeight: number): Rect {
  const short = isShortSlicer(tokens, size, controlHeight, spec);
  const titled = Boolean(resolveTitle(spec.title).text);
  if (titled && !short) return drawTitleBlock(surface, tokens, size, spec.title, spec.padding);
  const { font: f, color, spacing } = tokens;
  const area = slicerArea(size, spec.padding);
  const fontSize = titled ? f.size.large : f.size.small;
  const font = fontString(fontSize, f.family, titled ? f.weight.bold : f.weight.medium);
  const line = Math.round(fontSize * 1.35);
  const fullText = slicerLabel(spec);
  const width = Math.min(measureText(fullText, font).width, area.width * (short ? SHORT_LABEL_SHARE : 1));
  paintSlicerText(surface, {
    x: area.x, y: area.y + (short ? area.height : line) / 2, text: ellipsize(fullText, width, font), font,
    color: titled ? color.text : color.textMuted, size: fontSize, baseline: 'middle',
  }, { fullText, budget: width });
  const [across, down] = short ? [width + spacing.md, 0] : [0, line + spacing.sm];
  return { x: area.x + across, y: area.y + down, width: Math.max(0, area.width - across), height: Math.max(0, area.height - down) };
}

export function paintSlicerText(
  surface: Surface, command: CanvasTextCmd,
  options: { background?: string; clip?: Rect; fullText?: string; budget?: number } = {},
): void {
  paintCanvasText(surface.marks.ctx, command);
  recordCanvasLabel(surface.labels, command, {
    background: options.background ?? surface.evidence?.background, clip: options.clip, path: '/field',
    fullText: options.fullText, budget: options.budget,
  });
}

export function paintSlicerFieldSnapshot(
  surface: Surface,
  tokens: ThemeTokens,
  input: {
    rect: Rect;
    y: number;
    height: number;
    text: string;
    font: string;
    active: boolean;
    textColor?: string;
    textMuted?: boolean;
    rightInset: number;
  },
): void {
  const ctx = surface.marks.ctx;
  surface.evidence?.mark('control', input.rect.x, input.y, input.rect.width, input.height, tokens.color.text);
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, input.rect.x, input.y, input.rect.width, input.height, tokens.radius.md);
  ctx.fillStyle = tokens.color.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = input.active ? tokens.color.accent : tokens.color.border;
  ctx.stroke();
  ctx.restore();
  const x = input.rect.x + tokens.spacing.sm;
  const width = Math.max(0, input.rect.width - input.rightInset);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, input.y, width, input.height);
  ctx.clip();
  paintSlicerText(surface, {
    x,
    y: input.y + input.height / 2,
    text: input.text,
    font: input.font,
    color: input.textColor ?? (input.textMuted ? tokens.color.textMuted : tokens.color.text),
    size: tokens.font.size.base,
    baseline: 'middle',
  }, { background: tokens.color.surface, clip: { x, y: input.y, width, height: input.height } });
  ctx.restore();
}

/**
 * Controls count actual mounted widgets/options, never the source row count. They are
 * measured only when a report asks, since measuring forces the page to lay out.
 */
export function observeSlicer(
  surface: Surface, host: HTMLElement, controls: () => ArrayLike<HTMLElement>, tokens: ThemeTokens, size: Size,
  title?: unknown, scrollHost?: HTMLElement,
): void {
  const inputRows = surface.evidence?.snapshot().data.inputRows ?? 0;
  const background = surface.evidence?.background ?? tokens.color.background;
  surface.collectEvidence = () => {
    surface.evidence?.reset(size, inputRows, background);
    surface.evidence?.begin('control');
    surface.labels?.clear();
    const origin = surface.root?.getBoundingClientRect();
    const root = { x: origin?.left ?? 0, y: origin?.top ?? 0 };
    const scrollRect = scrollHost?.getBoundingClientRect();
    const clip = scrollRect && scrollRect.width > 0 && scrollRect.height > 0 ?
      { x: scrollRect.left - root.x, y: scrollRect.top - root.y, width: scrollRect.width, height: scrollRect.height } :
      { x: 0, y: 0, ...size };
    const elements = controls();
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i];
      const rect = element.getBoundingClientRect();
      const measured = rect.width > 0 && rect.height > 0;
      if (!measured) surface.evidence?.partial('geometry');
      const style = getComputedStyle(element);
      if (element.tagName === 'INPUT') surface.evidence?.partial('text');
      surface.evidence?.mark('control', measured ? rect.left - root.x : 0,
        measured ? rect.top - root.y : 28 + i * 32, measured ? rect.width : size.width,
        measured ? rect.height : 32, style.color || tokens.color.text, 1, clip);
    }
    if (!recordDomLabels(surface.labels, host, root, background, 'data-label', '/field', { x: 0, y: 0, ...size })) surface.evidence?.partial('text');
    const subtitle = title && typeof title === 'object' ? (title as { subtitle?: string }).subtitle : undefined;
    if (subtitle) surface.labels?.omit({ role: 'subtitle', reason: 'frame', required: true, example: subtitle, path: '/title/subtitle' });
  };
}
