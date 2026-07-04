import { describe, expect, it } from 'vitest';
import type { Rect } from '../types';
import { lineStrokeWidth, markerRadius, markerStroke } from './metrics';

const plot = (width: number, height: number): Rect => ({ x: 0, y: 0, width, height });

describe('adaptive rendering metrics', () => {
  it('floors line stroke width at the base size for small plots', () => {
    expect(lineStrokeWidth(plot(80, 60))).toBe(2);
    expect(lineStrokeWidth(plot(80, 60), 3)).toBe(3);
  });

  it('grows line stroke width with plot size and caps it for very large plots', () => {
    expect(lineStrokeWidth(plot(780, 520))).toBeGreaterThan(2);
    expect(lineStrokeWidth(plot(3000, 2000))).toBe(4.5);
  });

  it('floors marker radius at min(base, 2.5) for tiny or dense plots', () => {
    expect(markerRadius(plot(40, 30), 100)).toBe(2.5);
    expect(markerRadius(plot(40, 30), 100, 2)).toBe(2);
  });

  it('shrinks marker radius for dense series using horizontal spacing', () => {
    const sparse = markerRadius(plot(900, 500), 4);
    const dense = markerRadius(plot(900, 500), 60);

    expect(sparse).toBeGreaterThan(dense);
    expect(dense).toBeCloseTo((900 / 60) * 0.34, 6);
  });

  it('lets sparse markers grow with size but caps at eight pixels', () => {
    expect(markerRadius(plot(900, 700), 3)).toBeGreaterThan(3);
    expect(markerRadius(plot(4000, 3000), 2)).toBe(8);
  });

  it('uses a proportional marker stroke clamped to a readable range', () => {
    expect(markerStroke(1)).toBe(1);
    expect(markerStroke(5)).toBeCloseTo(1.6, 6);
    expect(markerStroke(20)).toBe(2.5);
  });
});
