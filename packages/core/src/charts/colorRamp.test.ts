import { describe, expect, it } from 'vitest';
import { diverging, rgbaToCss, sequential } from '../color';
import { colorRamp } from './colorRamp';

describe('colorRamp', () => {
  it('runs a sequential scheme over the data, or over scale.domain when it is pinned', () => {
    const auto = colorRamp('teal', [10, 30]);
    expect([auto.at(10), auto.at(20), auto.at(30)]).toEqual([0, 0.5, 1]);
    const pinned = colorRamp('teal', [10, 30], { domain: [0, 40] });
    expect([pinned.at(-5), pinned.at(10), pinned.at(99)]).toEqual([0, 0.25, 1]);
    expect(rgbaToCss(pinned.fill(10))).toBe(rgbaToCss(sequential('teal')(0.25)));
    expect(colorRamp('teal', [10, 30], { reverse: true }).at(10)).toBe(1);
  });

  it('centers a diverging scheme on zero and reaches equally far both ways', () => {
    const ramp = colorRamp('redblue', [-10, 40]);
    expect(ramp.domain).toEqual([-40, 40]);
    expect([ramp.at(-40), ramp.at(0), ramp.at(40)]).toEqual([0, 0.5, 1]);
    expect(0.5 - ramp.at(-10)).toBeCloseTo(ramp.at(10) - 0.5, 12);
    expect(rgbaToCss(ramp.fill(-40))).toBe(rgbaToCss(diverging('redblue')(0)));
  });

  it('takes an explicit midpoint, and the middle of data that never crosses zero', () => {
    expect(colorRamp('redblue', [50, 90], undefined, 80).domain).toEqual([50, 110]);
    expect(colorRamp('redblue', [50, 90]).midpoint).toBe(70);
  });

  it('keeps pinned diverging ends, stretching each side to its own end', () => {
    const ramp = colorRamp('redblue', [-3, 90], { domain: [-10, 100] });
    expect(ramp.domain).toEqual([-10, 100]);
    expect([ramp.at(-10), ramp.at(-5), ramp.at(0), ramp.at(50)]).toEqual([0, 0.25, 0.5, 0.75]);
    // The legend bar is linear in values, so it shows the same colors at the same values.
    expect(rgbaToCss(ramp.along(10 / 110))).toBe(rgbaToCss(ramp.fill(0)));
  });
});
