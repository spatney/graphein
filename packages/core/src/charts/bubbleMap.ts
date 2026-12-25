/**
 * Bubble map — one circle per row at its longitude/latitude, its area ∝ `size`,
 * colored by an optional numeric (sequential ramp) or categorical (palette)
 * field, over an optional GeoJSON basemap.
 *
 * With a basemap the projection is fitted to it, so the map stays put as data
 * changes; without one it is fitted to the bubbles. Rows that can't be placed
 * (non-finite or out-of-range coordinates, non-finite sizes, or — over a
 * basemap — positions outside the map) are counted as omitted, never guessed.
 * Negative sizes can't be drawn as area, so their location is marked by a
 * hollow ring instead of a sized disc.
 */

import { contrastRatio, ordinalColorScale, parseColor, rgbaToCss, withAlpha } from '../color';
import { formatMeasure, formatValue, word } from '../format';
import { backOut } from '../animation/easing';
import { staggerProgress } from '../animation/stagger';
import type { MarkBoundary } from '../render/evidence';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { roundedRect } from '../shape';
import { resolveSketch } from '../spec/sketch';
import type { SelectionValue } from '../spec/selection';
import type { BubbleMapSpec, ChartSpec, MapProjection } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, inferType, toKey, toNumber } from '../util/data';
import { pointGrid, type PointGrid } from '../util/pointGrid';
import type { InteractionModel, TooltipContent, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { paletteFor } from '../runtime/categories';
import { addOverlayText, drawTitleBlock, type LegendEntry } from './chrome';
import { drawCircleLabels } from './circleLabels';
import { rowAlpha } from './emphasis';
import { albersParallels, fitBounds, LongitudeCoverage, projector, wrapDegrees, type MapFit, type ProjectedBounds, type Projector } from './geo';
import { compositeOver, contrastTarget, knownBackdrop, toneForContrast } from './legibility';
import { valueColors, type MapKey } from './mapColors';
import { mapView, MAX_ANIMATED_VERTICES, paintShape, shapeAt, sketchBorders, type MapShape, type MapView } from './mapGeometry';
import { colorLegendTitle } from './colorRamp';
import { drawMapLegend, legendVisible } from './mapLegend';
import { lerp, mixColor, mixFill, morphInput, morphKeyed, stashHeavyFrame, stashMorphFrame, switchAt, type MorphPlan, type RampStop } from './morphFrame';
import { drawNoData } from './noData';
import type { RenderContext } from './index';

const TAU = Math.PI * 2;
/** Fill opacity of a bubble at full strength (overlaps stay legible); dark themes run a little denser so hues don't muddy. */
const bubbleAlpha = (tokens: ThemeTokens): number => (tokens.dark ? 0.8 : 0.7);
/** Radius of a zero-size bubble — still a visible dot. */
const MIN_RADIUS = 2;
/** Radius of the ring marking a negative size (which has no area to draw). */
const HOLLOW_RADIUS = 3;
/** A bubble fainter than this against the backdrop gets an outline in its own deepened hue. */
const PALE_CONTRAST = 1.6;
/** Rings carry no fill, so their stroke needs a firmer contrast. */
const RING_CONTRAST = 3;
/** Pointer slop (px) for hovering bubbles too small to hit exactly. */
const HIT_SLOP = 6;
/** Cell size (px) of the grid that finds bubbles under the pointer. */
const HIT_CELL = 16;
/** Fraction of the entrance spread across bubbles as a west → east wave. */
const ENTRANCE_STAGGER = 0.45;
/** Labels are tried largest-first; beyond this many the rest are omitted. */
const MAX_LABELS = 60;
/** Map area (px²) per label: keeps a labeled map calm rather than crowded. */
const LABEL_AREA = 14000;

/** A bubble as painted, in pixel space, keyed so an update carries it to its new place. */
interface BubbleMark {
  key: string;
  x: number;
  y: number;
  r: number;
  fill: string;
  /** Where a numeric color sits on its ramp, so a morph can travel along it. */
  ramp?: RampStop;
  /** Separation outline: the backdrop, or a deepened tone of a pale fill (or a ring's color). */
  stroke: string;
  /** The outline identifies a pale fill (recorded as the mark's boundary). */
  outlined: boolean;
  /** Negative size: drawn as a ring, since it has no area. */
  hollow: boolean;
  /** Formatted label ('' for none). */
  label: string;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for bubbles arriving or leaving mid-morph. */
  alpha: number;
}

/** The observation behind a static bubble. */
interface Bubble extends BubbleMark {
  row: Datum;
  index: number;
  lon: number;
  lat: number;
  size: number | null;
  colorValue: unknown;
  colorNoData: boolean;
  rawLabel: unknown;
}

interface Observation {
  row: Datum;
  index: number;
  lon: number;
  lat: number;
  /** Finite size, or null when no size is encoded. */
  size: number | null;
}

interface ColorPlan {
  key: MapKey | null;
  /** Some bubbles have no value to color them by. */
  gaps?: boolean;
  fillOf(row: Datum): { fill: string; ramp?: RampStop; value: unknown; noData: boolean };
}

interface RadiusLimits {
  rMax: number;
  rMin: number;
  /** Radius of every dot when no size is encoded. */
  dot: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Finite numbers and numeric strings only: booleans and dates are not coordinates or sizes. */
function numeric(value: unknown): number {
  return typeof value === 'number' || typeof value === 'string' ? toNumber(value) : NaN;
}

function fieldOf(def: unknown): string | undefined {
  const field = (def as { field?: unknown } | undefined)?.field;
  return typeof field === 'string' && field !== '' ? field : undefined;
}

function insetRect(rect: Rect, pad: number): Rect {
  const p = Math.max(0, Math.min(pad, rect.width / 4, rect.height / 4));
  return { x: rect.x + p, y: rect.y + p, width: rect.width - p * 2, height: rect.height - p * 2 };
}

/** Rows that can be placed: finite in-range coordinates (any finite pair under 'identity') and a finite size. */
function readObservations(map: BubbleMapSpec, planar: boolean): Observation[] {
  const rows = Array.isArray(map.data) ? map.data : [];
  const lonField = fieldOf(map.encoding?.longitude);
  const latField = fieldOf(map.encoding?.latitude);
  if (!lonField || !latField) return [];
  const readLon = accessor(lonField);
  const readLat = accessor(latField);
  const sizeField = fieldOf(map.encoding?.size);
  const readSize = sizeField ? accessor(sizeField) : null;
  const out: Observation[] = [];
  rows.forEach((row, index) => {
    if (row == null || typeof row !== 'object') return;
    const lon = numeric(readLon(row));
    const lat = numeric(readLat(row));
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (!planar && (Math.abs(lon) > 180 || Math.abs(lat) > 90)) return;
    let size: number | null = null;
    if (readSize) {
      size = numeric(readSize(row));
      if (!Number.isFinite(size)) return;
    }
    out.push({ row, index, lon, lat, size });
  });
  return out;
}

function radiusLimits(map: BubbleMapSpec, mapRect: Rect): RadiusLimits {
  const extent = Math.max(0, Math.min(mapRect.width, mapRect.height));
  const ceiling = Math.max(4, extent / 2);
  const requested = typeof map.maxRadius === 'number' && Number.isFinite(map.maxRadius) && map.maxRadius > 0 ? Math.min(map.maxRadius, ceiling) : null;
  const rMax = requested ?? clamp(extent * 0.06, 4, 40);
  return { rMax, rMin: Math.min(MIN_RADIUS, rMax), dot: requested ?? clamp(extent * 0.012, 4, 6) };
}

function paletteOf(map: BubbleMapSpec, tokens: ThemeTokens, keys: readonly string[] = []): string[] {
  const valid = (colors: unknown): string[] =>
    Array.isArray(colors) ? colors.filter((c): c is string => typeof c === 'string' && parseColor(c) != null) : [];
  const resolved = valid(paletteFor(map.palette, tokens, keys));
  if (resolved.length) return resolved;
  const theme = valid(tokens.color.palette);
  return theme.length ? theme : ['#3b82f6'];
}

function categoryLabel(value: unknown, format?: string): string {
  const key = toKey(value);
  return key === '' ? word('(blank)') : formatValue(value, format) || key;
}

/** `source` — the unfiltered rows — keeps category colors stable while a cross-filter subsets the bubbles. */
function resolveColors(map: BubbleMapSpec, observations: readonly Observation[], tokens: ThemeTokens, source: readonly Datum[]): ColorPlan {
  const field = fieldOf(map.encoding?.color);
  if (!field) {
    const [fill] = paletteOf(map, tokens);
    return { key: null, fillOf: () => ({ fill, value: undefined, noData: false }) };
  }
  const read = accessor(field);
  const rows = observations.map((o) => o.row);
  if ((map.encoding.color?.type ?? inferType(rows, field)) === 'quantitative') {
    const usable = (row: Datum): boolean => Number.isFinite(numeric(read(row)));
    const { key, fillOf } = valueColors(map, tokens, rows.filter(usable));
    return {
      key,
      gaps: !rows.every(usable),
      fillOf: (row) => {
        const color = usable(row) ? fillOf(row) : null;
        return color ? { ...color, value: read(row), noData: false } : { fill: tokens.color.textMuted, value: read(row), noData: true };
      },
    };
  }
  const present = new Map<string, unknown>();
  for (const row of rows) {
    const raw = read(row);
    const key = toKey(raw);
    if (!present.has(key)) present.set(key, raw);
  }
  const domain = new Set<string>((map.encoding.color?.scale?.domain ?? []).map(toKey));
  for (const row of source) domain.add(toKey(read(row)));
  const scale = ordinalColorScale({ domain: [...domain], palette: paletteOf(map, tokens, [...domain]) });
  const format = map.encoding.color?.format;
  return {
    key: {
      kind: 'categories',
      entries: [...present].map(([key, raw]): LegendEntry => ({ label: categoryLabel(raw, format), color: rgbaToCss(scale.map(key)), symbol: 'circle' })),
    },
    fillOf: (row) => {
      const raw = read(row);
      return { fill: rgbaToCss(scale.map(toKey(raw))), value: raw, noData: false };
    },
  };
}

function boundsOf(points: readonly (readonly number[])[]): ProjectedBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/** Bubbles-only fit: their bounds, widened to a small default extent when they all coincide. */
function pointBounds(projected: readonly [number, number][], observations: readonly Observation[], project: Projector, planar: boolean): ProjectedBounds {
  const b = boundsOf(projected);
  const tolerance = 1e-9 * Math.max(1, Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY));
  if (b.maxX - b.minX > tolerance || b.maxY - b.minY > tolerance) return b;
  let halfX = 1;
  let halfY = 1;
  if (!planar) {
    // About a degree around the spot, in the projection's own units.
    const { lon, lat } = observations[0];
    const [x0, y0] = project([lon - 1, clamp(lat - 1, -89, 89)]);
    const [x1, y1] = project([lon + 1, clamp(lat + 1, -89, 89)]);
    halfX = Math.abs(x1 - x0) / 2 || 1;
    halfY = Math.abs(y1 - y0) / 2 || 1;
  }
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return { minX: cx - halfX, maxX: cx + halfX, minY: cy - halfY, maxY: cy + halfY };
}

/** Finite [min, max] latitude of the bubbles, or null without any. */
function latitudesOf(observations: readonly Observation[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const { lat } of observations) {
    if (lat < lo) lo = lat;
    if (lat > hi) hi = lat;
  }
  return lo <= hi ? [lo, hi] : null;
}

/** The projection the bubbles share: the basemap's when it has one to draw, else fitted to the bubbles. */
function resolveProjection(kind: MapProjection, geo: unknown, observations: readonly Observation[]): { project: Projector; lon0: number; basemap: MapView | null } {
  const latitudes = latitudesOf(observations);
  const basemap = mapView(geo, kind, latitudes);
  if (basemap) return { project: basemap.project, lon0: basemap.lon0, basemap };
  const coverage = new LongitudeCoverage();
  if (kind !== 'identity') for (const { lon } of observations) coverage.add(lon);
  const lon0 = coverage.meridian();
  return { project: projector(kind, lon0, kind === 'albers' ? albersParallels(latitudes) : undefined), lon0, basemap: null };
}

/** Graticule spacings (degrees) to pick from: about ten lines across the data. */
const GRATICULE_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30];

/**
 * A hairline graticule for maps without a basemap, so the bubbles still read as
 * places on a globe (and the projection's shape shows). Lines run well past
 * the data and are clipped to the map. Planar ('identity') maps have none.
 */
function graticuleLines(kind: MapProjection, project: Projector, fit: MapFit, observations: readonly Observation[], lon0: number): number[][][] {
  if (kind === 'identity' || observations.length === 0) return [];
  let relMin = Infinity;
  let relMax = -Infinity;
  let latMin = Infinity;
  let latMax = -Infinity;
  for (const o of observations) {
    const d = wrapDegrees(o.lon - lon0);
    relMin = Math.min(relMin, d);
    relMax = Math.max(relMax, d);
    latMin = Math.min(latMin, o.lat);
    latMax = Math.max(latMax, o.lat);
  }
  const span = Math.max(relMax - relMin, latMax - latMin, 2);
  const step = GRATICULE_STEPS.find((s) => span / s <= 10) ?? 30;
  const latLimit = kind === 'mercator' ? 80 : 90;
  const lonLo = lon0 + Math.max(-180, relMin - span * 3);
  const lonHi = lon0 + Math.min(180, relMax + span * 3);
  const latLo = Math.max(-latLimit, latMin - span * 3);
  const latHi = Math.min(latLimit, latMax + span * 3);
  const toScreen = (lon: number, lat: number): number[] | null => {
    const [x, y] = project([lon, lat]);
    const sx = fit.x(x);
    const sy = fit.y(y);
    return Number.isFinite(sx) && Number.isFinite(sy) ? [sx, sy] : null;
  };
  const lines: number[][][] = [];
  const add = (points: Array<number[] | null>): void => {
    const line = points.filter((p): p is number[] => p != null);
    if (line.length >= 2) lines.push(line);
  };
  // Meridians are straight in all three projections; Albers parallels are arcs.
  const arcSteps = kind === 'albers' ? 48 : 1;
  for (let k = Math.ceil(lonLo / step); k * step <= lonHi && lines.length < 200; k += 1) {
    add([toScreen(k * step, latLo), toScreen(k * step, latHi)]);
  }
  for (let k = Math.ceil(latLo / step); k * step <= latHi && lines.length < 400; k += 1) {
    const lat = k * step;
    add(Array.from({ length: arcSteps + 1 }, (_, i) => toScreen(lonLo + ((lonHi - lonLo) * i) / arcSteps, lat)));
  }
  return lines;
}

function paintGraticule(surface: Surface, tokens: ThemeTokens, lines: readonly number[][][], clip: Rect, pen: RoughPen | null): void {
  if (!lines.length) return;
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  ctx.strokeStyle = tokens.color.grid;
  for (const line of lines) {
    if (pen) {
      pen.polyline(line.map(([x, y]) => ({ x, y })), { stroke: tokens.color.grid, strokeWidth: 1 });
      continue;
    }
    ctx.beginPath();
    line.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  ctx.restore();
}

function niceFloor(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return 0;
  const unit = 10 ** Math.floor(Math.log10(value));
  const clean = (n: number): number => Number(n.toPrecision(12));
  let nice = clean(Math.floor(value / unit + 1e-9) * unit);
  if (nice < value * 0.7) nice = clean(Math.floor((value * 10) / unit + 1e-9) * (unit / 10));
  return nice > 0 ? nice : value;
}

/**
 * The size key's number format: the field's own, but large round values in a
 * plain (grouped/fixed/integer) format read better compact — 20M, not 20,000,000.
 */
function legendFormat(format: string | undefined, largest: number): string | undefined {
  if (largest < 1e4) return format ?? (largest >= 1e3 ? ',' : undefined);
  if (format == null) return 's';
  const plain = /^(\$)?,?(\.\d+)?[fd]?$/.exec(format.trim());
  return plain ? `${plain[1] ?? ''}s` : format;
}

function formatLocation(b: Pick<Bubble, 'lon' | 'lat'>, planar: boolean, map: BubbleMapSpec): string {
  const lonFormat = map.encoding?.longitude?.format;
  const latFormat = map.encoding?.latitude?.format;
  if (planar) return `${formatValue(b.lon, lonFormat)}, ${formatValue(b.lat, latFormat)}`;
  const deg = (v: number, pos: string, neg: string, format?: string): string => {
    const text = format ? formatValue(Math.abs(v), format) : formatValue(Math.round(Math.abs(v) * 100) / 100);
    return `${text}°${v < 0 ? neg : v > 0 ? pos : ''}`;
  };
  return `${deg(b.lat, 'N', 'S', latFormat)}, ${deg(b.lon, 'E', 'W', lonFormat)}`;
}

const BUBBLE_MORPH: MorphPlan<BubbleMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    r: lerp(a.r, b.r, t),
    ...mixFill(a, b, t),
    stroke: mixColor(a.stroke, b.stroke, t),
    outlined: switchAt(a.outlined, b.outlined, t),
    hollow: switchAt(a.hollow, b.hollow, t),
    label: b.label,
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, r: b.r * t, alpha: t }),
  exit: (a, t) => ({ ...a, r: a.r * (1 - t), alpha: a.alpha * (1 - t) }),
};

const toMark = (b: Bubble): BubbleMark => ({
  key: b.key, x: b.x, y: b.y, r: b.r, fill: b.fill, ramp: b.ramp, stroke: b.stroke,
  outlined: b.outlined, hollow: b.hollow, label: b.label, emph: b.emph, alpha: b.alpha,
});

/** Paint bubbles in order (each at its highlight × fade alpha), clipped to the map. */
function paintBubbles(surface: Surface, marks: readonly BubbleMark[], clip: Rect, pen: RoughPen | null, fillAlpha: number): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  ctx.setLineDash([]);
  for (const m of marks) {
    const a = m.emph * m.alpha;
    if (!(m.r > 0) || !(a > 0) || !Number.isFinite(m.x) || !Number.isFinite(m.y)) continue;
    const dimmed = m.emph < 1;
    if (pen) {
      ctx.globalAlpha = a;
      pen.circle(m.x, m.y, m.r, m.hollow
        ? { stroke: m.stroke, strokeWidth: 1.5 }
        : { fill: m.fill, fillAlpha, stroke: m.stroke, strokeWidth: 1 });
    } else {
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, TAU);
      if (m.hollow) {
        ctx.globalAlpha = a;
        ctx.strokeStyle = m.stroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.globalAlpha = fillAlpha * a;
        ctx.fillStyle = m.fill;
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.strokeStyle = m.stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (m.hollow) {
      surface.evidence?.mark('point', m.x - m.r - 0.75, m.y - m.r - 0.75, m.r * 2 + 1.5, m.r * 2 + 1.5, m.stroke, a, clip, 1, undefined, dimmed);
    } else {
      const boundary: MarkBoundary | undefined = m.outlined ? { color: m.stroke, opacity: a, width: 1 } : undefined;
      surface.evidence?.mark('point', m.x - m.r, m.y - m.r, m.r * 2, m.r * 2, m.fill, fillAlpha * a, clip, 1, undefined, dimmed, boundary);
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

/** Quiet land under the bubbles: a soft neutral fill, hairline borders in the backdrop. */
function paintBasemap(surface: Surface, tokens: ThemeTokens, shapes: readonly MapShape[], bg: string, pen: RoughPen | null): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.fillStyle = withAlpha(tokens.color.textMuted, tokens.dark ? 0.2 : 0.13);
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.8;
  for (const shape of shapes) paintShape(ctx, shape, undefined, () => pen === null);
  if (pen) {
    const style = { stroke: withAlpha(tokens.color.textMuted, 0.45), strokeWidth: 0.8 };
    for (const shape of shapes) sketchBorders(pen, shape, style);
  }
  ctx.restore();
}

/** No map to draw: bubbles on screen shrink away, and a later update grows its bubbles in. */
function drawLeavingBubbles(surface: Surface, clip: Rect, fillAlpha: number, context?: RenderContext): void {
  const morph = morphInput<BubbleMark[]>(context);
  const leaving = morph && Array.isArray(morph.from) ? morphKeyed(morph.from, [], morph.t, BUBBLE_MORPH).exits : [];
  stashMorphFrame(surface, 'bubbleMap', leaving);
  if (leaving.length) paintBubbles(surface, leaving, clip, null, fillAlpha);
}

/** Entrance pop-in: each bubble grows from its center with a slight overshoot, as a west → east wave. */
function entranceMarks(marks: readonly BubbleMark[], t: number): BubbleMark[] {
  const n = marks.length;
  const rank = new Array<number>(n);
  marks
    .map((_, i) => i)
    .sort((a, b) => marks[a].x - marks[b].x || a - b)
    .forEach((index, position) => (rank[index] = position));
  const stagger = n >= 3 ? ENTRANCE_STAGGER : 0;
  return marks.map((m, i) => ({ ...m, r: m.r * Math.max(0, staggerProgress(t, rank[i], n, stagger, backOut)) }));
}

function intersectArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Share of a rect covered by land, sampled on a small grid. */
function landShare(rect: Rect, basemap: readonly MapShape[] | null): number {
  if (!basemap?.length) return 0;
  let hits = 0;
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      if (shapeAt(basemap, rect.x + ((i + 0.5) / 4) * rect.width, rect.y + ((j + 0.5) / 3) * rect.height) >= 0) hits += 1;
    }
  }
  return hits / 12;
}

/**
 * A compact size key — two or three nested reference circles on the map's own
 * scale — in whichever corner of the map hides the fewest bubbles. Skipped when
 * the map is small or every corner is crowded. Returns the panel it occupies.
 */
function drawSizeLegend(
  surface: Surface,
  tokens: ThemeTokens,
  map: BubbleMapSpec,
  args: { mapRect: Rect; bubbles: readonly Bubble[]; sMax: number; limits: RadiusLimits; basemap: readonly MapShape[] | null; bg: string; pen: RoughPen | null },
): Rect | null {
  const { mapRect, bubbles, sMax, limits, basemap, bg, pen } = args;
  const sizeDef = map.encoding?.size;
  const sizeField = fieldOf(sizeDef);
  if (!sizeField || !(sMax > 0) || limits.rMax < 6 || mapRect.width < 260 || mapRect.height < 150) return null;
  const labelSize = tokens.font.size.tiny;
  const labelH = labelSize * 1.2;
  const radius = (v: number): number => Math.max(limits.rMin, limits.rMax * Math.sqrt(v / sMax));
  const refs: Array<{ value: number; r: number }> = [];
  for (let v = niceFloor(sMax); refs.length < 3 && v > 0; v = niceFloor(v / 4)) {
    const r = radius(v);
    const prev = refs[refs.length - 1];
    if (prev && (2 * (prev.r - r) < labelH + 1 || r < 3)) break;
    refs.push({ value: v, r });
  }
  if (!refs.length) return null;
  const texts = refs.map((ref) => formatValue(ref.value, legendFormat(sizeDef?.format, refs[0].value)));
  const font = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const titleFont = fontString(labelSize, tokens.font.family, tokens.font.weight.medium);
  const title = sizeDef?.title ?? sizeField;
  const r1 = refs[0].r;
  const padX = 8;
  const padY = 6;
  const gap = 8;
  const labelW = Math.max(...texts.map((text) => measureText(text, font).width));
  const width = Math.min(180, Math.max(r1 * 2 + gap + labelW, measureText(title, titleFont).width) + padX * 2);
  const titleH = labelH * 1.5 + 2;
  const height = padY * 2 + titleH + r1 * 2;
  if (width > mapRect.width * 0.45 || height > mapRect.height * 0.6) return null;
  const m = 6;
  const corners: Rect[] = [
    { x: mapRect.x + m, y: mapRect.y + mapRect.height - m - height, width, height },
    { x: mapRect.x + mapRect.width - m - width, y: mapRect.y + mapRect.height - m - height, width, height },
    { x: mapRect.x + m, y: mapRect.y + m, width, height },
    { x: mapRect.x + mapRect.width - m - width, y: mapRect.y + m, width, height },
  ];
  let best: Rect | null = null;
  let bestScore = Infinity;
  let bestOverlap = 0;
  for (const rect of corners) {
    let overlap = 0;
    for (const b of bubbles) overlap += intersectArea(rect, { x: b.x - b.r, y: b.y - b.r, width: b.r * 2, height: b.r * 2 });
    const score = overlap + landShare(rect, basemap) * width * height * 0.25;
    if (score < bestScore) {
      best = rect;
      bestScore = score;
      bestOverlap = overlap;
    }
  }
  if (!best || bestOverlap > width * height * 0.08) return null;

  const ctx = surface.marks.ctx;
  const muted = tokens.color.textMuted;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  roundedRect(ctx, best.x, best.y, best.width, best.height, 6);
  ctx.fillStyle = withAlpha(bg, 0.88);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = tokens.color.border;
  ctx.stroke();
  const cx = best.x + padX + r1;
  const baseY = best.y + best.height - padY;
  const labelX = best.x + padX + r1 * 2 + gap;
  refs.forEach(({ r }) => {
    if (pen) {
      pen.circle(cx, baseY - r, r, { stroke: muted, strokeWidth: 1 });
    } else {
      ctx.beginPath();
      ctx.arc(cx, baseY - r, r, 0, TAU);
      ctx.fillStyle = withAlpha(muted, 0.06);
      ctx.fill();
      ctx.strokeStyle = muted;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx, baseY - r * 2);
    ctx.lineTo(labelX - 3, baseY - r * 2);
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = muted;
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.globalAlpha = 1;
  });
  ctx.restore();
  addOverlayText(surface, tokens, {
    left: best.x + padX,
    top: best.y + padY,
    text: title,
    maxWidth: best.width - padX * 2,
    color: muted,
    size: labelSize,
    weight: tokens.font.weight.medium,
    role: 'legend',
    path: '/encoding/size',
  });
  refs.forEach(({ r }, i) => {
    addOverlayText(surface, tokens, {
      left: labelX,
      top: baseY - r * 2 - labelH / 2,
      text: texts[i],
      color: muted,
      size: labelSize,
      role: 'legend',
      path: '/encoding/size',
    });
  });
  return best;
}

function tooltipFor(map: BubbleMapSpec, b: Bubble, planar: boolean): TooltipContent {
  const enc = map.encoding;
  const location = formatLocation(b, planar, map);
  const rows: TooltipRow[] = [];
  const sizeField = fieldOf(enc.size);
  const colorField = fieldOf(enc.color);
  if (sizeField && b.size != null) {
    const value = formatMeasure(b.size, enc.size?.format);
    rows.push({ swatch: b.hollow ? b.stroke : b.fill, label: enc.size?.title ?? sizeField, value: b.hollow ? `${value} (not sized)` : value });
  }
  if (colorField && colorField !== sizeField) {
    rows.push({
      swatch: rows.length ? undefined : b.fill,
      label: enc.color?.title ?? colorField,
      value: b.colorNoData ? word('No data') : formatMeasure(b.colorValue, enc.color?.format),
    });
  }
  if (b.label) return { title: b.label, rows: [...rows, { label: word('Location'), value: location, muted: true }] };
  // Unnamed bubbles are titled by where they are (or, with nothing else to show, list it).
  if (rows.length) return { title: location, rows };
  return { rows: [{ swatch: b.fill, label: word('Location'), value: location }] };
}

function pickFor(map: BubbleMapSpec, b: Bubble): SelectionValue | null {
  const labelField = fieldOf(map.encoding?.label);
  if (labelField && toKey(b.rawLabel) !== '') return { kind: 'point', fields: [labelField], tuples: [[b.rawLabel]] };
  const lonField = fieldOf(map.encoding?.longitude);
  const latField = fieldOf(map.encoding?.latitude);
  if (!lonField || !latField) return null;
  return { kind: 'point', fields: [lonField, latField], tuples: [[accessor(lonField)(b.row), accessor(latField)(b.row)]] };
}

function buildInteraction(
  map: BubbleMapSpec,
  tokens: ThemeTokens,
  mapRect: Rect,
  bubbles: readonly Bubble[],
  bg: string,
  planar: boolean,
): InteractionModel {
  const focusOn = hoverFocusEnabled(map);
  let grid: PointGrid | undefined;
  const hit = (px: number, py: number): Bubble | null => {
    if (bubbles.length === 0) return null;
    grid ??= pointGrid(bubbles.map((b) => b.x), bubbles.map((b) => b.y), mapRect, HIT_CELL);
    // Bubbles are in paint order, largest first: the last one under the pointer is on top.
    const reach = bubbles[0].r + HIT_SLOP;
    let under = -1;
    let nearest = -1;
    let nearestGap = HIT_SLOP;
    grid.some(px - reach, py - reach, px + reach, py + reach, (i) => {
      const { x, y, r } = bubbles[i];
      const d2 = (px - x) * (px - x) + (py - y) * (py - y);
      if (d2 <= r * r) under = Math.max(under, i);
      if (under >= 0 || d2 > (r + nearestGap) * (r + nearestGap)) return;
      const gap = Math.sqrt(d2) - r;
      if (gap < nearestGap || i > nearest) {
        nearest = i;
        nearestGap = gap;
      }
    });
    return bubbles[under >= 0 ? under : nearest] ?? null;
  };
  // Focus recedes the map behind a veil with the hovered bubble cut out; a
  // backdrop halo and an ink ring then outline it.
  const paintHover = (ictx: CanvasRenderingContext2D, b: Bubble, strength: number): void => {
    if (focusOn) {
      paintCutoutVeil(ictx, mapRect, bg, FOCUS_VEIL * strength, (c) => {
        c.moveTo(b.x + b.r + 1, b.y);
        c.arc(b.x, b.y, b.r + 1, 0, TAU);
      });
    }
    ictx.save();
    ictx.globalAlpha = strength;
    for (const [width, color] of [[3, bg], [1.5, tokens.color.text]] as const) {
      ictx.beginPath();
      ictx.arc(b.x, b.y, b.r + 1.5, 0, TAU);
      ictx.lineWidth = width;
      ictx.strokeStyle = color;
      ictx.stroke();
    }
    ictx.restore();
  };
  return {
    region: mapRect,
    hitTest: (px, py) => {
      const b = hit(px, py);
      if (!b) return null;
      return {
        key: String(b.index),
        anchorX: b.x,
        anchorY: b.y,
        content: tooltipFor(map, b, planar),
        paint: (ictx, state) => paintHover(ictx, b, state.focus),
        draw: (ictx) => paintHover(ictx, b, 1),
      };
    },
    pick: (px, py) => {
      const b = hit(px, py);
      return b ? pickFor(map, b) : null;
    },
  };
}

export function drawBubbleMap(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const map = spec as BubbleMapSpec;
  const content = drawTitleBlock(surface, tokens, size, map.title, map.padding);
  const kind: MapProjection = map.projection ?? 'mercator';
  const planar = kind === 'identity';
  const observations = readObservations(map, planar);
  const bg = map.background ?? tokens.color.background;
  const fillAlpha = bubbleAlpha(tokens);
  if (content.width <= 0 || content.height <= 0) {
    drawLeavingBubbles(surface, content, fillAlpha, context);
    drawNoData(surface, tokens, content);
    return;
  }

  // The projection comes first: a categorical legend sits in the margin the map leaves.
  const { project, lon0, basemap } = resolveProjection(kind, map.geo, observations);
  const projected = observations.map((o) => project([o.lon, o.lat]));
  const bounds = basemap?.bounds ?? (projected.length ? pointBounds(projected, observations, project, planar) : null);

  // Legends reserve their space before the map is fitted into what remains.
  const showLegend = legendVisible(map.legend);
  const colors = resolveColors(map, observations, tokens, context?.sourceData ?? map.data ?? []);
  const mapRect = showLegend && colors.key
    ? drawMapLegend(surface, tokens, content, { key: colors.key, legend: map.legend, title: map.encoding.color && colorLegendTitle(map, map.encoding.color), bounds, noData: colors.gaps ? withAlpha(tokens.color.textMuted, fillAlpha) : undefined })
    : content;
  const limits = radiusLimits(map, mapRect);
  const sized = fieldOf(map.encoding?.size) != null;
  // Fitted to the bubbles, the extreme ones need room for their full radius; over
  // a basemap the land's edge is rarely a bubble's center, so half suffices.
  const reach = sized ? limits.rMax : limits.dot;
  const fitRect = insetRect(mapRect, (basemap ? reach / 2 : reach) + 1);

  if (!bounds) {
    drawLeavingBubbles(surface, mapRect, fillAlpha, context);
    drawNoData(surface, tokens, content);
    return;
  }
  const land = basemap?.fit(fitRect) ?? null;
  const fit: MapFit = land?.fit ?? fitBounds(bounds, fitRect, !planar);

  // Place every observation; over a basemap, ones that land outside the map are omitted.
  const placed: Array<{ o: Observation; x: number; y: number }> = [];
  observations.forEach((o, i) => {
    const x = fit.x(projected[i][0]);
    const y = fit.y(projected[i][1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < mapRect.x || x > mapRect.x + mapRect.width || y < mapRect.y || y > mapRect.y + mapRect.height) return;
    placed.push({ o, x, y });
  });
  const sizeDomain = map.encoding?.size?.scale?.domain;
  let sMax = sizeDomain?.length === 2 ? Math.max(0, toNumber(sizeDomain[0]) || 0, toNumber(sizeDomain[1]) || 0) : 0;
  if (sMax === 0) for (const { o } of placed) if (o.size != null && o.size > sMax) sMax = o.size;
  const radiusOf = (s: number | null): number => {
    if (!sized || s == null) return limits.dot;
    if (s < 0) return Math.min(HOLLOW_RADIUS, limits.rMax);
    if (!(sMax > 0)) return limits.rMin;
    return Math.max(limits.rMin, limits.rMax * Math.sqrt(Math.min(1, s / sMax)));
  };

  const backdrop = knownBackdrop(surface, tokens);
  const target = contrastTarget(backdrop, tokens);
  const tones = new Map<string, { pale: string | null; ring: string }>();
  const toneOf = (fill: string) => {
    let tone = tones.get(fill);
    if (!tone) {
      const rgba = parseColor(fill);
      const faint = rgba && backdrop && contrastRatio(compositeOver(rgba, fillAlpha, backdrop), backdrop) < PALE_CONTRAST;
      tone = {
        pale: faint ? toneForContrast(fill, target, backdrop, PALE_CONTRAST) : null,
        ring: toneForContrast(fill, target, backdrop, RING_CONTRAST),
      };
      tones.set(fill, tone);
    }
    return tone;
  };
  const emphasis = context?.emphasis ?? null;
  const labelField = fieldOf(map.encoding?.label);
  const readLabel = labelField ? accessor(labelField) : null;
  const labelFormat = map.encoding?.label?.format;
  const bubbles: Bubble[] = placed.map(({ o, x, y }) => {
    const color = colors.fillOf(o.row);
    const hollow = sized && o.size != null && o.size < 0;
    const tone = toneOf(color.fill);
    const rawLabel = readLabel ? readLabel(o.row) : undefined;
    const labelKey = toKey(rawLabel);
    return {
      key: labelKey !== '' ? `l\u0000${labelKey}` : `p\u0000${o.lon},${o.lat}`,
      x,
      y,
      r: radiusOf(o.size),
      fill: color.fill,
      ramp: color.ramp,
      stroke: hollow ? tone.ring : tone.pale ?? bg,
      outlined: !hollow && tone.pale != null,
      hollow,
      label: labelKey === '' ? '' : formatValue(rawLabel, labelFormat),
      emph: rowAlpha(emphasis, o.row),
      alpha: 1,
      row: o.row,
      index: o.index,
      lon: o.lon,
      lat: o.lat,
      size: o.size,
      colorValue: color.value,
      colorNoData: color.noData,
      rawLabel,
    };
  });
  // Larger bubbles paint first so small ones stay visible on top.
  bubbles.sort((a, b) => b.r - a.r || a.index - b.index);
  const finalMarks = bubbles.map(toMark);

  // Update morph: bubbles glide, resize and recolor from the ones on screen
  // (arrivals grow in, leavers shrink away beneath), and a changed highlight
  // fades. The entrance pops bubbles in; the basemap and legends stay put.
  const morph = morphInput<BubbleMark[]>(context);
  const moved = morph && Array.isArray(morph.from) ? morphKeyed(morph.from, finalMarks, morph.t, BUBBLE_MORPH) : null;
  const entrance = !moved && context?.entranceProgress != null && context.entranceProgress < 1 ? Math.max(0, context.entranceProgress) : null;
  const frame = moved ? [...moved.exits, ...moved.items] : entrance != null ? entranceMarks(finalMarks, entrance) : finalMarks;
  if (land && land.vertices > MAX_ANIMATED_VERTICES) stashHeavyFrame(surface, 'bubbleMap');
  else stashMorphFrame(surface, 'bubbleMap', frame);

  const sketch = resolveSketch(map);
  const pen = sketch ? new RoughPen(surface.marks.ctx, sketch) : null;
  if (land) paintBasemap(surface, tokens, land.shapes, bg, pen);
  else paintGraticule(surface, tokens, graticuleLines(kind, project, fit, observations, lon0), mapRect, pen);
  paintBubbles(surface, frame, mapRect, pen, fillAlpha);
  surface.evidence?.data(bubbles.length);

  const sizeKey = showLegend
    ? drawSizeLegend(surface, tokens, map, { mapRect, bubbles, sMax, limits, basemap: land?.shapes ?? null, bg, pen })
    : null;
  if (map.labels === true && readLabel) {
    const labelOpacity = entrance == null ? 1 : clamp((entrance - 0.8) / 0.2, 0, 1);
    if (labelOpacity > 0) {
      drawCircleLabels(surface, tokens, moved ? moved.items : finalMarks, {
        area: mapRect,
        obstacles: sizeKey ? [sizeKey] : [],
        // Only the largest few get names: about one per LABEL_AREA px² of map.
        budget: Math.max(3, Math.min(MAX_LABELS, Math.round((mapRect.width * mapRect.height) / LABEL_AREA))),
        opacity: labelOpacity,
        halo: bg,
        backdrop,
        fillAlpha,
        path: '/labels',
      });
    }
  }
  if (bubbles.length === 0) drawNoData(surface, tokens, content);
  return buildInteraction(map, tokens, mapRect, bubbles, bg, planar);
}
