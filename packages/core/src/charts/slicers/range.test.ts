// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { createSelectionStore } from '../../interaction/store';
import { validateSpec } from '../../spec/validate';
import { resolveTheme } from '../../theme';
import type { Surface } from '../../render/surface';
import type { RenderContext } from '../index';
import { drawRange } from './range';
import { createCanvasStub } from '../../test/canvasStub';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
});

const tokens = resolveTheme('light');
const size = { width: 260, height: 100 };
const rows = [{ sales: 0 }, { sales: 10 }, { sales: 20 }, { sales: 30 }];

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

describe('drawRange', () => {
  it('derives min/max from data, steps the low handle, and clears full extent', () => {
    const spec = { type: 'range', field: 'sales', data: rows, step: 10 } as const;
    expectValid(spec);
    const s = surface();
    const c = context();

    drawRange(s, spec, tokens, size, c);
    const thumbs = s.overlay.querySelectorAll('[role="slider"]');
    expect(thumbs[0].getAttribute('aria-valuemin')).toBe('0');
    expect(thumbs[0].getAttribute('aria-valuemax')).toBe('30');
    expect(thumbs[0].getAttribute('aria-valuenow')).toBe('0');
    expect(thumbs[1].getAttribute('aria-valuenow')).toBe('30');

    thumbs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 10, max: 30 });
    expect(s.overlay.querySelector('button[aria-label="Clear selection"]')).not.toBeNull();

    const clear = s.overlay.querySelector('button[aria-label="Clear selection"]')!;
    clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.store.get('sales')).toBeNull();
    expect(thumbs[0].getAttribute('aria-valuenow')).toBe('0');
    expect(thumbs[1].getAttribute('aria-valuenow')).toBe('30');
  });

  it('uses explicit bounds and an existing store range', () => {
    const spec = { type: 'range', field: 'sales', data: rows, min: 0, max: 100, step: 25 } as const;
    expectValid(spec);
    const s = surface();
    const c = context(rows, { sales: { kind: 'range', field: 'sales', min: 25, max: 75 } });

    drawRange(s, spec, tokens, size, c);
    const thumbs = s.overlay.querySelectorAll('[role="slider"]');
    expect(thumbs[0].getAttribute('aria-valuenow')).toBe('25');
    expect(thumbs[1].getAttribute('aria-valuenow')).toBe('75');

    thumbs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 25, max: 50 });
  });

  it('supports page/home/end keys and formatted aria-valuetext', () => {
    const spec = { type: 'range', field: 'sales', data: rows, min: 0, max: 100, step: 5, format: '$,.0f' } as const;
    const s = surface();
    const c = context(rows, { sales: { kind: 'range', field: 'sales', min: 25, max: 75 } });

    drawRange(s, spec, tokens, size, c);
    const thumbs = s.overlay.querySelectorAll('[role="slider"]');
    expect(thumbs[0].getAttribute('aria-valuetext')).toBe('$25');
    thumbs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 75, max: 75 });
    thumbs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 0, max: 75 });
    thumbs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(c.store.get('sales')).toBeNull();
  });

  it('separates thumbs stacked at the maximum by the direction they are dragged', () => {
    const s = surface();
    const c = context(rows, { sales: { kind: 'range', field: 'sales', min: 30, max: 30 } });
    drawRange(s, { type: 'range', field: 'sales', data: rows, step: 10 }, tokens, size, c);
    const [, high] = s.overlay.querySelectorAll<HTMLElement>('[role="slider"]');
    const track = s.overlay.querySelector('[role="slider"]')!.parentElement!.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
    // Only the maximum's thumb can be grabbed: it lies on top of the other one.
    high.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 300 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 100 }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 10, max: 30 });
  });

  it('publishes only the moved end of a cascading track, which spans the rows left', () => {
    const s = surface();
    const c = context();
    const draw = (left: typeof rows) => drawRange(s, { type: 'range', field: 'sales', data: left, cascade: true, step: 5 }, tokens, size, c);
    draw(rows.slice(1, 3));
    const [low, high] = s.overlay.querySelectorAll<HTMLElement>('[role="slider"]');
    expect([low.getAttribute('aria-valuemin'), low.getAttribute('aria-valuemax')]).toEqual(['10', '20']);
    low.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(c.store.get('sales')).toEqual({ kind: 'range', field: 'sales', min: 15 });
    // The upper end was never picked, so it follows the track when that grows back.
    draw(rows);
    expect([low.getAttribute('aria-valuenow'), high.getAttribute('aria-valuenow')]).toEqual(['15', '30']);
  });

  it('shows an empty numeric-range notice for degenerate data', () => {
    const spec = { type: 'range', field: 'sales', data: [{ sales: 5 }] } as const;
    expectValid(spec);
    const s = surface();
    drawRange(s, spec, tokens, size, context([{ sales: 5 }]));

    expect(s.overlay.textContent).toContain('No numeric range for "sales".');
    expect(s.overlay.querySelector('[role="slider"]')).toBeNull();
  });
});
