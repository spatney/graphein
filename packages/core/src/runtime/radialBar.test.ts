// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { RadialBarSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import {
  buildRadialBarModel,
  minArcSpan,
  polarRadius,
  radialBarPalette,
  radialTracks,
  sectorBounds,
  sectorExtents,
  TAU,
  valueAngle,
  valueFraction,
} from './radialBar';

const tokens = resolveTheme('light');

const spec = (data: Array<Record<string, unknown>>, extra: Partial<RadialBarSpec> = {}): RadialBarSpec => ({
  type: 'radialBar',
  data,
  encoding: { category: { field: 'k' }, value: { field: 'v' } },
  ...extra,
});

const model = (s: RadialBarSpec) => buildRadialBarModel(s, tokens);

describe('buildRadialBarModel', () => {
  it('names Date categories, honoring their format, and keeps palette slots through a filter', () => {
    const rows = [0, 2, 4].map((m) => ({ k: new Date(2024, m, 1), v: m + 1 }));
    const dated = { type: 'radialBar', data: rows, encoding: { category: { field: 'k' }, value: { field: 'v' } } } as RadialBarSpec;
    expect(model(dated).items.map((item) => item.label)).toEqual(['Jan 2024', 'Mar 2024', 'May 2024']);
    const formatted = { ...dated, encoding: { ...dated.encoding, category: { field: 'k', format: '%Y-%m' } } };
    expect(model(formatted).items[0].label).toBe('2024-01');
    const filtered = buildRadialBarModel({ ...dated, data: rows.slice(2) }, tokens, rows);
    expect(filtered.items[0].color).toBe(model(dated).items[2].color);
  });

  it('sums finite, nonnegative values per category in first-seen order', () => {
    const m = model(spec([
      { k: 'B', v: 2 }, { k: 'A', v: 3 }, { k: 'B', v: '4' }, { k: 'A', v: -5 },
      { k: 'C', v: null }, { k: 'D', v: 0 }, { k: 'E', v: 'n/a' }, { k: 'F', v: -1 },
    ]));
    expect(m.items.map((item) => [item.key, item.value, item.rows.length])).toEqual([['B', 6, 2], ['A', 3, 1], ['D', 0, 1]]);
    expect(m.max).toBe(6);
    // Only rows behind a drawn (positive) arc are represented; D's zero draws nothing.
    expect(m.represented).toBe(3);
  });

  it('uses an explicit max, else the largest total, else 1 when every total is zero', () => {
    expect(model(spec([{ k: 'A', v: 30 }], { max: 100 })).max).toBe(100);
    expect(model(spec([{ k: 'A', v: 30 }, { k: 'B', v: 45 }])).max).toBe(45);
    expect(model(spec([{ k: 'A', v: 0 }, { k: 'B', v: 0 }])).max).toBe(1);
  });

  it('cycles the theme palette, or an explicit palette (skipping invalid colors)', () => {
    const rows = ['A', 'B', 'C'].map((k) => ({ k, v: 1 }));
    expect(model(spec(rows)).items.map((item) => item.color)).toEqual(
      tokens.color.palette.slice(0, 3).map((color) => buildRadialBarModel({ ...spec([{ k: 'x', v: 1 }]), palette: [color] }, tokens).items[0].color),
    );
    const explicit = model(spec(rows, { palette: ['#ff0000', 'not-a-color', '#0000ff'] }));
    expect(explicit.items.map((item) => item.color)).toEqual(['rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
    expect(radialBarPalette({ palette: ['nope'] }, tokens)).toHaveLength(tokens.color.palette.length);
  });

  it('labels blank categories and saturates totals instead of overflowing to infinity', () => {
    const m = model(spec([{ k: '', v: 1 }, { k: null, v: 2 }, { k: 'big', v: 1e308 }, { k: 'big', v: 1e308 }]));
    expect(m.items[0]).toMatchObject({ key: '', label: '(blank)', value: 3 });
    expect(Number.isFinite(m.items[1].value)).toBe(true);
  });

  it('yields nothing for missing fields or data', () => {
    expect(model({ type: 'radialBar', encoding: { category: { field: 'k' }, value: { field: 'v' } } }).items).toEqual([]);
    expect(model(spec([{ other: 1 }])).items).toEqual([]);
  });
});

describe('radial bar geometry', () => {
  it('maps values to clamped sweep angles and area-true polar radii', () => {
    expect(valueAngle(50, 100, Math.PI)).toBeCloseTo(Math.PI / 2);
    expect(valueAngle(150, 100, Math.PI)).toBe(Math.PI);
    expect(valueAngle(-1, 100, Math.PI)).toBe(0);
    expect(valueFraction(Number.NaN, 100)).toBe(0);
    // A quarter of max covers a quarter of the full slot's area (annulus outside the hole).
    const area = (r: number) => r * r - 10 * 10;
    expect(area(polarRadius(25, 100, 10, 110)) / area(110)).toBeCloseTo(0.25);
    expect(area(polarRadius(64, 100, 10, 110)) / area(110)).toBeCloseTo(0.64);
    // Without a hole the radius is simply √(value / max) of the rim.
    expect(polarRadius(25, 100, 0, 110)).toBeCloseTo(55);
    expect(polarRadius(0, 100, 10, 110)).toBe(10);
    expect(polarRadius(400, 100, 10, 110)).toBe(110);
  });

  it('spaces tracks outermost first, between the hole and the rim', () => {
    const t = radialTracks(200, 50, 4);
    expect(t.radii).toHaveLength(4);
    expect(t.radii[0] + t.width / 2).toBeCloseTo(200);
    expect(t.radii[3] - t.width / 2).toBeGreaterThanOrEqual(50);
    for (let i = 1; i < 4; i++) expect(t.radii[i - 1] - t.radii[i]).toBeCloseTo(t.pitch);
    // A visible gap separates neighbouring tracks.
    expect(t.pitch - t.width).toBeGreaterThanOrEqual(2);
  });

  it('keeps a lone track a ring rather than a slab, and hairline tracks gapless', () => {
    const one = radialTracks(200, 50, 1);
    expect(one.width).toBeLessThanOrEqual(40);
    expect(one.radii[0] + one.width / 2).toBeCloseTo(200);
    const many = radialTracks(100, 25, 60);
    expect(many.pitch).toBeCloseTo(75 / 60);
    expect(many.width).toBeCloseTo(many.pitch);
    expect(many.radii.every((r) => r > 0)).toBe(true);
  });

  it('bounds sectors including the cardinal extremes they cross', () => {
    expect(sectorExtents(0, 1, 0, TAU)).toEqual({ minX: -1, maxX: 1, minY: -1, maxY: 1 });
    const threeQuarters = sectorExtents(0.25, 1, 0, 1.5 * Math.PI);
    expect(threeQuarters.minX).toBeCloseTo(-1);
    expect(threeQuarters.maxX).toBeCloseTo(1);
    expect(threeQuarters.minY).toBeCloseTo(-1);
    expect(threeQuarters.maxY).toBeCloseTo(1);
    const half = sectorExtents(0.25, 1, 0, Math.PI);
    expect(half.minX).toBeCloseTo(0);
    expect(half.maxX).toBeCloseTo(1);
    const box = sectorBounds(100, 100, 40, 50, Math.PI / 2 - 0.1, Math.PI / 2 + 0.1);
    expect(box.x).toBeCloseTo(100 + 40 * Math.cos(0.1));
    expect(box.x + box.width).toBeCloseTo(150);
    expect(box.y).toBeCloseTo(100 - 50 * Math.sin(0.1));
  });

  it('sizes the shortest visible arc as one round cap', () => {
    expect(minArcSpan(100, 20)).toBeCloseTo(2 * Math.asin(0.1));
    expect(minArcSpan(0, 20)).toBe(0);
  });
});
