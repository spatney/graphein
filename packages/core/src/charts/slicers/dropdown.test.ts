// @vitest-environment jsdom
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { createSelectionStore } from '../../interaction/store';
import { validateSpec } from '../../spec/validate';
import { resolveTheme } from '../../theme';
import type { Surface } from '../../render/surface';
import type { RenderContext } from '../index';
import { drawDropdown } from './dropdown';
import { createCanvasStub } from '../../test/canvasStub';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
});

// The dropdown menu is portaled to document.body, so reset it between cases.
afterEach(() => {
  document.body.replaceChildren();
});

const tokens = resolveTheme('light');
const size = { width: 240, height: 80 };
const rows = [
  { region: 'West', sales: 10 },
  { region: 'East', sales: 20 },
  { region: 'West', sales: 30 },
  { region: 'North', sales: 40 },
];

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

function surface(): Surface {
  const { ctx } = fakeContext();
  return {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: size.width,
    height: size.height,
  } as unknown as Surface;
}

function ctx(sourceData = rows): RenderContext & { store: ReturnType<typeof createSelectionStore> } {
  const store = createSelectionStore();
  return { store, sourceData };
}

function expectValid(spec: unknown): void {
  const result = validateSpec(spec);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
}

describe('drawDropdown', () => {
  it('renders placeholder, opens a single-select popover, selects and clears', () => {
    const spec = { type: 'dropdown', field: 'region', data: rows, placeholder: 'Pick one' } as const;
    expectValid(spec);
    const s = surface();
    const context = ctx();

    drawDropdown(s, spec, tokens, size, context);
    const trigger = s.overlay.querySelector('button')!;
    expect(trigger.textContent).toContain('Pick one');

    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    let options = [...document.body.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(options.map((o) => o.textContent)).toEqual(['West', 'East', 'North']);

    options[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(context.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['East'] });
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(trigger.textContent).toContain('East');

    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    options = [...document.body.querySelectorAll('[role="option"]')] as HTMLElement[];
    options[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(context.store.get('region')).toBeNull();
    expect(trigger.textContent).toContain('Pick one');
  });

  it('supports multi-select summaries, deselecting, outside close, and shell clear', () => {
    const spec = { type: 'dropdown', field: 'region', data: rows, multiple: true } as const;
    expectValid(spec);
    const s = surface();
    const context = ctx();

    drawDropdown(s, spec, tokens, size, context);
    const trigger = s.overlay.querySelector('button')!;
    expect(trigger.textContent).toContain('Any');
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const checks = [...document.body.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    checks[0].checked = true;
    checks[0].dispatchEvent(new Event('change', { bubbles: true }));
    expect(context.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['West'] });
    expect(trigger.textContent).toContain('West');

    checks[1].checked = true;
    checks[1].dispatchEvent(new Event('change', { bubbles: true }));
    expect(context.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['West', 'East'] });
    expect(trigger.textContent).toContain('2 selected');

    checks[0].checked = false;
    checks[0].dispatchEvent(new Event('change', { bubbles: true }));
    expect(context.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['East'] });

    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(document.body.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    const clear = s.overlay.querySelector('button[aria-label="Clear selection"]')!;
    clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(context.store.get('region')).toBeNull();
    expect(trigger.textContent).toContain('Any');
  });

  it('shows an empty menu when source data has no options', () => {
    const spec = { type: 'dropdown', field: 'region', data: [] } as const;
    expectValid(spec);
    const s = surface();
    drawDropdown(s, spec, tokens, size, ctx([]));

    const trigger = s.overlay.querySelector('button')!;
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(trigger.textContent).toContain('All');
  });

  it('removes an open portaled popover when the render signal aborts', () => {
    const spec = { type: 'dropdown', field: 'region', data: rows } as const;
    const s = surface();
    const controller = new AbortController();
    const context = { ...ctx(), signal: controller.signal };

    drawDropdown(s, spec, tokens, size, context);
    const trigger = s.overlay.querySelector('button')!;
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(3);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    controller.abort('destroy');
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
  });

  it('exposes combobox/listbox ARIA and keyboard selection', () => {
    const spec = { type: 'dropdown', field: 'region', data: rows } as const;
    const s = surface();
    const context = ctx();
    drawDropdown(s, spec, tokens, size, context);
    const trigger = s.overlay.querySelector('button')!;

    expect(trigger.getAttribute('role')).toBe('combobox');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const listbox = document.body.querySelector('[role="listbox"]')!;
    expect(listbox).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-activedescendant')).toBeTruthy();

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(context.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['East'] });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });

  it('keeps the menu open and the keyboard on the trigger through picks and redraws', () => {
    const spec = { type: 'dropdown', field: 'region', multiple: true, data: rows } as const;
    const s = surface();
    document.body.appendChild(s.overlay);
    const context = ctx();
    drawDropdown(s, spec, tokens, size, context);
    const trigger = s.overlay.querySelector('button')!;
    trigger.click();
    const [west] = document.querySelectorAll<HTMLInputElement>('[role="listbox"] input');
    west.focus(); // what clicking its label does
    west.click();
    expect(document.activeElement).toBe(trigger);

    const more = [...rows, { region: 'South', sales: 1 }];
    drawDropdown(s, { ...spec, data: more }, tokens, size, { ...context, sourceData: more });
    const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(['West', 'East', 'North', 'South']);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(trigger);
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(context.store.get('region')).toMatchObject({ values: ['West', 'East'] });
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('windows high-cardinality menus while preserving option counts for assistive tech', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ region: `Region ${i}` }));
    const spec = { type: 'dropdown', field: 'region', data: many } as const;
    const s = surface();
    drawDropdown(s, spec, tokens, size, ctx(many));
    const trigger = s.overlay.querySelector('button')!;
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const options = [...document.body.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(options.length).toBeLessThan(100);
    expect(options[0].getAttribute('aria-setsize')).toBe('500');
  });
});
