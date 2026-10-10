import { describe, expect, it } from 'vitest';
import { PathSampler } from './pathSample';
import { curveCatmullRom, curveLinear, curveMonotoneX, curveStep, line } from '../shape';
import type { Point } from '../types';

const points: Point[] = [
  { x: 0, y: 10 },
  { x: 10, y: 30 },
  { x: 20, y: 5 },
  { x: 30, y: 25 },
];

function sample(curve: Parameters<typeof line>[0]['curve'], x: number): number | undefined {
  const sampler = new PathSampler();
  line({ curve })(points, sampler);
  return sampler.yAt(x);
}

describe('PathSampler', () => {
  it('interpolates straight segments exactly', () => {
    expect(sample(curveLinear, 5)).toBeCloseTo(20, 9);
    expect(sample(curveLinear, 25)).toBeCloseTo(15, 9);
  });

  it('passes through every vertex for smooth curves', () => {
    for (const curve of [curveMonotoneX, curveCatmullRom]) {
      for (const p of points) expect(sample(curve, p.x)).toBeCloseTo(p.y, 4);
    }
  });

  it('follows the curve between vertices (monotone stays within the segment range)', () => {
    const y = sample(curveMonotoneX, 15)!;
    expect(y).toBeGreaterThan(5);
    expect(y).toBeLessThan(30);
  });

  it('handles step curves and reports gaps outside the path', () => {
    expect(sample(curveStep, 3)).toBeDefined();
    expect(sample(curveLinear, -1)).toBeUndefined();
    expect(sample(curveLinear, 31)).toBeUndefined();
  });
});
