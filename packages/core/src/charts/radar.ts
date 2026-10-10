/**
 * Radar (spider) renderer.
 *
 * A custom renderer that owns its polar layout: spokes radiate clockwise from
 * 12 o'clock, concentric rings mark the shared radial scale, and every series
 * is a closed polygon — a translucent wash under a crisp outline with vertex
 * markers. Category labels sit outside the rim, aligned by angle; the radius
 * adapts so they (and the legend) fit, and labels that would still collide are
 * thinned and disclosed. A missing value breaks the outline at its spoke (and
 * drops that series' wash) rather than being drawn as zero.
 *
 * Updates morph in polar space: each vertex travels along its angle and radius,
 * so polygons never cut corners while spokes are added, removed or re-spaced.
 */

import type { Surface } from '../render/surface';
import type { Point, Rect, Size } from '../types';
import type { ChartSpec, LegendPosition, RadarSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Emphasis, Hover, HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintFocusVeil } from '../interaction/veil';
import { RoughPen } from '../rough';
import { computeFrame, NO_PADDING } from '../layout';
import { fontString, measureText } from '../render/text';
import { withAlpha } from '../color';
import { staggerProgress } from '../animation/stagger';
import { buildRadarModel, formatRadarValue, radarFraction, type RadarModel, type RadarSeries } from '../runtime/radar';
import type { RenderContext } from './index';
import { addOverlayText, drawCategoricalLegend, drawTitleBlock, type LegendEntry } from './chrome';
import { drawNoData } from './noData';
import { lerp, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

const TAU = Math.PI * 2;
/** How far (as |sin θ|) a label's alignment eases from centered to hugging its spoke. */
const ALIGN_SPREAD = 0.3;
/** Pointer reach (px) beyond the rim that still hovers the radar. */
const HOVER_REACH = 14;
/** Tooltip rows before the rest collapse into a "+N more" line. */
const MAX_TOOLTIP_ROWS = 12;

/** A vertex as drawn: polar coordinates around its series' center, keyed by spoke. */
interface RadarVertex {
  key: string;
  angle: number;
  /** Distance from the center in px. */
  r: number;
  /** 1 where the series has a value at this spoke, 0 where it is missing (fractional mid-morph). */
  present: number;
  /** Marker visibility: every vertex with `points`, otherwise isolated or highlighted ones. */
  mark: number;
  /** Highlight alpha of the vertex marker. */
  emph: number;
}

/** A series polygon as drawn, keyed by series so an update carries it to its new shape. */
interface RadarShape {
  key: string;
  color: string;
  cx: number;
  cy: number;
  stroke: number;
  markerR: number;
  /** Opacity of the translucent wash (0 when off). */
  fill: number;
  /** Highlight alpha of the outline and wash. */
  emph: number;
  /** Fade for series arriving or leaving mid-morph. */
  alpha: number;
  /** Vertices clockwise from 12 o'clock. */
  vertices: RadarVertex[];
}

interface PlacedLabel {
  index: number;
  box: Rect;
  align: 'left' | 'center' | 'right';
}

interface RadarLayout {
  cx: number;
  cy: number;
  R: number;
  angles: number[];
  stroke: number;
  markerR: number;
  labels: PlacedLabel[];
  /** Category labels not drawn, and why. */
  hidden: number;
  hiddenReason: 'collision' | 'space';
}

interface LabelMetrics {
  size: number;
  lineH: number;
  /** Untruncated width of every category label. */
  full: number[];
}

const norm = (angle: number): number => ((angle % TAU) + TAU) % TAU;
/** Clockwise angular distance from `from` to `to`, in [0, 2π). */
const cw = (from: number, to: number): number => norm(to - from);
const dir = (angle: number): Point => ({ x: Math.sin(angle), y: -Math.cos(angle) });
const clamp = (v: number, lo: number, hi: number): number => (hi < lo ? lo : Math.max(lo, Math.min(hi, v)));
const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;

/** Interpolate an angle along the shorter way round. */
function lerpAngle(a: number, b: number, t: number): number {
  const d = norm(b - a + Math.PI) - Math.PI;
  return a + d * t;
}

function vertexAt(shape: Pick<RadarShape, 'cx' | 'cy'>, v: Pick<RadarVertex, 'angle' | 'r'>): Point {
  return { x: shape.cx + v.r * Math.sin(v.angle), y: shape.cy - v.r * Math.cos(v.angle) };
}

/** Outline stroke and marker size for a radius: ~2px lines and ~3.5px dots on a typical card. */
function strokeFor(R: number): number {
  return clamp(1.25 + R / 160, 1.5, 2.75);
}

function markerFor(R: number, spokes: number): number {
  const spacing = (TAU * R) / Math.max(3, spokes);
  return clamp(Math.min(1.5 + R / 50, spacing * 0.22), 2, 4.5);
}

/** Wash opacity: soft enough that overlapping polygons stay readable. */
function washFor(seriesCount: number): number {
  if (seriesCount <= 1) return 0.24;
  if (seriesCount === 2) return 0.2;
  if (seriesCount === 3) return 0.16;
  return Math.max(0.08, 0.5 / seriesCount);
}

// --- Label layout -------------------------------------------------------

/**
 * A category label box (relative to the center) for a spoke at `u`: it hugs
 * the spoke end on the left/right, centers at the top/bottom, and is pushed out
 * until no corner reaches inside `R + clear`.
 */
function labelBox(u: Point, w: number, h: number, R: number, gap: number, clear: number): Rect {
  const s = clamp(u.x / ALIGN_SPREAD, -1, 1);
  let x = (R + gap) * u.x - w / 2 + (s * w) / 2;
  let y = (R + gap) * u.y + (u.y * h) / 2 - h / 2;
  for (let pass = 0; pass < 4; pass++) {
    const nx = clamp(0, x, x + w);
    const ny = clamp(0, y, y + h);
    const deficit = R + clear - Math.hypot(nx, ny);
    if (deficit <= 0.01) break;
    x += u.x * deficit;
    y += u.y * deficit;
  }
  return { x, y, width: w, height: h };
}

function labelAlign(u: Point): PlacedLabel['align'] {
  const s = u.x / ALIGN_SPREAD;
  return s >= 0.5 ? 'left' : s <= -0.5 ? 'right' : 'center';
}

function overlaps(a: Rect, b: Rect, pad: number): boolean {
  return a.x < b.x + b.width + pad && b.x < a.x + a.width + pad && a.y < b.y + b.height + pad && b.y < a.y + a.height + pad;
}

interface FitInput {
  content: Rect;
  dirs: Point[];
  shown: number[];
  widths: number[];
  lineH: number;
  spokes: number;
}

function gapFor(R: number, spokes: number): number {
  return markerFor(R, spokes) + 4;
}

/** Bounding box of the radar disc plus its labels at radius R (center at the origin). */
function extentsAt(input: FitInput, R: number): Rect {
  const pad = markerFor(R, input.spokes) + 1;
  let left = -R - pad;
  let right = R + pad;
  let top = -R - pad;
  let bottom = R + pad;
  const gap = gapFor(R, input.spokes);
  input.shown.forEach((index, k) => {
    const box = labelBox(input.dirs[index], input.widths[k], input.lineH, R, gap, gap - 2);
    left = Math.min(left, box.x);
    right = Math.max(right, box.x + box.width);
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
  });
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The largest radius whose disc and labels fit the content (null when even a dot won't). */
function fitRadius(input: FitInput): { R: number; cx: number; cy: number } | null {
  const { content } = input;
  const fits = (R: number): boolean => {
    const ext = extentsAt(input, R);
    return ext.width <= content.width + 0.01 && ext.height <= content.height + 0.01;
  };
  const hi = Math.max(0, Math.min(content.width, content.height) / 2);
  if (!fits(0)) return null;
  let lo = 0;
  let up = hi;
  if (fits(hi)) lo = hi;
  else {
    for (let i = 0; i < 26; i++) {
      const mid = (lo + up) / 2;
      if (fits(mid)) lo = mid;
      else up = mid;
    }
  }
  const R = Math.floor(lo * 4) / 4;
  const ext = extentsAt(input, R);
  return {
    R,
    cx: content.x - ext.x + (content.width - ext.width) / 2,
    cy: content.y - ext.y + (content.height - ext.height) / 2,
  };
}

function insideContent(box: Rect, content: Rect): boolean {
  return box.x >= content.x - 0.01 && box.y >= content.y - 0.01 &&
    box.x + box.width <= content.x + content.width + 0.01 && box.y + box.height <= content.y + content.height + 0.01;
}

/**
 * Place the shown labels at the fitted radius: keep them greedily from 12
 * o'clock round (a label that would collide with one already kept is
 * dropped), then widen each kept label from its fitted width toward its full
 * text while it stays inside the content and clear of its neighbours.
 */
function placeLabels(input: FitInput, fit: { R: number; cx: number; cy: number }, full: number[]): PlacedLabel[] {
  const gap = gapFor(fit.R, input.spokes);
  const boxAt = (index: number, w: number): Rect => {
    const box = labelBox(input.dirs[index], w, input.lineH, fit.R, gap, gap - 2);
    return { ...box, x: box.x + fit.cx, y: box.y + fit.cy };
  };
  const kept: Array<{ index: number; width: number; box: Rect }> = [];
  input.shown.forEach((index, k) => {
    const box = boxAt(index, input.widths[k]);
    if (!kept.some((other) => overlaps(box, other.box, 2))) kept.push({ index, width: input.widths[k], box });
  });
  kept.forEach((item, k) => {
    const target = full[item.index];
    if (item.width >= target) return;
    const ok = (w: number): boolean => {
      const box = boxAt(item.index, w);
      return insideContent(box, input.content) && kept.every((other, j) => j === k || !overlaps(box, other.box, 2));
    };
    if (ok(target)) {
      item.box = boxAt(item.index, target);
      return;
    }
    let lo = item.width;
    let hi = target;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    item.box = boxAt(item.index, Math.floor(lo));
  });
  return kept.map((item) => ({ index: item.index, box: item.box, align: labelAlign(input.dirs[item.index]) }));
}

/**
 * Fit the radius and category labels: every label (shortened if need be) on
 * a comfortable disc, dropping only the labels that would collide; when even
 * that leaves too small a disc, every 2nd, 3rd… label competes for the room.
 * With no room at all the radar is drawn unlabeled. Labels never overlap.
 */
function layoutRadar(model: RadarModel, content: Rect, metrics: LabelMetrics): RadarLayout {
  const n = model.spokes.length;
  const angles = model.spokes.map((_, i) => (TAU * i) / n);
  const dirs = angles.map(dir);
  const short = Math.min(content.width, content.height);
  const minR = Math.min(short / 2, Math.max(14, short * 0.2));
  const minCap = Math.max(24, metrics.size * 2.6);
  const comfortable = Math.max(minCap, Math.min(content.width * 0.3, 220));
  const attempt = (shown: number[]) => {
    for (const cap of [comfortable, minCap]) {
      const widths = shown.map((i) => Math.min(metrics.full[i], cap));
      const input: FitInput = { content, dirs, shown, widths, lineH: metrics.lineH, spokes: n };
      const fit = fitRadius(input);
      if (fit && fit.R >= minR) return { input, fit, cap };
    }
    return null;
  };
  for (let stride = 1; stride <= n; stride++) {
    const shown = angles.map((_, i) => i).filter((i) => i % stride === 0);
    const sized = attempt(shown);
    if (!sized) continue;
    let fit = sized.fit;
    let labels = placeLabels(sized.input, fit, metrics.full);
    if (labels.length < shown.length) {
      // Dropped labels no longer need room: refit the disc to the ones kept.
      const kept = labels.map((l) => l.index);
      const widths = kept.map((i) => Math.min(metrics.full[i], sized.cap));
      const input: FitInput = { content, dirs, shown: kept, widths, lineH: metrics.lineH, spokes: n };
      const refit = fitRadius(input);
      const relabeled = refit && refit.R > fit.R ? placeLabels(input, refit, metrics.full) : null;
      if (refit && relabeled && relabeled.length === kept.length) {
        fit = refit;
        labels = relabeled;
      }
    }
    return {
      ...fit, angles, labels, stroke: strokeFor(fit.R), markerR: markerFor(fit.R, n),
      hidden: n - labels.length, hiddenReason: stride > 1 ? 'space' : 'collision',
    };
  }
  const bare = fitRadius({ content, dirs, shown: [], widths: [], lineH: metrics.lineH, spokes: n });
  const R = bare?.R ?? 0;
  return {
    cx: bare?.cx ?? content.x + content.width / 2,
    cy: bare?.cy ?? content.y + content.height / 2,
    R, angles, labels: [], stroke: strokeFor(R), markerR: markerFor(R, n), hidden: n, hiddenReason: 'space',
  };
}

// --- Marks --------------------------------------------------------------

/** Per-series and per-vertex highlight alphas; a partial match keeps its matching vertices vivid. */
function emphasisOf(emphasis: Emphasis | null, series: RadarSeries): { series: number; vertices: number[]; partial: boolean } {
  if (!emphasis) return { series: 1, vertices: series.rows.map(() => 1), partial: false };
  const matches = series.rows.map((row) => (row ? emphasis.match(row) : false));
  const matched = matches.filter(Boolean).length;
  if (matched === 0) return { series: emphasis.dim, vertices: series.rows.map(() => emphasis.dim), partial: false };
  if (matched === series.observed) return { series: 1, vertices: series.rows.map(() => 1), partial: false };
  return { series: emphasis.dim, vertices: matches.map((m) => (m ? 1 : emphasis.dim)), partial: true };
}

function radarShapes(model: RadarModel, layout: RadarLayout, emphasis: Emphasis | null, tokens: ThemeTokens): RadarShape[] {
  const n = model.spokes.length;
  // Dim tints over a dark backdrop read muddy, so dark themes keep the wash lighter.
  const wash = model.fill && n >= 3 ? washFor(model.series.length) * (tokens.dark ? 0.75 : 1) : 0;
  return model.series.map((series) => {
    const emph = emphasisOf(emphasis, series);
    const present = series.values.map((v) => Number.isFinite(v));
    return {
      key: series.key,
      color: series.color,
      cx: layout.cx,
      cy: layout.cy,
      stroke: layout.stroke,
      markerR: layout.markerR,
      fill: wash,
      emph: emph.series,
      alpha: 1,
      vertices: series.values.map((value, i) => {
        const isolated = n === 1 || (!present[(i + n - 1) % n] && !present[(i + 1) % n]);
        const highlighted = emph.partial && emph.vertices[i] === 1;
        return {
          key: model.spokes[i].key,
          angle: layout.angles[i],
          r: present[i] ? radarFraction(value, model.domain) * layout.R : 0,
          present: present[i] ? 1 : 0,
          mark: present[i] && (model.points || isolated || highlighted) ? 1 : 0,
          emph: emph.vertices[i],
        };
      }),
    };
  });
}

/** `shape` scaled toward its center by `k`, at `alpha`. */
function grown(shape: RadarShape, k: number, alpha: number, markK = 1): RadarShape {
  return { ...shape, alpha, vertices: shape.vertices.map((v) => ({ ...v, r: v.r * k, mark: v.mark * markK })) };
}

/** Where a ray from the center at `angle` crosses `shape`'s outline (radius + edge presence). */
function outlineAt(shape: RadarShape, angle: number): { angle: number; r: number; present: number } {
  const vs = shape.vertices;
  const n = vs.length;
  if (n < 2) return { angle, r: 0, present: 0 };
  const d = dir(angle);
  for (let i = 0; i < n; i++) {
    const u = vs[i];
    const w = vs[(i + 1) % n];
    const span = cw(u.angle, w.angle) || TAU;
    const along = cw(u.angle, angle);
    if (along > span) continue;
    const a = { x: u.r * Math.sin(u.angle), y: -u.r * Math.cos(u.angle) };
    const b = { x: w.r * Math.sin(w.angle), y: -w.r * Math.cos(w.angle) };
    const e = { x: b.x - a.x, y: b.y - a.y };
    const denom = cross(d, e);
    const r = Math.abs(denom) < 1e-9 ? lerp(u.r, w.r, span > 0 ? along / span : 0) : cross(a, e) / denom;
    return { angle, r: clamp(Number.isFinite(r) ? r : 0, 0, Math.max(u.r, w.r)), present: Math.min(u.present, w.present) };
  }
  return { angle, r: 0, present: 0 };
}

/**
 * Where a vertex that only one frame has sits in the other: between its
 * nearest shared neighbours, on that frame's outline — so a spoke that is
 * added or removed rises out of (or settles into) the polygon edge instead of
 * popping. With no shared neighbour it grows from (or collapses to) the center.
 */
function anchorIn(other: RadarShape, own: RadarShape, v: RadarVertex, otherKeys: ReadonlySet<string>): { angle: number; r: number; present: number } {
  const order = own.vertices;
  const n = order.length;
  const i = order.findIndex((u) => u.key === v.key);
  let prev: RadarVertex | undefined;
  let next: RadarVertex | undefined;
  for (let s = 1; s < n && !prev; s++) if (otherKeys.has(order[(i - s + n) % n].key)) prev = order[(i - s + n) % n];
  for (let s = 1; s < n && !next; s++) if (otherKeys.has(order[(i + s) % n].key)) next = order[(i + s) % n];
  const op = prev && other.vertices.find((u) => u.key === prev!.key);
  const on = next && other.vertices.find((u) => u.key === next!.key);
  if (i < 0 || !prev || !next || !op || !on) return { angle: v.angle, r: 0, present: 0 };
  const span = prev === next ? TAU : cw(prev.angle, next.angle);
  const f = span > 0 ? cw(prev.angle, v.angle) / span : 0.5;
  const otherSpan = prev === next ? TAU : cw(op.angle, on.angle);
  return outlineAt(other, op.angle + f * otherSpan);
}

function morphVertices(a: RadarShape, b: RadarShape, t: number): RadarVertex[] {
  const fromKeys = new Set(a.vertices.map((v) => v.key));
  const toKeys = new Set(b.vertices.map((v) => v.key));
  const { items, exits } = morphKeyed(a.vertices, b.vertices, t, {
    lerp: (va, vb, k) => ({
      key: vb.key,
      angle: lerpAngle(va.angle, vb.angle, k),
      r: lerp(va.r, vb.r, k),
      present: lerp(va.present, vb.present, k),
      mark: lerp(va.mark, vb.mark, k),
      emph: lerp(va.emph, vb.emph, k),
    }),
    enter: (vb, k) => {
      const from = anchorIn(a, b, vb, fromKeys);
      return { ...vb, angle: lerpAngle(from.angle, vb.angle, k), r: lerp(from.r, vb.r, k), present: lerp(from.present, vb.present, k), mark: vb.mark * k };
    },
    exit: (va, k) => {
      const to = anchorIn(b, a, va, toKeys);
      return { ...va, angle: lerpAngle(va.angle, to.angle, k), r: lerp(va.r, to.r, k), present: lerp(va.present, to.present, k), mark: va.mark * (1 - k) };
    },
  });
  return exits.length || items.some((v, i) => i > 0 && norm(v.angle) < norm(items[i - 1].angle))
    ? [...items, ...exits].sort((p, q) => norm(p.angle) - norm(q.angle))
    : items;
}

const RADAR_MORPH: MorphPlan<RadarShape> = {
  lerp: (a, b, t) => ({
    ...b,
    color: mixColor(a.color, b.color, t),
    cx: lerp(a.cx, b.cx, t),
    cy: lerp(a.cy, b.cy, t),
    stroke: lerp(a.stroke, b.stroke, t),
    markerR: lerp(a.markerR, b.markerR, t),
    fill: lerp(a.fill, b.fill, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
    vertices: morphVertices(a, b, t),
  }),
  enter: (b, t) => grown(b, t, b.alpha * t),
  exit: (a, t) => grown(a, 1 - t, a.alpha * (1 - t)),
};

// --- Painting -----------------------------------------------------------

interface Edge {
  a: Point;
  b: Point;
  alpha: number;
}

interface Outline {
  /** Solid polylines (closed when `closed`). */
  runs: Point[][];
  closed: boolean;
  /** Edges touching a vertex that is fading in or out. */
  faded: Edge[];
}

/** Solid runs between present vertices; the outline breaks at missing spokes. */
function outlineOf(shape: RadarShape): Outline {
  const vs = shape.vertices;
  const n = vs.length;
  const pts = vs.map((v) => vertexAt(shape, v));
  const solid = (v: RadarVertex): boolean => v.present >= 0.999;
  if (n >= 3 && vs.every(solid)) return { runs: [pts], closed: true, faded: [] };
  const edges = n >= 3 ? n : n === 2 ? 1 : 0;
  const runs: Point[][] = [];
  const faded: Edge[] = [];
  // Start the walk just after a non-solid vertex so wrapped runs stay whole.
  const start = Math.max(0, vs.findIndex((v) => !solid(v)));
  let run: Point[] = [];
  for (let k = 0; k < edges; k++) {
    const i = (start + k) % n;
    const j = (i + 1) % n;
    const alpha = Math.min(vs[i].present, vs[j].present);
    if (solid(vs[i]) && solid(vs[j])) {
      if (run.length === 0) run.push(pts[i]);
      run.push(pts[j]);
      continue;
    }
    if (run.length > 1) runs.push(run);
    run = [];
    if (alpha > 0.001) faded.push({ a: pts[i], b: pts[j], alpha });
  }
  if (run.length > 1) runs.push(run);
  return { runs, closed: false, faded };
}

function tracePolygon(ctx: CanvasRenderingContext2D, pts: readonly Point[]): void {
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

interface PaintStyle {
  ring: string;
  pen: RoughPen | null;
}

/** The translucent wash, drawn only while every vertex is present. */
function paintWash(ctx: CanvasRenderingContext2D, shape: RadarShape, style: PaintStyle, alpha: number): void {
  const presence = shape.vertices.reduce((m, v) => Math.min(m, v.present), 1);
  const opacity = shape.fill * presence;
  if (shape.vertices.length < 3 || !(opacity > 0.001) || !(alpha > 0)) return;
  const pts = shape.vertices.map((v) => vertexAt(shape, v));
  ctx.save();
  ctx.globalAlpha = alpha;
  if (style.pen) {
    style.pen.polygon(pts, { fill: shape.color, fillAlpha: Math.min(1, opacity * 2.6) });
  } else {
    // Deepen the wash toward the polygon's own edge: overlapping centers stay
    // clear while each outline keeps a confident body of color.
    const reach = shape.vertices.reduce((m, v) => Math.max(m, v.r), 0);
    let paint: string | CanvasGradient = withAlpha(shape.color, opacity);
    if (reach >= 2) {
      const gradient = ctx.createRadialGradient(shape.cx, shape.cy, 0, shape.cx, shape.cy, reach);
      gradient.addColorStop(0, withAlpha(shape.color, opacity * 0.45));
      gradient.addColorStop(1, withAlpha(shape.color, Math.min(1, opacity * 1.4)));
      paint = gradient;
    }
    ctx.beginPath();
    tracePolygon(ctx, pts);
    ctx.fillStyle = paint;
    ctx.fill();
  }
  ctx.restore();
}

function paintOutline(ctx: CanvasRenderingContext2D, shape: RadarShape, style: PaintStyle, alpha: number, boost = 0): Outline {
  const outline = outlineOf(shape);
  if (!(alpha > 0)) return outline;
  const width = shape.stroke + boost;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = shape.color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const run of outline.runs) {
    if (style.pen) {
      if (outline.closed) style.pen.polygon(run, { stroke: shape.color, strokeWidth: width });
      else style.pen.polyline(run, { stroke: shape.color, strokeWidth: width });
      continue;
    }
    ctx.beginPath();
    if (outline.closed) tracePolygon(ctx, run);
    else {
      ctx.moveTo(run[0].x, run[0].y);
      for (let i = 1; i < run.length; i++) ctx.lineTo(run[i].x, run[i].y);
    }
    ctx.stroke();
  }
  for (const edge of outline.faded) {
    ctx.globalAlpha = alpha * edge.alpha;
    ctx.beginPath();
    ctx.moveTo(edge.a.x, edge.a.y);
    ctx.lineTo(edge.b.x, edge.b.y);
    ctx.stroke();
  }
  ctx.restore();
  return outline;
}

/**
 * Vertex markers: a series-colored dot inside a background ring that separates
 * it from the lines. A marker carries its vertex's own highlight, so a partial
 * selection keeps the matching vertices vivid on a receded outline.
 */
function paintMarkers(ctx: CanvasRenderingContext2D, shape: RadarShape, style: PaintStyle, fade: number): Array<Point & { alpha: number }> {
  const drawn: Array<Point & { alpha: number }> = [];
  const r = shape.markerR;
  for (const v of shape.vertices) {
    const a = Math.min(1, fade * v.present * v.mark * v.emph);
    if (!(a > 0.001)) continue;
    const p = vertexAt(shape, v);
    drawn.push({ ...p, alpha: a });
    ctx.save();
    ctx.globalAlpha = a;
    if (style.pen) {
      style.pen.circle(p.x, p.y, r, { fill: shape.color, stroke: style.ring });
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fillStyle = shape.color;
      ctx.fill();
      ctx.lineWidth = markerRing(r);
      ctx.strokeStyle = style.ring;
      ctx.stroke();
    }
    ctx.restore();
  }
  return drawn;
}

function boundsOf(points: readonly Point[], pad: number): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0 - pad, y: y0 - pad, width: x1 - x0 + pad * 2, height: y1 - y0 + pad * 2 };
}

/**
 * Paint every series in layers — washes, then outlines, then markers — so no
 * wash ever tints another series' line. Records the logical marks: a closed
 * polygon (one area region, or one closed run without a wash), each open run
 * between missing spokes, and each vertex marker.
 */
function paintShapes(surface: Surface, shapes: readonly RadarShape[], style: PaintStyle): void {
  const ctx = surface.marks.ctx;
  const alphaOf = (s: RadarShape): number => s.emph * s.alpha;
  for (const shape of shapes) paintWash(ctx, shape, style, alphaOf(shape));
  const outlines = shapes.map((shape) => paintOutline(ctx, shape, style, alphaOf(shape)));
  const markers = shapes.map((shape) => paintMarkers(ctx, shape, style, shape.alpha));
  const evidence = surface.evidence;
  if (!evidence) return;
  shapes.forEach((shape, i) => {
    const alpha = alphaOf(shape);
    const outline = outlines[i];
    for (const run of outline.runs) {
      const box = boundsOf(run, shape.stroke / 2);
      const kind = outline.closed && shape.fill > 0 ? 'area-region' : 'line-run';
      evidence.mark(kind, box.x, box.y, box.width, box.height, shape.color, alpha, undefined, 1, undefined, alpha < 1);
      evidence.segments(outline.closed ? run.length : run.length - 1);
    }
    const r = shape.markerR;
    for (const p of markers[i]) {
      evidence.mark('point', p.x - r, p.y - r, r * 2, r * 2, shape.color, p.alpha, undefined, 1, undefined, p.alpha < 1);
    }
  });
}

// --- Grid ---------------------------------------------------------------

function ringPath(ctx: CanvasRenderingContext2D, layout: RadarLayout, r: number, polygon: boolean): void {
  if (!polygon) {
    ctx.moveTo(layout.cx + r, layout.cy);
    ctx.arc(layout.cx, layout.cy, r, 0, TAU);
    return;
  }
  layout.angles.forEach((angle, i) => {
    const x = layout.cx + r * Math.sin(angle);
    const y = layout.cy - r * Math.cos(angle);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

function ringPoints(layout: RadarLayout, r: number): Point[] {
  return layout.angles.map((angle) => ({ x: layout.cx + r * Math.sin(angle), y: layout.cy - r * Math.cos(angle) }));
}

/**
 * Rings (polygons through the spokes, or circles), soft alternating bands,
 * and spokes. A ring at zero is drawn in the axis tone when the scale spans it.
 */
function paintGrid(surface: Surface, model: RadarModel, layout: RadarLayout, tokens: ThemeTokens, pen: RoughPen | null): void {
  const ctx = surface.marks.ctx;
  const { R, cx, cy } = layout;
  if (!(R > 0)) return;
  const polygon = model.grid === 'polygon' && layout.angles.length >= 3;
  const radii = model.ringValues.map((_, i) => (R * (i + 1)) / model.levels);
  const [min, max] = model.domain;
  const zero = min < 0 && max > 0 ? radarFraction(0, model.domain) * R : null;
  ctx.save();
  if (!pen) {
    // Alternate bands from the rim inward: a whisper of ink that gives the rings depth.
    ctx.fillStyle = withAlpha(tokens.color.text, tokens.dark ? 0.028 : 0.022);
    for (let i = radii.length - 1; i >= 0; i -= 2) {
      ctx.beginPath();
      ringPath(ctx, layout, radii[i], polygon);
      if (i > 0) ringPath(ctx, layout, radii[i - 1], polygon);
      ctx.fill('evenodd');
    }
  }
  const strokeRing = (r: number, color: string, width: number): void => {
    if (pen) {
      if (polygon) pen.polygon(ringPoints(layout, r), { stroke: color, strokeWidth: width, roughness: 0.6 });
      else pen.circle(cx, cy, r, { stroke: color, strokeWidth: width, roughness: 0.6 });
      return;
    }
    ctx.beginPath();
    ringPath(ctx, layout, r, polygon);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  radii.forEach((r, i) => strokeRing(r, i === radii.length - 1 ? tokens.color.axis : tokens.color.grid, 1));
  if (zero !== null && zero > 0.5) strokeRing(zero, tokens.color.axis, 1);
  for (const angle of layout.angles) {
    const end = { x: cx + R * Math.sin(angle), y: cy - R * Math.cos(angle) };
    if (pen) {
      pen.polyline([{ x: cx, y: cy }, end], { stroke: tokens.color.grid, strokeWidth: 1, roughness: 0.6 });
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(end.x, end.y);
    ctx.strokeStyle = tokens.color.grid;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

// --- Text ---------------------------------------------------------------

function drawCategoryLabels(surface: Surface, tokens: ThemeTokens, model: RadarModel, layout: RadarLayout, metrics: LabelMetrics): void {
  for (const label of layout.labels) {
    addOverlayText(surface, tokens, {
      left: label.box.x,
      top: label.box.y,
      width: label.box.width,
      maxWidth: label.box.width,
      text: model.spokes[label.index].label,
      color: tokens.color.text,
      size: metrics.size,
      align: label.align,
      role: 'axis-label',
      path: '/encoding/category',
    });
  }
  surface.labels?.omit({
    role: 'axis-label', reason: layout.hiddenReason, required: true, count: layout.hidden,
    example: model.spokes.find((_, i) => !layout.labels.some((l) => l.index === i))?.label, path: '/encoding/category',
  });
}

/** Clearance (px) between the markers on the 12 o'clock spoke and the ring-value column. */
const RING_LABEL_GAP = 6;
/** Background halo (px) around ring values, so outlines and washes crossing them stay legible. */
const RING_HALO = 1.5;
/** Minimum gap (px) between a ring value's haloed box and any drawn vertex marker. */
export const RING_MARKER_CLEARANCE = 3;

/** A drawn vertex marker's visible disc: the dot plus its separating ring. */
export interface MarkerDisc {
  x: number;
  y: number;
  r: number;
}

/** Width of the background ring that separates a marker from the lines beneath it. */
function markerRing(markerR: number): number {
  return clamp(markerR * 0.45, 1, 2);
}

/** Visible discs of every vertex marker a frame of `shapes` draws. */
function markerDiscs(shapes: readonly RadarShape[]): MarkerDisc[] {
  const discs: MarkerDisc[] = [];
  for (const shape of shapes) {
    const r = shape.markerR + markerRing(shape.markerR) / 2;
    for (const v of shape.vertices) if (v.present > 0.5 && v.mark > 0.001) discs.push({ ...vertexAt(shape, v), r });
  }
  return discs;
}

/** Distance from a disc's edge to a box (negative when they overlap). */
function discGap(box: Rect, disc: MarkerDisc): number {
  const nx = clamp(disc.x, box.x, box.x + box.width);
  const ny = clamp(disc.y, box.y, box.y + box.height);
  return Math.hypot(disc.x - nx, disc.y - ny) - disc.r;
}

export interface RingLabelPlanInput {
  /** Text width of each ring value, innermost ring first. */
  widths: readonly number[];
  cx: number;
  cy: number;
  R: number;
  lineH: number;
  markerR: number;
  /** Angle of the spoke after 12 o'clock (2π with a single spoke). */
  nextSpoke: number;
  /** Boxes the values must not overlap (the category labels). */
  avoid: readonly Rect[];
  /** Drawn vertex markers the values must stay clear of. */
  markers: readonly MarkerDisc[];
}

export interface RingLabelPlan {
  /** Values to draw, rim first, by ring index (0 = innermost). */
  placed: Array<{ index: number; box: Rect }>;
  /** Values left out because they would crowd something. */
  omitted: number;
}

/**
 * Where the ring values go: a column just right of the 12 o'clock spoke, clear
 * of the markers on it, with each value tucked just inside its ring. Working
 * from the rim inward, a value is left out (and counted) when it would overlap
 * a category label, crowd the value above it, reach the next spoke, or come
 * within {@link RING_MARKER_CLEARANCE} of any drawn vertex marker.
 */
export function planRingLabels(input: RingLabelPlanInput): RingLabelPlan {
  const { widths, cx, cy, R, lineH, markerR } = input;
  const left = cx + markerR + markerRing(markerR) / 2 + RING_LABEL_GAP;
  const budget = Math.max(0, R * 0.9);
  // With many spokes the next one leans close to 12 o'clock; a value must stay short of it.
  const lean = Math.tan(Math.min(input.nextSpoke, Math.PI / 2 - 0.01));
  const placed: RingLabelPlan['placed'] = [];
  let omitted = 0;
  // Keep a blank line between shown values so the scale reads without crowding the vertices.
  let previous = -Infinity;
  for (let i = widths.length - 1; i >= 0; i--) {
    const r = (R * (i + 1)) / widths.length;
    const box = { x: left, y: cy - r + 1, width: widths[i], height: lineH };
    const haloed = { x: box.x - RING_HALO, y: box.y - RING_HALO, width: box.width + RING_HALO * 2, height: box.height + RING_HALO * 2 };
    if (widths[i] > budget || box.y + lineH > cy - 2 || box.y < previous + lineH * 2 ||
        left - cx + widths[i] + markerR + 2 > (r - lineH) * lean ||
        input.avoid.some((other) => overlaps(box, other, 1)) ||
        input.markers.some((disc) => discGap(haloed, disc) < RING_MARKER_CLEARANCE)) {
      omitted++;
      continue;
    }
    placed.push({ index: i, box });
    previous = box.y;
  }
  return { placed, omitted };
}

/** A soft background glow: the DOM twin of the canvas halo below. */
function haloShadow(color: string): string {
  return [`0 0 1px ${color}`, `0 0 ${RING_HALO}px ${color}`, `0 0 ${RING_HALO * 2}px ${color}`].join(', ');
}

/** Small muted ring values beside the 12 o'clock spoke, haloed and kept clear of every marker. */
function drawRingLabels(surface: Surface, tokens: ThemeTokens, model: RadarModel, layout: RadarLayout, shapes: readonly RadarShape[], halo: string): void {
  const size = tokens.font.size.tiny;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const texts = model.ringValues.map((v) => formatRadarValue(v, model.format));
  if (layout.R < 64) {
    surface.labels?.omit({ role: 'axis-label', reason: 'space', required: false, count: texts.length, example: texts[texts.length - 1], path: '/levels' });
    return;
  }
  const plan = planRingLabels({
    widths: texts.map((text) => measureText(text, font).width),
    cx: layout.cx,
    cy: layout.cy,
    R: layout.R,
    lineH: size * 1.2,
    markerR: layout.markerR,
    nextSpoke: layout.angles[1] ?? TAU,
    avoid: layout.labels.map((l) => l.box),
    markers: markerDiscs(shapes),
  });
  for (const { index, box } of plan.placed) {
    if (surface.headless) {
      // Headless text is painted straight onto the marks canvas: lay the halo down first.
      const ctx = surface.marks.ctx;
      ctx.save();
      ctx.font = font;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.lineWidth = RING_HALO * 2;
      ctx.strokeStyle = halo;
      ctx.strokeText(texts[index], box.x, box.y);
      ctx.restore();
    }
    const el = addOverlayText(surface, tokens, {
      left: box.x, top: box.y, text: texts[index], color: tokens.color.textMuted, size, role: 'axis-label', path: '/levels',
    });
    if (!surface.headless && el) el.style.textShadow = haloShadow(halo);
  }
  surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false, count: plan.omitted, example: texts[0], path: '/levels' });
}

// --- Chrome -------------------------------------------------------------

function legendShown(radar: RadarSpec, model: RadarModel): boolean {
  if (!model.hasSeries || model.series.length === 0) return false;
  const legend = radar.legend;
  if (legend === false || (typeof legend === 'object' && legend?.show === false)) return false;
  return model.series.length > 1 || legend === true || (typeof legend === 'object' && legend?.show === true);
}

/**
 * Where the legend goes: the spec's position, else on top — unless a top
 * strip can't name every series (long names in a short card), when a side
 * column that shows more of them wins.
 */
function legendPosition(radar: RadarSpec, tokens: ThemeTokens, area: Rect, entries: LegendEntry[]): LegendPosition {
  const explicit = typeof radar.legend === 'object' ? radar.legend.position : undefined;
  if (explicit) return explicit;
  const named = (position: LegendPosition): number => {
    const frame = computeFrame({
      width: area.width, height: area.height, originX: area.x, originY: area.y,
      padding: NO_PADDING, font: tokens.font, legend: { items: entries, position },
    });
    return frame.dropped.includes('legend') ? 0 : frame.legendItems?.length ?? 0;
  };
  const top = named('top');
  return top < entries.length && named('right') > top ? 'right' : 'top';
}

function contentRect(surface: Surface, tokens: ThemeTokens, size: Size, radar: RadarSpec, model: RadarModel): Rect {
  let content = drawTitleBlock(surface, tokens, size, radar.title);
  if (legendShown(radar, model)) {
    const entries: LegendEntry[] = model.series.map((s) => ({ label: s.label, color: s.color }));
    content = drawCategoricalLegend(surface, tokens, content, entries, legendPosition(radar, tokens, content, entries));
  }
  const pad = radar.padding ?? {};
  const side = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);
  const top = side(pad.top);
  const right = side(pad.right);
  const bottom = side(pad.bottom);
  const left = side(pad.left);
  return {
    x: content.x + left,
    y: content.y + top,
    width: Math.max(0, content.width - left - right),
    height: Math.max(0, content.height - top - bottom),
  };
}

// --- Interaction --------------------------------------------------------

interface RadarHoverInfo {
  series: number;
  spoke: number;
}

/** The radar hovers on screen, so a glide can hand focus from the previous one. */
const RADAR_HOVERS = new WeakMap<Hover, RadarHoverInfo>();

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Distance from a point to a series' drawn outline and vertices. */
function shapeDistance(shape: RadarShape, p: Point): number {
  const vs = shape.vertices;
  const n = vs.length;
  const pts = vs.map((v) => vertexAt(shape, v));
  let best = Infinity;
  const edges = n >= 3 ? n : n === 2 ? 1 : 0;
  for (let i = 0; i < edges; i++) {
    const j = (i + 1) % n;
    if (vs[i].present > 0.5 && vs[j].present > 0.5) best = Math.min(best, segmentDistance(p, pts[i], pts[j]));
  }
  vs.forEach((v, i) => {
    if (v.present > 0.5) best = Math.min(best, Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  });
  return best;
}

function tooltipEnabled(radar: RadarSpec): boolean {
  const tooltip = radar.tooltip;
  return !(tooltip === false || (typeof tooltip === 'object' && tooltip?.show === false));
}

interface InteractionInput {
  radar: RadarSpec;
  model: RadarModel;
  layout: RadarLayout;
  shapes: RadarShape[];
  tokens: ThemeTokens;
  style: PaintStyle;
}

function buildRadarInteraction(input: InteractionInput): InteractionModel {
  const { radar, model, layout, shapes, tokens, style } = input;
  const { cx, cy, R } = layout;
  const n = model.spokes.length;
  const reach = R + HOVER_REACH;
  const region = { x: cx - reach, y: cy - reach, width: reach * 2, height: reach * 2 };
  const disc = { x: cx - R - layout.markerR - 3, y: cy - R - layout.markerR - 3, width: (R + layout.markerR + 3) * 2, height: (R + layout.markerR + 3) * 2 };
  const veil = radar.background ?? tokens.color.background;
  const focusOn = hoverFocusEnabled(radar);
  const categoryField = radar.encoding.category.field;
  const seriesField = radar.encoding.series?.field;
  const tooltips = tooltipEnabled(radar);

  const locate = (px: number, py: number): RadarHoverInfo | null => {
    const dx = px - cx;
    const dy = py - cy;
    if (Math.hypot(dx, dy) > reach || n === 0 || shapes.length === 0) return null;
    const spoke = Math.round(norm(Math.atan2(dx, -dy)) / (TAU / n)) % n;
    let series = -1;
    let best = Infinity;
    shapes.forEach((shape, i) => {
      const d = shapeDistance(shape, { x: px, y: py });
      if (d < best) {
        best = d;
        series = i;
      }
    });
    return series < 0 ? null : { series, spoke };
  };

  const paintSpoke = (ictx: CanvasRenderingContext2D, angle: number, alpha: number): void => {
    ictx.save();
    ictx.globalAlpha = alpha;
    ictx.strokeStyle = tokens.color.textMuted;
    ictx.lineWidth = 1;
    ictx.setLineDash([3, 3]);
    ictx.beginPath();
    ictx.moveTo(cx, cy);
    ictx.lineTo(cx + R * Math.sin(angle), cy - R * Math.cos(angle));
    ictx.stroke();
    ictx.restore();
  };
  /** Every series' vertex on the hovered spoke, the focused one enlarged with a halo. */
  const paintSpokeVertices = (ictx: CanvasRenderingContext2D, info: RadarHoverInfo, alpha: number): void => {
    if (!(alpha > 0)) return;
    shapes.forEach((shape, i) => {
      const v = shape.vertices[info.spoke];
      if (!v || v.present < 0.5) return;
      const p = vertexAt(shape, v);
      const focused = i === info.series;
      const r = shape.markerR + (focused ? 1.5 : 0);
      ictx.save();
      ictx.globalAlpha = alpha;
      if (focused) {
        ictx.beginPath();
        ictx.arc(p.x, p.y, r + 4, 0, TAU);
        ictx.fillStyle = withAlpha(shape.color, 0.22);
        ictx.fill();
      }
      ictx.beginPath();
      ictx.arc(p.x, p.y, r, 0, TAU);
      ictx.fillStyle = shape.color;
      ictx.fill();
      ictx.lineWidth = markerRing(r);
      ictx.strokeStyle = style.ring;
      ictx.stroke();
      ictx.restore();
    });
  };
  const repaint = (ictx: CanvasRenderingContext2D, index: number, alpha: number): void => {
    const shape = shapes[index];
    if (!shape || !(alpha > 0)) return;
    const clean: PaintStyle = { ...style, pen: null };
    paintWash(ictx, shape, clean, alpha);
    paintOutline(ictx, shape, clean, alpha, 0.5);
    paintMarkers(ictx, { ...shape, vertices: shape.vertices.map((v) => ({ ...v, emph: 1 })) }, clean, alpha);
  };
  const paint = (ictx: CanvasRenderingContext2D, info: RadarHoverInfo, state: HoverPaintState): void => {
    const from = state.from ? RADAR_HOVERS.get(state.from) : undefined;
    const prev = from && from.series < shapes.length && from.spoke < n ? from : undefined;
    const gliding = prev !== undefined && state.glide < 1;
    if (focusOn) {
      paintFocusVeil(ictx, disc, veil, FOCUS_VEIL * state.focus);
      const handoff = gliding && prev.series !== info.series;
      if (handoff) repaint(ictx, prev.series, state.focus * (1 - state.glide));
      repaint(ictx, info.series, state.focus * (handoff ? state.glide : 1));
    }
    const angle = gliding ? lerpAngle(layout.angles[prev.spoke], layout.angles[info.spoke], state.glide) : layout.angles[info.spoke];
    paintSpoke(ictx, angle, 0.55 * state.focus);
    if (gliding && (prev.spoke !== info.spoke || prev.series !== info.series)) {
      paintSpokeVertices(ictx, prev, state.focus * (1 - state.glide));
      paintSpokeVertices(ictx, info, state.focus * state.glide);
    } else paintSpokeVertices(ictx, info, state.focus);
  };

  const tooltipRows = (info: RadarHoverInfo): TooltipRow[] => {
    const valueLabel = radar.encoding.value.title ?? radar.encoding.value.field;
    const rowFor = (s: RadarSeries, i: number): TooltipRow => {
      const value = s.values[info.spoke];
      const missing = !Number.isFinite(value);
      return {
        swatch: s.color,
        label: model.hasSeries ? s.label : valueLabel,
        value: missing ? '—' : formatRadarValue(value, model.format),
        ...(model.hasSeries && i === info.series ? { strong: true } : {}),
        ...(missing ? { muted: true } : {}),
      };
    };
    const all = model.series.map(rowFor);
    if (all.length <= MAX_TOOLTIP_ROWS) return all;
    const keep = model.series.map((_, i) => i).slice(0, MAX_TOOLTIP_ROWS - 1);
    if (!keep.includes(info.series)) keep[keep.length - 1] = info.series;
    return [...keep.sort((a, b) => a - b).map((i) => all[i]), { label: `+${all.length - keep.length} more`, value: '', muted: true }];
  };

  return {
    region,
    hitTest: (px, py) => {
      if (!tooltips) return null;
      const info = locate(px, py);
      if (!info) return null;
      const spoke = model.spokes[info.spoke];
      const shape = shapes[info.series];
      const v = shape.vertices[info.spoke];
      const anchor = v && v.present > 0.5 ? vertexAt(shape, v) : vertexAt(layout, { angle: layout.angles[info.spoke], r: R });
      const hover: Hover = {
        key: `${shape.key}\u0000${spoke.key}`,
        anchorX: anchor.x,
        anchorY: anchor.y,
        content: { title: spoke.label, rows: tooltipRows(info) },
        paint: (ictx, state) => paint(ictx, info, state),
        draw: (ictx) => paint(ictx, info, { focus: 1, glide: 1 }),
      };
      RADAR_HOVERS.set(hover, info);
      return hover;
    },
    pick: (px, py) => {
      const info = locate(px, py);
      if (!info) return null;
      if (seriesField) return { kind: 'point', fields: [seriesField], tuples: [[model.series[info.series].raw]] };
      return { kind: 'point', fields: [categoryField], tuples: [[model.spokes[info.spoke].raw]] };
    },
  };
}

// --- Entry --------------------------------------------------------------

/** Entrance: each polygon unfolds from the center, lightly staggered per series. */
function entered(shapes: RadarShape[], progress: number | undefined): RadarShape[] {
  if (progress == null || progress >= 1) return shapes;
  const t = Math.max(0, progress);
  return shapes.map((shape, i) => {
    const k = staggerProgress(t, i, shapes.length, shapes.length > 1 ? 0.25 : 0);
    return grown(shape, k, shape.alpha * Math.min(1, k * 3), k);
  });
}

/** With nothing to draw, polygons an update removed still collapse away (and the stash empties). */
function leaveRadar(surface: Surface, context: RenderContext | undefined, style: PaintStyle): void {
  const morph = morphInput<RadarShape[]>(context);
  const leaving = morph ? morphKeyed(morph.from, [], morph.t, RADAR_MORPH).exits : [];
  if (leaving.length) paintShapes(surface, leaving, { ...style, pen: null });
  stashMorphFrame(surface, 'radar', leaving);
}

export function drawRadar(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const radar = spec as RadarSpec;
  const model = buildRadarModel(radar, tokens);
  const ctx = surface.marks.ctx;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  const style: PaintStyle = { ring: radar.background ?? tokens.color.background, pen };
  const content = contentRect(surface, tokens, size, radar, model);

  if (model.spokes.length === 0 || model.finiteCount === 0) {
    drawNoData(surface, tokens, content, model.spokes.length === 0 ? 'No data' : 'No values');
    leaveRadar(surface, context, style);
    return;
  }
  // Too small to draw anything legible: nothing is represented (and the report says so).
  if (content.width < 12 || content.height < 12) {
    leaveRadar(surface, context, style);
    return;
  }

  const labelSize = tokens.font.size.small;
  const font = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const metrics: LabelMetrics = {
    size: labelSize,
    lineH: labelSize * 1.2,
    full: model.spokes.map((s) => Math.ceil(measureText(s.label, font).width)),
  };
  const layout = layoutRadar(model, content, metrics);
  surface.evidence?.data(model.representedRows);

  paintGrid(surface, model, layout, tokens, pen);
  // Update morph: polygons travel from the ones on screen in polar space (new
  // series grow out of the center, removed ones collapse into it) and a changed
  // highlight fades rather than snapping. The grid and labels are the final frame's.
  const finals = radarShapes(model, layout, context?.emphasis ?? null, tokens);
  const morph = morphInput<RadarShape[]>(context);
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, RADAR_MORPH) : null;
  const shown = moved ? [...moved.exits, ...moved.items] : entered(finals, context?.entranceProgress);
  paintShapes(surface, shown, style);
  stashMorphFrame(surface, 'radar', shown);

  drawRingLabels(surface, tokens, model, layout, finals, style.ring);
  drawCategoryLabels(surface, tokens, model, layout, metrics);

  return buildRadarInteraction({ radar, model, layout, shapes: finals, tokens, style });
}
