import { describe, expect, it } from 'vitest';
import { staggerProgress } from './stagger';
import { cubicOut } from './easing';

describe('staggerProgress', () => {
  it('starts each item later than the previous one', () => {
    const at = (index: number) => staggerProgress(0.3, index, 5, 0.4);
    expect(at(0)).toBeGreaterThan(at(2));
    expect(at(2)).toBeGreaterThan(at(4));
    expect(at(4)).toBe(0);
  });

  it('settles every item exactly at the end of the clock', () => {
    for (let index = 0; index < 6; index++) {
      expect(staggerProgress(1, index, 6, 0.4, cubicOut)).toBe(1);
      expect(staggerProgress(0, index, 6, 0.4, cubicOut)).toBe(0);
    }
  });

  it('runs every item for the remaining share of the clock', () => {
    // The last item starts at 0.4 and finishes at 1.0.
    expect(staggerProgress(0.4, 3, 4, 0.4)).toBe(0);
    expect(staggerProgress(0.7, 3, 4, 0.4)).toBeCloseTo(0.5, 6);
    // The first item finishes at 0.6.
    expect(staggerProgress(0.6, 0, 4, 0.4)).toBeCloseTo(1, 6);
  });

  it('degrades to a shared clock for single items or no stagger', () => {
    expect(staggerProgress(0.25, 0, 1, 0.4)).toBeCloseTo(0.25 / 0.6, 6);
    expect(staggerProgress(0.25, 7, 10, 0)).toBeCloseTo(0.25, 6);
  });
});
