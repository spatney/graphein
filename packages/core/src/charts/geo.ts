/**
 * Map projections and fitting shared by the geographic charts (`choropleth`,
 * `bubbleMap`); `mapGeometry.ts` runs GeoJSON outlines through them.
 *
 * A {@link Projector} maps a GeoJSON position — `[longitude, latitude]` in
 * degrees, or planar `[x, y]` for `'identity'` — to planar, pre-fit
 * coordinates. Geographic projections are north-up (y grows northward), so
 * {@link fitBounds} flips them onto the screen; identity coordinates are already
 * screen-oriented (y grows downward). Fitting scales the projected bounds
 * uniformly into a screen rect and centers them, so a map never distorts.
 */

import type { GeoPosition, MapProjection } from '../spec/types';
import type { Rect } from '../types';

/** Projects one position into planar, pre-fit coordinates. */
export type Projector = (pos: GeoPosition) => [number, number];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const RAD = Math.PI / 180;

/** Web Mercator's standard latitude cutoff (the map is square at these bounds). */
export const MERCATOR_MAX_LATITUDE = 85.0511;

/** Data leaving no longitude gap this wide (degrees) goes around the world. */
const REGIONAL_GAP = 60;

/**
 * Which longitudes a map's data covers, one degree at a time, to decide where
 * the globe is cut open. Outlines count along their edges, not just at their
 * vertices: the longest edge of a coastline is not a gap in the map.
 */
export class LongitudeCoverage {
  private readonly west = new Float64Array(360).fill(Infinity);
  private readonly east = new Float64Array(360).fill(-Infinity);

  /** Cover the span between two longitudes (a single one by default). */
  add(from: number, to = from): void {
    const lo = Math.min(from, to);
    const hi = Math.min(Math.max(from, to), lo + 360);
    for (let degree = Math.floor(lo); degree <= hi; degree += 1) {
      const cell = (((degree + 180) % 360) + 360) % 360;
      const shift = cell - 180 - degree;
      this.west[cell] = Math.min(this.west[cell], Math.max(lo, degree) + shift);
      this.east[cell] = Math.max(this.east[cell], Math.min(hi, degree + 1) + shift);
    }
  }

  /** The widest span nothing covers, or null without data. */
  private widestGap(): { from: number; to: number } | null {
    const first = this.west.findIndex(Number.isFinite);
    if (first < 0) return null;
    let gap = { from: 0, to: 0 };
    let from = this.east[first];
    for (let i = 1; i <= 360; i += 1) {
      const cell = (first + i) % 360;
      if (!Number.isFinite(this.west[cell])) continue;
      const to = this.west[cell] + (first + i >= 360 ? 360 : 0);
      if (to - from > gap.to - gap.from) gap = { from, to };
      from = this.east[cell] + (first + i >= 360 ? 360 : 0);
    }
    return gap;
  }

  /** Whether the data goes around the world, leaving no gap wide enough to cut in. */
  get global(): boolean {
    const gap = this.widestGap();
    return gap != null && gap.to - gap.from < REGIONAL_GAP;
  }

  /**
   * The longitude to center the map on. A region is centered opposite the gap it
   * leaves, so one that straddles the ±180° antimeridian (Fiji, Alaska with its
   * Aleutians, Russia) stays in one piece; world-wide data keeps Greenwich in the
   * middle, cut at the antimeridian where its outlines expect it.
   */
  meridian(): number {
    const gap = this.widestGap();
    return gap && gap.to - gap.from >= REGIONAL_GAP ? (gap.from + gap.to) / 2 + 180 : 0;
  }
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

/** Projects a longitude relative to the central meridian (−180…180) and a latitude. */
export type RelativeProjector = (relative: number, latitude: number) => [number, number];

/** Albers equal-area conic on the unit sphere (planar units are radians), north-up. */
function albers(cone: AlbersParallels): RelativeProjector {
  const sin1 = Math.sin(cone.parallel1 * RAD);
  const n = (sin1 + Math.sin(cone.parallel2 * RAD)) / 2;
  if (Math.abs(n) < 1e-6) {
    // Parallels symmetric about the equator: the cone opens flat into Lambert's
    // cylindrical equal-area projection, standard at the first parallel.
    const cos1 = Math.cos(cone.parallel1 * RAD);
    return (relative, lat) => [relative * RAD * cos1, Math.sin(clamp(lat, -90, 90) * RAD) / cos1];
  }
  const c = Math.cos(cone.parallel1 * RAD) ** 2 + 2 * n * sin1;
  // c − 2n·sin φ is nonnegative for every latitude; the floor only absorbs rounding.
  const rho = (phi: number): number => Math.sqrt(Math.max(0, c - 2 * n * Math.sin(phi))) / n;
  const rho0 = rho(clamp(cone.origin, -90, 90) * RAD);
  return (relative, lat) => {
    const theta = n * relative * RAD;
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
 * The projection `kind` centered on `lon0`, for longitudes already expressed
 * relative to it. Unknown kinds fall back to Web Mercator; `parallels` shapes the
 * Albers cone (default: {@link US_ALBERS}).
 */
export function relativeProjector(kind: MapProjection, lon0: number, parallels?: AlbersParallels): RelativeProjector {
  if (kind === 'identity') return (x, y) => [x, y];
  if (kind === 'equirectangular') return (relative, lat) => [lon0 + relative, lat];
  if (kind === 'albers') return albers(parallels ?? US_ALBERS);
  // Web Mercator (north-up); latitude clamped to the standard cutoff.
  return (relative, lat) => {
    const phi = (clamp(lat, -MERCATOR_MAX_LATITUDE, MERCATOR_MAX_LATITUDE) * Math.PI) / 180;
    return [lon0 + relative, (Math.log(Math.tan(Math.PI / 4 + phi / 2)) * 180) / Math.PI];
  };
}

/** {@link relativeProjector} for absolute positions, folded around `lon0`. */
export function projector(kind: MapProjection, lon0: number, parallels?: AlbersParallels): Projector {
  if (kind === 'identity') return ([x, y]) => [x, y];
  const project = relativeProjector(kind, lon0, parallels);
  return ([lon, lat]) => project(wrapDegrees(lon - lon0), lat);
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
