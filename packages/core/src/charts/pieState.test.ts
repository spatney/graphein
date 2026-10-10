import { describe, expect, it } from 'vitest';
import { interpolatePieSlices, type PieSliceState } from './pieState';

const TAU = Math.PI * 2;
const mix = (a: string, b: string, t: number) => (t < 0.5 ? a : b);

function slices(entries: Array<[string, number]>): PieSliceState[] {
  const total = entries.reduce((sum, [, v]) => sum + v, 0);
  let angle = 0;
  return entries.map(([key, value]) => {
    const startAngle = angle;
    angle += (value / total) * TAU;
    return { key, value, color: `#${key}${key}${key}`, startAngle, endAngle: angle };
  });
}

describe('interpolatePieSlices', () => {
  it('returns the target slices exactly at the end of the morph', () => {
    const to = slices([['a', 1], ['b', 3]]);
    expect(interpolatePieSlices(slices([['a', 2], ['b', 2]]), to, 1, mix)).toEqual(to);
  });

  it('starts on the outgoing slices and always closes the ring', () => {
    const from = slices([['a', 2], ['b', 2]]);
    const to = slices([['a', 1], ['b', 3]]);
    const start = interpolatePieSlices(from, to, 0, mix);
    expect(start.map((s) => s.endAngle - s.startAngle)).toEqual(from.map((s) => s.endAngle - s.startAngle).map((v) => expect.closeTo(v, 9)));
    for (const t of [0.25, 0.5, 0.75]) {
      const frame = interpolatePieSlices(from, to, t, mix);
      expect(frame[0].startAngle).toBe(0);
      expect(frame.at(-1)!.endAngle).toBe(TAU);
      for (let i = 1; i < frame.length; i++) expect(frame[i].startAngle).toBeCloseTo(frame[i - 1].endAngle, 12);
    }
  });

  it('opens entering slices from zero and closes leaving ones in place', () => {
    const from = slices([['a', 1], ['b', 1], ['c', 1]]);
    const to = slices([['a', 1], ['c', 1], ['d', 1]]);
    const early = interpolatePieSlices(from, to, 0.01, mix);
    // Leaving `b` keeps its position between `a` and `c`; entering `d` starts nearly closed.
    expect(early.map((s) => s.key)).toEqual(['a', 'b', 'c', 'd']);
    const width = (key: string) => {
      const s = early.find((slice) => slice.key === key)!;
      return s.endAngle - s.startAngle;
    };
    expect(width('b')).toBeGreaterThan(width('d') * 10);
    expect(width('d')).toBeLessThan(0.05);
  });
});
