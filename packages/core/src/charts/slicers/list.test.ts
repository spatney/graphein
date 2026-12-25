// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createSelectionStore } from '../../interaction/store';
import { validateSpec } from '../../spec/validate';
import { resolveTheme } from '../../theme';
import type { Surface } from '../../render/surface';
import { EvidenceLedger } from '../../render/evidence';
import { LabelLedger } from '../../render/labelLedger';
import type { RenderContext } from '../index';
import { drawList } from './list';
import { createCanvasStub } from '../../test/canvasStub';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
});

const tokens = resolveTheme('light');
const size = { width: 260, height: 160 };
const rows = [
  { region: 'West' },
  { region: 'East' },
  { region: 'North' },
  { region: 'South' },
  { region: 'Central' },
  { region: 'West' },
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
    evidence: new EvidenceLedger(),
    labels: new LabelLedger(),
  } as unknown as Surface;
}

function context(
  initial?: Record<string, any>,
): RenderContext & { store: ReturnType<typeof createSelectionStore> } {
  const store = createSelectionStore(initial);
  return { store, sourceData: rows };
}

function expectValid(spec: unknown): void {
  const result = validateSpec(spec);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
}

describe('drawList', () => {
  it('collects initial option evidence before selection and refreshes it after search', () => {
    const s = surface();
    drawList(s, { type: 'list', field: 'region', data: rows, searchThreshold: 2 }, tokens, size);
    s.collectEvidence?.();
    expect(s.evidence.snapshot().marks.drawn).toBe(5);
    const search = s.overlay.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'o';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    s.collectEvidence?.();
    expect(s.evidence.snapshot().marks.drawn).toBe(2);
    search.value = 'no matching region';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    s.collectEvidence?.();
    expect(s.overlay.textContent).toContain('No matches');
    expect(s.evidence.snapshot().marks).toMatchObject({ drawn: 0, visible: 0 });
  });

  it('measures option-row elements independently of their label/div wrapper tag', () => {
    const s = surface();
    drawList(s, { type: 'list', field: 'region', data: rows, searchThreshold: 99 }, tokens, size);
    const checks = [...s.overlay.querySelectorAll('input[type="checkbox"]')];
    for (const checkbox of checks) {
      const row = checkbox.parentElement!;
      const replacement = document.createElement('div');
      replacement.style.cssText = row.style.cssText;
      while (row.firstChild) replacement.appendChild(row.firstChild);
      row.replaceWith(replacement);
    }
    expect(s.overlay.querySelectorAll('label')).toHaveLength(0);
    s.collectEvidence?.();
    expect(s.evidence.snapshot().coverage.marks).toBe('complete');
    expect(s.evidence.snapshot().marks.drawn).toBe(5);
    expect(s.evidence.snapshot().marks.visible).toBeGreaterThan(0);
  });

  it('toggles individual checkbox rows and clears from the shell', () => {
    const spec = { type: 'list', field: 'region', data: rows, searchThreshold: 99 } as const;
    expectValid(spec);
    const s = surface();
    const c = context();

    drawList(s, spec, tokens, size, c);
    const checks = [...s.overlay.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    expect(checks).toHaveLength(5);

    checks[0].checked = true;
    checks[0].dispatchEvent(new Event('change', { bubbles: true }));
    expect(c.store.get('region')).toEqual({ kind: 'set', field: 'region', values: ['West'] });
    expect(s.overlay.textContent).toContain('1 selected');

    checks[1].checked = true;
    checks[1].dispatchEvent(new Event('change', { bubbles: true }));
    expect(c.store.get('region')).toEqual({
      kind: 'set',
      field: 'region',
      values: ['West', 'East'],
    });

    const clear = s.overlay.querySelector('button[aria-label="Clear selection"]')!;
    clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('region')).toBeNull();
    expect(s.overlay.textContent).not.toContain('selected');
  });

  it('filters long lists, shows no matches, and select-all/clear applies to visible rows', () => {
    const spec = { type: 'list', field: 'region', data: rows, searchThreshold: 2 } as const;
    expectValid(spec);
    const s = surface();
    const c = context();

    drawList(s, spec, tokens, size, c);
    const search = s.overlay.querySelector('input[type="search"]') as HTMLInputElement;
    expect(search.getAttribute('aria-label')).toBe('Filter region options');

    search.value = 'o';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(s.overlay.textContent).toContain('North');
    expect(s.overlay.textContent).toContain('South');
    expect(s.overlay.textContent).not.toContain('East');

    const selectAll = [...s.overlay.querySelectorAll('button')].find(
      (b) => b.textContent === 'Select all',
    )!;
    selectAll.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('region')).toEqual({
      kind: 'set',
      field: 'region',
      values: ['North', 'South'],
    });
    expect(s.overlay.textContent).toContain('2 selected');

    const clearVisible = [...s.overlay.querySelectorAll('button')].find(
      (b) => b.textContent === 'Clear',
    )!;
    clearVisible.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('region')).toBeNull();

    search.value = 'zzz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(s.overlay.textContent).toContain('No matches');
  });

  it('keeps the scroll position and the focused row when it scrolls or is updated', () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ region: `Region ${i}` }));
    const s = surface();
    document.body.appendChild(s.overlay);
    const draw = (rowsNow: typeof data) =>
      drawList(s, { type: 'list', field: 'region', data: rowsNow }, tokens, size, { store: createSelectionStore(), sourceData: rowsNow });
    draw(data);
    const scroller = s.overlay.querySelector<HTMLElement>('[role="list"]')!;
    // A browser resets the position of an element that is emptied and then measured.
    const replaceChildren = vi.spyOn(scroller, 'replaceChildren');
    scroller.scrollTop = 6000;
    scroller.dispatchEvent(new Event('scroll'));
    const row = [...scroller.querySelectorAll('label')].find((label) => label.textContent === 'Region 200')!;
    row.querySelector('input')!.focus();
    draw([...data, { region: 'New' }]);
    expect(document.activeElement).toBe(row.querySelector('input'));
    expect(row.closest('[role="listitem"]')!.getAttribute('aria-setsize')).toBe('1001');
    expect(scroller.scrollTop).toBe(6000);
    expect(replaceChildren).not.toHaveBeenCalled();
    s.overlay.remove();
  });

  it('respects selectAll:false and initializes from the store', () => {
    const spec = { type: 'list', field: 'region', data: rows, selectAll: false } as const;
    expectValid(spec);
    const s = surface();
    const c = context({ region: { kind: 'set', field: 'region', values: ['East'] } });

    drawList(s, spec, tokens, size, c);
    expect([...s.overlay.querySelectorAll('button')].map((b) => b.textContent)).not.toContain(
      'Select all',
    );
    const checks = [...s.overlay.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    expect(checks[1].checked).toBe(true);
    checks[1].checked = false;
    checks[1].dispatchEvent(new Event('change', { bubbles: true }));
    expect(c.store.get('region')).toBeNull();
  });

  it('keeps long option identities accessible while allowing the text flex item to fit', () => {
    const label = 'Enterprise Customer Success Operations — Western Region Division';
    const data = [{ region: label }];
    const s = surface();
    drawList(s, { type: 'list', field: 'region', data }, tokens, size);
    const row = s.overlay.querySelector('label')!;
    expect(row.title).toBe(label);
    expect(row.querySelector('span')?.style.minWidth).toBe('0');
    expect(row.textContent).toBe(label);
    expect(s.overlay.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  it('filters case/diacritic-insensitively and windows high-cardinality option lists', () => {
    const data = [
      { region: 'Québec' },
      ...Array.from({ length: 350 }, (_, i) => ({ region: `Region ${i}` })),
    ];
    const s = surface();
    drawList(s, { type: 'list', field: 'region', data, searchThreshold: 1 }, tokens, size, {
      store: createSelectionStore(),
      sourceData: data,
    });
    expect(s.overlay.querySelectorAll('input[type="checkbox"]').length).toBeLessThan(100);
    const first = s.overlay.querySelector('[role="listitem"]')!;
    expect(first.getAttribute('aria-setsize')).toBe('351');

    const search = s.overlay.querySelector('input[type="search"]') as HTMLInputElement;
    search.value = 'quebec';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(s.overlay.textContent).toContain('Québec');
    expect(s.overlay.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  });
});
