import { describe, expect, it, vi } from 'vitest';
import { createQualityTarget } from './qualityTarget';

function ctx(width = 4, height = 3, readable = true) {
  const pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) } as ImageData;
  const calls = {
    save: vi.fn(),
    restore: vi.fn(),
    getImageData: vi.fn(() => {
      if (!readable) throw new Error('blocked');
      return pixels;
    }),
    putImageData: vi.fn(),
    fillRect: vi.fn(),
  };
  const context = {
    canvas: { width, height },
    save: calls.save,
    restore: calls.restore,
    getImageData: calls.getImageData,
    putImageData: calls.putImageData,
    fillRect: calls.fillRect,
  } as unknown as CanvasRenderingContext2D;
  return { context, calls, pixels };
}

describe('quality target replay', () => {
  it('restores caller pixels before replaying subsequent candidates', () => {
    const { context, calls, pixels } = ctx();
    const replay = createQualityTarget({ marks: context, width: 4, height: 3 });

    replay.paint((target) => {
      target.marks.fillRect(0, 0, 1, 1);
      return 'first';
    });
    replay.paint((target) => {
      target.marks.fillRect(1, 0, 1, 1);
      return 'second';
    });
    replay.restore();

    expect(calls.fillRect).toHaveBeenCalledTimes(2);
    expect(calls.putImageData).toHaveBeenCalledTimes(2);
    expect(calls.putImageData).toHaveBeenCalledWith(pixels, 0, 0);
  });

  it('reports unreadable targets without throwing until restoration is requested', () => {
    const { context, calls } = ctx(4, 3, false);
    const replay = createQualityTarget({ marks: context, width: 4, height: 3 });

    expect(replay.problem).toContain('Cannot safely replay');
    expect(replay.paint(() => 1)).toBe(1);
    replay.restore();
    expect(calls.putImageData).not.toHaveBeenCalled();
  });

  it('unwinds unbalanced renderer save calls after a failed paint', () => {
    const { context, calls } = ctx();
    const replay = createQualityTarget({ marks: context, width: 4, height: 3 });

    expect(() => replay.paint((target) => {
      target.marks.save();
      throw new Error('candidate failed');
    })).toThrow('candidate failed');

    expect(calls.restore.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
