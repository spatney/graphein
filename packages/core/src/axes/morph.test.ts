import { describe, expect, it } from 'vitest';
import type { CartesianModel } from '../runtime/cartesian';
import { blendItems, blendScales, scaleFrameOf, type AxisItem } from './morph';

/** A frame whose x and y map value v to `offset + scale * v`. */
const frame = (scale: number, offset = 0): CartesianModel => ({
  plot: { x: offset, y: offset, width: 100 * scale, height: 100 * scale },
  x: { pixel: (v: unknown) => offset + scale * Number(v) },
  y: { pixel: (v: unknown) => offset + scale * Number(v) },
} as unknown as CartesianModel);

describe('blendScales', () => {
  it('mixes the outgoing and incoming mappings by progress', () => {
    const half = blendScales(scaleFrameOf(frame(1)), frame(3), 0.5);
    expect(half.xAt(10)).toBeCloseTo(20);
    expect(half.plot.width).toBeCloseTo(200);
    expect(blendScales(scaleFrameOf(frame(1)), frame(3), 0).xAt(10)).toBeCloseTo(10);
    expect(blendScales(scaleFrameOf(frame(1)), frame(3), 1).parts).toHaveLength(1);
  });

  it('places a value only one side knows where that side puts it', () => {
    const band = { ...frame(1), x: { pixel: (v: unknown) => (v === 'new' ? undefined : 5) } } as unknown as CartesianModel;
    const next = { ...frame(1), x: { pixel: (v: unknown) => (v === 'new' ? 50 : 7) } } as unknown as CartesianModel;
    const mid = blendScales(scaleFrameOf(band), next, 0.5);
    expect(mid.xAt('old')).toBeCloseTo(6);
    expect(mid.xAt('new')).toBe(50);
    // Before the incoming frame has any weight, a value only it can place still lands there.
    expect(blendScales(scaleFrameOf(band), next, 0).xAt('new')).toBe(50);
  });

  it('stays a flat, bounded mix however many morphs interrupt one another', () => {
    // An update every few frames: each blend starts from the previous blend.
    let current = scaleFrameOf(frame(1));
    for (let i = 0; i < 5000; i++) current = blendScales(current, frame(1 + (i % 7), i % 3), 0.05 + (i % 4) * 0.1);
    expect(current.parts.length).toBeLessThanOrEqual(12);
    expect(current.parts.reduce((sum, part) => sum + part.weight, 0)).toBeCloseTo(1);
    // Lookups are a single weighted sum — no recursion through earlier blends.
    expect(Number.isFinite(current.xAt(42)!)).toBe(true);
    expect(Number.isFinite(current.yAt(-3)!)).toBe(true);
  });
});

describe('blendItems', () => {
  const item = (key: string, pos: number, alpha = 1): AxisItem => ({ key, value: Number(key), pos, alpha });

  it('glides shared items, slides new ones in from the old scale, and fades departing ones', () => {
    const out = blendItems([item('1', 10), item('2', 20)], [item('2', 40), item('3', 60)], 0.5, (v) => Number(v) * 10, (v) => Number(v) * 20);
    const by = new Map(out.map((o) => [o.item.key, o]));
    expect(by.get('2')).toMatchObject({ pos: 30, alpha: 1 });
    expect(by.get('3')).toMatchObject({ pos: 45, alpha: 0.5 });
    expect(by.get('1')).toMatchObject({ pos: 15, alpha: 0.5 });
  });
});
