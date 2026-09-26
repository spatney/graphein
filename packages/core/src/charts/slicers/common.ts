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
import { accessor, toKey, uniqueValues } from '../../util/data';
import type { Surface } from '../../render/surface';
import type { ThemeTokens } from '../../theme';
import { paintCanvasText, type CanvasTextCmd } from '../../render/overlayText';
import { recordCanvasLabel, recordDomLabels } from '../../render/labelLedger';
import { roundedRect } from '../../shape';

/** The param a slicer publishes to: explicit `param`, else the field name. */
export function slicerParam(spec: BaseSlicerSpec): string {
  return spec.param ?? spec.field;
}

/** The accessible/display label for a slicer's control. */
export function slicerLabel(spec: BaseSlicerSpec): string {
  if (spec.label) return spec.label;
  if (typeof spec.title === 'string') return spec.title;
  if (spec.title && typeof spec.title === 'object' && spec.title.text) return spec.title.text;
  return spec.field;
}

/**
 * The rows a slicer derives its options/bounds from — always the *unfiltered*
 * source so the slicer doesn't hide its own choices (or collapse its range) by
 * filtering itself. Falls back to the spec's own data when no context is given.
 */
export function slicerSource(spec: BaseSlicerSpec, context?: RenderContext): Datum[] {
  return context?.sourceData ?? spec.data ?? [];
}

/** Distinct values of the slicer's field, in first-seen order. */
export function slicerOptions(spec: BaseSlicerSpec, context?: RenderContext): unknown[] {
  return uniqueValues(slicerSource(spec, context), spec.field);
}

export interface SlicerOption {
  key: string;
  value: unknown;
}

/** Distinct slicer options keyed by the canonical data identity. */
export function slicerOptionRecords(spec: BaseSlicerSpec, context?: RenderContext): SlicerOption[] {
  const read = accessor(spec.field);
  const seen = new Set<string>();
  const out: SlicerOption[] = [];
  for (const row of slicerSource(spec, context)) {
    const value = read(row);
    const key = toKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, value });
  }
  return out;
}

export function normalizeMatch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function optionMatches(label: string, query: string): boolean {
  return normalizeMatch(label).includes(normalizeMatch(query));
}

/** The slicer's current published value (from the store), or null. */
export function currentValue(spec: BaseSlicerSpec, context?: RenderContext): SelectionValue | null {
  return context?.store?.get(slicerParam(spec)) ?? null;
}

/** Publish a new value to the slicer's param (null clears it). */
export function publish(
  spec: BaseSlicerSpec,
  context: RenderContext | undefined,
  value: SelectionValue | null,
): void {
  context?.store?.set(slicerParam(spec), value);
}

/** Render a small notice when a slicer is misconfigured or has no options. */
export function emptyNotice(host: HTMLElement, message: string, color: string): void {
  const note = document.createElement('div');
  note.textContent = message;
  note.style.color = color;
  note.style.fontStyle = 'italic';
  host.appendChild(note);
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

/** Controls count actual mounted widgets/options, never the source row count. */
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
  surface.collectEvidence();
}
