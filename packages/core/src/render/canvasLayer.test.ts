// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { CanvasLayer } from './canvasLayer';

function fakeCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D & Record<string, unknown> } {
  const canvas = document.createElement('canvas');
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    setLineDash: vi.fn(),
    globalAlpha: 0.25,
    globalCompositeOperation: 'multiply',
    filter: 'blur(2px)',
    imageSmoothingEnabled: false,
    lineCap: 'round',
    lineDashOffset: 3,
    lineJoin: 'bevel',
    lineWidth: 9,
    miterLimit: 2,
    shadowBlur: 4,
    shadowColor: '#f00',
    shadowOffsetX: 5,
    shadowOffsetY: 6,
    strokeStyle: '#f00',
    fillStyle: '#0f0',
    font: '20px serif',
    textAlign: 'center',
    textBaseline: 'middle',
    direction: 'rtl',
  } as unknown as CanvasRenderingContext2D & Record<string, unknown>;
  Object.defineProperty(canvas, 'getContext', { value: () => ctx });
  return { canvas, ctx };
}

describe('CanvasLayer', () => {
  it('clears leaked transforms and restores the base DPR drawing state', () => {
    const { canvas, ctx } = fakeCanvas();
    const layer = new CanvasLayer(canvas);
    layer.resize(100, 50, 2);

    layer.clear();

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(2, 0, 0, 2, 0, 0);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.filter).toBe('none');
    expect(ctx.lineWidth).toBe(1);
    expect(ctx.shadowBlur).toBe(0);
    expect(ctx.font).toBe('10px sans-serif');
    expect(ctx.textAlign).toBe('start');
    expect(ctx.textBaseline).toBe('alphabetic');
    expect(ctx.setLineDash).toHaveBeenCalledWith([]);
  });
});
