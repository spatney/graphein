// @vitest-environment jsdom
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { bulletValueToX, drawBullet } from './bullet';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

describe('validateSpec — bullet', () => {
  it('accepts a basic bullet graph', () => {
    expect(validateSpec({ type: 'bullet', value: 72, target: 90, ranges: [50, 75, 100] }).errors).toEqual([]);
  });

  it('requires value', () => {
    expect(errPaths({ type: 'bullet' } as unknown as ChartSpec)).toContain('value');
  });

  it('rejects non-array ranges', () => {
    expect(errPaths({ type: 'bullet', value: 72, ranges: 100 } as unknown as ChartSpec)).toContain('ranges');
  });
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

function makeSurface(ctx: CanvasRenderingContext2D): Surface {
  return {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 600,
    height: 400,
  } as unknown as Surface;
}

describe('drawBullet — smoke', () => {
  it('renders a literal value and overlays the formatted value', () => {
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);

    drawBullet(
      surface,
      { type: 'bullet', value: 72, target: 90, ranges: [50, 75, 100], format: ',.0f' },
      resolveTheme('light'),
      { width: 600, height: 400 },
    );

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('72');
  });

  it('renders zero values when max must be inferred', () => {
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);

    drawBullet(surface, { type: 'bullet', value: 0 }, resolveTheme('light'), { width: 600, height: 400 });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('0');
    expect(surface.overlay.textContent ?? '').not.toContain('No value');
  });

  it('renders an aggregated field value and exposes track hit testing', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);

    const model = drawBullet(
      surface,
      {
        type: 'bullet',
        data: [{ sales: 20 }, { sales: 30 }, { sales: 22 }],
        value: { field: 'sales', aggregate: 'sum' },
        target: 90,
        ranges: [50, 75, 100],
        label: 'Sales',
      },
      resolveTheme('light'),
      { width: 600, height: 400 },
    );

    expect(model?.hitTest(300, 180)).not.toBeNull();
  });
});

describe('bulletValueToX', () => {
  it('maps domain edges to the track edges', () => {
    const track = { x: 120, y: 40, width: 300, height: 32 };
    expect(bulletValueToX(0, 0, 100, track)).toBe(track.x);
    expect(bulletValueToX(100, 0, 100, track)).toBe(track.x + track.width);
  });
});

describe('drawBullet — values below zero', () => {
  it('extends the scale below zero and draws the bar from the zero line', () => {
    const bars: number[][] = [];
    const stub = createCanvasStub({
      width: 600,
      height: 400,
      measure: (text) => String(text).length * 6,
      onCall(name, args, state) {
        const [x, , width] = args as number[];
        if (name === 'fillRect' && String(state.fillStyle).includes('170, 0, 0')) bars.push([x, x + width]);
      },
    });
    const labels = new LabelLedger();
    const surface = { ...makeSurface(stub.ctx), headless: true, labels } as unknown as Surface;
    drawBullet(surface, { type: 'bullet', value: -40, max: 60, format: ',.0f', palette: ['#aa0000'] }, resolveTheme('light'), { width: 600, height: 400 });

    const axis = labels.byRole('axis-label');
    const ends = axis.map((label) => Number(label.text));
    expect(Math.min(...ends)).toBeLessThanOrEqual(-40);
    expect(Math.max(...ends)).toBe(60);
    const zero = axis.find((label) => label.text === '0')!;
    expect(bars).toHaveLength(1);
    expect(bars[0][1]).toBeCloseTo(zero.box.x + zero.box.width / 2, 0);
    expect(bars[0][0]).toBeLessThan(bars[0][1]);
  });
});
