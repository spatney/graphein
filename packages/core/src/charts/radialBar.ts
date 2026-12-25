/**
 * Radial bar renderer.
 *
 * Two layouts share one keyed mark model:
 *  - `radial` (default): one concentric track per category, the first category
 *    outermost. Each arc sweeps clockwise from 12 o'clock with a length
 *    proportional to `value / max` over at most `sweep` degrees (progress rings).
 *  - `polar`: equal-angle wedges starting at 12 o'clock whose AREA is
 *    proportional to `value / max` — the radius grows with the square root — a
 *    polar-area ("nightingale rose") chart.
 *
 * Values above `max` fill their track and carry a small chevron so overflow is
 * never silently hidden; the tooltip shows the true value and its share of max.
 * Labels name each arc at its start (radial) or around the rim (polar); when
 * they cannot fit, a legend takes over. Arcs sweep in on entrance, and an update
 * carries every arc to its new length (new categories grow in, removed ones
 * shrink away) instead of cross-fading.
 */

import { contrastRatio, parseColor, rgbaToCss } from '../color';
import { figurePrinter, formatMeasure, formatValue, word } from '../format';
import type { Hover, HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import type { MarkBoundary } from '../render/evidence';
import { boxesOverlap, fitLabel } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import {
  buildRadialBarModel,
  minArcSpan,
  polarRadius,
  radialTracks,
  sectorBounds,
  sectorExtents,
  TAU,
  valueAngle,
  type RadialBarModel,
  type TrackLayout,
} from '../runtime/radialBar';
import { arc, type PathSink } from '../shape';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, RadialBarSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Rect, RGBA, Size } from '../types';
import { addOverlayText, drawCategoricalLegend, drawTitleBlock, legendTitle, type LegendEntry } from './chrome';
import { rowsAlpha } from './emphasis';
import type { RenderContext } from './index';
import { compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';
import { lerp, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, switchAt, type MorphPlan } from './morphFrame';
import { drawNoData } from './noData';

type Layout = 'radial' | 'polar';

/** Gap between a radial label's right edge and the 12 o'clock line. */
const LABEL_GAP = 8;
/** Gap between a label's category name and its value. */
const NAME_GAP = 5;
/** Distance from the rose's rim to its outside labels. */
const POLAR_LABEL_OFFSET = 8;
/** Thinnest wedge (px) a positive value draws in the polar layout. */
const MIN_POLAR_THICKNESS = 2;
/** Fills fainter than this against the backdrop get a tone-on-tone hairline (the report's mark floor is 1.5). */
const PALE_CONTRAST = 1.6;
const EPSILON = 1e-6;

/** An annular sector: radii, clockwise angles from 12 o'clock, rounding and gaps. */
interface Sector {
  inner: number;
  outer: number;
  start: number;
  end: number;
  corner: number;
  pad: number;
  /** Radius the pad gap is measured at, so gaps stay parallel-sided. */
  padRadius: number;
}

/** An arc or wedge as drawn, keyed by category so an update carries it to its new value. */
export interface RadialBarMark {
  key: string;
  layout: Layout;
  label: string;
  /** Displayed value; counts between datasets mid-morph. */
  value: number;
  color: string;
  cx: number;
  cy: number;
  /** The value arc (radial) or wedge (polar). */
  arc: Sector;
  /** Its background track (radial) or full-radius slot (polar). */
  track: Sector;
  /** Overflow-indicator strength: 1 when the value exceeds `max`. */
  over: number;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for categories arriving or leaving mid-morph. */
  alpha: number;
}

interface LabelStyle {
  size: number;
  lineH: number;
  nameFont: string;
  valueFont: string;
}

/** The resolved layout of one draw. */
interface Frame {
  layout: Layout;
  /** Drawing area after title, padding and legend. */
  area: Rect;
  cx: number;
  cy: number;
  radius: number;
  hole: number;
  /** Largest arc sweep (radial); a full turn for polar. */
  sweep: number;
  /** Radial track thickness, pitch and radii (outermost first). */
  tracks: TrackLayout;
  /** Polar wedge span and pad angle. */
  span: number;
  pad: number;
  /** Label style when labels are drawn, else null. */
  labels: LabelStyle | null;
  legend: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function valueFormat(spec: RadialBarSpec): string | undefined {
  const format = spec.format ?? spec.encoding?.value?.format;
  return typeof format === 'string' ? format : undefined;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

function traceSector(sink: PathSink, cx: number, cy: number, s: Sector): void {
  if (s.end - s.start >= TAU - 1e-9) {
    traceRing(sink, cx, cy, s.inner, s.outer, s.start);
    return;
  }
  arc({
    innerRadius: s.inner,
    outerRadius: s.outer,
    startAngle: s.start,
    endAngle: s.end,
    cornerRadius: s.corner,
    padAngle: s.pad,
    padRadius: s.pad > 0 ? s.padRadius : undefined,
  })(sink, cx, cy);
}

/**
 * A full ring (or disk) as half-turn arcs, the outer circle clockwise and the
 * inner one counter-clockwise so the hole stays empty. Some canvas backends
 * (Skia in `@napi-rs/canvas`) drop a single arc that sweeps exactly 2π.
 */
function traceRing(sink: PathSink, cx: number, cy: number, inner: number, outer: number, start: number): void {
  const a0 = start - Math.PI / 2;
  sink.moveTo(cx + outer * Math.cos(a0), cy + outer * Math.sin(a0));
  sink.arc(cx, cy, outer, a0, a0 + Math.PI, false);
  sink.arc(cx, cy, outer, a0 + Math.PI, a0 + TAU, false);
  sink.closePath();
  if (!(inner > EPSILON)) return;
  sink.moveTo(cx + inner * Math.cos(a0), cy + inner * Math.sin(a0));
  sink.arc(cx, cy, inner, a0, a0 - Math.PI, true);
  sink.arc(cx, cy, inner, a0 - Math.PI, a0 - TAU, true);
  sink.closePath();
}

function drawable(s: Sector): boolean {
  return s.end - s.start > EPSILON && s.outer - s.inner > EPSILON;
}

function lerpSector(a: Sector, b: Sector, t: number): Sector {
  return {
    inner: lerp(a.inner, b.inner, t),
    outer: lerp(a.outer, b.outer, t),
    start: lerp(a.start, b.start, t),
    end: lerp(a.end, b.end, t),
    corner: lerp(a.corner, b.corner, t),
    pad: lerp(a.pad, b.pad, t),
    padRadius: lerp(a.padRadius, b.padRadius, t),
  };
}

const NO_TRACKS: TrackLayout = { width: 0, pitch: 0, radii: [] };

/**
 * Fit concentric tracks spanning `sweep` into `area`. Labels sit left of the
 * 12 o'clock line, so when they need more room than the empty quarter offers
 * the rings may shrink (down to `minScale` of their full size) and shift right.
 */
function fitRadial(area: Rect, n: number, sweep: number, holeFrac: number, column: number, lineH: number, minScale = 0.75) {
  const ext = sectorExtents(holeFrac, 1, 0, sweep);
  const spanX = Math.max(EPSILON, ext.maxX - ext.minX);
  const spanY = Math.max(EPSILON, ext.maxY - ext.minY);
  // The outermost label is centered on the outer track and may poke above it.
  const top = lineH / 2;
  const availH = Math.max(0, area.height - top);
  const full = Math.max(0, Math.min(availH / spanY, area.width / spanX));
  const labelsLeft = column > 0 && sweep <= 1.5 * Math.PI + EPSILON ? column + LABEL_GAP : 0;
  const leftOf = (r: number): number => Math.max(-ext.minX * r, labelsLeft);
  let radius = full;
  if (leftOf(radius) + ext.maxX * radius > area.width && ext.maxX > 0) {
    radius = Math.max(full * minScale, Math.min(full, (area.width - labelsLeft) / ext.maxX));
  }
  const right = ext.maxX * radius;
  const left = Math.min(leftOf(radius), Math.max(0, area.width - right));
  const cx = area.x + Math.max(0, area.width - left - right) / 2 + left;
  const cy = area.y + top + Math.max(0, availH - spanY * radius) / 2 - ext.minY * radius;
  const hole = holeFrac * radius;
  return { cx, cy, radius, hole, tracks: radialTracks(radius, hole, n), span: 0, pad: 0 };
}

/** Fit the rose into `area`, leaving a ring of room for outside labels. */
function fitPolar(area: Rect, n: number, holeFrac: number, column: number, lineH: number) {
  const bare = Math.max(0, Math.min(area.width, area.height) / 2 - 1);
  let radius = bare;
  if (column > 0) {
    const byHeight = (area.height - 2 * (lineH + POLAR_LABEL_OFFSET)) / 2;
    const wanted = Math.min((area.width - 2 * (column + POLAR_LABEL_OFFSET)) / 2, byHeight);
    // Long names ellipsize rather than starve the rose.
    radius = Math.max(Math.min(bare * 0.6, byHeight), wanted);
  }
  radius = Math.max(0, radius);
  const span = TAU / Math.max(1, n);
  const pad = n > 1 && radius > 0 ? Math.min(2 / radius, span * 0.25) : 0;
  return {
    cx: area.x + area.width / 2,
    cy: area.y + area.height / 2,
    radius,
    hole: holeFrac * radius,
    tracks: NO_TRACKS,
    span,
    pad,
  };
}

/**
 * How wide the radial label of the track at `radius` may be. Up to a 270°
 * sweep the quarter left of 12 o'clock is empty; beyond it, the label stops
 * short of any track the sweep draws across its row.
 */
function radialLabelBudget(area: Rect, cx: number, sweep: number, radius: number, rings: readonly number[], width: number, lineH: number): number {
  let budget = cx - LABEL_GAP - area.x;
  if (sweep <= 1.5 * Math.PI + EPSILON) return Math.max(0, budget);
  const slope = Math.tan(TAU - sweep);
  const half = width / 2;
  for (const ring of rings) {
    for (const dy of [radius - lineH / 2, radius, radius + lineH / 2]) {
      if (dy <= 0) continue;
      const outer = ring + half;
      const inner = ring - half;
      if (outer <= dy) continue;
      // Where this ring's drawn part begins along the label row (distance left of 12 o'clock).
      const from = Math.max(inner > dy ? Math.sqrt(inner * inner - dy * dy) : 0, dy * slope);
      if (from > Math.sqrt(outer * outer - dy * dy)) continue;
      budget = Math.min(budget, from - LABEL_GAP - 2);
    }
  }
  return Math.max(0, budget);
}

function labelStyle(tokens: ThemeTokens, size: number): LabelStyle {
  return {
    size,
    lineH: size * 1.2,
    nameFont: fontString(size, tokens.font.family, tokens.font.weight.normal),
    valueFont: fontString(size, tokens.font.family, tokens.font.weight.bold),
  };
}

interface LegendChoice {
  mode: 'auto' | 'on' | 'off';
  position: 'top' | 'right' | 'bottom' | 'left';
}

/** A label style that fits, and how far the rings may shrink to make room for it. */
interface Labelling {
  style: LabelStyle;
  minScale: number;
}

function legendChoice(spec: RadialBarSpec, area: Rect): LegendChoice {
  const legend = spec.legend;
  const auto = area.width >= area.height * 1.15 ? 'right' : 'bottom';
  if (legend === false || (legend && typeof legend === 'object' && legend.show === false)) return { mode: 'off', position: auto };
  if (legend && typeof legend === 'object') return { mode: 'on', position: legend.position ?? auto };
  return { mode: legend === true ? 'on' : 'auto', position: auto };
}

/**
 * Resolve the layout: labels when (most) arcs can carry one; otherwise — or
 * when asked — a legend names the arcs and the rings fit the space left over.
 */
function planFrame(surface: Surface, spec: RadialBarSpec, tokens: ThemeTokens, content: Rect, model: RadialBarModel): Frame {
  const layout: Layout = spec.layout === 'polar' ? 'polar' : 'radial';
  const n = model.items.length;
  const sweep = layout === 'polar' ? TAU : (clamp(finiteOr(spec.sweep, 270), 30, 360) * Math.PI) / 180;
  const holeFrac = clamp(finiteOr(spec.innerRadius, 0.25), 0, 0.9);
  const print = figurePrinter(model.items.map(({ value }) => value), valueFormat(spec));
  const texts = model.items.map((item) => ({ name: item.label, value: print(item.value) }));
  // Widest label column per font size: names alone (polar) or name + value (radial).
  const columns = new Map<number, number>();
  const columnFor = (style: LabelStyle): number => {
    let width = columns.get(style.size);
    if (width === undefined) {
      width = texts.reduce((w, t) => Math.max(w, measureText(t.name, style.nameFont).width +
        (layout === 'radial' ? NAME_GAP + measureText(t.value, style.valueFont).width : 0)), 0);
      columns.set(style.size, width);
    }
    return width;
  };
  const fit = (area: Rect, labels: Labelling | null) => {
    const style = labels?.style;
    if (layout === 'polar') {
      const column = style ? Math.min(columnFor(style), Math.max(40, area.width * 0.22)) : 0;
      return fitPolar(area, n, holeFrac, column, style?.lineH ?? 0);
    }
    return fitRadial(area, n, sweep, holeFrac, style ? columnFor(style) : 0, style?.lineH ?? 0, labels?.minScale);
  };
  const readable = (area: Rect): Labelling | null => {
    if (spec.labels === false || area.width <= 0 || area.height <= 0) return null;
    for (const size of [tokens.font.size.small, tokens.font.size.tiny]) {
      const style = labelStyle(tokens, size);
      if (layout === 'polar') {
        const g = fit(area, { style, minScale: 1 });
        if (g.radius >= 24 && (g.radius + POLAR_LABEL_OFFSET) * g.span >= style.lineH * 0.9) return { style, minScale: 1 };
        continue;
      }
      // Shrinking the rings to make room for long names must not make the tracks too thin to label;
      // full-size rings with shortened names beat a legend.
      for (const minScale of [0.75, 1]) {
        const g = fit(area, { style, minScale });
        if (!(g.radius > 0) || g.tracks.pitch < style.lineH - 1.5) continue;
        // Most tracks need room for at least a short name beside their value.
        const roomy = g.tracks.radii.filter((r, i) =>
          radialLabelBudget(area, g.cx, sweep, r, g.tracks.radii, g.tracks.width, style.lineH) >=
            Math.min(48, measureText(texts[i].value, style.valueFont).width + NAME_GAP + 24)).length;
        if (roomy * 2 >= n) return { style, minScale };
      }
    }
    return null;
  };

  const legend = legendChoice(spec, content);
  let labels = readable(content);
  const showLegend = legend.mode === 'on' || (legend.mode === 'auto' && labels === null);
  let area = content;
  if (showLegend) {
    const entries: LegendEntry[] = model.items.map((item) => ({ label: item.label, color: item.color, symbol: 'circle' }));
    area = drawCategoricalLegend(surface, tokens, content, entries, legend.position, legendTitle(spec.legend));
    if (labels) labels = readable(area);
  }
  if (labels === null && spec.labels !== false) {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: !showLegend, count: n, path: '/labels' });
  }
  return { layout, area, sweep, labels: labels?.style ?? null, legend: showLegend, ...fit(area, labels) };
}

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

/** Final marks for the frame, swept to `sweepProgress` on entrance (outer rings lead). */
function buildMarks(frame: Frame, model: RadialBarModel, spec: RadialBarSpec, context: RenderContext | undefined): RadialBarMark[] {
  const progress = clamp(finiteOr(context?.sweepProgress, 1), 0, 1);
  const n = model.items.length;
  const stagger = n > 1 ? Math.min(0.08, 0.35 / (n - 1)) : 0;
  const corner = (thickness: number): number => Math.max(0, Math.min(4, thickness * 0.22));
  return model.items.map((item, i): RadialBarMark => {
    const local = progress >= 1 ? 1 : clamp((progress - i * stagger) / (1 - (n - 1) * stagger), 0, 1);
    const shows = item.value > 0 && local > 0;
    const base = {
      key: item.key,
      layout: frame.layout,
      label: item.label,
      value: item.value,
      color: item.color,
      cx: frame.cx,
      cy: frame.cy,
      over: item.value > model.max && local >= 1 ? 1 : 0,
      emph: rowsAlpha(context?.emphasis, item.rows),
      alpha: 1,
    };
    if (frame.layout === 'radial') {
      const r = frame.tracks.radii[i];
      const w = frame.tracks.width;
      const track: Sector = { inner: r - w / 2, outer: r + w / 2, start: 0, end: frame.sweep, corner: w / 2, pad: 0, padRadius: 0 };
      const swept = valueAngle(item.value, model.max, frame.sweep) * local;
      // A positive value always shows at least a round dot.
      const end = shows ? Math.min(frame.sweep, Math.max(swept, minArcSpan(r, w))) : 0;
      return { ...base, track, arc: { ...track, end } };
    }
    const start = i * frame.span;
    const room = Math.max(0, frame.radius - frame.hole);
    const track: Sector = {
      inner: frame.hole, outer: frame.radius, start, end: start + frame.span,
      corner: corner(room), pad: frame.pad, padRadius: frame.radius,
    };
    const reach = polarRadius(item.value, model.max, frame.hole, frame.radius) - frame.hole;
    const thickness = shows ? Math.min(room, Math.max(reach * local, MIN_POLAR_THICKNESS)) : 0;
    return { ...base, track, arc: { ...track, outer: frame.hole + thickness, corner: corner(thickness) } };
  });
}

/**
 * `mark` grown to fraction `k`. Its slot opens (or closes) as neighbours
 * re-space — a ring thickens about its radius, a wedge widens about its
 * mid-angle — while the arc sweeps out of 12 o'clock or the wedge out of the hole.
 */
function grown(mark: RadialBarMark, k: number, alpha: number): RadialBarMark {
  const scale = (s: Sector): Sector => {
    if (mark.layout === 'radial') {
      const mid = (s.inner + s.outer) / 2;
      const half = ((s.outer - s.inner) / 2) * k;
      return { ...s, inner: mid - half, outer: mid + half, corner: s.corner * k };
    }
    const mid = (s.start + s.end) / 2;
    const half = ((s.end - s.start) / 2) * k;
    return { ...s, start: mid - half, end: mid + half };
  };
  const track = scale(mark.track);
  const arc = scale(mark.arc);
  if (mark.layout === 'radial') arc.end = lerp(arc.start, arc.end, k);
  else arc.outer = lerp(arc.inner, arc.outer, k);
  // An arc in transit isn't full, so it carries no overflow chevron.
  return { ...mark, arc, track, over: k >= 1 ? mark.over : 0, alpha };
}

const RADIAL_BAR_MORPH: MorphPlan<RadialBarMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    layout: switchAt(a.layout, b.layout, t),
    label: b.label,
    value: lerpValue(a.value, b.value, t),
    color: mixColor(a.color, b.color, t),
    cx: lerp(a.cx, b.cx, t),
    cy: lerp(a.cy, b.cy, t),
    arc: lerpSector(a.arc, b.arc, t),
    track: lerpSector(a.track, b.track, t),
    over: lerp(a.over, b.over, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => grown(b, t, t),
  exit: (a, t) => grown(a, 1 - t, a.alpha * (1 - t)),
};

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

interface PaintStyle {
  tokens: ThemeTokens;
  pen: RoughPen | null;
  /** Track color, or null when tracks are off. */
  track: string | null;
  backdrop: RGBA | null;
}

function trackColor(tokens: ThemeTokens): string {
  if (!tokens.dark) return tokens.color.grid;
  const muted = parseColor(tokens.color.textMuted);
  return muted ? rgbaToCss({ ...muted, a: 0.16 }) : tokens.color.grid;
}

/** The color actually under a mark's ink: its fill, composited when faded. */
function underColor(mark: RadialBarMark, style: PaintStyle): RGBA | null {
  const fill = parseColor(mark.color);
  if (!fill) return null;
  const alpha = mark.emph * mark.alpha;
  return style.backdrop && (alpha < 1 || fill.a < 1) ? compositeOver(fill, alpha, style.backdrop) : { ...fill, a: 1 };
}

/** A pale fill's identifying hairline: its own hue, deepened just enough to read. */
function paleBoundary(mark: RadialBarMark, style: PaintStyle, opacity: number): MarkBoundary | undefined {
  const fill = parseColor(mark.color);
  const { backdrop } = style;
  if (!fill || !backdrop || contrastRatio(compositeOver(fill, 1, backdrop), backdrop) >= PALE_CONTRAST) return undefined;
  const color = toneForContrast(mark.color, contrastTarget(backdrop, style.tokens), backdrop, PALE_CONTRAST);
  return { color, opacity, width: 1 };
}

function paintTrack(ctx: CanvasRenderingContext2D, mark: RadialBarMark, style: PaintStyle, color: string): void {
  const s = mark.track;
  if (!drawable(s) || !(mark.alpha > 0)) return;
  if (mark.alpha !== 1) ctx.globalAlpha = mark.alpha;
  if (style.pen) {
    style.pen.wedge(mark.cx, mark.cy, s.inner, s.outer, s.start, s.end, { fill: color, fillStyle: 'solid' });
  } else {
    ctx.beginPath();
    traceSector(ctx, mark.cx, mark.cy, s);
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (mark.alpha !== 1) ctx.globalAlpha = 1;
}

function paintArc(surface: Surface, ctx: CanvasRenderingContext2D, mark: RadialBarMark, style: PaintStyle): void {
  const s = mark.arc;
  const alpha = mark.emph * mark.alpha;
  if (!drawable(s) || !(alpha > 0)) return;
  const boundary = style.pen ? undefined : paleBoundary(mark, style, alpha);
  if (alpha !== 1) ctx.globalAlpha = alpha;
  if (style.pen) {
    style.pen.wedge(mark.cx, mark.cy, s.inner, s.outer, s.start, s.end, { fill: mark.color, stroke: mark.color, strokeWidth: 1 });
  } else {
    ctx.beginPath();
    traceSector(ctx, mark.cx, mark.cy, s);
    ctx.fillStyle = mark.color;
    ctx.fill();
    if (boundary) {
      ctx.strokeStyle = boundary.color;
      ctx.lineWidth = boundary.width;
      ctx.stroke();
    }
  }
  if (alpha !== 1) ctx.globalAlpha = 1;
  const b = sectorBounds(mark.cx, mark.cy, s.inner, s.outer, s.start, s.end);
  surface.evidence?.mark(mark.layout === 'radial' ? 'bar' : 'slice', b.x, b.y, b.width, b.height, mark.color, alpha,
    undefined, 1, undefined, alpha < 1, boundary);
}

/** Where the "»" of an arc that exceeds `max` sits, or null when the arc is too thin for one. */
function overflowSpot(mark: RadialBarMark): { a: number; r: number; size: number } | null {
  const s = mark.arc;
  if (!(mark.over > 0) || !drawable(s)) return null;
  const thickness = s.outer - s.inner;
  if (mark.layout === 'radial') {
    const r = (s.inner + s.outer) / 2;
    // Centered on the round end cap.
    const a = s.end - minArcSpan(r, thickness) / 2;
    return thickness < 7 || a <= s.start ? null : { a, r, size: Math.min(thickness * 0.5, 12) };
  }
  const size = Math.min(thickness * 0.3, 12);
  const r = s.outer - size * 1.1;
  const room = 2 * r * Math.sin(Math.min(Math.PI / 2, (s.end - s.start - s.pad) / 2));
  return size < 5 || room < size + 6 || r - size <= s.inner ? null : { a: (s.start + s.end) / 2, r, size };
}

/**
 * A "»" inside the end of an arc that exceeds `max` — pointing along the sweep
 * (radial) or out of the rim (polar) — so a clamped value never reads as
 * exactly full. Thin marks get a single chevron; hairlines rely on the label
 * and tooltip.
 */
function paintOverflow(ctx: CanvasRenderingContext2D, mark: RadialBarMark, style: PaintStyle): void {
  const spot = overflowSpot(mark);
  const alpha = mark.over * mark.emph * mark.alpha;
  if (!spot || !(alpha > 0)) return;
  const { a, r, size } = spot;
  const thickness = mark.arc.outer - mark.arc.inner;
  const tangential = mark.layout === 'radial';
  const radial = { x: Math.sin(a), y: -Math.cos(a) };
  const along = { x: Math.cos(a), y: Math.sin(a) };
  // Point along the sweep (radial) or out of the rim (polar).
  const dir = tangential ? along : radial;
  const side = tangential ? radial : along;
  const back = size / 4;
  const offsets = thickness >= 12 ? [-size * 0.3, size * 0.3] : [0];
  const under = underColor(mark, style);
  const ink = under ? inkOn(under, style.tokens, 3) : style.tokens.color.background;
  const width = Math.max(1.4, size * 0.17);
  ctx.globalAlpha = alpha * 0.9;
  for (const offset of offsets) {
    const cx = mark.cx + r * radial.x + dir.x * offset;
    const cy = mark.cy + r * radial.y + dir.y * offset;
    const pts = [
      { x: cx - dir.x * back + (side.x * size) / 2, y: cy - dir.y * back + (side.y * size) / 2 },
      { x: cx + dir.x * back, y: cy + dir.y * back },
      { x: cx - dir.x * back - (side.x * size) / 2, y: cy - dir.y * back - (side.y * size) / 2 },
    ];
    if (style.pen) {
      style.pen.polyline(pts, { stroke: ink, strokeWidth: width });
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** Tracks beneath every arc, then the arcs, then overflow chevrons on top. */
function paintMarks(surface: Surface, marks: readonly RadialBarMark[], style: PaintStyle): void {
  if (marks.length === 0) return;
  const ctx = surface.marks.ctx;
  ctx.save();
  if (style.track) for (const mark of marks) paintTrack(ctx, mark, style, style.track);
  for (const mark of marks) paintArc(surface, ctx, mark, style);
  for (const mark of marks) if (mark.over > 0) paintOverflow(ctx, mark, style);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

interface LabelContext {
  surface: Surface;
  tokens: ThemeTokens;
  spec: RadialBarSpec;
  frame: Frame;
  style: LabelStyle;
  paint: PaintStyle;
  /** Hit boxes of drawn labels, by mark key. */
  boxes: Map<string, Rect>;
}

function omitLabel(ctx: LabelContext, reason: 'space' | 'collision' | 'unreadable', example: string): void {
  ctx.surface.labels?.omit({ role: 'data-label', reason, required: !ctx.frame.legend, example, path: '/labels' });
}

/** Opacity for a faded label, and the backdrop its contrast is judged on (intentionally dimmed text isn't). */
function labelPaint(ctx: LabelContext, mark: RadialBarMark): { opacity?: number; background?: string } {
  const alpha = mark.emph * mark.alpha;
  return alpha < 1 ? { opacity: alpha } : { background: ctx.surface.evidence?.background };
}

/** Name + value right-aligned against the 12 o'clock line, at the start of each track. */
function drawRadialLabels(ctx: LabelContext, marks: readonly RadialBarMark[]): void {
  const { surface, tokens, frame, style } = ctx;
  const print = figurePrinter(marks.map(({ value }) => value), valueFormat(ctx.spec));
  const rings = marks.map((m) => (m.track.inner + m.track.outer) / 2);
  for (const mark of marks) {
    const r = (mark.track.inner + mark.track.outer) / 2;
    const y = mark.cy - r;
    const right = mark.cx - LABEL_GAP;
    const valueText = print(mark.value);
    const budget = radialLabelBudget(frame.area, mark.cx, frame.sweep, r, rings, mark.track.outer - mark.track.inner, style.lineH);
    const valueW = measureText(valueText, style.valueFont).width;
    const nameBudget = budget - valueW - NAME_GAP;
    // Rows stay inside the area and above the 9 o'clock line, where the arcs return.
    const fitsRow = y - style.lineH / 2 >= frame.area.y - 1 && y + style.lineH / 2 <= mark.cy - 1;
    if (!fitsRow || nameBudget < 12) {
      omitLabel(ctx, 'space', mark.label);
      continue;
    }
    const fitted = fitLabel(mark.label, nameBudget, style.nameFont);
    if (fitted.truncated && (fitted.text.length < 4 || fitted.text === '…')) {
      omitLabel(ctx, 'unreadable', mark.label);
      continue;
    }
    const paint = labelPaint(ctx, mark);
    addOverlayText(surface, tokens, {
      left: right, top: y, text: valueText, color: tokens.color.text, size: style.size,
      weight: tokens.font.weight.bold, transform: 'translate(-100%,-50%)', path: '/labels', ...paint,
    });
    const nameRight = right - valueW - NAME_GAP;
    addOverlayText(surface, tokens, {
      left: nameRight, top: y, text: mark.label, color: tokens.color.textMuted, size: style.size,
      transform: 'translate(-100%,-50%)', maxWidth: nameBudget, path: '/labels', ...paint,
    });
    const nameW = measureText(fitted.text, style.nameFont).width;
    ctx.boxes.set(mark.key, { x: nameRight - nameW, y: y - style.lineH / 2, width: right - nameRight + nameW, height: style.lineH });
  }
}

/** Category names around the rim at each wedge's mid-angle; values inside wedges that fit them. */
function drawPolarLabels(ctx: LabelContext, marks: readonly RadialBarMark[]): void {
  const { surface, tokens, frame, style } = ctx;
  const { area } = frame;
  const format = valueFormat(ctx.spec);
  const placed: Rect[] = [];
  const cap = Math.max(40, area.width * 0.22);
  for (const mark of marks) {
    const a = (mark.track.start + mark.track.end) / 2;
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    const rim = mark.track.outer + POLAR_LABEL_OFFSET;
    const px = mark.cx + rim * sin;
    const py = mark.cy - rim * cos;
    const align = sin > 0.3 ? 'left' : sin < -0.3 ? 'right' : 'center';
    const midY = py - (cos * style.lineH) / 2;
    const room = align === 'left' ? area.x + area.width - px : align === 'right' ? px - area.x
      : 2 * Math.min(px - area.x, area.x + area.width - px);
    const budget = Math.min(room, align === 'center' ? cap * 1.6 : cap);
    const fitted = fitLabel(mark.label, budget, style.nameFont);
    if (budget < 16 || (fitted.truncated && (fitted.text.length < 4 || fitted.text === '…'))) {
      omitLabel(ctx, 'unreadable', mark.label);
      continue;
    }
    const w = measureText(fitted.text, style.nameFont).width;
    const box = { x: align === 'left' ? px : align === 'right' ? px - w : px - w / 2, y: midY - style.lineH / 2, width: w, height: style.lineH };
    if (box.y < area.y - 1 || box.y + box.height > area.y + area.height + 1) omitLabel(ctx, 'space', mark.label);
    else if (placed.some((p) => boxesOverlap(p, box, 2))) omitLabel(ctx, 'collision', mark.label);
    else {
      placed.push(box);
      addOverlayText(surface, tokens, {
        left: px, top: midY, text: mark.label, color: tokens.color.text, size: style.size,
        transform: align === 'left' ? 'translateY(-50%)' : align === 'right' ? 'translate(-100%,-50%)' : 'translate(-50%,-50%)',
        maxWidth: budget, path: '/labels', ...labelPaint(ctx, mark),
      });
      ctx.boxes.set(mark.key, box);
    }
  }
  drawPolarValues(ctx, marks, format);
}

/** Whether text centered `r` out on a wedge's midline lies inside it, clear of every edge. */
function wedgeHolds(s: Sector, r: number, width: number, height: number): boolean {
  const gap = 2.5;
  const a = (s.start + s.end) / 2;
  const half = (s.end - s.start - s.pad) / 2;
  const x = Math.abs(r * Math.sin(a));
  const y = Math.abs(r * Math.cos(a));
  if (r <= 0 || Math.hypot(Math.max(0, x - width / 2), Math.max(0, y - height / 2)) < s.inner + gap) return false;
  if (Math.hypot(x + width / 2, y + height / 2) > s.outer - gap) return false;
  // Every corner stays on the inner side of both straight edges (a wedge past a half turn has room to spare).
  return half >= Math.PI / 2 || [-width / 2, width / 2].every((dx) => [-height / 2, height / 2].every((dy) => {
    const out = r + dx * Math.sin(a) - dy * Math.cos(a);
    const across = Math.abs(dx * Math.cos(a) + dy * Math.sin(a));
    return out * Math.sin(half) - across * Math.cos(half) >= gap;
  }));
}

/**
 * Each wedge's value, centered inside it in contrast-aware ink. Values show
 * where they fit as long as most wedges can carry theirs; otherwise none do,
 * so the rose never reads as randomly annotated.
 */
function drawPolarValues(ctx: LabelContext, marks: readonly RadialBarMark[], format: string | undefined): void {
  const { surface, tokens } = ctx;
  const size = tokens.font.size.tiny;
  const font = fontString(size, tokens.font.family, tokens.font.weight.bold);
  const lineH = size * 1.2;
  const print = figurePrinter(marks.map(({ value }) => value), format);
  const plans = marks.filter((mark) => drawable(mark.arc)).map((mark) => {
    const s = mark.arc;
    const text = print(mark.value);
    const width = measureText(text, font).width;
    const a = (s.start + s.end) / 2;
    const along = (width * Math.abs(Math.sin(a)) + lineH * Math.abs(Math.cos(a))) / 2;
    const chevron = overflowSpot(mark);
    // An overflowing wedge's value moves in to clear the chevron at its rim.
    const r = Math.min(s.inner + (s.outer - s.inner) * 0.55, chevron ? chevron.r - chevron.size * 0.6 - 3 - along : Infinity);
    return { mark, text, r, fits: wedgeHolds(s, r, width, lineH) };
  });
  const fitting = plans.filter((plan) => plan.fits);
  const shown = fitting.length * 3 >= plans.length * 2 ? fitting : [];
  surface.labels?.omit({
    role: 'data-label', reason: 'space', required: false, count: plans.length - shown.length,
    example: plans.find((plan) => !shown.includes(plan))?.text, path: '/labels',
  });
  for (const { mark, text, r } of shown) {
    const s = mark.arc;
    const a = (s.start + s.end) / 2;
    // Ink is chosen against the (possibly dimmed) fill actually beneath it.
    const under = underColor(mark, ctx.paint);
    addOverlayText(surface, tokens, {
      left: mark.cx + r * Math.sin(a), top: mark.cy - r * Math.cos(a), text, size,
      color: under ? inkOn(under, tokens) : tokens.color.text, weight: tokens.font.weight.bold,
      transform: 'translate(-50%,-50%)', opacity: mark.alpha < 1 ? mark.alpha : undefined,
      background: under && mark.alpha >= 1 ? rgbaToCss(under) : undefined, path: '/labels',
    });
  }
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

/** The slot each hover focuses, so a moving hover can glide between slots. */
const HOVER_SLOTS = new WeakMap<Hover, { key: string; cx: number; cy: number; slot: Sector }>();

function buildInteraction(
  spec: RadialBarSpec,
  tokens: ThemeTokens,
  frame: Frame,
  model: RadialBarModel,
  marks: readonly RadialBarMark[],
  labelBoxes: ReadonlyMap<string, Rect>,
): InteractionModel {
  const categoryField = spec.encoding.category.field;
  const format = valueFormat(spec);
  const measureLabel = spec.encoding.value.title ?? spec.encoding.value.field;
  const focusOn = hoverFocusEnabled(spec);
  const veil = spec.background ?? tokens.color.background;
  const region = frame.area;
  const n = model.items.length;

  const indexAt = (px: number, py: number): number => {
    for (let i = 0; i < n; i++) {
      const box = labelBoxes.get(marks[i].key);
      if (box && px >= box.x - 2 && px <= box.x + box.width + 2 && py >= box.y && py <= box.y + box.height) return i;
    }
    const dx = px - frame.cx;
    const dy = py - frame.cy;
    const r = Math.hypot(dx, dy);
    let theta = Math.atan2(dx, -dy);
    if (theta < 0) theta += TAU;
    if (frame.layout === 'polar') {
      if (r > frame.radius + 2 || r < frame.hole - 2 || !(frame.span > 0)) return -1;
      return Math.min(n - 1, Math.floor(theta / frame.span));
    }
    if (theta > frame.sweep + EPSILON && frame.sweep < TAU - EPSILON) return -1;
    // The whole track band (its gap included) answers, so thin arcs are easy to hover.
    const half = Math.max(frame.tracks.pitch, frame.tracks.width) / 2;
    for (let i = 0; i < n; i++) if (Math.abs(r - frame.tracks.radii[i]) <= half) return i;
    return -1;
  };

  const paintHover = (ictx: CanvasRenderingContext2D, index: number, state: HoverPaintState): void => {
    const mark = marks[index];
    const prev = state.from ? HOVER_SLOTS.get(state.from) : undefined;
    const glide = prev && prev.key !== mark.key && state.glide < 1 ? state.glide : 1;
    const from = glide < 1 ? prev : undefined;
    const cx = from ? lerp(from.cx, mark.cx, glide) : mark.cx;
    const cy = from ? lerp(from.cy, mark.cy, glide) : mark.cy;
    const slot = from ? lerpSector(from.slot, mark.track, glide) : mark.track;
    if (focusOn) {
      // Everything recedes but the hovered category's track (or wedge slot) and its arc.
      paintCutoutVeil(ictx, region, veil, FOCUS_VEIL * state.focus, (c) => traceSector(c, cx, cy, slot));
      return;
    }
    // Hand-drawn charts (and `tooltip.focus: false`) outline the hovered slot instead.
    ictx.save();
    ictx.globalAlpha = state.focus;
    ictx.beginPath();
    traceSector(ictx, cx, cy, slot);
    ictx.lineWidth = 1.5;
    ictx.strokeStyle = tokens.color.text;
    ictx.stroke();
    ictx.restore();
  };

  return {
    region: { ...region },
    hitTest: (px, py) => {
      const i = indexAt(px, py);
      if (i < 0) return null;
      const item = model.items[i];
      const ratio = item.value / model.max;
      const rows: TooltipRow[] = [
        { swatch: item.color, label: measureLabel, value: formatMeasure(item.value, format) },
        { label: word('% of max'), value: formatValue(ratio, ratio >= 10 ? ',.0%' : '.1%'), muted: true },
      ];
      const hover: Hover = {
        key: item.key,
        anchorX: px,
        anchorY: py,
        content: { title: item.label, rows },
        paint: (ictx, state) => paintHover(ictx, i, state),
        draw: (ictx) => paintHover(ictx, i, { focus: 1, glide: 1 }),
      };
      HOVER_SLOTS.set(hover, { key: item.key, cx: marks[i].cx, cy: marks[i].cy, slot: marks[i].track });
      return hover;
    },
    pick: (px, py) => {
      const i = indexAt(px, py);
      if (i < 0) return null;
      return { kind: 'point', fields: [categoryField], tuples: [[model.items[i].category]] };
    },
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function drawRadialBar(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const rb = spec as RadialBarSpec;
  const content = drawTitleBlock(surface, tokens, size, rb.title, rb.padding);
  const model = buildRadialBarModel(rb, tokens, context?.sourceData);
  const sketch = resolveSketch(rb);
  const paint: PaintStyle = {
    tokens,
    pen: sketch ? new RoughPen(surface.marks.ctx, sketch) : null,
    track: rb.track === false ? null : trackColor(tokens),
    backdrop: knownBackdrop(surface, tokens),
  };
  const morph = morphInput<RadialBarMark[]>(context);

  if (model.items.length === 0 || content.width < 2 || content.height < 2) {
    // Arcs on screen shrink away; a later update grows its arcs back in.
    const leaving = morph ? morphKeyed(morph.from, [], morph.t, RADIAL_BAR_MORPH).exits : [];
    paintMarks(surface, leaving, paint);
    stashMorphFrame(surface, 'radialBar', leaving);
    drawNoData(surface, tokens, content, (rb.data?.length ?? 0) > 0 ? 'No values' : 'No data', 'aggregate');
    return;
  }

  const frame = planFrame(surface, rb, tokens, content, model);
  const finals = buildMarks(frame, model, rb, context);
  // Update morph: arcs travel from the ones on screen (tracks re-space, values
  // count, colors and highlights blend); new categories grow in, removed ones
  // shrink away beneath the rest.
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, RADIAL_BAR_MORPH) : null;
  const shown = moved ? [...moved.exits, ...moved.items] : finals;
  paintMarks(surface, shown, paint);
  stashMorphFrame(surface, 'radialBar', shown);
  surface.evidence?.data(model.represented, 'aggregate');

  const labelBoxes = new Map<string, Rect>();
  // Labels arrive with the final entrance frame; mid-morph, a category keeps
  // its label while at least half shown.
  if (frame.labels && finiteOr(context?.sweepProgress, 1) >= 1) {
    const labelled = moved ? shown.filter((mark) => mark.alpha >= 0.5) : finals;
    const ctx: LabelContext = { surface, tokens, spec: rb, frame, style: frame.labels, paint, boxes: labelBoxes };
    if (frame.layout === 'radial') drawRadialLabels(ctx, labelled);
    else drawPolarLabels(ctx, labelled);
  }

  return buildInteraction(rb, tokens, frame, model, finals, labelBoxes);
}