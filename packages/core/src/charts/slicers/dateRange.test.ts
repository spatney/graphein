// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { createSelectionStore } from '../../interaction/store';
import { validateSpec } from '../../spec/validate';
import { resolveTheme } from '../../theme';
import type { Surface } from '../../render/surface';
import type { RenderContext } from '../index';
import { drawDateRange } from './dateRange';
import { createCanvasStub } from '../../test/canvasStub';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
});

const tokens = resolveTheme('light');
const size = { width: 320, height: 130 };
const rows = [
  { day: '2024-01-01' },
  { day: '2024-01-15' },
  { day: '2024-01-31' },
  { day: new Date(2024, 1, 15) },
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
  return { marks: { ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function context(sourceData = rows, initial?: Record<string, any>): RenderContext & { store: ReturnType<typeof createSelectionStore> } {
  const store = createSelectionStore(initial);
  return { store, sourceData };
}

function expectValid(spec: unknown): void {
  const result = validateSpec(spec);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
}

describe('drawDateRange', () => {
  it('renders presets, publishes a last-7-days range, and clears with All', () => {
    const spec = { type: 'dateRange', field: 'day', data: rows } as const;
    expectValid(spec);
    const s = surface();
    const c = context();

    drawDateRange(s, spec, tokens, size, c);
    expect(s.overlay.textContent).toContain('Last 7d');
    expect(s.overlay.textContent).toContain('Last 30d');
    expect(s.overlay.textContent).toContain('All');

    const last7 = [...s.overlay.querySelectorAll('button')].find((b) => b.textContent === 'Last 7d')!;
    last7.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Seven days including the latest one.
    expect(c.store.get('day')).toEqual({ kind: 'range', field: 'day', min: '2024-02-09', max: '2024-02-15' });

    const all = [...s.overlay.querySelectorAll('button')].find((b) => b.textContent === 'All')!;
    all.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('day')).toBeNull();
  });

  it('uses existing date range and arrow keys publish ISO date bounds', () => {
    const spec = { type: 'dateRange', field: 'day', data: rows, presets: false } as const;
    expectValid(spec);
    const s = surface();
    const c = context(rows, { day: { kind: 'range', field: 'day', min: '2024-01-15', max: '2024-01-31' } });

    drawDateRange(s, spec, tokens, size, c);
    expect(s.overlay.textContent).not.toContain('Last 7d');
    const thumbs = s.overlay.querySelectorAll('[role="slider"]');
    expect(thumbs[0].getAttribute('aria-valuenow')).toBe(String(new Date(2024, 0, 15).getTime()));
    expect(thumbs[1].getAttribute('aria-valuenow')).toBe(String(new Date(2024, 0, 31).getTime()));

    thumbs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(c.store.get('day')).toEqual({ kind: 'range', field: 'day', min: '2024-01-15', max: '2024-02-01' });

    const clear = s.overlay.querySelector('button[aria-label="Clear selection"]')!;
    clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('day')).toBeNull();
  });

  it('shows an empty date-range notice when dates are missing or degenerate', () => {
    const spec = { type: 'dateRange', field: 'day', data: [{ day: 'not-a-date' }] } as const;
    expectValid(spec);
    const s = surface();
    drawDateRange(s, spec, tokens, size, context([{ day: 'not-a-date' }]));

    expect(s.overlay.textContent).toContain('No date range for "day".');
    expect(s.overlay.querySelector('[role="slider"]')).toBeNull();
  });

  it('makes room for the slider in a short card', () => {
    const layoutAt = (height: number): unknown => {
      const s = surface();
      drawDateRange(s, { type: 'dateRange', field: 'day', title: 'Order date', data: rows }, tokens, { width: 320, height }, context());
      return {
        label: (s.overlay.firstElementChild as HTMLElement).style.flexDirection === 'row' ? 'beside' : 'above',
        presets: s.overlay.textContent!.includes('Last 7d'),
        thumbs: s.overlay.querySelectorAll('[role="slider"]').length,
      };
    };
    expect(layoutAt(130)).toEqual({ label: 'above', presets: true, thumbs: 2 });
    expect(layoutAt(78)).toEqual({ label: 'above', presets: false, thumbs: 2 });
    expect(layoutAt(46)).toEqual({ label: 'beside', presets: false, thumbs: 2 });
  });

  it('keeps its shortcuts on one line, and only where the slider fits below them', () => {
    const s = surface();
    const c = context();
    const spec = { type: 'dateRange', field: 'day', data: rows } as const;
    const chipsAt = (width: number, height = 110): (string | null)[] => {
      drawDateRange(s, spec, tokens, { width, height }, c);
      expect(s.overlay.querySelectorAll('[role=slider]')).toHaveLength(2);
      return [...s.overlay.querySelectorAll('button')].map((chip) => chip.textContent);
    };
    expect(chipsAt(320)).toEqual(['Last 7d', 'Last 30d', 'Last 90d', 'All']);
    expect(chipsAt(230)).toEqual(['7d', '30d', '90d', 'All']);
    expect(s.overlay.querySelector('button')!.getAttribute('aria-label')).toBe('Last 7d');
    expect(chipsAt(320, 80)).toEqual([]);
    expect(chipsAt(320)).toEqual(['Last 7d', 'Last 30d', 'Last 90d', 'All']);
  });

  it('shows a month bound as the whole month', () => {
    const s = surface();
    drawDateRange(s, { type: 'dateRange', field: 'day', data: rows }, tokens, size,
      context(rows, { day: { kind: 'range', field: 'day', min: '2024-01', max: '2024-01' } }));
    const thumbs = [...s.overlay.querySelectorAll('[role="slider"]')].map((thumb) => Number(thumb.getAttribute('aria-valuenow')));
    expect(thumbs).toEqual([new Date(2024, 0, 1).getTime(), new Date(2024, 0, 31).getTime()]);
  });

  it('uses nested date fields and keeps explicit formatted browser bounds', () => {
    const data = [{ event: { day: '2024-01-01' } }, { event: { day: '2024-01-31' } }];
    const s = surface();
    drawDateRange(s, { type: 'dateRange', field: 'event.day', format: '%Y/%m/%d', data }, tokens, size);
    expect(s.overlay.querySelectorAll('[role="slider"]')).toHaveLength(2);
    expect(s.overlay.textContent).toContain('2024/01/01');
    expect(s.overlay.textContent).toContain('2024/01/31');
  });

  it('steps by local calendar days across the fall DST transition', () => {
    const data = [{ day: '2024-11-02' }, { day: '2024-11-03' }, { day: '2024-11-04' }];
    const spec = { type: 'dateRange', field: 'day', data, presets: false } as const;
    const s = surface();
    const c = context(data, { day: { kind: 'range', field: 'day', min: '2024-11-03', max: '2024-11-04' } });

    drawDateRange(s, spec, tokens, size, c);
    const thumbs = s.overlay.querySelectorAll('[role="slider"]');
    thumbs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(c.store.get('day')).toEqual({ kind: 'range', field: 'day', min: '2024-11-04', max: '2024-11-04' });
  });
});
