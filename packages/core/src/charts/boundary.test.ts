import { describe, expect, it } from 'vitest';
import { drawCellBoundary } from './boundary';
import { lightTheme } from '../theme';
import type { MarkBoundary } from '../render/evidence';

describe('data mark boundaries', () => {
  it('reports exactly the stroke state painted and restores the caller state', () => {
    const state = { globalAlpha: 0.3, lineWidth: 4, strokeStyle: '#ff0000' };
    const saved: (typeof state)[] = [];
    const strokes: MarkBoundary[] = [];
    const ctx = new Proxy(state, {
      get(target, key: string) {
        if (key in target) return target[key as keyof typeof state];
        if (key === 'save') return () => saved.push({ ...state });
        if (key === 'restore') return () => Object.assign(state, saved.pop());
        if (key === 'stroke')
          return () =>
            strokes.push({
              color: state.strokeStyle,
              opacity: state.globalAlpha,
              width: state.lineWidth,
            });
        return () => {};
      },
      set(target, key: string, value: unknown) {
        Reflect.set(target, key, value);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    const boundary = drawCellBoundary(ctx, 5, 10, 30, 20, 2, lightTheme, 0.5);
    expect(strokes).toEqual([boundary]);
    expect(boundary).toEqual({ color: lightTheme.color.textMuted, opacity: 0.325, width: 1 });
    expect(state).toEqual({ globalAlpha: 0.3, lineWidth: 4, strokeStyle: '#ff0000' });
  });

  it('records subpixel widths honestly rather than claiming a fully opaque outline', () => {
    const ctx = new Proxy({}, { get: () => () => {}, set: () => true }) as CanvasRenderingContext2D;
    expect(drawCellBoundary(ctx, 0, 0, 1, 3, 0, lightTheme, 1).width).toBe(0.5);
  });
});
