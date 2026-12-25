/**
 * Map outlines shared by `choropleth` and `bubbleMap`: GeoJSON features turned
 * into screen-space shapes that are quick to paint and to hit-test.
 *
 * Rings are read defensively (malformed features, rings and positions are
 * skipped) and unwrapped, so one that crosses the antimeridian stays in a single
 * piece; cut where the globe itself is cut open; projected; then fitted and
 * thinned to the detail a pixel can show. The result is cached on the `geo`
 * object: animation frames repaint a map many times, but its shape only changes
 * with the projection or the size.
 */

import type { MapProjection } from '../spec/types';
import type { RoughPen } from '../rough';
import type { Rect } from '../types';
import {
  albersParallels,
  fitBounds,
  isPlanar,
  LongitudeCoverage,
  projector,
  relativeProjector,
  wrapDegrees,
  type MapFit,
  type ProjectedBounds,
  type Projector,
} from './geo';

/** A vertex this close (px) to the last one drawn adds nothing the eye can see. */
const DETAIL = 0.35;
/** Outlines longer than this can't be repainted every frame of an animation; such maps fade instead. */
export const MAX_ANIMATED_VERTICES = 60_000;
/** What a world-wide Mercator map shows; toward the poles its stretch would dwarf every other region. */
const WORLD_LATITUDES = [-60, 84] as const;
const ON_ANTIMERIDIAN = 1e-6;

/**
 * A closed outline as flat `[x, y, …]` pairs. `seams` holds the vertices whose
 * incoming edge is a place where the map was cut open rather than a border:
 * such edges bound the fill but are never stroked.
 */
export interface Outline {
  points: Float64Array;
  seams: ReadonlySet<number> | null;
}

export interface MapPolygon {
  /** The exterior and its holes (and the pieces a cut left); filled even-odd. */
  outlines: Outline[];
  bounds: Rect;
}

/** One feature on screen; without polygons when nothing of it can be drawn. */
export interface MapShape {
  polygons: MapPolygon[];
  bounds: Rect | null;
}

export interface FittedMap {
  fit: MapFit;
  /** Index-aligned with the collection's `features`. */
  shapes: readonly MapShape[];
  /** Vertices one repaint walks. */
  vertices: number;
}

/** A collection's outlines under one projection. */
export interface MapView {
  project: Projector;
  /** Central meridian. */
  lon0: number;
  bounds: ProjectedBounds;
  /** Which features have anything to draw. */
  drawable: readonly boolean[];
  fit(rect: Rect): FittedMap;
}

/** A ring as read: longitudes run on past ±180 instead of jumping across it. */
interface SourceRing {
  points: Float64Array;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Laps around the globe: ±1 for a ring that encloses a pole. */
  turns: number;
  /** Some vertex sits exactly on the antimeridian, where source data is usually cut. */
  touchesCut: boolean;
}

/** Rings by feature, then polygon. */
type Source = { features: SourceRing[][][]; coverage: LongitudeCoverage };

interface CachedMap {
  features: readonly unknown[];
  count: number;
  planar?: Source;
  geographic?: Source;
  views: Map<string, MapView | null>;
}

const CACHE = new WeakMap<object, CachedMap>();

/** Full turns to take out of a longitude step so it goes the short way around. */
function jumps(step: number): number {
  return step > 180 ? Math.ceil((step - 180) / 360) : step < -180 ? -Math.ceil((-step - 180) / 360) : 0;
}

const onAntimeridian = (lon: number): boolean => Math.abs(Math.abs(wrapDegrees(lon)) - 180) < ON_ANTIMERIDIAN;

/**
 * Read one ring. Geographic positions must be plausible degrees — latitude
 * within ±90 and longitude within ±360 (0–360 basemaps stay valid) — so one
 * corrupt vertex can't drag the projection and fit off the planet.
 */
function readRing(ring: unknown, planar: boolean): SourceRing | null {
  if (!Array.isArray(ring)) return null;
  const raw: number[] = [];
  for (const position of ring as unknown[]) {
    if (!Array.isArray(position)) continue;
    const x: unknown = position[0];
    const y: unknown = position[1];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!planar && (Math.abs(x) > 360 || Math.abs(y) > 90)) continue;
    raw.push(x, y);
  }
  let n = raw.length;
  // GeoJSON repeats the first position at the end; outlines here close themselves.
  if (n > 2 && raw[0] === raw[n - 2] && raw[1] === raw[n - 1]) n -= 2;
  if (n < 6) return null;

  const points = new Float64Array(n);
  const out: SourceRing = { points, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, turns: 0, touchesCut: false };
  let lap = 0;
  let rawSpan = 0;
  for (let i = 0; i < n; i += 2) {
    if (!planar) {
      if (i > 0) lap -= jumps(raw[i] - raw[i - 2]);
      rawSpan = Math.max(rawSpan, Math.abs(raw[i] - raw[0]));
      out.touchesCut ||= onAntimeridian(raw[i]);
    }
    const x = raw[i] + lap * 360;
    const y = raw[i + 1];
    points[i] = x;
    points[i + 1] = y;
    if (x < out.minX) out.minX = x;
    if (x > out.maxX) out.maxX = x;
    if (y < out.minY) out.minY = y;
    if (y > out.maxY) out.maxY = y;
  }
  if (!planar) {
    out.turns = lap - jumps(raw[0] - raw[n - 2]);
    // A box around the whole world has only edges on the antimeridian: going the
    // short way would fold it flat, so it keeps its own width.
    if (out.maxX - out.minX < ON_ANTIMERIDIAN && rawSpan > 360 - ON_ANTIMERIDIAN) {
      for (let i = 0; i < n; i += 2) points[i] = raw[i];
      out.minX = Math.min(raw[0], -raw[0]);
      out.maxX = -out.minX;
      out.turns = 0;
    }
  }
  return out;
}

function readSource(features: readonly unknown[], planar: boolean): Source {
  const coverage = new LongitudeCoverage();
  const rings = features.map((feature) => {
    const geometry = (feature as { geometry?: { type?: unknown; coordinates?: unknown } } | null)?.geometry;
    const parts = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
    if (!Array.isArray(parts)) return [];
    return parts.map((polygon: unknown) =>
      (Array.isArray(polygon) ? polygon : []).map((ring) => readRing(ring, planar)).filter((ring): ring is SourceRing => ring !== null),
    ).filter((polygon) => polygon.length > 0);
  });
  if (!planar) {
    for (const ring of rings.flat(2)) {
      const { points, turns } = ring;
      for (let i = 2; i < points.length; i += 2) coverage.add(points[i - 2], points[i]);
      coverage.add(points[points.length - 2], points[0] + turns * 360);
    }
  }
  return { features: rings, coverage };
}

/** An outline being cut: `seam[i]` marks the edge into vertex `i`. */
interface Path {
  points: number[];
  seam: boolean[];
}

/** Clip a path to the side of `limit` where `side · (coordinate − limit) ≤ 0`; edges along the limit become seams. */
function clipPath(path: Path, axis: 0 | 1, limit: number, side: 1 | -1): Path {
  const out: Path = { points: [], seam: [] };
  const n = path.seam.length;
  for (let i = 0; i < n; i += 1) {
    const from = ((i + n - 1) % n) * 2;
    const to = i * 2;
    const a = side * (path.points[from + axis] - limit);
    const b = side * (path.points[to + axis] - limit);
    if (a > 0 !== b > 0) {
      const t = a / (a - b);
      const across = path.points[from + 1 - axis] + (path.points[to + 1 - axis] - path.points[from + 1 - axis]) * t;
      if (axis === 0) out.points.push(limit, across);
      else out.points.push(across, limit);
      out.seam.push(a > 0 || path.seam[i]);
    }
    if (b <= 0) {
      out.points.push(path.points[to], path.points[to + 1]);
      out.seam.push(path.seam[i]);
    }
  }
  return out;
}

/** The lap of the central meridian that brings a ring's western edge onto the map. */
const originOf = (ring: SourceRing, lon0: number): number => lon0 + Math.floor((ring.minX - lon0 + 180) / 360) * 360;

/** `ring` relative to the central meridian, in as many pieces as the cut opposite it leaves. */
function cutRing(ring: SourceRing, lon0: number): Path[] {
  const { points, turns } = ring;
  const origin = originOf(ring, lon0);
  const path: Path = { points: [], seam: [] };
  for (let i = 0; i < points.length; i += 2) {
    path.points.push(points[i] - origin, points[i + 1]);
    const before = i === 0 ? points[points.length - 2] - turns * 360 : points[i - 2];
    path.seam.push(ring.touchesCut && before === points[i] && onAntimeridian(before));
  }
  if (turns === 0 && ring.maxX - origin <= 180 + ON_ANTIMERIDIAN) return [path];
  if (turns !== 0) {
    // The ring laps the globe around a pole: close it along that pole.
    const pole = ring.minY + ring.maxY > 0 ? 90 : -90;
    const [x, y] = path.points;
    path.points.push(x + turns * 360, y, x + turns * 360, pole, x, pole);
    path.seam.push(false, true, true);
    path.seam[0] = true;
  }
  const pieces: Path[] = [];
  const last = Math.ceil(((turns === 0 ? ring.maxX - origin : ring.maxX - origin + 360) + 180) / 360);
  for (let k = turns === 0 ? 0 : -1; k < last; k += 1) {
    const piece = clipPath(clipPath(path, 0, 360 * k - 180, -1), 0, 360 * k + 180, 1);
    for (let i = 0; i < piece.points.length; i += 2) piece.points[i] -= 360 * k;
    if (piece.seam.length >= 3) pieces.push(piece);
  }
  return pieces;
}

function outlineOf(points: Float64Array, seam: readonly boolean[]): Outline {
  let seams: Set<number> | null = null;
  for (let i = 0; i < seam.length; i += 1) if (seam[i]) (seams ??= new Set()).add(i);
  return { points, seams };
}

/** Fit an outline to the screen, dropping vertices too close together to see. */
function fitOutline({ points, seams }: Outline, fit: MapFit): Outline {
  const n = points.length / 2;
  const kept: number[] = [];
  const seam: boolean[] = [];
  let lastX = NaN;
  let lastY = NaN;
  for (let i = 0; i < n; i += 1) {
    const x = fit.x(points[i * 2]);
    const y = fit.y(points[i * 2 + 1]);
    const pinned = seams !== null && (seams.has(i) || seams.has((i + 1) % n));
    if (!pinned && (x - lastX) * (x - lastX) + (y - lastY) * (y - lastY) < DETAIL * DETAIL) continue;
    if (seams !== null) seam.push(seams.has(i));
    kept.push(x, y);
    lastX = x;
    lastY = y;
  }
  if (kept.length >= 6) return outlineOf(Float64Array.from(kept), seam);
  // A speck keeps three corners, so its border still marks where it is.
  const speck = [0, Math.floor(n / 3), Math.floor((2 * n) / 3)];
  return { points: Float64Array.from(speck.flatMap((i) => [fit.x(points[i * 2]), fit.y(points[i * 2 + 1])])), seams: null };
}

function boundsOf(outlines: readonly Outline[]): Rect {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points } of outlines) {
    for (let i = 0; i < points.length; i += 2) {
      if (points[i] < x0) x0 = points[i];
      if (points[i] > x1) x1 = points[i];
      if (points[i + 1] < y0) y0 = points[i + 1];
      if (points[i + 1] > y1) y1 = points[i + 1];
    }
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function unionOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x = rects.reduce((m, r) => Math.min(m, r.x), Infinity);
  const y = rects.reduce((m, r) => Math.min(m, r.y), Infinity);
  return {
    x,
    y,
    width: rects.reduce((m, r) => Math.max(m, r.x + r.width), -Infinity) - x,
    height: rects.reduce((m, r) => Math.max(m, r.y + r.height), -Infinity) - y,
  };
}

function buildView(source: Source, kind: MapProjection, latitudes: readonly [number, number] | null): MapView | null {
  const planar = isPlanar(kind);
  const lon0 = planar ? 0 : source.coverage.meridian();
  const rings = source.features.flat(2);
  const span = rings.reduce<[number, number]>((r, ring) => [Math.min(r[0], ring.minY), Math.max(r[1], ring.maxY)], [Infinity, -Infinity]);
  const cone = kind === 'albers' && rings.length ? albersParallels(span) : undefined;
  const project = relativeProjector(kind, lon0, cone);
  const bounds: ProjectedBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };

  const place = (source: ArrayLike<number>, origin: number, seam: readonly boolean[]): Outline => {
    const points = new Float64Array(source.length);
    for (let i = 0; i < points.length; i += 2) {
      const [x, y] = project(source[i] - origin, source[i + 1]);
      points[i] = x;
      points[i + 1] = y;
      if (x < bounds.minX) bounds.minX = x;
      if (x > bounds.maxX) bounds.maxX = x;
      if (y < bounds.minY) bounds.minY = y;
      if (y > bounds.maxY) bounds.maxY = y;
    }
    return outlineOf(points, seam);
  };
  const outlinesOf = (ring: SourceRing): Outline[] => {
    if (planar) return [place(ring.points, 0, [])];
    const outside = latitudes !== null && (ring.minY < latitudes[0] || ring.maxY > latitudes[1]);
    const origin = originOf(ring, lon0);
    // Nearly every ring lies whole on the map.
    if (ring.turns === 0 && !ring.touchesCut && !outside && ring.maxX - origin <= 180) return [place(ring.points, origin, [])];
    let pieces = cutRing(ring, lon0);
    if (latitudes && (outside || ring.turns !== 0)) {
      pieces = pieces.map((piece) => clipPath(clipPath(piece, 1, latitudes[0], -1), 1, latitudes[1], 1)).filter((piece) => piece.seam.length >= 3);
    }
    return pieces.map((piece) => place(piece.points, 0, piece.seam));
  };
  const projected = source.features.map((polygons) => polygons.map((polygon) => polygon.flatMap(outlinesOf)).filter((outlines) => outlines.length > 0));
  if (!(bounds.maxX > bounds.minX) || !(bounds.maxY > bounds.minY)) return null;

  const fitted: { rect: Rect; map: FittedMap }[] = [];
  return {
    project: projector(kind, lon0, cone),
    lon0,
    bounds,
    drawable: projected.map((polygons) => polygons.length > 0),
    fit(rect) {
      const same = fitted.find((entry) => entry.rect.x === rect.x && entry.rect.y === rect.y && entry.rect.width === rect.width && entry.rect.height === rect.height);
      if (same) return same.map;
      const fit = fitBounds(bounds, rect, !planar);
      let vertices = 0;
      const shapes = projected.map((polygons): MapShape => {
        const placed = polygons.map((outlines): MapPolygon => {
          const onScreen = outlines.map((outline) => fitOutline(outline, fit));
          for (const { points } of onScreen) vertices += points.length / 2;
          return { outlines: onScreen, bounds: boundsOf(onScreen) };
        });
        return { polygons: placed, bounds: unionOf(placed.map((polygon) => polygon.bounds)) };
      });
      const map = { fit, shapes, vertices };
      // One map is often shown at two sizes at once (a card and its preview).
      if (fitted.length >= 2) fitted.shift();
      fitted.push({ rect, map });
      return map;
    },
  };
}

/**
 * The outlines of `geo` under projection `kind`, or null when it has nothing to
 * draw. `latitudes` are latitudes the map must keep in view besides its default
 * window (points to plot on it).
 */
export function mapView(geo: unknown, kind: MapProjection, latitudes?: readonly [number, number] | null): MapView | null {
  const features = (geo as { features?: unknown } | null | undefined)?.features;
  if (!Array.isArray(features)) return null;
  let cached = CACHE.get(geo as object);
  if (!cached || cached.features !== features || cached.count !== features.length) {
    cached = { features, count: features.length, views: new Map() };
    CACHE.set(geo as object, cached);
  }
  const planar = isPlanar(kind);
  const source = planar ? (cached.planar ??= readSource(features, true)) : (cached.geographic ??= readSource(features, false));
  const world = kind === 'mercator' && source.coverage.global;
  const window: [number, number] | null = world
    ? [Math.min(WORLD_LATITUDES[0], (latitudes?.[0] ?? 0) - 2), Math.max(WORLD_LATITUDES[1], (latitudes?.[1] ?? 0) + 2)]
    : null;
  const key = `${kind}${window ? `|${window.join('|')}` : ''}`;
  let view = cached.views.get(key);
  if (view === undefined) cached.views.set(key, (view = buildView(source, kind, window)));
  return view;
}

/** Add a run of vertices to the current path. */
function tracePoints(ctx: CanvasRenderingContext2D, points: ArrayLike<number>, closed: boolean): void {
  if (points.length < 2) return;
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  if (closed) ctx.closePath();
}

/** An outline's borders: the whole outline when nothing was cut, else its runs between seams. */
export function borderRuns({ points, seams }: Outline): { points: ArrayLike<number>; closed: boolean }[] {
  if (!seams) return [{ points, closed: true }];
  const n = points.length / 2;
  const start = [...seams][0];
  const runs: number[][] = [];
  for (let k = 0; k <= n; k += 1) {
    const i = (start + k) % n;
    // The walk starts and ends on a seam, so every run is a stretch of border.
    if (seams.has(i)) runs.push([]);
    if (k < n) runs[runs.length - 1].push(points[i * 2], points[i * 2 + 1]);
  }
  return runs.filter((run) => run.length >= 4).map((run) => ({ points: run, closed: false }));
}

/**
 * Fill a shape and stroke its borders in the context's current styles;
 * `beforeStroke` can switch them in between, or return false to skip the stroke.
 */
export function paintShape(ctx: CanvasRenderingContext2D, { polygons }: MapShape, beforeFill?: () => void, beforeStroke?: () => boolean | void): void {
  const cut = polygons.some(({ outlines }) => outlines.some((outline) => outline.seams));
  // Pieces that meet at a cut are filled in one go: painted apart, their
  // anti-aliased edges would leave a hairline of background between them.
  for (const group of cut ? [polygons] : polygons.map((polygon) => [polygon])) {
    beforeFill?.();
    ctx.beginPath();
    for (const { outlines } of group) for (const { points } of outlines) tracePoints(ctx, points, true);
    ctx.fill('evenodd');
    if (beforeStroke?.() === false) continue;
    if (cut) {
      ctx.beginPath();
      traceBorders(ctx, { polygons: group });
    }
    ctx.stroke();
  }
}

/** Add a shape's borders to the current path. */
export function traceBorders(ctx: CanvasRenderingContext2D, { polygons }: Pick<MapShape, 'polygons'>): void {
  for (const { outlines } of polygons) for (const run of outlines.flatMap(borderRuns)) tracePoints(ctx, run.points, run.closed);
}

/** Trace a shape's borders by hand. */
export function sketchBorders(pen: RoughPen, { polygons }: MapShape, style: { stroke: string; strokeWidth: number }): void {
  for (const run of polygons.flatMap((polygon) => polygon.outlines.flatMap(borderRuns))) {
    const points = Array.from({ length: run.points.length / 2 }, (_, i) => ({ x: run.points[i * 2], y: run.points[i * 2 + 1] }));
    if (run.closed) pen.polygon(points, style);
    else pen.polyline(points, style);
  }
}

const inRect = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;

/** Whether a point is inside a polygon as `fill('evenodd')` paints it. */
function insidePolygon({ outlines, bounds }: MapPolygon, x: number, y: number): boolean {
  if (!inRect(bounds, x, y)) return false;
  let inside = false;
  for (const { points } of outlines) {
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const yi = points[i + 1];
      const yj = points[j + 1];
      if (yi > y !== yj > y && x < ((points[j] - points[i]) * (y - yi)) / (yj - yi) + points[i]) inside = !inside;
    }
  }
  return inside;
}

/** Index of the shape painted on top at a point, or −1. */
export function shapeAt(shapes: readonly MapShape[], x: number, y: number): number {
  for (let i = shapes.length - 1; i >= 0; i -= 1) {
    const { bounds, polygons } = shapes[i];
    if (bounds && inRect(bounds, x, y) && polygons.some((polygon) => insidePolygon(polygon, x, y))) return i;
  }
  return -1;
}
