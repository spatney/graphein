import { describe, it, expect } from 'vitest';
import type { RGBA } from '../types';
import { parseColor } from './parse';
import { rgbaToCss, toHex, withAlpha } from './format';
import { rgbToOklab, oklabToRgb } from './convert';
import { interpolateRgb, interpolateOklab } from './interpolate';
import { categorical, categoricalSchemes, sequential, diverging } from './palettes';
import { sequentialColorScale, divergingColorScale, ordinalColorScale } from './scales';
import { relativeLuminance, contrastRatio, readableTextColor } from './contrast';

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };

describe('parseColor', () => {
  it('parses hex forms', () => {
    expect(parseColor('#f00')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('#ff0000')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('#ff000080')?.a).toBeCloseTo(0.502, 2);
  });
  it('parses rgb/rgba and hsl', () => {
    expect(parseColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseColor('rgba(10,20,30,0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  });
  it('parses named colors and rejects junk', () => {
    expect(parseColor('white')).toEqual(WHITE);
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('not-a-color')).toBeNull();
    expect(parseColor('#ggg')).toBeNull();
    expect(parseColor('rgb(foo 0 0)')).toBeNull();
    expect(parseColor('rgb(10px 0 0)')).toBeNull();
    expect(parseColor('rgb(10 20 30 / nope)')).toBeNull();
  });
  it('clamps CSS functional channels and supports percentage space syntax', () => {
    expect(parseColor('rgb(120% -10 260 / 150%)')).toEqual({ r: 255, g: 0, b: 255, a: 1 });
    expect(parseColor('rgb(100% 0% 0% / 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
    expect(parseColor('hsl(120 100% 25% / .25)')).toEqual({ r: 0, g: 128, b: 0, a: 0.25 });
  });
  it('parses every CSS color name, angle units and unitless hsl', () => {
    expect(parseColor('RebeccaPurple')).toEqual({ r: 102, g: 51, b: 153, a: 1 });
    expect(parseColor('steelblue')).toEqual({ r: 70, g: 130, b: 180, a: 1 });
    for (const cyan of ['hsl(180deg 100% 50%)', 'hsl(0.5turn, 100%, 50%)', 'hsl(200grad 100 50)', 'hsl(-180 100% 50%)']) {
      expect(parseColor(cyan)).toEqual({ r: 0, g: 255, b: 255, a: 1 });
    }
  });
  it('parses oklch and oklab', () => {
    expect(parseColor('oklch(0.628 0.2577 29.23)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('oklch(62.8% 0.2577 29.23deg / 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
    expect(parseColor('oklab(1 0 0)')).toEqual(WHITE);
  });
});

describe('format', () => {
  it('round-trips hex', () => {
    expect(toHex({ r: 18, g: 52, b: 86, a: 1 })).toBe('#123456');
    expect(parseColor('#123456')).toEqual({ r: 18, g: 52, b: 86, a: 1 });
  });
  it('formats css', () => {
    expect(rgbaToCss({ r: 1, g: 2, b: 3, a: 1 })).toBe('rgb(1, 2, 3)');
    expect(rgbaToCss({ r: 1, g: 2, b: 3, a: 0.5 })).toBe('rgba(1, 2, 3, 0.5)');
  });
  it('applies alpha to any css color', () => {
    expect(withAlpha('#123456', 0.4)).toBe('rgba(18, 52, 86, 0.4)');
    expect(withAlpha('rgb(10, 20, 30)', 1)).toBe('rgb(10, 20, 30)');
    // Clamps out-of-range alpha.
    expect(withAlpha('#000000', 2)).toBe('rgb(0, 0, 0)');
    // Unparseable input is returned untouched.
    expect(withAlpha('not-a-color', 0.5)).toBe('not-a-color');
  });
});

describe('oklab', () => {
  it('maps black to L~0 and white to L~1', () => {
    expect(rgbToOklab(BLACK).L).toBeCloseTo(0, 3);
    expect(rgbToOklab(WHITE).L).toBeCloseTo(1, 2);
  });
  it('round-trips rgb -> oklab -> rgb within tolerance', () => {
    for (const c of [
      { r: 200, g: 30, b: 90, a: 1 },
      { r: 12, g: 200, b: 120, a: 1 },
      { r: 60, g: 60, b: 200, a: 1 },
    ]) {
      const back = oklabToRgb(rgbToOklab(c), 1);
      expect(Math.abs(back.r - c.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - c.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - c.b)).toBeLessThanOrEqual(1);
    }
  });
});

describe('interpolation', () => {
  it('has exact endpoints', () => {
    const ir = interpolateRgb(BLACK, WHITE);
    expect(ir(0)).toEqual(BLACK);
    expect(ir(1)).toEqual(WHITE);
    const io = interpolateOklab(BLACK, WHITE);
    expect(io(0)).toEqual(BLACK);
    expect(io(1)).toEqual(WHITE);
  });
  it('produces an intermediate color in the middle', () => {
    const mid = interpolateRgb(BLACK, WHITE)(0.5);
    expect(mid.r).toBeGreaterThan(100);
    expect(mid.r).toBeLessThan(160);
  });
});

describe('palettes', () => {
  it('categorical has >=8 parseable colors', () => {
    const p = categorical();
    expect(p.length).toBeGreaterThanOrEqual(8);
    for (const c of p) expect(parseColor(c)).not.toBeNull();
  });
  it('colorblind has 8 distinct valid hex colors', () => {
    const p = categorical('colorblind');
    expect(p).toHaveLength(8);
    expect(new Set(p).size).toBe(8);
    for (const c of p) {
      expect(c).toMatch(/^#[0-9A-F]{6}$/);
      expect(parseColor(c)).not.toBeNull();
    }
  });
  it('returns every named categorical scheme and falls back for unknown names', () => {
    expect(categoricalSchemes).toEqual(
      expect.arrayContaining(['graphein', 'colorblind', 'bright', 'muted']),
    );
    for (const name of categoricalSchemes) expect(categorical(name).length).toBeGreaterThan(0);
    expect(categorical('not-a-scheme')).toEqual(categorical('graphein'));
  });
  it('sequential/diverging endpoints parse', () => {
    const s = sequential('viridis');
    expect(s(0)).toBeDefined();
    expect(s(1)).toBeDefined();
    const d = diverging('redBlue');
    expect(d(0.5)).toBeDefined();
  });
});

describe('color scales', () => {
  it('sequential maps domain to colors', () => {
    const sc = sequentialColorScale({ domain: [0, 100], interpolator: sequential('blues') });
    expect(sc.map(0)).toBeDefined();
    expect(sc.map(100)).toBeDefined();
  });
  it('diverging centers at the midpoint', () => {
    const dc = divergingColorScale({ domain: [-10, 0, 10], interpolator: diverging('redBlue') });
    const mid = dc.map(0);
    expect(mid.r).toBeGreaterThan(200);
    expect(mid.g).toBeGreaterThan(200);
    expect(mid.b).toBeGreaterThan(200);
  });
  it('ordinal cycles the palette', () => {
    const oc = ordinalColorScale({ domain: ['a', 'b'] });
    const a1 = oc.map('a');
    const a2 = oc.map('a');
    expect(a1).toEqual(a2);
    expect(oc.map('b')).not.toEqual(a1);
  });

  it('uses unique first-seen domain positions without color collisions from duplicate keys', () => {
    const palette = ['#ff0000', '#00ff00', '#0000ff'];
    const scale = ordinalColorScale({ domain: ['a', 'a', 'b'], palette });
    expect(scale.map('a')).toEqual(parseColor(palette[0]));
    expect(scale.map('b')).toEqual(parseColor(palette[1]));
    expect(scale.map('c')).toEqual(parseColor(palette[2]));
  });

  it('gives every series its own color once a full palette runs out', () => {
    const keys = Array.from({ length: 24 }, (_, i) => `s${i}`);
    const scale = ordinalColorScale({ domain: keys, palette: categorical() });
    const colors = keys.map((key) => rgbaToCss(scale.map(key)));
    expect(new Set(colors).size).toBe(24);
    expect(colors.slice(0, 10)).toEqual(categorical().map((color) => rgbaToCss(parseColor(color)!)));
  });

  it('rejects an empty palette explicitly', () => {
    expect(() => ordinalColorScale({ palette: [] })).toThrow('at least one color');
  });

  it('maps extreme finite domains to finite ramp colors', () => {
    const ramp = sequential('blues');
    const scale = sequentialColorScale({ domain: [-1e308, 1e308], interpolator: ramp });
    expect(scale.map(0)).toEqual(ramp(0.5));
    expect(scale.map(1e308)).toEqual(ramp(1));
  });
});

describe('contrast', () => {
  it('black/white contrast is 21', () => {
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 1);
    expect(contrastRatio(WHITE, WHITE)).toBeCloseTo(1, 5);
  });
  it('luminance ordering', () => {
    expect(relativeLuminance(WHITE)).toBeGreaterThan(relativeLuminance(BLACK));
  });
  it('readableTextColor picks dark on light bg and light on dark bg', () => {
    expect(readableTextColor({ r: 245, g: 245, b: 245, a: 1 })).toEqual(BLACK);
    expect(readableTextColor({ r: 20, g: 20, b: 30, a: 1 })).toEqual(WHITE);
  });
  it('composites alpha before measuring contrast', () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 0.5 }, WHITE)).toBeCloseTo(3.95, 1);
    expect(contrastRatio(BLACK, { r: 255, g: 255, b: 255, a: 0.5 })).toBeCloseTo(21, 1);
    expect(readableTextColor({ r: 0, g: 0, b: 0, a: 0.25 })).toEqual(BLACK);
  });
});
