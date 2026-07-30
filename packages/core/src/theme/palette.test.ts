import { describe, it, expect } from 'vitest';
import { contrastRatio, oklabToOklch, parseColor, rgbToOklab } from '../color';
import { darkTheme, lightTheme } from './tokens';

function hueDistanceDegrees(a: string, b: string): number {
  const ca = parseColor(a);
  const cb = parseColor(b);
  expect(ca).not.toBeNull();
  expect(cb).not.toBeNull();
  const ha = oklabToOklch(rgbToOklab(ca!)).h;
  const hb = oklabToOklch(rgbToOklab(cb!)).h;
  const delta = Math.abs(ha - hb);
  return (Math.min(delta, Math.PI * 2 - delta) * 180) / Math.PI;
}

describe('theme palettes', () => {
  it('keeps hue correspondence between light and dark palettes', () => {
    expect(darkTheme.color.palette).toHaveLength(lightTheme.color.palette.length);
    for (let i = 0; i < lightTheme.color.palette.length; i++) {
      expect(hueDistanceDegrees(lightTheme.color.palette[i], darkTheme.color.palette[i])).toBeLessThan(8);
    }
  });

  it('clears contrast thresholds against each theme background', () => {
    const lightBg = parseColor(lightTheme.color.background)!;
    const darkBg = parseColor(darkTheme.color.background)!;
    for (const color of lightTheme.color.palette) {
      expect(contrastRatio(parseColor(color)!, lightBg)).toBeGreaterThanOrEqual(1.5);
    }
    for (const color of darkTheme.color.palette) {
      expect(contrastRatio(parseColor(color)!, darkBg)).toBeGreaterThanOrEqual(3);
    }
  });
});
