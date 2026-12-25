/**
 * Search slicer — a debounced, case-insensitive substring filter over a field.
 *
 * Emits a `text` selection (`{ field, query }`). Typing is debounced before
 * publishing so consumers aren't re-filtered on every keystroke. Whatever is being
 * typed survives redraws; only a query set elsewhere replaces it.
 */

import type { Surface } from '../../render/surface';
import type { Size } from '../../types';
import type { ChartSpec, SearchSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { RenderContext } from '../index';
import { CONTROL_HEIGHT, makeTextInput } from '../../render/controls';
import { fontString } from '../../render/text';
import { currentValue, drawSlicerLabel, paintSlicerFieldSnapshot, slicerLabel } from './common';
import { drawSlicer, type SlicerMount, type SlicerWidget } from './control';
import { word } from '../../format';

export function drawSearch(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as SearchSlicerSpec;
  if (surface.headless) drawSearchCanvas(surface, s, tokens, size, context);
  else drawSlicer({ surface, spec: s, tokens, size, context }, CONTROL_HEIGHT, buildSearch);
}

const placeholderOf = (spec: SearchSlicerSpec): string => spec.placeholder ?? word('Search {name}…', { name: spec.field });

function currentQuery(spec: SearchSlicerSpec, context?: RenderContext): string {
  const current = currentValue(spec, context);
  return current?.kind === 'text' ? current.query : '';
}

function buildSearch({ frame, shell, publish }: SlicerMount<SearchSlicerSpec>): SlicerWidget<SearchSlicerSpec> {
  const { spec, tokens } = frame;
  const input = makeTextInput(tokens, { type: 'search', placeholder: placeholderOf(spec) });
  input.setAttribute('aria-label', slicerLabel(spec));
  shell.body.appendChild(input);

  const debounceMs = typeof spec.debounce === 'number' && spec.debounce >= 0 ? spec.debounce : 200;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The query last published or read; the input runs ahead of it while typing. */
  let settled = '';

  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const settle = (query: string): void => {
    settled = query;
    shell.setClear(query ? clear : null);
  };
  const emit = (): void => {
    cancel();
    const query = input.value.trim();
    settle(query);
    publish(query ? { kind: 'text', field: spec.field, query } : null);
  };
  const clear = (): void => {
    input.value = '';
    input.focus();
    emit();
  };

  input.addEventListener('input', () => {
    cancel();
    timer = setTimeout(emit, debounceMs);
  });
  // Enter, or moving on to another control, publishes without waiting.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') emit();
  });
  input.addEventListener('blur', () => {
    if (timer !== undefined) emit();
  });

  return {
    sync(next) {
      const query = currentQuery(next.spec, next.context);
      if (query === settled) return;
      cancel();
      input.value = query;
      settle(query);
    },
    controls: () => [input],
    dispose: cancel,
  };
}
function drawSearchCanvas(
  surface: Surface,
  s: SearchSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const rect = drawSlicerLabel(surface, s, tokens, size, CONTROL_HEIGHT);
  const value = currentQuery(s, context);
  const text = value || placeholderOf(s);
  const h = Math.min(42, Math.max(32, rect.height));
  const y = rect.y + Math.max(0, (rect.height - h) * 0.12);
  const font = fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal);
  paintSlicerFieldSnapshot(surface, tokens, {
    rect, y, height: h, text, font, active: Boolean(value), textMuted: !value, rightInset: tokens.spacing.sm * 2,
  });
}
