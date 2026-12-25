/**
 * Geometry morphs — the update transition for cartesian charts.
 *
 * When a chart's data changes (`update()`, a cross-filter, a legend toggle) the
 * runtime pairs the outgoing frame's mark geometry with the incoming one and
 * tweens between them, so bars grow and slide, lines reshape vertex by vertex,
 * stacks collapse and reopen around entering/exiting series, and points glide
 * to their new positions. Everything here is pure pixel-space interpolation of
 * the geometry the renderers already resolve, keyed by stable identities
 * (series + category, series + x, or the source datum), so the morph never has
 * to re-derive scales and the final frame is exactly the static draw.
 */

import type { CartesianGeometry } from '../charts/geometry';
import type { BarGeometry, BarMark } from '../charts/bar';
import { lineMarkers, type KeyedPoint, type LineGeometry, type SeriesPoints } from '../charts/line';
import { areaMarkers, type AreaGeometry, type BandPoints, type KeyedAreaPoint } from '../charts/area';
import type { ScatterGeometry, ScatterPoint } from '../charts/scatter';
import type { BoxGeometry, BoxMark } from '../charts/box';
import type { ViolinGeometry, ViolinMark } from '../charts/violin';
import type { Span } from '../charts/emphasis';
import { parseColor, rgbaToCss } from '../color';
import type { Datum } from '../types';
import { toKey } from '../util/data';

/** A planned transition between two geometries of the same kind. */
export interface GeometryMorph {
  /** Geometry at eased progress `t` (0 = outgoing, 1 = the incoming geometry). */
  at(t: number): CartesianGeometry;
  /** Duration multiplier for transitions that make more than one move. */
  durationScale?: number;
}

/** Bounds that keep per-frame interpolation well inside a frame budget. */
export const MORPH_LIMITS = Object.freeze({ bars: 4000, vertices: 20000, points: 5000 });

type Track<T> = (t: number) => T;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function finite(point: { x: number; y?: number; y1?: number }): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y ?? point.y1 ?? NaN);
}

function colorTrack(from: string, to: string): Track<string> {
  if (from === to) return () => to;
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return (t) => (t < 0.5 ? from : to);
  return (t) =>
    t >= 1 ? to : rgbaToCss({ r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t), a: lerp(a.a, b.a, t) });
}

/**
 * Plan a morph from `from` to `to`, or null when the pair can't be morphed
 * meaningfully (different mark kinds, orientation/stacking flips that change
 * what a mark means, or data too large to tween per frame).
 */
export function planGeometryMorph(from: CartesianGeometry, to: CartesianGeometry): GeometryMorph | null {
  if (from.kind === 'bar' && to.kind === 'bar') return planBars(from, to);
  if (from.kind === 'line' && to.kind === 'line') return planLine(from, to);
  if (from.kind === 'area' && to.kind === 'area') return planArea(from, to);
  if (from.kind === 'scatter' && to.kind === 'scatter') return planScatter(from, to);
  if (from.kind === 'box' && to.kind === 'box') return planBoxes(from, to);
  if (from.kind === 'violin' && to.kind === 'violin') return planViolins(from, to);
  return null;
}

/* ------------------------------------------------------------------ */
/* Bars                                                                */
/* ------------------------------------------------------------------ */

function stacksOf(marks: readonly BarMark[]): Map<string, BarMark[]> {
  const stacks = new Map<string, BarMark[]>();
  for (const mark of marks) {
    if (mark.stack == null) continue;
    const list = stacks.get(mark.stack);
    if (list) list.push(mark);
    else stacks.set(mark.stack, [mark]);
  }
  return stacks;
}

/** The highest segment below `mark` in its stack that satisfies `keep`. */
function lowerNeighbor(mark: BarMark, stacks: Map<string, BarMark[]>, keep: (m: BarMark) => boolean): BarMark | undefined {
  let best: BarMark | undefined;
  for (const other of stacks.get(mark.stack ?? '') ?? []) {
    if ((other.level ?? 0) >= (mark.level ?? 0) || !keep(other)) continue;
    if (!best || (other.level ?? 0) > (best.level ?? 0)) best = other;
  }
  return best;
}

/** Any other segment in `mark`'s stack that satisfies `keep` (to borrow its category geometry). */
function stackPeer(mark: BarMark, stacks: Map<string, BarMark[]>, keep: (m: BarMark) => boolean): BarMark | undefined {
  return (stacks.get(mark.stack ?? '') ?? []).find((other) => other !== mark && keep(other));
}

/**
 * Where an entering bar starts / an exiting bar ends: a zero-length, fully
 * transparent bar. A grouped bar collapses onto its own base; a stacked segment
 * collapses onto the outer edge of the nearest segment beneath it that exists
 * on the other side of the transition (or the baseline), so stacks close and
 * reopen without gaps.
 */
function collapsed(
  mark: BarMark,
  stacks: Map<string, BarMark[]>,
  counterpart: Map<string, BarMark>,
  baseline: number,
): BarMark {
  if (mark.stack == null) return { ...mark, end: mark.base, alpha: 0 };
  const persists = (m: BarMark): boolean => counterpart.has(m.key);
  const below = lowerNeighbor(mark, stacks, persists);
  const peer = below ?? stackPeer(mark, stacks, persists);
  const geometry = peer ? counterpart.get(peer.key)! : mark;
  const anchor = below ? counterpart.get(below.key)!.end : baseline;
  return { ...mark, catStart: geometry.catStart, catThick: geometry.catThick, base: anchor, end: anchor, alpha: 0 };
}

function barTrack(a: BarMark, b: BarMark, stage: BarStage = 'together'): Track<BarMark> {
  const color = colorTrack(a.color, b.color);
  return (t) => {
    const tv = stage === 'value-first' ? phase(t, 0, 0.6) : stage === 'category-first' ? phase(t, 0.4, 1) : t;
    const tc = stage === 'value-first' ? phase(t, 0.4, 1) : stage === 'category-first' ? phase(t, 0, 0.6) : t;
    return {
      ...b,
      catStart: lerp(a.catStart, b.catStart, tc),
      catThick: lerp(a.catThick, b.catThick, tc),
      base: lerp(a.base, b.base, tv),
      end: lerp(a.end, b.end, tv),
      color: color(t),
      alpha: lerp(a.alpha, b.alpha, t),
    };
  };
}

/**
 * How a bar morph sequences its two axes. Switching between grouped and stacked
 * layouts reads best as two moves (like d3's classic stacked-to-grouped
 * transition): stacking first lifts each bar to its stack slot and then widens
 * it; grouping first narrows bars into their slots and then drops them to the
 * baseline. Ordinary data changes move both axes together.
 */
type BarStage = 'together' | 'value-first' | 'category-first';

/** Smoothstepped sub-progress of `t` over [start, end]. */
function phase(t: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

function stageOf(from: BarGeometry, to: BarGeometry): BarStage {
  const stacked = (g: BarGeometry): boolean => g.marks.some((mark) => mark.stack != null);
  const was = stacked(from);
  const is = stacked(to);
  if (!was && is) return 'value-first';
  if (was && !is) return 'category-first';
  return 'together';
}

function planBars(from: BarGeometry, to: BarGeometry): GeometryMorph | null {
  if (from.horizontal !== to.horizontal) return null;
  if (from.marks.length > MORPH_LIMITS.bars || to.marks.length > MORPH_LIMITS.bars) return null;
  const fromByKey = new Map(from.marks.map((mark) => [mark.key, mark]));
  const toByKey = new Map(to.marks.map((mark) => [mark.key, mark]));
  const fromStacks = stacksOf(from.marks);
  const toStacks = stacksOf(to.marks);
  const stage = stageOf(from, to);
  const tracks: Track<BarMark>[] = [];
  // Exiting bars paint first so persisting marks slide over them.
  for (const mark of from.marks) {
    if (!toByKey.has(mark.key)) tracks.push(barTrack(mark, collapsed(mark, fromStacks, toByKey, to.baseline)));
  }
  for (const mark of to.marks) {
    const source = fromByKey.get(mark.key);
    tracks.push(source ? barTrack(source, mark, stage) : barTrack(collapsed(mark, toStacks, fromByKey, from.baseline), mark));
  }
  return {
    at: (t) => (t >= 1 ? to : { ...to, marks: tracks.map((track) => track(t)) }),
    ...(stage === 'together' ? {} : { durationScale: 1.7 }),
  };
}

/* ------------------------------------------------------------------ */
/* Lines & areas                                                       */
/* ------------------------------------------------------------------ */

/** Pair series across frames by key: exiting series first, then the target's paint order. */
function pairSeries<S extends { series: { key: string } }>(from: readonly S[], to: readonly S[]): Array<{ a?: S; b?: S }> {
  const fromByKey = new Map(from.map((s) => [s.series.key, s]));
  const toKeys = new Set(to.map((s) => s.series.key));
  const pairs: Array<{ a?: S; b?: S }> = [];
  for (const s of from) if (!toKeys.has(s.series.key)) pairs.push({ a: s });
  for (const s of to) pairs.push({ a: fromByKey.get(s.series.key), b: s });
  return pairs;
}

/** Index of the last vertex with x ≤ `x` in an x-sorted run (−1 when before the first). */
function bracket<T extends { x: number }>(points: readonly T[], x: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].x <= x) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Linearly sample an x-sorted polyline at `x`, holding the end values outside it. */
function sampleAt<T extends { x: number }>(points: readonly T[], x: number, read: (p: T) => number): number {
  const i = bracket(points, x);
  if (i < 0) return read(points[0]);
  if (i >= points.length - 1) return read(points[points.length - 1]);
  const p = points[i];
  const q = points[i + 1];
  const span = q.x - p.x;
  return span > 0 ? lerp(read(p), read(q), (x - p.x) / span) : read(q);
}

function vertexTotal(series: ReadonlyArray<{ points: readonly unknown[] }>): number {
  let n = 0;
  for (const s of series) n += s.points.length;
  return n;
}

/**
 * Vertex pairing for one persisting series. Matching vertices (same x key) move
 * between their positions; a new vertex starts on the outgoing polyline at its
 * own x, and a dropped vertex flattens onto the incoming polyline before it
 * disappears — so the path reshapes continuously rather than snapping.
 */
function vertexTracks<P extends { x: number; key?: string }>(
  fromPoints: readonly P[],
  toPoints: readonly P[],
  project: (onto: readonly P[], x: number, like: P) => P,
): { starts: P[]; exits: Array<{ a: P; b: P }> } {
  const fromFinite = fromPoints.filter(finite);
  const toFinite = toPoints.filter(finite);
  const fromByKey = new Map<string, P>();
  for (const p of fromFinite) if (p.key != null) fromByKey.set(p.key, p);
  const starts = toPoints.map((p) => {
    if (!finite(p)) return p;
    return (p.key != null ? fromByKey.get(p.key) : undefined) ?? (fromFinite.length ? project(fromFinite, p.x, p) : p);
  });
  // Exiting vertices only make sense on gap-free paths; with gaps they'd bridge breaks.
  const gapFree = fromFinite.length === fromPoints.length && toFinite.length === toPoints.length;
  const toKeys = new Set(toFinite.map((p) => p.key));
  const exits =
    gapFree && toFinite.length
      ? fromFinite.filter((p) => p.key == null || !toKeys.has(p.key)).map((a) => ({ a, b: project(toFinite, a.x, a) }))
      : [];
  return { starts, exits };
}

/** Selected stretches move to their new range; when the selection clears they stay lit while the rest returns. */
function spansTrack(from: readonly Span[], to: Span[]): Track<Span[]> {
  if (from.length !== to.length) return () => (to.length ? to : [...from]);
  return (t) => to.map(([x0, x1], i) => [lerp(from[i][0], x0, t), lerp(from[i][1], x1, t)]);
}

function projectLine(onto: readonly KeyedPoint[], x: number): KeyedPoint {
  return { x, y: sampleAt(onto, x, (p) => p.y) };
}

function lineSeriesTrack(a: SeriesPoints, b: SeriesPoints, geometry: LineGeometry): Track<SeriesPoints> {
  const { starts, exits } = vertexTracks(a.points, b.points, (onto, x) => projectLine(onto, x));
  const spans = spansTrack(a.spans, b.spans);
  return (t) => {
    let points: KeyedPoint[] = b.points.map((p, i) =>
      finite(p) ? { x: lerp(starts[i].x, p.x, t), y: lerp(starts[i].y, p.y, t), key: p.key } : p,
    );
    if (exits.length) {
      points = points
        .concat(exits.map(({ a: p, b: q }) => ({ x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t) })))
        .sort((p, q) => p.x - q.x);
    }
    return { ...b, points, markers: lineMarkers(geometry.markerMode, points), alpha: lerp(a.alpha, b.alpha, t), spans: spans(t) };
  };
}

function fadeTrack<S extends { alpha: number }>(s: S, from: number, to: number): Track<S> {
  return (t) => ({ ...s, alpha: lerp(from, to, t) });
}

/**
 * Series with at least one drawable vertex. A series that draws nothing (empty
 * or all-missing data) on one side of a transition takes part as entering or
 * leaving, so it fades or collapses in rather than snapping to its final shape.
 */
function drawable<S extends { points: ReadonlyArray<{ x: number; y?: number; y1?: number }> }>(series: readonly S[]): S[] {
  return series.filter((s) => s.points.some(finite));
}

function planLine(from: LineGeometry, to: LineGeometry): GeometryMorph | null {
  if (vertexTotal(from.series) > MORPH_LIMITS.vertices || vertexTotal(to.series) > MORPH_LIMITS.vertices) return null;
  const tracks = pairSeries(drawable(from.series), drawable(to.series)).map(({ a, b }): Track<SeriesPoints> => {
    if (a && b) return lineSeriesTrack(a, b, to);
    if (b) return fadeTrack(b, 0, b.alpha);
    return fadeTrack(a!, a!.alpha, 0);
  });
  return { at: (t) => (t >= 1 ? to : { ...to, series: tracks.map((track) => track(t)) }) };
}

function projectBand(onto: readonly KeyedAreaPoint[], x: number): KeyedAreaPoint {
  return { x, y0: sampleAt(onto, x, (p) => p.y0), y1: sampleAt(onto, x, (p) => p.y1) };
}

function bandTrack(a: BandPoints, b: BandPoints): Track<BandPoints> {
  const { starts, exits } = vertexTracks(a.points, b.points, (onto, x) => projectBand(onto, x));
  const spans = spansTrack(a.spans, b.spans);
  return (t) => {
    let points: KeyedAreaPoint[] = b.points.map((p, i) =>
      finite(p)
        ? { x: lerp(starts[i].x, p.x, t), y0: lerp(starts[i].y0, p.y0, t), y1: lerp(starts[i].y1, p.y1, t), key: p.key }
        : p,
    );
    if (exits.length) {
      points = points
        .concat(exits.map(({ a: p, b: q }) => ({ x: lerp(p.x, q.x, t), y0: lerp(p.y0, q.y0, t), y1: lerp(p.y1, q.y1, t) })))
        .sort((p, q) => p.x - q.x);
    }
    return { ...b, points, markers: areaMarkers(points), alpha: lerp(a.alpha, b.alpha, t), spans: spans(t) };
  };
}

/**
 * A stacked band entering or leaving collapses to zero thickness on the top
 * edge of the nearest band beneath it that exists on the other side of the
 * transition (or the baseline), so the stack opens and closes without gaps.
 */
function collapsedBand(
  band: BandPoints,
  order: readonly BandPoints[],
  counterpart: Map<string, BandPoints>,
  baseline: number,
): BandPoints {
  const index = order.indexOf(band);
  let below: BandPoints | undefined;
  for (let i = index - 1; i >= 0 && !below; i--) below = counterpart.get(order[i].series.key);
  const anchor = below?.points.filter(finite) ?? [];
  const points = band.points.map((p): KeyedAreaPoint => {
    if (!finite(p)) return p;
    const y = anchor.length ? sampleAt(anchor, p.x, (q) => q.y1) : baseline;
    return { x: p.x, y0: y, y1: y, key: p.key };
  });
  return { ...band, points };
}

function planArea(from: AreaGeometry, to: AreaGeometry): GeometryMorph | null {
  if (from.stacked !== to.stacked) return null;
  if (vertexTotal(from.bands) > MORPH_LIMITS.vertices || vertexTotal(to.bands) > MORPH_LIMITS.vertices) return null;
  const fromBands = drawable(from.bands);
  const toBands = drawable(to.bands);
  const fromByKey = new Map(fromBands.map((band) => [band.series.key, band]));
  const toByKey = new Map(toBands.map((band) => [band.series.key, band]));
  const tracks = pairSeries(fromBands, toBands).map(({ a, b }): Track<BandPoints> => {
    if (a && b) return bandTrack(a, b);
    if (!to.stacked) return b ? fadeTrack(b, 0, b.alpha) : fadeTrack(a!, a!.alpha, 0);
    if (b) return bandTrack(collapsedBand(b, toBands, fromByKey, from.baseline), b);
    return bandTrack(a!, collapsedBand(a!, fromBands, toByKey, to.baseline));
  });
  return { at: (t) => (t >= 1 ? to : { ...to, bands: tracks.map((track) => track(t)) }) };
}

/* ------------------------------------------------------------------ */
/* Scatter                                                             */
/* ------------------------------------------------------------------ */

/** Identity for a datum from its non-positional columns (used when row objects differ). */
function signature(row: Datum | undefined, positional: ReadonlySet<string>): string {
  if (!row || typeof row !== 'object') return '';
  const parts: string[] = [];
  for (const key of Object.keys(row).sort()) {
    if (positional.has(key)) continue;
    const value = row[key];
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) continue;
    parts.push(`${key}=${toKey(value)}`);
  }
  return parts.join('\u0002');
}

function pairPoints(from: ScatterGeometry, to: ScatterGeometry): Array<{ a?: ScatterPoint; b?: ScatterPoint }> {
  const byRow = new Map<Datum, ScatterPoint>();
  for (const p of from.points) if (p.row) byRow.set(p.row, p);
  const matched = new Set<ScatterPoint>();
  const pairs: Array<{ a?: ScatterPoint; b?: ScatterPoint }> = [];
  const unmatched: ScatterPoint[] = [];
  for (const b of to.points) {
    const a = b.row ? byRow.get(b.row) : undefined;
    if (a && !matched.has(a) && a.seriesKey === b.seriesKey) {
      matched.add(a);
      pairs.push({ a, b });
    } else unmatched.push(b);
  }
  // New row objects (a fresh update) still pair by series + non-positional
  // columns, falling back to order of appearance within the series.
  const positional = new Set([to.fields.x, to.fields.y, ...(to.fields.size ? [to.fields.size] : [])]);
  const pool = new Map<string, ScatterPoint[]>();
  for (const a of from.points) {
    if (matched.has(a)) continue;
    const key = `${a.seriesKey}\u0001${signature(a.row, positional)}`;
    const list = pool.get(key);
    if (list) list.push(a);
    else pool.set(key, [a]);
  }
  for (const b of unmatched) {
    const a = pool.get(`${b.seriesKey}\u0001${signature(b.row, positional)}`)?.shift();
    if (a) matched.add(a);
    pairs.push({ a, b });
  }
  const exits = from.points.filter((a) => !matched.has(a)).map((a) => ({ a }));
  return [...exits, ...pairs];
}

function pointTrack(a: ScatterPoint | undefined, b: ScatterPoint | undefined): Track<ScatterPoint> {
  if (a && b) {
    const color = colorTrack(a.color, b.color);
    return (t) => ({
      ...b,
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      r: lerp(a.r, b.r, t),
      color: color(t),
      alpha: lerp(a.alpha, b.alpha, t),
    });
  }
  // Entering points grow out of their position; exiting points shrink away.
  if (b) return (t) => ({ ...b, r: b.r * t, alpha: b.alpha * t });
  return (t) => ({ ...a!, r: a!.r * (1 - t), alpha: a!.alpha * (1 - t) });
}

function planScatter(from: ScatterGeometry, to: ScatterGeometry): GeometryMorph | null {
  if (from.points.length > MORPH_LIMITS.points || to.points.length > MORPH_LIMITS.points) return null;
  const tracks = pairPoints(from, to).map(({ a, b }) => pointTrack(a, b));
  return { at: (t) => (t >= 1 ? to : { ...to, points: tracks.map((track) => track(t)) }) };
}

/* ------------------------------------------------------------------ */
/* Boxes                                                               */
/* ------------------------------------------------------------------ */

/** A box folded flat onto its median line, invisible — where boxes enter from and exit to. */
function flatBox(mark: BoxMark): BoxMark {
  const y = mark.yMed;
  return { ...mark, yQ1: y, yQ3: y, yLo: y, yHi: y, outliers: mark.outliers.map(() => y), alpha: 0 };
}

/** The whisker end nearer to `y` — where an outlier with no counterpart emerges or retracts. */
function whiskerEnd(mark: BoxMark, y: number): number {
  return Math.abs(y - mark.yHi) <= Math.abs(y - mark.yLo) ? mark.yHi : mark.yLo;
}

function boxTrack(a: BoxMark, b: BoxMark): Track<BoxMark> {
  const color = colorTrack(a.color, b.color);
  const count = Math.max(a.outliers.length, b.outliers.length);
  const from: number[] = [];
  const to: number[] = [];
  for (let i = 0; i < count; i++) {
    const ya = a.outliers[i];
    const yb = b.outliers[i];
    from.push(ya ?? whiskerEnd(a, yb));
    to.push(yb ?? whiskerEnd(b, ya));
  }
  return (t) => ({
    ...b,
    color: color(t),
    cx: lerp(a.cx, b.cx, t),
    boxW: lerp(a.boxW, b.boxW, t),
    yQ1: lerp(a.yQ1, b.yQ1, t),
    yQ3: lerp(a.yQ3, b.yQ3, t),
    yMed: lerp(a.yMed, b.yMed, t),
    yLo: lerp(a.yLo, b.yLo, t),
    yHi: lerp(a.yHi, b.yHi, t),
    outliers: from.map((y, i) => lerp(y, to[i], t)),
    alpha: lerp(a.alpha, b.alpha, t),
  });
}

/**
 * Boxes keyed by category (and series) glide and reshape — quartiles, whiskers
 * and median travel to their new levels, outliers slide along (extra ones
 * emerge from / retract into the nearer whisker), new boxes unfold from their
 * median and removed ones fold flat.
 */
function planBoxes(from: BoxGeometry, to: BoxGeometry): GeometryMorph | null {
  if (from.marks.length > MORPH_LIMITS.bars || to.marks.length > MORPH_LIMITS.bars) return null;
  const before = new Map(from.marks.map((mark) => [mark.key, mark]));
  const kept = new Set(to.marks.map((mark) => mark.key));
  const tracks = [
    ...from.marks.filter((mark) => !kept.has(mark.key)).map((mark) => boxTrack(mark, flatBox(mark))),
    ...to.marks.map((mark) => boxTrack(before.get(mark.key) ?? flatBox(mark), mark)),
  ];
  return { at: (t) => (t >= 1 ? to : { ...to, marks: tracks.map((track) => track(t)) }) };
}

/* ------------------------------------------------------------------ */
/* Violins                                                             */
/* ------------------------------------------------------------------ */

/** A violin folded onto its spine, invisible — where violins unfold from and collapse to. */
function foldedViolin(mark: ViolinMark): ViolinMark {
  return { ...mark, profile: mark.profile.map(() => 0), boxW: 0, points: [], alpha: 0 };
}

/** `profile` read at `count` evenly spaced levels, so two violins can morph sample by sample. */
function resampled(profile: readonly number[], count: number): number[] {
  const scale = (profile.length - 1) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_, k) => {
    const i = Math.min(profile.length - 2, Math.floor(k * scale));
    return lerp(profile[i], profile[i + 1], k * scale - i);
  });
}

function violinTrack(a: ViolinMark, b: ViolinMark): Track<ViolinMark> {
  const color = colorTrack(a.color, b.color);
  // Enough samples for the finer of the two; the last frame is the target itself.
  const count = Math.max(a.profile.length, b.profile.length, 3);
  const from = resampled(a.profile, count);
  const to = resampled(b.profile, count);
  const levels = ['cx', 'top', 'bottom', 'yQ1', 'yMed', 'yQ3', 'yLo', 'yHi', 'boxW', 'alpha'] as const;
  return (t) => {
    const mark: ViolinMark = { ...b, color: color(t), profile: from.map((w, i) => lerp(w, to[i], t)), pointAlpha: t };
    for (const key of levels) mark[key] = lerp(a[key], b[key], t);
    return mark;
  };
}

/**
 * Violins keyed by category (and series) reshape in place: their outline, span
 * and quartiles travel to the new distribution, new violins unfold from their
 * spine and removed ones fold back onto it.
 */
function planViolins(from: ViolinGeometry, to: ViolinGeometry): GeometryMorph | null {
  if (from.marks.length > MORPH_LIMITS.bars || to.marks.length > MORPH_LIMITS.bars) return null;
  const before = new Map(from.marks.map((mark) => [mark.key, mark]));
  const kept = new Set(to.marks.map((mark) => mark.key));
  const tracks = [
    ...from.marks.filter((mark) => !kept.has(mark.key)).map((mark) => violinTrack(mark, foldedViolin(mark))),
    ...to.marks.map((mark) => violinTrack(before.get(mark.key) ?? foldedViolin(mark), mark)),
  ];
  return { at: (t) => (t >= 1 ? to : { ...to, marks: tracks.map((track) => track(t)) }) };
}
