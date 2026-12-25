import { describe, expect, it } from 'vitest';
import { diverging, parseColor, rgbaToCss, rgbToOklab, sequential } from '../color';
import type { ChoroplethSpec, FieldDef } from '../spec/types';
import { resolveTheme } from '../theme';
import { categoryColors, colorsByCategory, valueColors, type MapKey, type ValueColorSpec } from './mapColors';

const rowsOf = (...values: unknown[]) => values.map((v) => ({ v }));
const colors = (values: unknown[], over: Omit<ValueColorSpec, 'encoding'> = {}, scale?: FieldDef['scale'], theme: 'light' | 'dark' = 'light') =>
  valueColors({ ...over, encoding: { color: { field: 'v', scale } } }, resolveTheme(theme), rowsOf(...values));
const fills = (map: ReturnType<typeof colors>, ...values: unknown[]) => rowsOf(...values).map((row) => map.fillOf(row)?.fill);
const teal = (t: number) => rgbaToCss(sequential('teal')(t));
const redblue = (t: number) => rgbaToCss(diverging('redblue')(t));
const key = <K extends MapKey['kind']>(map: { key: MapKey | null }, kind: K): Extract<MapKey, { kind: K }> => {
  expect(map.key?.kind).toBe(kind);
  return map.key as Extract<MapKey, { kind: K }>;
};

describe('valueColors — ramps', () => {
  it('spans the data, or the pinned domain with values beyond it held at the ends', () => {
    expect(fills(colors([10, 20, 30]), 10, 20, 30)).toEqual([teal(0), teal(0.5), teal(1)]);
    const pinned = colors([10, 20, 30], {}, { domain: [0, 20] });
    expect(fills(pinned, 10, 30)).toEqual([teal(0.5), teal(1)]);
    expect(key(pinned, 'ramp').ticks.map((tick) => tick.label)).toEqual(['0', '20']);
  });

  it('turns around on a dark theme where more would sink into the background', () => {
    const lightness = (scheme?: string): number[] => fills(colors([10, 30], { scheme }, undefined, 'dark'), 10, 30)
      .map((fill) => rgbToOklab(parseColor(fill!)!).L);
    for (const scheme of ['teal', 'blues', 'viridis']) {
      const [less, more] = lightness(scheme);
      expect(more, scheme).toBeGreaterThan(less);
    }
    const twoSided = colors([-10, 0, 10], { scheme: 'redblue' }, undefined, 'dark');
    const [below, middle, above] = fills(twoSided, -10, 0, 10).map((fill) => rgbToOklab(parseColor(fill!)!).L);
    expect(middle).toBeLessThan(Math.min(below, above));
  });

  it('reads the scale of the channel: reversed, or by magnitude with nothing at or below zero', () => {
    expect(fills(colors([0, 10], {}, { reverse: true }), 0, 10)).toEqual([teal(1), teal(0)]);
    const log = colors([1, 10, 100, 0], {}, { type: 'log' });
    expect(fills(log, 1, 10, 100, 0)).toEqual([teal(0), teal(0.5), teal(1), undefined]);
  });

  it('reaches equally far on both sides of a diverging midpoint, unless the domain pins the ends', () => {
    const swing = colors([-10, 0, 40], { scheme: 'redblue' });
    expect(fills(swing, -40, -10, 0, 40)).toEqual([redblue(0), redblue(0.375), redblue(0.5), redblue(1)]);
    // The legend covers the data and names the midpoint where it falls.
    expect(key(swing, 'ramp').ticks.map((tick) => [tick.at, tick.label])).toEqual([[0, '-10'], [1, '40'], [0.2, '0']]);
    expect(key(swing, 'ramp').colorAt(0)).toBe(redblue(0.375));
    expect(fills(colors([-10, 40], { scheme: 'redblue' }, { domain: [-10, 40] }), -10, 40)).toEqual([redblue(0), redblue(1)]);
    // Values on one side of zero diverge from the middle of their range; an explicit midpoint wins.
    expect(fills(colors([10, 30], { scheme: 'redblue' }), 20)).toEqual([redblue(0.5)]);
    expect(fills(colors([10, 30], { scheme: 'redblue', midpoint: 10 }), 10, 30)).toEqual([redblue(0.5), redblue(1)]);
  });
});

describe('valueColors — steps', () => {
  it('splits the domain at round limits, a value on a limit going up', () => {
    const steps = colors([3, 97], { bins: 5 });
    expect(key(steps, 'steps').limits.map((limit) => limit.label)).toEqual(['20', '40', '60', '80']);
    expect(fills(steps, 3, 19.9, 20, 97)).toEqual([teal(0), teal(0), teal(0.25), teal(1)]);
  });

  it('takes explicit limits, spacing colors by rank however uneven they are', () => {
    const steps = colors([1, 5000], { bins: [10, 100, 1000] });
    expect(key(steps, 'steps').colors).toEqual([teal(0), teal(1 / 3), teal(2 / 3), teal(1)]);
    expect(fills(steps, 9, 10, 5000)).toEqual([teal(0), teal(1 / 3), teal(1)]);
  });

  it('counts diverging steps outward from the midpoint', () => {
    expect(key(colors([-30, 60], { bins: [-20, 0, 20, 40], scheme: 'redblue' }), 'steps').colors)
      .toEqual([redblue(0.5 - 1 / 3), redblue(0.5 - 1 / 6), redblue(0.5 + 1 / 6), redblue(0.5 + 1 / 3), redblue(1)]);
    // A step that holds the midpoint is neutral.
    expect(key(colors([-30, 30], { bins: [-10, 10], scheme: 'redblue' }), 'steps').colors).toEqual([redblue(0), redblue(0.5), redblue(1)]);
  });
});

describe('categoryColors', () => {
  const tokens = resolveTheme('light');
  const spec = (over: Partial<ChoroplethSpec> = {}, color: Partial<FieldDef> = {}): ChoroplethSpec => ({
    type: 'choropleth', geo: { type: 'FeatureCollection', features: [] },
    encoding: { key: { field: 'k' }, color: { field: 'v', ...color } }, palette: ['#ff0000', '#00ff00', '#0000ff'], ...over,
  });

  it('gives each category a palette color that survives a filter, listing the ones on the map', () => {
    const source = rowsOf('Left', 'Right', 'Center', null);
    const map = categoryColors(spec(), tokens, source.slice(1), source);
    expect(key(map, 'categories').entries).toEqual([{ label: 'Right', color: 'rgb(0, 255, 0)' }, { label: 'Center', color: 'rgb(0, 0, 255)' }]);
    expect(map.fillOf({ v: null })).toBeNull();
    const ordered = categoryColors(spec({}, { scale: { domain: ['Center', 'Left'] } }), tokens, source, source);
    expect(key(ordered, 'categories').entries.map((entry) => entry.label)).toEqual(['Center', 'Left', 'Right']);
  });

  it('colors by category only when the field holds no numbers or says so', () => {
    expect(colorsByCategory(spec(), rowsOf('a', 'b'))).toBe(true);
    expect(colorsByCategory(spec(), rowsOf('n/a', 'n/a', 3))).toBe(false);
    expect(colorsByCategory(spec(), rowsOf('1', '2'))).toBe(false);
    expect(colorsByCategory(spec({}, { type: 'nominal' }), rowsOf(1, 2))).toBe(true);
    expect(colorsByCategory(spec({}, { type: 'quantitative' }), rowsOf('n/a'))).toBe(false);
  });
});
