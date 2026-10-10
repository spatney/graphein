/**
 * Map projections and fitting shared by the geographic charts (`choropleth`,
 * `bubbleMap`).
 *
 * A {@link Projector} maps a GeoJSON position — `[longitude, latitude]` in
 * degrees, or planar `[x, y]` for `'identity'` — to planar, pre-fit
 * coordinates. Geographic projections are north-up (y grows northward), so
 * {@link fitBounds} flips them onto the screen; identity coordinates are already
 * screen-oriented (y grows downward). Fitting scales the projected bounds
 * uniformly into a screen rect and centers them, so a map never distorts.
 */

import type { GeoFeature, GeoPosition, MapProjection } from '../spec/types';
import type { Rect } from '../types';

export type Ring = GeoPosition[];

/** Projects one position into planar, pre-fit coordinates. */
export type Projector = (pos: GeoPosition) => [number, number];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const RAD = Math.PI / 180;

/** Web Mercator's standard latitude cutoff (the map is square at these bounds). */
export const MERCATOR_MAX_LATITUDE = 85.0511;

/** A feature's polygons, each a list of rings (exterior first, then holes). */
export function polygonsOf(feature: GeoFeature): Ring[][] {
  const geom = feature.geometry;
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

/**
 * Pick a central meridian for longitudes `lons` (sorted in place) so data that
 * straddles the ±180° antimeridian (e.g. Alaska's Aleutian islands, or Fiji and
 * Samoa) doesn't blow the longitude span out to ~360°: find the widest empty
 * longitude gap and center the map on its antipode.
 */
export function centralMeridianOf(lons: number[]): number {
  if (lons.length === 0) return 0;
  lons.sort((a, b) => a - b);
  // Widest gap, including the wrap-around from the last point back to the first.
  let gapStart = lons[lons.length - 1];
  let gapEnd = lons[0] + 360;
  let maxGap = gapEnd - gapStart;
  for (let i = 1; i < lons.length; i += 1) {
    const g = lons[i] - lons[i - 1];
    if (g > maxGap) {
      maxGap = g;
      gapStart = lons[i - 1];
      gapEnd = lons[i];
    }
  }
  // Data is centered opposite the empty gap.
  return (gapStart + gapEnd) / 2 + 180;
}

/** {@link centralMeridianOf} the longitudes of every ring position of `features`. */
export function centralMeridian(features: readonly GeoFeature[]): number {
  const lons: number[] = [];
  for (const feature of features) {
    for (const polygon of polygonsOf(feature)) {
      for (const ring of polygon) {
        for (const pos of ring) {
          if (Number.isFinite(pos[0])) lons.push(pos[0]);
        }
      }
    }
  }
  return centralMeridianOf(lons);
}

/** Finite [min, max] latitude over every ring position of `features`, or null. */
export function featureLatitudes(features: readonly GeoFeature[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const feature of features) {
    for (const polygon of polygonsOf(feature)) {
      for (const ring of polygon) {
        for (const pos of ring) {
          const lat = pos[1];
          if (!Number.isFinite(lat)) continue;
          if (lat < lo) lo = lat;
          if (lat > hi) hi = lat;
        }
      }
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** The cone of an Albers equal-area conic: two standard parallels and an origin latitude (degrees). */
export interface AlbersParallels {
  parallel1: number;
  parallel2: number;
  origin: number;
}

/** The classic conterminous-United-States parallels, used when no extent is known. */
export const US_ALBERS: AlbersParallels = { parallel1: 29.5, parallel2: 45.5, origin: 37.5 };

/**
 * Standard parallels for a latitude extent, by the classic rule of thumb: one
 * sixth of the span in from each edge (≈ 29°/45° for the conterminous United
 * States), with the origin mid-extent. Distortion stays smallest across the band
 * the map actually shows.
 */
export function albersParallels(extent: readonly [number, number] | null): AlbersParallels {
  if (!extent || !Number.isFinite(extent[0]) || !Number.isFinite(extent[1])) return US_ALBERS;
  const lo = clamp(Math.min(extent[0], extent[1]), -90, 90);
  const hi = clamp(Math.max(extent[0], extent[1]), -90, 90);
  const span = hi - lo;
  return { parallel1: lo + span / 6, parallel2: lo + (span * 5) / 6, origin: (lo + hi) / 2 };
}

/** Albers equal-area conic on the unit sphere (planar units are radians), north-up. */
function albers(wrapLon: (lon: number) => number, lon0: number, cone: AlbersParallels): Projector {
  const sin1 = Math.sin(cone.parallel1 * RAD);
  const n = (sin1 + Math.sin(cone.parallel2 * RAD)) / 2;
  if (Math.abs(n) < 1e-6) {
    // Parallels symmetric about the equator: the cone opens flat into Lambert's
    // cylindrical equal-area projection, standard at the first parallel.
    const cos1 = Math.cos(cone.parallel1 * RAD);
    return ([lon, lat]) => [(wrapLon(lon) - lon0) * RAD * cos1, Math.sin(clamp(lat, -90, 90) * RAD) / cos1];
  }
  const c = Math.cos(cone.parallel1 * RAD) ** 2 + 2 * n * sin1;
  // c − 2n·sin φ is nonnegative for every latitude; the floor only absorbs rounding.
  const rho = (phi: number): number => Math.sqrt(Math.max(0, c - 2 * n * Math.sin(phi))) / n;
  const rho0 = rho(clamp(cone.origin, -90, 90) * RAD);
  return ([lon, lat]) => {
    const theta = n * (wrapLon(lon) - lon0) * RAD;
    const r = rho(clamp(lat, -90, 90) * RAD);
    return [r * Math.sin(theta), rho0 - r * Math.cos(theta)];
  };
}

/**
 * `d` degrees folded into ±180. Ordinary values step by exact 360° subtractions
 * (so maps render identically); far-off or corrupt ones are reduced with an
 * exact modulo first, so the fold can never spin. Non-finite values pass through
 * for the caller to reject.
 */
export function wrapDegrees(d: number): number {
  if (!(Math.abs(d) <= 1080)) {
    if (!Number.isFinite(d)) return d;
    d %= 360;
  }
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * A projector centered on `lon0`. Unknown kinds fall back to Web Mercator;
 * `parallels` shapes the Albers cone (default: {@link US_ALBERS}).
 */
export function projector(kind: MapProjection, lon0: number, parallels?: AlbersParallels): Projector {
  if (kind === 'identity') {
    return ([x, y]) => [x, y];
  }
  const wrapLon = (lon: number): number => lon0 + wrapDegrees(lon - lon0);
  if (kind === 'equirectangular') {
    return ([lon, lat]) => [wrapLon(lon), lat];
  }
  if (kind === 'albers') return albers(wrapLon, lon0, parallels ?? US_ALBERS);
  // Web Mercator (north-up); latitude clamped to the standard cutoff.
  return ([lon, lat]) => {
    const phi = (clamp(lat, -MERCATOR_MAX_LATITUDE, MERCATOR_MAX_LATITUDE) * Math.PI) / 180;
    return [wrapLon(lon), (Math.log(Math.tan(Math.PI / 4 + phi / 2)) * 180) / Math.PI];
  };
}

/**
 * The projector for a map of `features`: centered on their central meridian,
 * with an Albers cone fitted to their latitudes.
 */
export function featureProjector(kind: MapProjection, features: readonly GeoFeature[]): Projector {
  if (kind === 'identity') return projector(kind, 0);
  return projector(kind, centralMeridian(features), kind === 'albers' ? albersParallels(featureLatitudes(features)) : undefined);
}

/** Whether `kind` maps planar screen coordinates (no flip, no degree ranges). */
export function isPlanar(kind: MapProjection): boolean {
  return kind === 'identity';
}

/** Axis-aligned bounds of projected coordinates. */
export interface ProjectedBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Projected bounds mapped uniformly into a screen rect. */
export interface MapFit {
  /** Screen pixels per projected unit. */
  scale: number;
  /** Where the projected bounds land on screen. */
  frame: Rect;
  x(x: number): number;
  y(y: number): number;
}

/**
 * Scale projected `bounds` uniformly to fit inside `rect`, centered. North-up
 * (`flipY`) coordinates are flipped so north is at the top of the screen.
 */
export function fitBounds(bounds: ProjectedBounds, rect: Rect, flipY: boolean): MapFit {
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  const scale = Math.min(rect.width / spanX, rect.height / spanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const offsetX = rect.x + (rect.width - drawW) / 2;
  const offsetY = rect.y + (rect.height - drawH) / 2;
  return {
    scale,
    frame: { x: offsetX, y: offsetY, width: drawW, height: drawH },
    x: (x: number): number => offsetX + (x - bounds.minX) * scale,
    y: (y: number): number => (flipY ? offsetY + (bounds.maxY - y) * scale : offsetY + (y - bounds.minY) * scale),
  };
}
