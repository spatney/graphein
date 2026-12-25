import { describe, expect, it } from 'vitest';
import type { GeoFeature, GeoPosition } from '../spec/types';
import { albersParallels, projector } from './geo';
import { borderRuns, mapView, shapeAt, type MapView } from './mapGeometry';

const feature = (...rings: GeoPosition[][]): GeoFeature => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings } });
const box = (lon0: number, lat0: number, lon1: number, lat1: number): GeoFeature =>
  feature([[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]);
const collection = (...features: unknown[]) => ({ type: 'FeatureCollection', features });

const RECT = { x: 0, y: 0, width: 720, height: 360 };
/** Which feature a longitude/latitude lands on once the map is on screen. */
function featureAt(view: MapView, lon: number, lat: number, rect = RECT): number {
  const { fit, shapes } = view.fit(rect);
  const [x, y] = view.project([lon, lat]);
  return shapeAt(shapes, fit.x(x), fit.y(y));
}

describe('mapView — where the globe is cut', () => {
  /** Land that covers most longitudes, and a country that crosses the antimeridian there. */
  const land = [box(-168, 10, -60, 70), box(-55, -30, 100, 65)];
  const crossing = feature([[100, 50], [178, 52], [-172, 60], [-170, 70], [178, 72], [100, 70]]);

  it('splits a ring at the antimeridian instead of smearing it across a world map', () => {
    const view = mapView(collection(...land, crossing), 'equirectangular')!;
    expect(view.lon0).toBe(0);
    expect(featureAt(view, 150, 60)).toBe(2);
    expect(featureAt(view, 179.5, 62)).toBe(2);
    expect(featureAt(view, -175, 62)).toBe(2);
    // The straight line between its two sides would run through all of these.
    for (const lon of [-150, -100, 0, 50]) expect(featureAt(view, lon, 62)).not.toBe(2);
    expect(view.bounds.minX).toBeGreaterThanOrEqual(-180);
    expect(view.bounds.maxX).toBeLessThanOrEqual(180);
  });

  it('centers a map of just that country on it, in one piece', () => {
    const view = mapView(collection(crossing), 'mercator')!;
    expect(view.bounds.maxX - view.bounds.minX).toBeCloseTo(90, 6);
    expect(view.fit(RECT).shapes[0].polygons[0].outlines).toHaveLength(1);
    expect(featureAt(view, -175, 62)).toBe(0);
  });

  it('closes a ring around a pole along the pole', () => {
    const lap: GeoPosition[] = Array.from({ length: 12 }, (_, i) => [-165 + i * 30, -70 - (i % 2)]);
    const view = mapView(collection(...land, box(120, -40, 160, -10), feature(lap)), 'equirectangular')!;
    for (const lon of [-179, -100, 0, 100, 179]) {
      expect(featureAt(view, lon, -80)).toBe(3);
      expect(featureAt(view, lon, -60)).toBe(-1);
    }
  });

  it('keeps a box around the whole world as wide as the world', () => {
    const view = mapView(collection(box(-180, -80, 180, 80)), 'equirectangular')!;
    expect(view.bounds).toEqual({ minX: -180, maxX: 180, minY: -80, maxY: 80 });
  });

  it('shows a world Mercator map without its polar stretch, but never crops a region', () => {
    const polar = box(-170, -88, 170, -65);
    const world = mapView(collection(...land, box(100, -40, 179, 60), polar), 'mercator')!;
    expect(world.drawable).toEqual([true, true, true, false]);
    // Points to plot down there keep their latitude in view.
    expect(mapView(collection(...land, box(100, -40, 179, 60), polar), 'mercator', [-77, 10])!.drawable[3]).toBe(true);
    expect(mapView(collection(polar), 'mercator')!.drawable).toEqual([true]);
  });

  it('shapes an Albers cone to the latitudes it shows', () => {
    const view = mapView(collection(box(-124.7, 24.5, -66.9, 49.4)), 'albers')!;
    expect(view.project([-100, 40])).toEqual(projector('albers', view.lon0, albersParallels([24.5, 49.4]))([-100, 40]));
  });
});

describe('mapView — outlines', () => {
  it('skips malformed features, rings and positions without dropping their neighbours', () => {
    const square = box(0, 0, 10, 10);
    const view = mapView(collection(
      null,
      { type: 'Feature', geometry: null },
      { type: 'Feature', geometry: { type: 'Polygon' } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [null, [[0, 0], [1, 1]]] } },
      { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [null, [[[20, 0], null, [30, 0], ['a', 5], [30, 10], [25, 400]]]] } },
      square,
    ), 'mercator')!;
    expect(view.drawable).toEqual([false, false, false, false, true, true]);
    expect(featureAt(view, 5, 5)).toBe(5);
    expect(mapView(collection(null), 'mercator')).toBeNull();
    expect(mapView({}, 'mercator')).toBeNull();
  });

  it('paints and hits holes and overlaps alike: even-odd inside a polygon, the later feature on top', () => {
    const donut = feature([[0, 0], [30, 0], [30, 30], [0, 30]], [[10, 10], [20, 10], [20, 20], [10, 20]]);
    const view = mapView(collection(donut, box(25, 0, 40, 30)), 'equirectangular')!;
    expect(featureAt(view, 5, 15)).toBe(0);
    expect(featureAt(view, 15, 15)).toBe(-1);
    expect(featureAt(view, 27, 15)).toBe(1);
  });

  it('thins vertices too close to tell apart, and keeps a speck visible', () => {
    const circle = (lon: number, r: number): GeoFeature =>
      feature(Array.from({ length: 4000 }, (_, i): GeoPosition => [lon + r * Math.cos((i / 4000) * 2 * Math.PI), r * Math.sin((i / 4000) * 2 * Math.PI)]));
    const { shapes, vertices } = mapView(collection(circle(0, 30), circle(40, 0.001)), 'equirectangular')!.fit(RECT);
    expect(vertices).toBeLessThan(3200);
    const [disc] = shapes[0].polygons[0].outlines;
    for (let i = 2; i < disc.points.length; i += 2) {
      expect(Math.hypot(disc.points[i] - disc.points[i - 2], disc.points[i + 1] - disc.points[i - 1])).toBeGreaterThanOrEqual(0.35);
    }
    expect(shapes[1].polygons[0].outlines[0].points).toHaveLength(6);
  });

  it('never strokes along a cut', () => {
    const half = feature([[90, 0], [180, 0], [180, 40], [90, 40]]);
    const [outline] = mapView(collection(box(-170, -20, 80, 40), half), 'equirectangular')!.fit(RECT).shapes[1].polygons[0].outlines;
    const runs = borderRuns(outline);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ closed: false });
    expect(runs[0].points).toHaveLength(8);
  });

  it('reuses one geometry per collection, projection and size', () => {
    const geo = collection(box(0, 0, 10, 10));
    const view = mapView(geo, 'mercator')!;
    expect(mapView(geo, 'mercator')).toBe(view);
    expect(view.fit(RECT)).toBe(view.fit({ ...RECT }));
    expect(view.fit({ ...RECT, width: 300 })).not.toBe(view.fit(RECT));
    geo.features.push(box(20, 0, 30, 10));
    expect(mapView(geo, 'mercator')).not.toBe(view);
  });
});
