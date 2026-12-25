/**
 * Dropdown slicer — single or multi select of a field's distinct values.
 *
 * Emits a `set` selection (`{ field, values }`) and auto-wires to any visual
 * filtering/highlighting on its param. A closed trigger summarizes the choice;
 * clicking opens a themed popover of options. The trigger keeps the keyboard focus
 * throughout and points assistive tech at the active option.
 */

import type { Surface } from '../../render/surface';
import type { Size } from '../../types';
import type { ChartSpec, DropdownSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { RenderContext } from '../index';
import { CONTROL_HEIGHT, makePopover, makeSelectButton, positionPopover } from '../../render/controls';
import { formatValue, inLocale, word } from '../../format';
import { fontString } from '../../render/text';
import {
  drawSlicerLabel,
  optionMatches,
  paintSlicerFieldSnapshot,
  slicerChoices,
  slicerLabel,
  type SlicerChoices,
  type SlicerOption,
} from './common';
import { choiceReader, drawSlicer, type SlicerMount, type SlicerWidget } from './control';
import { mountOptionList, type OptionList } from './optionList';
import { nextDomId } from '../domIds';

export function drawDropdown(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as DropdownSlicerSpec;
  if (surface.headless) drawDropdownCanvas(surface, s, tokens, size, context);
  else drawSlicer({ surface, spec: s, tokens, size, context }, CONTROL_HEIGHT, buildDropdown);
}

interface DropdownState extends SlicerMount<DropdownSlicerSpec>, SlicerChoices {
  readonly trigger: HTMLButtonElement;
  readonly listId: string;
  menu: { pop: HTMLDivElement; list: OptionList; close(): void } | null;
  activeIndex: number;
  typeAhead: string;
  typeTimer?: ReturnType<typeof setTimeout>;
  /** What an option, and the closed control, say in the chart's locale. */
  readonly label: typeof display;
  readonly summary: typeof summaryOf;
}

function buildDropdown(mount: SlicerMount<DropdownSlicerSpec>): SlicerWidget<DropdownSlicerSpec> {
  const { frame: { surface, tokens }, shell } = mount;
  const state: DropdownState = {
    ...mount, options: [], selected: new Set(), menu: null, activeIndex: 0, typeAhead: '',
    trigger: makeSelectButton(tokens, ''), listId: nextDomId('dropdown', surface),
    label: inLocale(display), summary: inLocale(summaryOf),
  };
  const { trigger, listId } = state;
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-label', slicerLabel(mount.frame.spec));
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  trigger.addEventListener('click', () => (state.menu ? state.menu.close() : openMenu(state)));
  trigger.addEventListener('keydown', (e) => handleKey(state, e));
  shell.body.appendChild(trigger);
  const readChoices = choiceReader();
  return {
    sync(frame) {
      state.frame = frame;
      const active = state.options[state.activeIndex]?.key;
      Object.assign(state, readChoices(frame.spec, frame.context));
      state.activeIndex = Math.max(0, state.options.findIndex((option) => option.key === active));
      refresh(state);
    },
    controls: () => [trigger],
    dispose: () => state.menu?.close(),
  };
}

const display = (value: unknown): string => formatValue(value, undefined) || '—';

/** What the closed control says: the pick, how many there are, or the placeholder. */
function summaryOf({ options, selected }: SlicerChoices, spec: DropdownSlicerSpec): string {
  if (selected.size === 0) return spec.placeholder ?? word(spec.multiple ? 'Any' : 'All');
  const picks = options.filter((option) => selected.has(option.key));
  return picks.length === 1 || !spec.multiple ? display(picks[0].value) : word('{n} selected', { n: picks.length });
}

function refresh(state: DropdownState): void {
  (state.trigger.firstChild as HTMLElement).textContent = state.summary(state, state.frame.spec);
  state.shell.setClear(state.selected.size ? () => {
    state.menu?.close();
    select(state, new Set());
  } : null);
  state.menu?.list.show(state.options, state.selected);
}

/** Publish the options with these keys as the selection. */
function select(state: DropdownState, keys: ReadonlySet<string>): void {
  state.selected = new Set(keys);
  const values = state.options.filter((option) => keys.has(option.key)).map((option) => option.value);
  state.publish(values.length ? { kind: 'set', field: state.frame.spec.field, values } : null);
  refresh(state);
}

function toggleOption(state: DropdownState, option: SlicerOption | undefined): void {
  if (!option) return;
  const { selected } = state;
  if (state.frame.spec.multiple) {
    const keys = new Set(selected);
    if (!keys.delete(option.key)) keys.add(option.key);
    select(state, keys);
    return;
  }
  select(state, new Set(selected.has(option.key) && selected.size === 1 ? [] : [option.key]));
  state.menu?.close();
}

function openMenu(state: DropdownState): void {
  const { trigger, listId, frame: { spec, tokens } } = state;
  const pop = makePopover(tokens);
  pop.id = listId;
  pop.setAttribute('role', 'listbox');
  pop.setAttribute('aria-label', slicerLabel(spec));
  if (spec.multiple) pop.setAttribute('aria-multiselectable', 'true');
  // Clicking an option must not take the focus: the menu's keyboard lives on the trigger.
  // A label hands it to its checkbox even so, just before the click reaches us.
  pop.addEventListener('mousedown', (e) => e.preventDefault());
  pop.addEventListener('click', () => trigger.focus({ preventScroll: true }));
  const list = mountOptionList(pop, {
    tokens, checkbox: spec.multiple === true, label: state.label,
    toggle: (option) => {
      state.activeIndex = state.options.findIndex(({ key }) => key === option.key);
      toggleOption(state, option);
    },
    decorate: (row, index) => decorateOption(state, row, index),
  });
  const reposition = (e?: Event): void => {
    if (e?.target instanceof Node && pop.contains(e.target)) return;
    if (trigger.isConnected) positionPopover(pop, trigger);
    else close();
  };
  const onOutside = (e: Event): void => {
    if (!pop.contains(e.target as Node) && !trigger.contains(e.target as Node)) close();
  };
  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    close();
    trigger.focus();
  };
  const close = (): void => {
    pop.remove();
    state.menu = null;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    clearTimeout(state.typeTimer);
    state.typeAhead = '';
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onEscape, true);
    window.removeEventListener('scroll', reposition, true);
    window.removeEventListener('resize', reposition);
  };
  // Portal to the document body so the menu floats above any clipping
  // ancestor (e.g. the dashboard view cell's `overflow:hidden`).
  document.body.appendChild(pop);
  positionPopover(pop, trigger);
  state.menu = { pop, list, close };
  state.activeIndex = Math.max(0, state.options.findIndex((option) => state.selected.has(option.key)));
  list.show(state.options, state.selected);
  list.reveal(state.activeIndex);
  trigger.setAttribute('aria-expanded', 'true');
  // Safari doesn't focus a clicked button.
  trigger.focus({ preventScroll: true });
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onEscape, true);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
}

function decorateOption(state: DropdownState, row: HTMLElement, index: number): void {
  const active = index === state.activeIndex;
  row.id = `${state.listId}-option-${index}`;
  row.setAttribute('role', 'option');
  const box = row.querySelector('input');
  if (box) box.tabIndex = -1;
  row.style.outline = active ? `2px solid ${state.frame.tokens.color.accent}` : '';
  row.style.outlineOffset = active ? '-2px' : '';
  if (active) state.trigger.setAttribute('aria-activedescendant', row.id);
}

function activateOption(state: DropdownState, index: number): void {
  if (!state.menu || state.options.length === 0) return;
  state.activeIndex = Math.max(0, Math.min(state.options.length - 1, index));
  // Scroll first: a long menu only mounts the rows around the viewport.
  state.menu.list.reveal(state.activeIndex);
  state.menu.list.show(state.options, state.selected);
}

function typeAhead(state: DropdownState, char: string): void {
  clearTimeout(state.typeTimer);
  state.typeAhead += char;
  state.typeTimer = setTimeout(() => {
    state.typeAhead = '';
  }, 700);
  const { options, activeIndex } = state;
  for (let offset = 1; offset <= options.length; offset++) {
    const i = (activeIndex + offset) % options.length;
    if (optionMatches(state.label(options[i].value), state.typeAhead)) return activateOption(state, i);
  }
}

const MOVES: Record<string, number | undefined> = { ArrowDown: 1, ArrowUp: -1 };

function handleKey(state: DropdownState, e: KeyboardEvent): void {
  const wasOpen = state.menu !== null;
  const move = MOVES[e.key];
  const edge = e.key === 'Home' ? 0 : e.key === 'End' ? state.options.length - 1 : undefined;
  const confirms = e.key === 'Enter' || e.key === ' ';
  const types = e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
  if (e.key === 'Tab') state.menu?.close();
  if (move === undefined && edge === undefined && !confirms && !types) return;
  if (!types) e.preventDefault();
  if (!wasOpen) openMenu(state);
  if (move !== undefined) activateOption(state, state.activeIndex + move);
  else if (edge !== undefined) activateOption(state, edge);
  else if (types) typeAhead(state, e.key);
  else if (wasOpen) toggleOption(state, state.options[state.activeIndex]);
}
function drawDropdownCanvas(
  surface: Surface,
  s: DropdownSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const rect = drawSlicerLabel(surface, s, tokens, size, CONTROL_HEIGHT);
  const choices = slicerChoices(s, context);
  const { selected } = choices;
  const label = summaryOf(choices, s);

  const h = Math.min(42, Math.max(32, rect.height));
  const y = rect.y + Math.max(0, (rect.height - h) * 0.12);
  const font = fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal);
  paintSlicerFieldSnapshot(surface, tokens, {
    rect, y, height: h, text: label, font, active: selected.size > 0, textMuted: selected.size === 0,
    rightInset: tokens.spacing.sm * 4 + 14,
  });
  // Drawn, because fonts on a server often lack the arrow character.
  const { ctx } = surface.marks;
  const right = rect.x + rect.width - tokens.spacing.md;
  ctx.fillStyle = tokens.color.textMuted;
  ctx.beginPath();
  ctx.moveTo(right - 8, y + h / 2 - 2);
  ctx.lineTo(right, y + h / 2 - 2);
  ctx.lineTo(right - 4, y + h / 2 + 3);
  ctx.closePath();
  ctx.fill();
}
