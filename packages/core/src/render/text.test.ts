import { afterEach, describe, expect, it } from 'vitest';
import { ellipsize, measureText, setMeasureContext } from './text';

const FONT = '12px sans-serif';

afterEach(() => setMeasureContext(null));

describe('text fitting', () => {
  it('restores the previous injected measurement context after a scoped render', () => {
    const outer = { font: '', measureText: (text: string) => ({ width: String(text).length * 2 }) } as unknown as CanvasRenderingContext2D;
    const inner = { font: '', measureText: (text: string) => ({ width: String(text).length * 7 }) } as unknown as CanvasRenderingContext2D;
    const restoreOuter = setMeasureContext(outer);
    expect(measureText('abcd', FONT).width).toBe(8);

    const restoreInner = setMeasureContext(inner);
    expect(measureText('abcd', FONT).width).toBe(28);
    restoreInner();
    expect(measureText('abcd', FONT).width).toBe(8);
    restoreOuter();
  });

  it('leaves fitting labels unchanged and respects the available width', () => {
    expect(ellipsize('Short', 200, FONT)).toBe('Short');
    expect(ellipsize('Label', 0, FONT)).toBe('');
    const fitted = ellipsize('A much longer label', 50, FONT);
    expect(fitted.endsWith('\u2026')).toBe(true);
    expect(measureText(fitted, FONT).width).toBeLessThanOrEqual(50);
  });

  it.each([
    ['\ud83d\ude80', '\ud83d\ude80'],
    ['e\u0301', 'e\u0301'],
    ['\ud83d\udc69\u200d\ud83d\udcbb', '\ud83d\udc69\u200d\ud83d\udcbb'],
    ['\ud83d\udc4d\ud83c\udffd', '\ud83d\udc4d\ud83c\udffd'],
    ['\ud83c\uddef\ud83c\uddf5', '\ud83c\uddef\ud83c\uddf5'],
  ])('never splits the grapheme %s', (cluster, expected) => {
    const text = `${cluster}${cluster}${cluster}`;
    const budget = measureText(`${cluster}\u2026`, FONT).width + 0.1;
    expect(ellipsize(text, budget, FONT)).toBe(`${expected}\u2026`);
  });

  it('omits a whole grapheme when only part would fit', () => {
    const cluster = '\ud83d\udc69\u200d\ud83d\udcbb';
    const budget = measureText('\ud83d\udc69\u2026', FONT).width;
    expect(ellipsize(`${cluster} team`, budget, FONT)).toBe('\u2026');
  });

  it('does not charge combining marks for an extra glyph in fallback measurement', () => {
    expect(measureText('e\u0301', FONT).width).toBe(measureText('e', FONT).width);
  });
});
