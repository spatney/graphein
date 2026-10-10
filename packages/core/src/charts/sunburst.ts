/**
 * Sunburst — a hierarchy as concentric rings. The innermost ring splits the total
 * by the first of `levels`; each ring outward subdivides its parent's arc by the
 * next level, so nested part-to-whole reads from the center out. The hierarchy
 * itself (sums, sorting, angles) is built by `runtime/sunburst.ts`.
 */

import { contrastRatio, oklabToOklch, oklabToRgb, oklchToOklab, parseColor, rgbaToCss, rgbToOklab } from '../color';
import { formatNumber, formatValue } from '../format';
import type { Hover, HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import type { MarkBoundary } from '../render/evidence';
import type { Surface } from '../render/surface';
import { ellipsize, fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolvePalette } from '../runtime/categories';
import { buildSunburstHierarchy, SUNBURST_TAU, type SunburstHierarchy, type SunburstNode } from '../runtime/sunburst';
import { arc } from '../shape';
import type { PathSink } from '../shape';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, SunburstSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, RGBA, Size } from '../types';
import { addOverlayText, drawCategoricalLegend, drawTitleBlock, type LegendEntry } from './chrome';
import { addCenteredEmptyMessage } from './emptyOverlay';
import { alphaForContrast, compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';
import { lerp, lerpValue, mixColor, morphInput, stashMorphFrame } from './morphFrame';
import type { RenderContext } from './index';

const TAU = SUNBURST_TAU;
const HALF_PI = Math.PI / 2;
/** Center hole as a fraction of the radius when `innerRadius` is unset. */
const DEFAULT_INNER_RADIUS = 0.32;
/** Arcs narrower than this (px, at their outer edge) are not painted; their rows still count. */
const MIN_ARC_PX = 0.5;
/** Innermost arcs below this share of the whole are too small to require an identifying label. */
const LABEL_MIN_SHARE = 0.01;
/** Clearance (px) kept between a label and its arc's edges. */
const LABEL_CLEAR = 1.5;
/** A label that would keep less than this fraction of its characters is omitted instead. */
const MIN_LABEL_KEEP = 0.5;
/** Fills fainter than this on the backdrop get a tone-on-tone hairline (the report's mark floor is 1.5). */
const PALE_CONTRAST = 1.6;
/** Ring tints stop short of this contrast with the backdrop so every arc stays distinct from it. */
const TINT_CONTRAST_FLOOR = 1.7;
const TEXT_CONTRAST = 4.5;
/** How far each ring outward mixes its family color toward the backdrop. */
const RING_TINT_STEP = 0.2;
const RING_TINT_MAX = 0.6;
/** Extra tint on every other sibling, so neighbours within a family read apart. */
const SIBLING_TINT = 0.07;
/** Fraction of the entrance each ring outward trails the one inside it. */
const SWEEP_LAG = 0.12;
const MAX_CORNER_RADIUS = 3;

/**
 * An arc as drawn — one "slot" of a frame — keyed by its level path so an update
 * can carry it to its new angles. Mid-morph a re-ordered arc briefly occupies two
 * slots (its old place closing, its new place opening), so slots also carry an
 * id unique within the frame and the id of the slot they sit inside.
 */
interface SunburstArc {
  key: string;
  parentKey: string | null;
  id: string;
  parentId: string | null;
  depth: number;
  label: string;
  /** Start/end angles (radians, 0 at 12 o'clock, clockwise). */
  a0: number;
  a1: number;
  /** Painted inner/outer radius (ring bounds less the separating gap). */
  r0: number;
  r1: number;
  color: string;
  value: number;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for arcs arriving or leaving mid-morph. */
  alpha: number;
  /** A departing slot: a removed arc, or the old place of a re-ordered one. */
  leaving?: boolean;
  /** Whether this slot may carry its name this frame (one copy of a moving arc at a time). */
  labelled?: boolean;
}

/** What the renderer stashes for update morphs: the arcs as drawn around their center. */
interface SunburstMorphFrame {
  cx: number;
  cy: number;
  total: number;
  arcs: SunburstArc[];
}

interface SunburstLayout {
  cx: number;
  cy: number;
  /** Outer radius of the outermost ring. */
  radius: number;
  /** Radius of the center hole. */
  hole: number;
  /** Radial thickness of one ring (before the separating gap). */
  thickness: number;
  rings: number;
  /** Background gap (px) between neighbouring arcs and rings. */
  gap: number;
}

type LegendPosition = 'top' | 'bottom' | 'left' | 'right';

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function usableLevels(levels: unknown): string[] {
  return Array.isArray(levels) ? levels.filter((level): level is string => typeof level === 'string' && level !== '') : [];
}

function innerRadiusOf(spec: SunburstSpec): number {
  const value = spec.innerRadius;
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 0.9) : DEFAULT_INNER_RADIUS;
}

function valueFormatOf(spec: SunburstSpec): string | undefined {
  const format = spec.format ?? spec.encoding?.value?.format;
  return typeof format === 'string' && format ? format : undefined;
}

function formatMeasure(value: number, format: string | undefined): string {
  return format ? formatValue(value, format) : formatNumber(value, ',');
}

function tooltipEnabled(spec: SunburstSpec): boolean {
  const tooltip = spec.tooltip;
  if (tooltip === false) return false;
  return !(tooltip && typeof tooltip === 'object' && tooltip.show === false);
}

/** Inset `rect` by the spec's optional `padding`. */
function padded(rect: Rect, padding: SunburstSpec['padding']): Rect {
  if (!padding || typeof padding !== 'object') return rect;
  const side = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  const top = side(padding.top);
  const left = side(padding.left);
  return {
    x: rect.x + left,
    y: rect.y + top,
    width: Math.max(0, rect.width - left - side(padding.right)),
    height: Math.max(0, rect.height - top - side(padding.bottom)),
  };
}

/** How the legend of innermost categories is decided: forced on or off, or as a fallback. */
interface LegendChoice {
  mode: 'on' | 'off' | 'auto';
  position: LegendPosition;
}

/**
 * Arcs are named in place, so the legend (of the innermost categories) is shown
 * when asked for or when arc labels are off. Left unset with labels on, it is a
 * fallback ('auto') for when an identifying innermost name cannot be placed.
 */
function legendChoice(spec: SunburstSpec, area: Rect, labelsOn: boolean, roots: number): LegendChoice {
  const legend = spec.legend;
  // A round chart has room beside it in landscape frames and below it in portrait ones.
  const auto: LegendPosition = area.width >= area.height ? 'right' : 'bottom';
  if (legend === false || roots === 0 || (legend && typeof legend === 'object' && legend.show === false)) {
    return { mode: 'off', position: auto };
  }
  const requested = legend && typeof legend === 'object' ? legend.position : undefined;
  const position = requested === 'top' || requested === 'bottom' || requested === 'left' || requested === 'right' ? requested : auto;
  if (legend === true || (legend != null && typeof legend === 'object')) return { mode: 'on', position };
  return { mode: labelsOn ? 'auto' : 'on', position };
}

function sunburstLayout(area: Rect, innerRadius: number, rings: number): SunburstLayout {
  const side = Math.max(0, Math.min(area.width, area.height));
  const radius = Math.max(0, side / 2 - Math.max(3, side * 0.02));
  const hole = radius * innerRadius;
  const count = Math.max(1, rings);
  return {
    cx: area.x + area.width / 2,
    cy: area.y + area.height / 2,
    radius,
    hole,
    thickness: (radius - hole) / count,
    rings: count,
    gap: clamp(radius * 0.01, 1, 2),
  };
}

/** Painted radii of ring `depth`: its band less half the separating gap on interior edges. */
function ringRadii(layout: SunburstLayout, depth: number): [number, number] {
  const inner = layout.hole + depth * layout.thickness;
  const half = Math.min(layout.gap / 2, layout.thickness * 0.25);
  return [depth > 0 ? inner + half : inner, depth < layout.rings - 1 ? inner + layout.thickness - half : inner + layout.thickness];
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

function paletteColors(spec: SunburstSpec, tokens: ThemeTokens): RGBA[] {
  const parse = (colors: unknown): RGBA[] => (Array.isArray(colors) ? colors : [])
    .map((color) => (typeof color === 'string' ? parseColor(color) : null))
    .filter((color): color is RGBA => color !== null);
  const own = parse(resolvePalette(spec.palette, tokens));
  if (own.length) return own;
  const theme = parse(tokens.color.palette);
  return theme.length ? theme : [{ r: 59, g: 130, b: 246, a: 1 }];
}

/**
 * `root` stepped a fraction toward `target`'s lightness in OKLCH, keeping its hue:
 * lighter steps fade into pastel tints, darker ones keep more chroma so receding
 * rings stay rich rather than muddy.
 */
function tintToward(root: RGBA, target: RGBA): (f: number) => RGBA {
  const from = oklabToOklch(rgbToOklab(root));
  const to = rgbToOklab(target);
  const fade = to.L >= from.L ? 1 : 0.45;
  return (f) => (f <= 0 ? root : oklabToRgb(oklchToOklab({ L: from.L + (to.L - from.L) * f, C: from.C * (1 - fade * f), h: from.h }), root.a));
}

/**
 * A descendant's color: its family (innermost ancestor) hue stepped toward the
 * backdrop a step per ring — lighter rings outward on light pages, receding ones
 * on dark — stopping short of losing contrast with the backdrop.
 */
function familyTint(root: RGBA, depth: number, index: number, target: RGBA | null): RGBA {
  if (depth === 0 || !target) return root;
  const wanted = Math.min(RING_TINT_MAX, depth * RING_TINT_STEP + (index % 2 === 1 ? SIBLING_TINT : 0));
  const mix = tintToward(root, target);
  const reaches = (f: number): boolean => contrastRatio(mix(f), target) >= TINT_CONTRAST_FLOOR;
  if (!reaches(0)) return root;
  if (reaches(wanted)) return mix(wanted);
  let lo = 0;
  let hi = wanted;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (reaches(mid)) lo = mid;
    else hi = mid;
  }
  return mix(lo);
}

interface NodeColor {
  css: string;
  rgba: RGBA;
}

function nodeColors(hierarchy: SunburstHierarchy, palette: RGBA[], target: RGBA | null): Map<string, NodeColor> {
  const out = new Map<string, NodeColor>();
  for (const node of hierarchy.nodes) {
    const root = palette[node.colorIndex % palette.length];
    const rgba = familyTint(root, node.depth, node.index, target);
    out.set(node.key, { css: rgbaToCss(rgba), rgba });
  }
  return out;
}

/**
 * Highlight alpha per node: an arc stays at full strength when its own path
 * matches the selection or any arc inside it does (so a selected leaf keeps its
 * ancestors lit); everything else dims.
 */
function emphasisAlphas(nodes: readonly SunburstNode[], levels: readonly string[], context?: RenderContext): Map<string, number> | null {
  const emphasis = context?.emphasis;
  if (!emphasis) return null;
  const lit = new Set<string>();
  for (const node of nodes) {
    const probe: Datum = {};
    node.path.forEach((value, i) => {
      probe[levels[i]] = value;
    });
    if (!emphasis.match(probe)) continue;
    for (let at: SunburstNode | null = node; at && !lit.has(at.key); at = at.parent) lit.add(at.key);
  }
  return new Map(nodes.map((node) => [node.key, lit.has(node.key) ? 1 : emphasis.dim]));
}

// ---------------------------------------------------------------------------
// Arcs
// ---------------------------------------------------------------------------

function finalArcs(
  hierarchy: SunburstHierarchy,
  layout: SunburstLayout,
  colors: Map<string, NodeColor>,
  alphas: Map<string, number> | null,
): SunburstArc[] {
  return hierarchy.nodes.map((node) => {
    const [r0, r1] = ringRadii(layout, node.depth);
    return {
      key: node.key,
      parentKey: node.parent?.key ?? null,
      id: node.key,
      parentId: node.parent?.key ?? null,
      depth: node.depth,
      label: node.label,
      a0: node.start,
      a1: node.end,
      r0,
      r1,
      color: colors.get(node.key)?.css ?? '#888888',
      value: node.value,
      emph: alphas?.get(node.key) ?? 1,
      alpha: 1,
      labelled: true,
    };
  });
}

/** An annular sector: angles (0 at 12 o'clock, clockwise) and painted radii. */
type ArcGeometry = Pick<SunburstArc, 'a0' | 'a1' | 'r0' | 'r1'>;

/**
 * The path of a painted arc — a constant-width background gap on both sides and
 * softly rounded corners — or null when it is too thin to paint.
 */
function arcShape(mark: ArcGeometry, gap: number): ((sink: PathSink, cx: number, cy: number) => void) | null {
  const span = mark.a1 - mark.a0;
  if (!(span > 0) || !(mark.r1 > mark.r0) || !Number.isFinite(span) || !Number.isFinite(mark.r1)) return null;
  const outer = span * mark.r1;
  if (!(outer >= MIN_ARC_PX)) return null;
  const pad = span >= TAU - 1e-9 ? 0 : Math.min(gap, outer * 0.5);
  return arc({
    innerRadius: Math.max(0, mark.r0),
    outerRadius: mark.r1,
    startAngle: mark.a0,
    endAngle: mark.a1,
    padAngle: pad > 0 ? 2 * Math.asin(Math.min(1, pad / (2 * mark.r1))) : 0,
    padRadius: mark.r1,
    cornerRadius: Math.min(MAX_CORNER_RADIUS, (mark.r1 - mark.r0) * 0.12),
  });
}

/** Axis-aligned bounds of an annular sector. */
function arcBounds(cx: number, cy: number, mark: SunburstArc): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (r: number, angle: number): void => {
    const x = cx + r * Math.sin(angle);
    const y = cy - r * Math.cos(angle);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  };
  const r0 = Math.max(0, mark.r0);
  visit(r0, mark.a0);
  visit(r0, mark.a1);
  visit(mark.r1, mark.a0);
  visit(mark.r1, mark.a1);
  for (let k = Math.ceil(mark.a0 / HALF_PI); k * HALF_PI <= mark.a1 && k <= 4; k++) visit(mark.r1, k * HALF_PI);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** A pale arc's identifying hairline: its own hue, deepened just enough to read. */
function paleBoundary(fill: RGBA, color: string, backdrop: RGBA | null, tokens: ThemeTokens, opacity: number): MarkBoundary | undefined {
  if (!backdrop || contrastRatio(compositeOver(fill, 1, backdrop), backdrop) >= PALE_CONTRAST) return undefined;
  return { color: toneForContrast(color, contrastTarget(backdrop, tokens), backdrop, PALE_CONTRAST), opacity, width: 1 };
}

/**
 * A hand-drawn hachure shade for an arc fill: shifted away from the fill's own
 * luminance (darker on light arcs, lighter on dark ones) so the marker streaks
 * stay visible on every family color.
 */
function textureShade(fill: RGBA): string {
  const lum = (0.299 * fill.r + 0.587 * fill.g + 0.114 * fill.b) / 255;
  const k = lum > 0.5 ? 0.68 : 1.4;
  const channel = (n: number) => Math.max(0, Math.min(255, Math.round(n * k)));
  return rgbaToCss({ r: channel(fill.r), g: channel(fill.g), b: channel(fill.b), a: 1 });
}

interface PaintStyle {
  cx: number;
  cy: number;
  gap: number;
  pen: RoughPen | null;
  separator: string;
  backdrop: RGBA | null;
  tokens: ThemeTokens;
}

/** Paint arcs in order; returns the ids of the slots that actually painted. */
function paintArcs(surface: Surface, arcs: readonly SunburstArc[], style: PaintStyle): Set<string> {
  const ctx = surface.marks.ctx;
  const painted = new Set<string>();
  ctx.save();
  if (style.pen) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = style.separator;
  }
  for (const mark of arcs) {
    const alpha = mark.emph * mark.alpha;
    if (!(alpha > 0)) continue;
    const shape = arcShape(mark, style.gap);
    if (!shape) continue;
    const fill = parseColor(mark.color);
    const boundary = style.pen || !fill ? undefined : paleBoundary(fill, mark.color, style.backdrop, style.tokens, alpha);
    ctx.globalAlpha = alpha;
    if (style.pen) {
      // A solid base keeps the family color (and the ink chosen for it) legible on
      // any page; a same-family hachure overlay adds the hand-drawn marker shading.
      const cx = style.cx;
      const cy = style.cy;
      const r0 = Math.max(0, mark.r0);
      style.pen.wedge(cx, cy, r0, mark.r1, mark.a0, mark.a1, { fill: mark.color, fillStyle: 'solid' });
      style.pen.wedge(cx, cy, r0, mark.r1, mark.a0, mark.a1, {
        fill: textureShade(fill ?? { r: 128, g: 128, b: 128, a: 1 }), fillStyle: 'hachure', fillAlpha: 0.4, hachureGap: 7, stroke: style.separator,
      });
    } else {
      ctx.fillStyle = mark.color;
      ctx.beginPath();
      shape(ctx, style.cx, style.cy);
      ctx.fill();
      if (boundary) {
        ctx.strokeStyle = boundary.color;
        ctx.lineWidth = boundary.width;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    painted.add(mark.id);
    const box = arcBounds(style.cx, style.cy, mark);
    surface.evidence?.mark('slice', box.x, box.y, box.width, box.height, mark.color, alpha, undefined, 1, undefined, mark.emph < 1, boundary);
  }
  ctx.restore();
  return painted;
}

// ---------------------------------------------------------------------------
// Update morph
// ---------------------------------------------------------------------------

function isMorphFrame(value: unknown): value is SunburstMorphFrame {
  const frame = value as Partial<SunburstMorphFrame> | null;
  return !!frame && Array.isArray(frame.arcs) && Number.isFinite(frame.cx) && Number.isFinite(frame.cy);
}

/**
 * Indices (into `seq`) of a longest strictly increasing subsequence — the
 * siblings that keep their relative order and can simply glide.
 */
function longestIncreasing(seq: readonly number[]): Set<number> {
  const tails: number[] = [];
  const prev = new Array<number>(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]] < seq[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
  return out;
}

/** One sibling slot of a morph frame, before it is packed into its parent's span. */
interface MorphEntry {
  from?: SunburstArc;
  to?: SunburstArc;
  /** Fraction of the parent's span this slot fills at the current progress. */
  weight: number;
  leaving: boolean;
  alpha: number;
  labelled: boolean;
  /** How the slot's own children are laid out: re-merged, or riding along on one side. */
  children: 'merge' | 'from' | 'to';
}

interface MorphContext {
  t: number;
  fromKids: Map<string | null, SunburstArc[]>;
  toKids: Map<string | null, SunburstArc[]>;
  /** The slot a key persists in: the frame's non-departing copy of it. */
  primary: Map<string, SunburstArc>;
  fromSpan: Map<string, number>;
  toSpan: Map<string, number>;
  radii(depth: number): [number, number];
  out: SunburstArc[];
  leavingOut: SunburstArc[];
  serial: number;
}

/** A slot's share of its parent's span in the frame it came from. */
function share(arc: SunburstArc, spans: Map<string, number>, parentId: string | null): number {
  const span = parentId == null ? TAU : spans.get(parentId) ?? 0;
  return span > 0 ? Math.max(0, (arc.a1 - arc.a0) / span) : 0;
}

/**
 * Merge the old and new children of a persisting arc. Siblings in the longest
 * run that kept their relative order glide; every other arc that persists
 * closes at its old place while it opens at its new one; removed arcs close and
 * new ones open. Weights interpolate, so the slots always tile the parent.
 */
function mergeSiblings(mc: MorphContext, fromParent: string | null, toParent: string | null): MorphEntry[] {
  const { t } = mc;
  const olds = mc.fromKids.get(fromParent) ?? [];
  const news = mc.toKids.get(toParent) ?? [];
  const newIndex = new Map(news.map((arc, i) => [arc.key, i]));
  const paired = olds.filter((arc) => !arc.leaving && mc.primary.get(arc.key) === arc && newIndex.has(arc.key));
  const keep = longestIncreasing(paired.map((arc) => newIndex.get(arc.key)!));
  const anchors = new Set(paired.filter((_, i) => keep.has(i)).map((arc) => arc.key));
  const fromOf = new Map(paired.map((arc) => [arc.key, arc]));
  const entries: MorphEntry[] = [];
  const leave = (arc: SunburstArc): void => {
    const moved = fromOf.get(arc.key) === arc;
    entries.push({
      from: arc,
      weight: share(arc, mc.fromSpan, fromParent) * (1 - t),
      leaving: true,
      alpha: moved ? arc.alpha : arc.alpha * (1 - t),
      // A leaving name stays until its arc is half gone, as an arriving one appears.
      labelled: t < 0.5 && (moved || arc.labelled !== false),
      children: 'from',
    });
  };
  const arrive = (arc: SunburstArc): void => {
    const source = fromOf.get(arc.key);
    entries.push({
      from: source,
      to: arc,
      weight: share(arc, mc.toSpan, toParent) * t,
      leaving: false,
      alpha: source ? lerp(source.alpha, 1, t) : t,
      labelled: t >= 0.5,
      children: 'to',
    });
  };
  let o = 0;
  let n = 0;
  for (const target of news) {
    if (!anchors.has(target.key)) continue;
    const source = fromOf.get(target.key)!;
    while (o < olds.length && olds[o] !== source) leave(olds[o++]);
    while (n < news.length && news[n] !== target) arrive(news[n++]);
    entries.push({
      from: source,
      to: target,
      weight: lerp(share(source, mc.fromSpan, fromParent), share(target, mc.toSpan, toParent), t),
      leaving: false,
      alpha: lerp(source.alpha, 1, t),
      labelled: lerp(source.alpha, 1, t) >= 0.5,
      children: 'merge',
    });
    o++;
    n++;
  }
  while (o < olds.length) leave(olds[o++]);
  while (n < news.length) arrive(news[n++]);
  return entries;
}

/** Children of a slot that arrives or departs whole: they keep their shares and ride along. */
function ridingSiblings(mc: MorphContext, side: 'from' | 'to', parentId: string, parent: MorphEntry): MorphEntry[] {
  const kids = side === 'from' ? mc.fromKids.get(parentId) ?? [] : mc.toKids.get(parentId) ?? [];
  const spans = side === 'from' ? mc.fromSpan : mc.toSpan;
  return kids.map((arc) => ({
    from: side === 'from' ? arc : undefined,
    to: side === 'to' ? arc : undefined,
    weight: share(arc, spans, parentId),
    leaving: parent.leaving,
    alpha: side === 'from' ? Math.min(arc.alpha, parent.alpha) : parent.alpha,
    labelled: parent.labelled,
    children: side,
  }));
}

/** Pack `entries` into [start, start + span] and recurse into their children. */
function packSiblings(mc: MorphContext, entries: readonly MorphEntry[], start: number, span: number, parentId: string | null): void {
  let cursor = start;
  for (const entry of entries) {
    const a0 = cursor;
    const a1 = cursor + entry.weight * span;
    cursor = a1;
    const { from, to } = entry;
    const base = (to ?? from)!;
    const [r0, r1] = mc.radii(base.depth);
    const t = mc.t;
    const id = entry.leaving ? `${base.key}\u0001${mc.serial++}` : base.key;
    const slot: SunburstArc = {
      key: base.key,
      parentKey: base.parentKey,
      id,
      parentId,
      depth: base.depth,
      label: base.label,
      a0,
      a1,
      r0,
      r1,
      color: from && to ? mixColor(from.color, to.color, t) : base.color,
      value: from && to ? lerpValue(from.value, to.value, t) : base.value,
      emph: from && to ? lerp(from.emph, to.emph, t) : base.emph,
      alpha: entry.alpha,
      leaving: entry.leaving || undefined,
      labelled: entry.labelled,
    };
    (entry.leaving ? mc.leavingOut : mc.out).push(slot);
    const children = entry.children === 'merge'
      ? mergeSiblings(mc, from!.id, to!.key)
      : entry.children === 'from'
        ? ridingSiblings(mc, 'from', from!.id, entry)
        : ridingSiblings(mc, 'to', to!.key, entry);
    if (children.length) packSiblings(mc, children, a0, a1 - a0, id);
  }
}

/**
 * The arcs mid-update: every ring re-packs its siblings' interpolated shares
 * inside its parent's current span, so rings stay closed — no gaps, no overlaps
 * — while arcs grow, shrink, open and close. Children always sit inside their
 * parent, and the center glides between layouts. Departing slots come first so
 * they paint beneath.
 */
function morphArcs(from: SunburstMorphFrame, finals: readonly SunburstArc[], layout: SunburstLayout, t: number): SunburstArc[] {
  const group = (arcs: readonly SunburstArc[], parent: (arc: SunburstArc) => string | null): Map<string | null, SunburstArc[]> => {
    const out = new Map<string | null, SunburstArc[]>();
    for (const arc of arcs) {
      const key = parent(arc);
      const list = out.get(key);
      if (list) list.push(arc);
      else out.set(key, [arc]);
    }
    return out;
  };
  // Older stashes (and static frames) key slots by path alone.
  const olds = from.arcs
    .filter((arc) => arc && typeof arc.key === 'string' && [arc.a0, arc.a1, arc.r0, arc.r1].every(Number.isFinite))
    .map((arc) => ({ ...arc, id: arc.id ?? arc.key, parentId: arc.parentId !== undefined ? arc.parentId : arc.parentKey }));
  const fromKids = group(olds, (arc) => arc.parentId);
  for (const list of fromKids.values()) list.sort((a, b) => a.a0 - b.a0 || a.a1 - b.a1);
  const primary = new Map<string, SunburstArc>();
  for (const arc of olds) if (!arc.leaving && !primary.has(arc.key)) primary.set(arc.key, arc);
  const fromRings = new Map<number, [number, number]>();
  for (const arc of olds) if (!fromRings.has(arc.depth)) fromRings.set(arc.depth, [arc.r0, arc.r1]);
  const toDepths = new Set(finals.map((arc) => arc.depth));
  const mc: MorphContext = {
    t,
    fromKids,
    toKids: group(finals, (arc) => arc.parentKey),
    primary,
    fromSpan: new Map(olds.map((arc) => [arc.id, arc.a1 - arc.a0])),
    toSpan: new Map(finals.map((arc) => [arc.key, arc.a1 - arc.a0])),
    // Rings present on both sides travel to their new radii; others keep theirs.
    radii: (depth) => {
      const before = fromRings.get(depth);
      const after = ringRadii(layout, depth);
      if (before && toDepths.has(depth)) return [lerp(before[0], after[0], t), lerp(before[1], after[1], t)];
      return before ?? after;
    },
    out: [],
    leavingOut: [],
    serial: 0,
  };
  packSiblings(mc, mergeSiblings(mc, null, null), 0, TAU, null);
  return [...mc.leavingOut, ...mc.out];
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

interface LabelStyle {
  size: number;
  weight: number;
  font: string;
  /** Height of the box a label must fit (its em box). */
  height: number;
}

/** The arc a label must fit inside, with the clearance it keeps from each edge. */
interface LabelRegion {
  cx: number;
  cy: number;
  a0: number;
  a1: number;
  r0: number;
  r1: number;
  /** Required distance from either straight edge (half the gap plus clearance). */
  edgeClear: number;
  full: boolean;
}

interface LabelCandidate {
  rot: number;
  at(width: number): [number, number];
}

interface LabelPlacement {
  x: number;
  y: number;
  rot: number;
  /** Width the text may occupy (its full width when it fits). */
  budget: number;
  style: LabelStyle;
}

type LabelPlan = { placement: LabelPlacement } | { omitted: 'space' | 'unreadable' };

function normAngle(angle: number): number {
  const n = angle % TAU;
  return n < 0 ? n + TAU : n;
}

/** Text along the ring, kept upright (flipped on the lower half). */
function tangentRotation(angle: number): number {
  const n = normAngle(angle);
  if (n > HALF_PI && n < 3 * HALF_PI) return n - Math.PI;
  return n >= 3 * HALF_PI ? n - TAU : n;
}

/** Text along the radius: outward on the right half, inward on the left. */
function radialRotation(angle: number): number {
  const n = normAngle(angle);
  return n <= Math.PI ? n - HALF_PI : n - 3 * HALF_PI;
}

function segmentDistance(px: number, py: number, qx: number, qy: number): number {
  const dx = qx - px;
  const dy = qy - py;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(-(px * dx + py * dy) / len2, 0, 1) : 0;
  return Math.hypot(px + t * dx, py + t * dy);
}

function angularClear(region: LabelRegion, x: number, y: number): boolean {
  const r = Math.hypot(x, y);
  let phi = Math.atan2(x, -y);
  if (phi < 0) phi += TAU;
  if (phi < region.a0 || phi > region.a1) return false;
  const fromStart = phi - region.a0;
  const toEnd = region.a1 - phi;
  const clearStart = fromStart >= HALF_PI ? r : r * Math.sin(fromStart);
  const clearEnd = toEnd >= HALF_PI ? r : r * Math.sin(toEnd);
  return clearStart >= region.edgeClear && clearEnd >= region.edgeClear;
}

/** Whether a `width`×`height` text box centred at (px, py), rotated by `rot`, lies inside the arc. */
function boxFits(region: LabelRegion, px: number, py: number, rot: number, width: number, height: number): boolean {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const hw = width / 2;
  const hh = height / 2;
  const xs = [-hw, hw, hw, -hw];
  const ys = [-hh, -hh, hh, hh];
  const pts: number[] = [];
  for (let i = 0; i < 4; i++) {
    const x = px - region.cx + xs[i] * cos - ys[i] * sin;
    const y = py - region.cy + xs[i] * sin + ys[i] * cos;
    if (Math.hypot(x, y) > region.r1 - LABEL_CLEAR) return false;
    pts.push(x, y);
  }
  if (region.r0 > 0) {
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      if (segmentDistance(pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1]) < region.r0 + LABEL_CLEAR) return false;
    }
  }
  if (region.full) return true;
  // Up to a half-turn the clear zone is convex, so the corners decide; wider arcs
  // also check points along each edge.
  const steps = region.a1 - region.a0 > Math.PI ? 4 : 1;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    for (let s = 0; s < steps; s++) {
      const f = s / steps;
      const x = pts[i * 2] + (pts[j * 2] - pts[i * 2]) * f;
      const y = pts[i * 2 + 1] + (pts[j * 2 + 1] - pts[i * 2 + 1]) * f;
      if (!angularClear(region, x, y)) return false;
    }
  }
  return true;
}

/** Horizontal, along-the-ring and along-the-radius placements for an arc. */
function labelCandidates(region: LabelRegion, height: number): LabelCandidate[] {
  const mid = region.full ? 0 : (region.a0 + region.a1) / 2;
  const rm = (Math.max(0, region.r0) + region.r1) / 2;
  const at = (r: number): [number, number] => [region.cx + r * Math.sin(mid), region.cy - r * Math.cos(mid)];
  const tangent = tangentRotation(mid);
  const radial = radialRotation(mid);
  return [
    { rot: 0, at: () => at(rm) },
    { rot: tangent, at: () => at(rm) },
    { rot: tangent, at: () => at(Math.max(0, region.r0) + LABEL_CLEAR + height / 2) },
    { rot: radial, at: () => at(rm) },
    { rot: radial, at: (width) => at(region.r1 - LABEL_CLEAR - width / 2) },
  ];
}

function candidateFits(region: LabelRegion, candidate: LabelCandidate, width: number, height: number): boolean {
  const [x, y] = candidate.at(width);
  return boxFits(region, x, y, candidate.rot, width, height);
}

/** The widest text (up to `full`) a candidate placement can hold. */
function candidateRoom(region: LabelRegion, candidate: LabelCandidate, full: number, height: number): number {
  if (!candidateFits(region, candidate, 1, height)) return 0;
  let lo = 1;
  let hi = full;
  for (let i = 0; i < 16 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2;
    if (candidateFits(region, candidate, mid, height)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Graphemes of `shown` before its ellipsis (the whole string when it was not shortened). */
function keptGraphemes(shown: string): number {
  return [...shown.replace(/…$/, '')].length;
}

/** A shortened name must keep at least half its characters and never fewer than three. */
function readableShortening(shown: string, text: string): boolean {
  if (!shown || shown === '…') return false;
  const total = [...text].length;
  const kept = keptGraphemes(shown);
  // Also judged by code units, as the render report measures severe truncation.
  return kept >= Math.min(total, Math.max(3, Math.ceil(total * MIN_LABEL_KEEP))) && shown.length / text.length >= MIN_LABEL_KEEP;
}

/**
 * Where an arc's name goes: the most upright orientation that holds the whole
 * name (trying the smaller label size too), else the roomiest one holding at
 * least half of it, ellipsized — or nothing.
 */
function planArcLabel(region: LabelRegion, text: string, styles: readonly LabelStyle[]): LabelPlan {
  if (!text) return { omitted: 'space' };
  for (const style of styles) {
    const full = measureText(text, style.font).width;
    let best: LabelCandidate | null = null;
    for (const candidate of labelCandidates(region, style.height)) {
      if (best && Math.abs(candidate.rot) >= Math.abs(best.rot)) continue;
      if (candidateFits(region, candidate, full, style.height)) best = candidate;
    }
    if (best) {
      const [x, y] = best.at(full);
      return { placement: { x, y, rot: best.rot, budget: full, style } };
    }
  }
  let roomy = false;
  for (const style of styles) {
    const full = measureText(text, style.font).width;
    let best: { candidate: LabelCandidate; width: number; shown: string; kept: number } | null = null;
    for (const candidate of labelCandidates(region, style.height)) {
      const width = candidateRoom(region, candidate, full, style.height);
      if (!(width > 0)) continue;
      const shown = ellipsize(text, width, style.font);
      if (!shown || shown === '…') continue;
      roomy = true;
      const kept = keptGraphemes(shown);
      if (!best || kept > best.kept || (kept === best.kept && Math.abs(candidate.rot) < Math.abs(best.candidate.rot))) {
        best = { candidate, width, shown, kept };
      }
    }
    if (best && readableShortening(best.shown, text)) {
      const [x, y] = best.candidate.at(best.width);
      return { placement: { x, y, rot: best.candidate.rot, budget: best.width, style } };
    }
  }
  return { omitted: roomy ? 'unreadable' : 'space' };
}

function labelStyles(tokens: ThemeTokens, depth: number): LabelStyle[] {
  const weight = depth === 0 ? tokens.font.weight.bold : tokens.font.weight.medium;
  const sizes = [tokens.font.size.small, tokens.font.size.tiny].filter((size, i, all) => size > 0 && all.indexOf(size) === i);
  // Fit the em box: the ledger's 1.2× line box overhangs it by less than LABEL_CLEAR,
  // so a placed label's recorded box still stays inside its own arc.
  return sizes.map((size) => ({ size, weight, font: fontString(size, tokens.font.family, weight), height: size }));
}

function rotateTransform(rot: number): string {
  const degrees = (rot * 180) / Math.PI;
  return Math.abs(degrees) < 0.05 ? 'translate(-50%,-50%)' : `translate(-50%,-50%) rotate(${degrees.toFixed(2)}deg)`;
}

interface LabelContext {
  surface: Surface;
  tokens: ThemeTokens;
  cx: number;
  cy: number;
  gap: number;
  backdrop: RGBA | null;
  total: number;
  /** The legend names the innermost ring's arcs. */
  legendNamesRoots: boolean;
}

/** The part of an arc a label may occupy: clear of its padded edges. */
function labelRegion(mark: ArcGeometry, cx: number, cy: number, gap: number): LabelRegion {
  const span = mark.a1 - mark.a0;
  const full = span >= TAU - 1e-9;
  const pad = full ? 0 : Math.min(gap, span * mark.r1 * 0.5);
  return { cx, cy, a0: mark.a0, a1: mark.a1, r0: mark.r0, r1: mark.r1, edgeClear: pad / 2 + LABEL_CLEAR, full };
}

/**
 * Whether the static layout would lose an identifying innermost name — an arc
 * of at least {@link LABEL_MIN_SHARE} whose name cannot be placed — the one case
 * where the legend steps in unasked. A pure probe: nothing is drawn.
 */
function rootsNeedLegend(hierarchy: SunburstHierarchy, layout: SunburstLayout, tokens: ThemeTokens): boolean {
  if (!(hierarchy.total > 0) || !(layout.radius > 0) || !(layout.thickness > 0)) return false;
  const [r0, r1] = ringRadii(layout, 0);
  const styles = labelStyles(tokens, 0);
  return hierarchy.roots.some((root) => {
    if (!(root.share >= LABEL_MIN_SHARE)) return false;
    const mark: ArcGeometry = { a0: root.start, a1: root.end, r0, r1 };
    if (!arcShape(mark, layout.gap)) return true;
    return 'omitted' in planArcLabel(labelRegion(mark, layout.cx, layout.cy, layout.gap), root.label, styles);
  });
}

/** Name each arc in place where it fits, with ink chosen against the arc's own fill. */
function drawArcLabels(arcs: readonly SunburstArc[], painted: ReadonlySet<string>, lc: LabelContext): void {
  const { surface, tokens } = lc;
  const styleCache = new Map<number, LabelStyle[]>();
  for (const mark of arcs) {
    // The innermost ring's names identify each color family (unless the legend
    // names them); outer rings are best-effort detail, identified by family color
    // and tooltip, so their omissions are disclosed as optional.
    const omit = (reason: 'space' | 'unreadable'): void => surface.labels?.omit({
      role: 'data-label',
      reason,
      required: mark.depth === 0 && !lc.legendNamesRoots && lc.total > 0 && mark.value / lc.total >= LABEL_MIN_SHARE,
      example: mark.label,
      path: '/labels',
    });
    if (!painted.has(mark.id)) {
      omit('space');
      continue;
    }
    let styles = styleCache.get(mark.depth);
    if (!styles) styleCache.set(mark.depth, (styles = labelStyles(tokens, mark.depth)));
    const plan = planArcLabel(labelRegion(mark, lc.cx, lc.cy, lc.gap), mark.label, styles);
    if ('omitted' in plan) {
      omit(plan.omitted);
      continue;
    }
    const { placement } = plan;
    const fill = parseColor(mark.color) ?? { r: 128, g: 128, b: 128, a: 1 };
    const alpha = mark.emph * mark.alpha;
    // Judge ink against the exact (rounded) color the label ledger records.
    const background = rgbaToCss(lc.backdrop ? compositeOver(fill, alpha, lc.backdrop) : { ...fill, a: 1 });
    const under = parseColor(background) ?? { ...fill, a: 1 };
    const ink = inkOn(under, tokens, TEXT_CONTRAST);
    const opacity = alpha < 1 ? alphaForContrast(ink, alpha, under, TEXT_CONTRAST + 0.05) : 1;
    addOverlayText(surface, tokens, {
      left: placement.x,
      top: placement.y,
      text: mark.label,
      maxWidth: placement.budget,
      color: ink,
      size: placement.style.size,
      weight: placement.style.weight,
      transform: rotateTransform(placement.rot),
      opacity: opacity < 1 ? opacity : undefined,
      background,
      role: 'data-label',
      path: '/labels',
    });
  }
}

/** The grand total (large) under a muted caption, inside the center hole. */
function drawCenterTotal(
  surface: Surface,
  tokens: ThemeTokens,
  spec: SunburstSpec,
  cx: number,
  cy: number,
  hole: number,
  total: number,
  backdrop: RGBA | null,
): void {
  if (!(hole > 0)) return;
  const format = valueFormatOf(spec);
  const candidates = format ? [formatValue(total, format)] : [formatNumber(total, ','), formatNumber(total, 's')];
  const usable = hole - 4;
  const fits = (width: number, lineHeight: number, centerY: number): boolean =>
    Math.hypot(width / 2, Math.abs(centerY) + lineHeight / 2) <= usable;
  const ink = contrastTarget(backdrop, tokens);
  const mutedRgba = parseColor(tokens.color.textMuted);
  const muted = !backdrop || (mutedRgba && mutedRgba.a >= 1 && contrastRatio(mutedRgba, backdrop) >= TEXT_CONTRAST) ? tokens.color.textMuted : ink;
  const background = backdrop ? rgbaToCss(backdrop) : undefined;
  const caption = spec.encoding?.value?.title ?? 'Total';
  const captionSize = hole >= 64 ? tokens.font.size.small : tokens.font.size.tiny;
  const captionFont = fontString(captionSize, tokens.font.family, tokens.font.weight.normal);
  const captionHeight = captionSize * 1.2;
  const sizes = [clamp(Math.round(hole * 0.3), tokens.font.size.large, 28), tokens.font.size.large, tokens.font.size.base]
    .filter((size, i, all) => all.indexOf(size) === i);

  // Prefer the total with its caption (shrinking the number if needed); the caption
  // is secondary, so it shows only whole — failing that, the total stands alone.
  for (const withCaption of caption !== '' ? [true, false] : [false]) {
    for (const size of sizes) {
      const weight = tokens.font.weight.bold;
      const font = fontString(size, tokens.font.family, weight);
      const height = size * 1.2;
      for (const text of candidates) {
        const width = measureText(text, font).width;
        const block = captionHeight + height;
        const captionY = -block / 2 + captionHeight / 2;
        const totalY = withCaption ? block / 2 - height / 2 : 0;
        if (!fits(width, height, totalY)) continue;
        if (withCaption && !fits(measureText(caption, captionFont).width, captionHeight, captionY)) continue;
        addOverlayText(surface, tokens, {
          left: cx, top: cy + totalY, text, color: ink, size, weight,
          transform: 'translate(-50%,-50%)', background, role: 'data-label', path: '/encoding/value',
        });
        if (withCaption) {
          addOverlayText(surface, tokens, {
            left: cx, top: cy + captionY, text: caption, color: muted, size: captionSize,
            transform: 'translate(-50%,-50%)', background, role: 'data-label', path: '/encoding/value/title',
          });
        }
        return;
      }
    }
  }
  surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, example: candidates[0], path: '/innerRadius' });
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

function pct(value: number): string {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

function buildSunburstInteraction(
  spec: SunburstSpec,
  tokens: ThemeTokens,
  region: Rect,
  layout: SunburstLayout,
  hierarchy: SunburstHierarchy,
  arcs: readonly SunburstArc[],
  levels: readonly string[],
): InteractionModel {
  const format = valueFormatOf(spec);
  const valueLabel = spec.encoding?.value?.title ?? spec.encoding?.value?.field ?? 'Value';
  const arcsByKey = new Map(arcs.map((mark) => [mark.key, mark]));
  const rings: SunburstNode[][] = [];
  for (const node of hierarchy.nodes) (rings[node.depth] ??= []).push(node);
  const showTooltip = tooltipEnabled(spec);
  const focusOn = hoverFocusEnabled(spec);
  const veil = spec.background ?? tokens.color.background;

  const nodeAt = (px: number, py: number): SunburstNode | null => {
    const dx = px - layout.cx;
    const dy = py - layout.cy;
    const r = Math.hypot(dx, dy);
    if (!(layout.thickness > 0) || r < layout.hole || r > layout.radius) return null;
    const ring = rings[Math.min(rings.length - 1, Math.floor((r - layout.hole) / layout.thickness))];
    if (!ring) return null;
    let theta = Math.atan2(dx, -dy);
    if (theta < 0) theta += TAU;
    let lo = 0;
    let hi = ring.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const node = ring[mid];
      if (theta < node.start) hi = mid - 1;
      else if (theta >= node.end) lo = mid + 1;
      else return node;
    }
    return null;
  };

  /** The hovered arc, the arcs it sits inside, and the arcs inside it. */
  const lineage = (node: SunburstNode): SunburstNode[] => {
    const out: SunburstNode[] = [];
    for (let at = node.parent; at; at = at.parent) out.push(at);
    const stack = [node];
    while (stack.length) {
      const next = stack.pop()!;
      out.push(next);
      stack.push(...next.children);
    }
    return out;
  };

  const paintFocus = (ictx: CanvasRenderingContext2D, node: SunburstNode, strength: number): void => {
    if (!(strength > 0)) return;
    if (focusOn) {
      const family = lineage(node);
      paintCutoutVeil(ictx, region, veil, FOCUS_VEIL * strength, (c) => {
        for (const member of family) {
          const mark = arcsByKey.get(member.key);
          const shape = mark && arcShape(mark, layout.gap);
          if (shape) shape(c, layout.cx, layout.cy);
        }
      });
    }
    const mark = arcsByKey.get(node.key);
    const shape = mark && arcShape(mark, layout.gap);
    if (!shape) return;
    ictx.save();
    ictx.globalAlpha = Math.min(1, strength);
    ictx.lineJoin = 'round';
    for (const [width, color] of [[3, veil], [1.5, tokens.color.text]] as const) {
      ictx.beginPath();
      shape(ictx, layout.cx, layout.cy);
      ictx.lineWidth = width;
      ictx.strokeStyle = color;
      ictx.stroke();
    }
    ictx.restore();
  };

  return {
    region: { x: region.x, y: region.y, width: region.width, height: region.height },
    hitTest: (px, py) => {
      if (!showTooltip) return null;
      const node = nodeAt(px, py);
      if (!node) return null;
      const mark = arcsByKey.get(node.key);
      const rows: TooltipRow[] = [{ swatch: mark?.color, label: valueLabel, value: formatMeasure(node.value, format) }];
      if (node.parent) rows.push({ label: `% of ${node.parent.label}`, value: pct(node.value / node.parent.value), muted: true });
      rows.push({ label: '% of total', value: pct(node.share), muted: true });
      const hover: Hover = {
        key: node.key,
        anchorX: px,
        anchorY: py,
        content: { title: node.labels.join(' › '), rows },
        paint: (ictx: CanvasRenderingContext2D, state: HoverPaintState) => paintFocus(ictx, node, state.focus),
        draw: (ictx: CanvasRenderingContext2D) => paintFocus(ictx, node, 1),
      };
      return hover;
    },
    pick: (px, py) => {
      const node = nodeAt(px, py);
      if (!node) return null;
      return { kind: 'point', fields: levels.slice(0, node.depth + 1), tuples: [[...node.path]] };
    },
  };
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

/** How far ring `depth` has swept at entrance progress `t`: inner rings lead slightly. */
function sweepLimit(t: number, depth: number, rings: number): number {
  if (!(t < 1)) return Infinity;
  const lag = rings > 1 ? Math.min(SWEEP_LAG, 0.5 / (rings - 1)) : 0;
  return clamp((t - depth * lag) / (1 - (rings - 1) * lag), 0, 1) * TAU;
}

export function drawSunburst(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const sunburst = spec as SunburstSpec;
  const levels = usableLevels(sunburst.levels);
  const rows = Array.isArray(sunburst.data) ? sunburst.data : [];
  const hierarchy = buildSunburstHierarchy(rows, levels, sunburst.encoding?.value?.field ?? '', {
    sort: sunburst.sort,
    colorRows: Array.isArray(context?.sourceData) ? context.sourceData : undefined,
  });
  const labelsOn = sunburst.labels !== false;
  // Morph frames paint on a transient view; its owner's ledger knows the backdrop.
  const backdrop = knownBackdrop(surface, tokens);
  const colors = nodeColors(hierarchy, paletteColors(sunburst, tokens), backdrop ?? parseColor(tokens.color.background));

  const content = drawTitleBlock(surface, tokens, size, sunburst.title);
  const innerRadius = innerRadiusOf(sunburst);
  const legend = legendChoice(sunburst, content, labelsOn, hierarchy.roots.length);
  // One probe of the legend-free layout decides a fallback legend; the final
  // layout then reserves it and is not revisited, so the choice cannot oscillate.
  const showLegend = legend.mode === 'on' || (legend.mode === 'auto' &&
    rootsNeedLegend(hierarchy, sunburstLayout(padded(content, sunburst.padding), innerRadius, hierarchy.depth), tokens));
  const legendEntries: LegendEntry[] = hierarchy.roots.map((root) => ({
    label: root.label, color: colors.get(root.key)?.css ?? '#888888', symbol: 'square',
  }));
  const area = padded(showLegend ? drawCategoricalLegend(surface, tokens, content, legendEntries, legend.position) : content, sunburst.padding);
  const layout = sunburstLayout(area, innerRadius, hierarchy.depth);

  const sketch = resolveSketch(sunburst);
  const separator = parseColor(tokens.color.background) ? tokens.color.background : tokens.color.border;
  const morph = morphInput<SunburstMorphFrame>(context);
  const from = morph && isMorphFrame(morph.from) ? morph.from : null;
  const t = morph?.t ?? 1;
  const paintStyle = (cx: number, cy: number): PaintStyle => ({
    cx, cy, gap: layout.gap, pen: sketch ? new RoughPen(surface.marks.ctx, sketch) : null, separator, backdrop, tokens,
  });

  if (hierarchy.total <= 0 || !(layout.radius > 0) || !(layout.thickness > 0)) {
    // Arcs on screen close away; a later update opens its arcs in.
    const leaving = from ? morphArcs(from, [], layout, t) : [];
    stashMorphFrame<SunburstMorphFrame>(surface, 'sunburst', { cx: from?.cx ?? layout.cx, cy: from?.cy ?? layout.cy, total: 0, arcs: leaving });
    if (from && leaving.length) paintArcs(surface, leaving, paintStyle(from.cx, from.cy));
    addCenteredEmptyMessage(surface, tokens, area, rows.length ? 'No positive values' : 'No data');
    return;
  }

  const finals = finalArcs(hierarchy, layout, colors, emphasisAlphas(hierarchy.nodes, levels, context));
  let drawn = finals;
  let cx = layout.cx;
  let cy = layout.cy;
  let total = hierarchy.total;
  if (from) {
    // Update morph: arcs grow, shrink and re-pack inside their parents from the
    // ones on screen; new arcs open, removed ones close away beneath.
    drawn = morphArcs(from, finals, layout, t);
    cx = lerp(from.cx, layout.cx, t);
    cy = lerp(from.cy, layout.cy, t);
    total = lerpValue(Number.isFinite(from.total) ? from.total : 0, hierarchy.total, t);
  }
  // Entrance: arcs sweep clockwise from 12 o'clock, inner rings leading slightly.
  const sweep = context?.sweepProgress ?? 1;
  const sweeping = sweep < 1;
  if (sweeping) {
    drawn = drawn.map((mark) => ({ ...mark, a1: Math.max(mark.a0, Math.min(mark.a1, sweepLimit(sweep, mark.depth, layout.rings))) }));
  }
  stashMorphFrame<SunburstMorphFrame>(surface, 'sunburst', { cx, cy, total, arcs: drawn });

  const painted = paintArcs(surface, drawn, paintStyle(cx, cy));
  let reduced = 0;
  for (const node of hierarchy.nodes) if (!painted.has(node.key)) reduced += node.ownRows;
  surface.evidence?.data(hierarchy.representedRows, 'aggregate', reduced);

  // Labels and the total arrive with the final frame of the sweep.
  if (!sweeping) {
    if (labelsOn) {
      drawArcLabels(from ? drawn.filter((mark) => mark.labelled) : drawn, painted, {
        surface, tokens, cx, cy, gap: layout.gap, backdrop, total,
        legendNamesRoots: showLegend,
      });
    }
    drawCenterTotal(surface, tokens, sunburst, cx, cy, layout.hole, total, backdrop);
  }

  return buildSunburstInteraction(sunburst, tokens, area, layout, hierarchy, finals, levels);
}
