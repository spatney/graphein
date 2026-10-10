import { describe, expect, it } from 'vitest';
import { contrastRatio, parseColor } from '../color';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { alphaForContrast, compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';

const WHITE = parseColor('#ffffff')!;
const NAVY = parseColor('#0b1220')!;

describe('legibility helpers', () => {
  it('lifts only pale hues, just far enough to reach the contrast floor', () => {
    expect(alphaForContrast('#3b82f6', 0.45, WHITE, 1.6)).toBe(0.45);
    const amber = alphaForContrast('#f59e0b', 0.45, WHITE, 1.6);
    expect(amber).toBeGreaterThan(0.45);
    expect(amber).toBeLessThan(1);
    expect(contrastRatio(compositeOver(parseColor('#f59e0b')!, amber, WHITE), WHITE)).toBeGreaterThanOrEqual(1.6);
    // A hue that can never reach the floor is drawn at full strength; an unknown backdrop changes nothing.
    expect(alphaForContrast('#fef9c3', 0.45, WHITE, 1.6)).toBe(1);
    expect(alphaForContrast('#f59e0b', 0.45, null, 1.6)).toBe(0.45);
  });

  it('deepens a color toward a neutral only as far as needed', () => {
    expect(toneForContrast('#64748b', '#0f172a', WHITE, 4.5)).toBe('#64748b');
    const amber = toneForContrast('#f59e0b', '#0f172a', WHITE, 4.5);
    expect(amber).not.toBe('#f59e0b');
    expect(contrastRatio(parseColor(amber)!, WHITE)).toBeGreaterThanOrEqual(4.5);
    const lifted = toneForContrast('#3b82f6', '#f1f5f9', NAVY, 4.5);
    expect(contrastRatio(parseColor(lifted)!, NAVY)).toBeGreaterThanOrEqual(4.5);
  });

  it('always picks label ink that clears WCAG AA on any opaque fill', () => {
    for (const theme of ['light', 'dark']) {
      const tokens = resolveTheme(theme);
      for (let r = 0; r <= 255; r += 51) {
        for (let g = 0; g <= 255; g += 51) {
          for (let b = 0; b <= 255; b += 51) {
            const fill = { r, g, b, a: 1 };
            expect(contrastRatio(parseColor(inkOn(fill, tokens))!, fill)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('targets the theme ink, or black/white when a custom backdrop defeats it', () => {
    const light = resolveTheme('light');
    expect(contrastTarget(WHITE, light)).toBe(light.color.text);
    expect(contrastTarget(NAVY, light)).toBe('#ffffff');
    expect(contrastTarget(null, light)).toBe(light.color.text);
  });

  it('reads the backdrop the report judges against, ignoring translucent ones', () => {
    const tokens = resolveTheme('light');
    const surface = (background?: string) => ({ evidence: background === undefined ? undefined : { background } }) as unknown as Surface;
    expect(knownBackdrop(surface(), tokens)).toEqual(WHITE);
    expect(knownBackdrop(surface('#0b1220'), tokens)).toEqual(NAVY);
    expect(knownBackdrop(surface('rgba(0,0,0,0.5)'), tokens)).toBeNull();
  });

  it('reads the owning surface from transient (update-morph and hover) views', () => {
    const owner = { evidence: { background: '#0b1220' } } as unknown as Surface;
    expect(knownBackdrop(transientSurface(owner), resolveTheme('light'))).toEqual(NAVY);
  });
});
