/**
 * Radial bar model — the data side and the pure geometry of `radialBar`.
 *
 * Rows are summed per category in first-seen order. Only finite, nonnegative
 * values contribute: a negative or non-numeric measure is never drawn as a
 * negative arc, it simply adds nothing (and its row is reported as
 * unrepresented). A category keeps its slot as long as one usable row backs it,
 * so a goal at zero still shows its empty track.
 *
 * Angles follow `shape/arc`: radians, 0 at 12 o'clock, growing clockwise, so a
 * point at radius `r` and angle `a` sits at `(cx + r·sin a, cy − r·cos a)`.
 */

import { parseColor, rgbaToCss } from '../color';
import type { RadialBarSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, RGBA } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import { categoryRecords, paletteFor } from './categories';
import { word } from '../format';

export const TAU = Math.PI * 2;

/** One category: its summed value and palette color. */
export interface RadialBarItem {
  key: string;
  label: string;
  /** The raw category value (selection identity). */
  category: unknown;
  /** Sum of the category's finite, nonnegative values. */
  value: number;
  /** Source rows summed into `value`. */
  rows: Datum[];
  color: string;
  rgba: RGBA;
}

export interface RadialBarModel {
  items: RadialBarItem[];
  /** Value of a full arc / full radius: `spec.max`, else the largest total (1 when all are zero). */
  max: number;
  /** Source rows that reach a drawn (positive) arc or wedge. */
  represented: number;
}

const FALLBACK_COLOR = '#3b82f6';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The colors of `keys`, or to cycle through: `spec.palette` when usable, else the theme's. */
export function radialBarPalette(spec: Pick<RadialBarSpec, 'palette'>, tokens: ThemeTokens, keys: readonly string[] = []): RGBA[] {
  const parse = (colors: unknown): RGBA[] => (Array.isArray(colors) ? colors : [])
    .map((color) => (typeof color === 'string' ? parseColor(color) : null))
    .filter((color): color is RGBA => color != null);
  const own = parse(paletteFor(spec.palette, tokens, keys));
  if (own.length) return own;
  const theme = parse(tokens.color.palette);
  return theme.length ? theme : [parseColor(FALLBACK_COLOR)!];
}

/**
 * Sum usable values per category (first-seen order) and resolve the scale
 * maximum. `colorRows` — the unfiltered rows — fix each category's palette slot,
 * so a cross-filter never recolors the arcs that remain.
 */
export function buildRadialBarModel(spec: RadialBarSpec, tokens: ThemeTokens, colorRows?: readonly Datum[]): RadialBarModel {
  const categoryField = spec.encoding?.category?.field;
  const valueField = spec.encoding?.value?.field;
  const rows = Array.isArray(spec.data) ? spec.data : [];
  if (typeof categoryField !== 'string' || typeof valueField !== 'string') return { items: [], max: 1, represented: 0 };
  const readCategory = accessor(categoryField);
  const readValue = accessor(valueField);
  const usable = (row: Datum): number => {
    const value = toNumber(readValue(row));
    return value >= 0 ? value : NaN;
  };
  const slots = new Map<string, number>();
  for (const row of colorRows ? [...colorRows, ...rows] : rows) {
    const key = toKey(readCategory(row));
    if (!slots.has(key) && !Number.isNaN(usable(row))) slots.set(key, slots.size);
  }
  const labels = new Map(categoryRecords(rows, categoryField, undefined, spec.encoding.category.format).map(({ key, label }) => [key, label]));
  const colors = radialBarPalette(spec, tokens, [...slots.keys()]);
  const groups = new Map<string, RadialBarItem>();
  for (const row of rows) {
    const value = usable(row);
    if (Number.isNaN(value)) continue;
    const category = readCategory(row);
    const key = toKey(category);
    let item = groups.get(key);
    if (!item) {
      const rgba = colors[slots.get(key)! % colors.length];
      item = { key, label: labels.get(key) || word('(blank)'), category, value: 0, rows: [], color: rgbaToCss(rgba), rgba };
      groups.set(key, item);
    }
    // Finite parts can still overflow when summed; saturate rather than go infinite.
    item.value = Math.min(Number.MAX_VALUE, item.value + value);
    item.rows.push(row);
  }
  const items = [...groups.values()];
  const largest = items.reduce((m, item) => Math.max(m, item.value), 0);
  const max = typeof spec.max === 'number' && Number.isFinite(spec.max) && spec.max > 0 ? spec.max : largest > 0 ? largest : 1;
  const represented = items.reduce((n, item) => n + (item.value > 0 ? item.rows.length : 0), 0);
  return { items, max, represented };
}

/** `value` as a fraction of `max`, clamped to the drawable 0..1. */
export function valueFraction(value: number, max: number): number {
  if (!Number.isFinite(value) || !(max > 0)) return 0;
  return clamp(value / max, 0, 1);
}

/** Arc sweep (radians) for a value in the radial layout. */
export function valueAngle(value: number, max: number, sweep: number): number {
  return valueFraction(value, max) * sweep;
}

/**
 * Wedge radius for a value in the polar layout. The wedge's AREA (not its
 * radius) is proportional to the value: the annulus between the hole and the
 * wedge's rim covers `value / max` of the full slot, so the radius grows like a
 * square root (exactly `√(value / max) · radius` when there is no hole).
 */
export function polarRadius(value: number, max: number, hole: number, radius: number): number {
  const h = Math.max(0, Math.min(hole, radius));
  return Math.sqrt(h * h + valueFraction(value, max) * Math.max(0, radius * radius - h * h));
}

/** The shortest arc that still reads as a round dot on a track of `width` at `radius`. */
export function minArcSpan(radius: number, width: number): number {
  if (!(radius > 0) || !(width > 0)) return 0;
  return 2 * Math.asin(Math.min(1, width / 2 / radius));
}

export interface TrackLayout {
  /** Thickness of every track. */
  width: number;
  /** Distance between neighbouring track centers. */
  pitch: number;
  /** Center radius of each track, outermost first. */
  radii: number[];
}

/**
 * Concentric tracks between `hole` and `radius`, outermost first. The gap
 * between tracks scales with their room (and vanishes when they get hairline
 * thin); a few categories get comfortably thick rings rather than slabs.
 */
export function radialTracks(radius: number, hole: number, count: number): TrackLayout {
  const n = Math.max(1, Math.floor(count));
  const room = Math.max(0, radius - hole);
  const band = room / n;
  let gap = band >= 8 ? clamp(band * 0.24, 2, 12) : band >= 3 ? 1 : 0;
  let width = Math.max(0, band - gap);
  let pitch = band;
  const thickest = Math.max(12, radius * 0.2);
  if (width > thickest) {
    width = thickest;
    gap = clamp(width * 0.3, 2, 12);
    pitch = width + gap;
  }
  const radii = Array.from({ length: n }, (_, i) => Math.max(width / 2, radius - width / 2 - i * pitch));
  return { width, pitch, radii };
}

export interface Extents {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const point = (r: number, a: number): [number, number] => [r * Math.sin(a), -r * Math.cos(a)];

/**
 * Bounding box (relative to the center) of an annular sector between radii
 * `inner` and `outer` spanning `start → end` clockwise.
 */
export function sectorExtents(inner: number, outer: number, start: number, end: number): Extents {
  const pts: Array<[number, number]> = [point(outer, start), point(outer, end), point(inner, start), point(inner, end)];
  if (end - start >= TAU - 1e-9) {
    return { minX: -outer, maxX: outer, minY: -outer, maxY: outer };
  }
  const first = Math.ceil(start / (Math.PI / 2));
  for (let k = first; k * (Math.PI / 2) <= end; k++) pts.push(point(outer, k * (Math.PI / 2)));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, maxX, minY, maxY };
}

/** Pixel bounds of an annular sector centered at (cx, cy). */
export function sectorBounds(cx: number, cy: number, inner: number, outer: number, start: number, end: number): Rect {
  const e = sectorExtents(inner, outer, start, end);
  return { x: cx + e.minX, y: cy + e.minY, width: e.maxX - e.minX, height: e.maxY - e.minY };
}
