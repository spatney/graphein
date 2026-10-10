import { describe, expect, it } from 'vitest';
import type { GeoFeature } from '../spec/types';
import {
  albersParallels,
  centralMeridian,
  centralMeridianOf,
  featureLatitudes,
  featureProjector,
  fitBounds,
  polygonsOf,
  projector,
  US_ALBERS,
  wrapDegrees,
} from './geo';

const box = (lon0: number, lat0: number, lon1: number, lat1: number): GeoFeature => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'Polygon', coordinates: [[[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]] },
});

/** Shoelace area of a closed ring. */
function ringArea(points: readonly [number, number][]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    sum += (points[j][0] + points[i][0]) * (points[j][1] - points[i][1]);
  }
  return Math.abs(sum) / 2;
}

/** The projected outline of a lon/lat cell, with its curved parallels finely sampled. */
function projectedCell(project: (p: [number, number]) => [number, number], lon: number, lat: number, size: number): [number, number][] {
  const n = 64;
  const ring: [number, number][] = [];
  for (let i = 0; i <= n; i += 1) ring.push(project([lon + (size * i) / n, lat]));
  for (let i = 0; i <= n; i += 1) ring.push(project([lon + size - (size * i) / n, lat + size]));
  return ring;
}

describe('polygonsOf', () => {
  it('normalizes Polygon and MultiPolygon geometry and ignores missing geometry', () => {
    const poly = box(0, 0, 1, 1);
    expect(polygonsOf(poly)).toHaveLength(1);
    expect(polygonsOf({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1]]], [[[2, 2], [3, 2], [3, 3]]]] } })).toHaveLength(2);
    expect(polygonsOf({ type: 'Feature', geometry: null })).toEqual([]);
  });
});

describe('central meridian', () => {
  it('centers on the data, opposite the widest empty longitude gap', () => {
    const normalized = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
    expect(normalized(centralMeridianOf([-10, 10]))).toBeCloseTo(0, 9);
    expect(centralMeridianOf([])).toBe(0);
    // Fiji (178°E) and Samoa (172°W) straddle the antimeridian: the map centers there, not on Greenwich.
    expect(((centralMeridianOf([178, -172]) % 360) + 360) % 360).toBeCloseTo(183, 6);
  });

  it('reads every ring position of the features', () => {
    const lon0 = centralMeridian([box(-125, 25, -67, 49)]);
    expect((((lon0 + 180) % 360) + 360) % 360 - 180).toBeCloseTo(-96, 6);
  });
});

describe('projector', () => {
  it('passes identity coordinates through untouched', () => {
    expect(projector('identity', 0)([123.4, -56.7])).toEqual([123.4, -56.7]);
  });

  it('wraps equirectangular longitudes around the central meridian', () => {
    const project = projector('equirectangular', 180);
    expect(project([-170, 10])).toEqual([190, 10]);
    expect(project([170, -10])).toEqual([170, -10]);
  });

  it('clamps Web Mercator at its standard latitude cutoff and is conformal at the equator', () => {
    const project = projector('mercator', 0);
    expect(project([0, 0])[1]).toBeCloseTo(0, 12);
    expect(project([0, 90])[1]).toBe(project([0, 85.0511])[1]);
    expect(project([0, -89])[1]).toBe(project([0, -85.0511])[1]);
    expect(project([0, 1])[1]).toBeCloseTo(1, 3);
  });

  it('falls back to Mercator for unknown kinds', () => {
    const bogus = projector('bogus' as never, 0);
    expect(bogus([10, 40])).toEqual(projector('mercator', 0)([10, 40]));
  });
});

describe('Albers equal-area conic', () => {
  it('picks standard parallels one sixth in from each edge of the latitude extent', () => {
    const cone = albersParallels([25, 49]);
    expect(cone.parallel1).toBeCloseTo(29, 9);
    expect(cone.parallel2).toBeCloseTo(45, 9);
    expect(cone.origin).toBeCloseTo(37, 9);
    // The conterminous United States (25.1°–49.4°) lands within a degree of the classic 29.5° / 45.5° cone.
    const us = albersParallels(featureLatitudes([box(-124.7, 25.1, -66.9, 49.4)]));
    expect(Math.abs(us.parallel1 - US_ALBERS.parallel1)).toBeLessThan(1);
    expect(Math.abs(us.parallel2 - US_ALBERS.parallel2)).toBeLessThan(1);
    expect(albersParallels(null)).toEqual(US_ALBERS);
  });

  it('is north-up and east-right, centered on the central meridian at the origin', () => {
    const project = projector('albers', -96, US_ALBERS);
    const [x0, y0] = project([-96, US_ALBERS.origin]);
    expect(x0).toBeCloseTo(0, 12);
    expect(y0).toBeCloseTo(0, 12);
    expect(project([-96, 45])[1]).toBeGreaterThan(project([-96, 30])[1]);
    expect(project([-80, 37.5])[0]).toBeGreaterThan(project([-110, 37.5])[0]);
  });

  it('bends parallels into arcs: a cell narrows toward the pole', () => {
    const project = projector('albers', -96, US_ALBERS);
    const south = Math.hypot(...project([-100, 30]).map((v, i) => v - project([-90, 30])[i]) as [number, number]);
    const north = Math.hypot(...project([-100, 50]).map((v, i) => v - project([-90, 50])[i]) as [number, number]);
    expect(north).toBeLessThan(south);
    // Parallels are arcs around the cone's apex (north of the map), so the middle
    // of a parallel sags south of the chord between its ends — a gentle smile.
    const left = project([-120, 40]);
    const right = project([-72, 40]);
    const middle = project([-96, 40]);
    expect(middle[1]).toBeLessThan((left[1] + right[1]) / 2);
  });

  it('preserves area: every 1° cell maps to the area of that patch of the unit sphere', () => {
    const project = projector('albers', -96, US_ALBERS);
    const rad = Math.PI / 180;
    for (const [lon, lat] of [[-120, 25], [-96, 37], [-70, 48], [-100, 60], [-80, 10]]) {
      const sphere = rad * (Math.sin((lat + 1) * rad) - Math.sin(lat * rad));
      expect(ringArea(projectedCell(project, lon, lat, 1)) / sphere).toBeCloseTo(1, 4);
    }
  });

  it('keeps true scale along its standard parallels', () => {
    const project = projector('albers', -96, US_ALBERS);
    for (const parallel of [US_ALBERS.parallel1, US_ALBERS.parallel2]) {
      const [ax, ay] = project([-96.05, parallel]);
      const [bx, by] = project([-95.95, parallel]);
      expect(Math.hypot(bx - ax, by - ay) / (0.1 * (Math.PI / 180) * Math.cos(parallel * (Math.PI / 180)))).toBeCloseTo(1, 5);
    }
  });

  it('works south of the equator and opens into a cylinder for an extent centered on it', () => {
    const south = projector('albers', 135, albersParallels([-44, -10]));
    expect(south([135, -20])[1]).toBeGreaterThan(south([135, -40])[1]);
    expect(south([150, -25])[0]).toBeGreaterThan(south([120, -25])[0]);
    const flat = projector('albers', 0, albersParallels([-30, 30]));
    const [x, y] = flat([20, 15]);
    expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    expect(flat([0, 20])[1]).toBeGreaterThan(flat([0, -20])[1]);
    const rad = Math.PI / 180;
    expect(ringArea(projectedCell(flat, 10, 5, 1)) / (rad * (Math.sin(6 * rad) - Math.sin(5 * rad)))).toBeCloseTo(1, 4);
  });

  it('stays finite at the poles and wraps across the antimeridian', () => {
    const project = projector('albers', 180, albersParallels([50, 72]));
    for (const lat of [-90, 90]) expect(project([0, lat]).every(Number.isFinite)).toBe(true);
    expect(project([-179, 60])[0]).toBeGreaterThan(project([179, 60])[0]);
  });

  it('fits a map of features: centered on their meridian with a cone shaped to their latitudes', () => {
    const features = [box(-124.7, 24.5, -66.9, 49.4)];
    const project = featureProjector('albers', features);
    const lon0 = centralMeridian(features);
    const cone = albersParallels(featureLatitudes(features));
    expect(project([-100, 40])).toEqual(projector('albers', lon0, cone)([-100, 40]));
    expect(featureProjector('identity', features)([5, 6])).toEqual([5, 6]);
    expect(featureProjector('mercator', features)([-100, 40])).toEqual(projector('mercator', lon0)([-100, 40]));
  });
});

describe('fitBounds', () => {
  const rect = { x: 10, y: 20, width: 400, height: 100 };

  it('scales uniformly and centers the bounds in the rect', () => {
    const fit = fitBounds({ minX: 0, maxX: 10, minY: 0, maxY: 10 }, rect, true);
    expect(fit.scale).toBe(10);
    expect(fit.frame).toEqual({ x: 160, y: 20, width: 100, height: 100 });
    // North-up: the larger y is at the top of the screen.
    expect(fit.y(10)).toBe(20);
    expect(fit.y(0)).toBe(120);
    expect(fit.x(0)).toBe(160);
  });

  it('keeps screen-oriented (identity) coordinates unflipped', () => {
    const fit = fitBounds({ minX: 0, maxX: 10, minY: 0, maxY: 10 }, rect, false);
    expect(fit.y(0)).toBe(20);
    expect(fit.y(10)).toBe(120);
  });

  it('fits a zero-height extent by its width alone', () => {
    const fit = fitBounds({ minX: 0, maxX: 40, minY: 5, maxY: 5 }, rect, true);
    expect(fit.scale).toBe(10);
    expect(fit.y(5)).toBe(70);
  });
});

describe('wrapDegrees', () => {
  const stepwise = (d: number): number => {
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  };

  it('matches the exact stepwise fold for ordinary longitudes, edges included', () => {
    for (const d of [0, 179.9, 180, 180.0001, 272.123456789, 540, 541, 899.5, 1080, -180, -181, -272.987654321, -540, -1080]) {
      expect(wrapDegrees(d)).toBe(stepwise(d));
    }
  });

  it('folds far-off and corrupt values in constant time, never spinning', () => {
    for (const d of [1e20, -1e20, 2 ** 53 + 2, 1e300, -Number.MAX_VALUE]) {
      const w = wrapDegrees(d);
      expect(w).toBeGreaterThanOrEqual(-180);
      expect(w).toBeLessThanOrEqual(180);
    }
    expect(wrapDegrees(Number.NaN)).toBeNaN();
    expect(wrapDegrees(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });

  it('keeps projection of a corrupt longitude finite and prompt', () => {
    for (const kind of ['mercator', 'equirectangular', 'albers'] as const) {
      const [x, y] = projector(kind, 0)([1e20, 0]);
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    }
  });
});
