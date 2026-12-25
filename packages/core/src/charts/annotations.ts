/**
 * Reference annotations for cartesian charts — lines, bands, and threshold zones.
 *
 * A cross-cutting overlay primitive available to every cartesian chart via
 * `spec.annotations`. Marks (the rule strokes and band fills) are painted on the
 * marks canvas; labels live in the HTML overlay for crisp, selectable text,
 * mirroring how axes render. Geometry comes from the already-resolved
 * `CartesianModel` scales, so this module is pure presentation.
 */

import type { Surface } from '../render/surface';
import type { Annotation, ChartSpec } from '../spec/types';
import type { CartesianModel } from '../runtime/cartesian';
import { fontString } from '../render/text';
import { overlayTextToCanvasCmd, paintCanvasText } from '../render/overlayText';
import { CHROME_VISIBLE, chromeEntrance, chromeMorph, revealAt, stashChrome, visibleItems } from '../render/chromeMotion';
import { morphedModel } from '../axes/morph';
import { autoInsightAnnotations } from '../analyze/autoInsights';
import { crisp } from '../util/math';
import { inPlot, pointLabelTop } from './pointMarkers';

type Axis = 'x' | 'y';
type Kind = 'line' | 'band' | 'point';

const DEFAULT_DASH = [5, 4];
const DEFAULT_FILL_OPACITY = 0.12;
const DEFAULT_MARKER_RADIUS = 3.5;
const ANNOTATIONS = 'annotations';
/** Stash name of the annotation labels (an entrance fades them in place; see chromeMotion's fadeChrome). */
export const ANNOTATION_LABELS = `${ANNOTATIONS}:labels`;

/** One annotation as drawn, and the opacity it was drawn at (for morphs). */
interface DrawnAnnotation {
  key: string;
  ann: Annotation;
  alpha: number;
}

/**
 * The annotations a frame draws. Outside a morph that is the spec's list at
 * full strength. While a morph is drawing, annotations present before and after
 * (same definition) stay solid and glide with the blended scales, new ones fade
 * in, and ones that are gone — including insight callouts that moved to a new
 * extreme — fade out where they were. Mid-entrance the stash records how far
 * each has revealed (`revealOf`), so an update that interrupts the entrance
 * fades them on from there instead of popping them in.
 */
function drawnAnnotations(surface: Surface, list: readonly Annotation[], name: string, revealOf: (ann: Annotation) => number): DrawnAnnotation[] {
  const current = list.map((ann) => ({ key: JSON.stringify(ann), ann, alpha: 1 }));
  const morph = chromeMorph<DrawnAnnotation[]>(surface, name);
  if (!morph) {
    const entering = chromeEntrance(surface) != null;
    stashChrome(surface, name, entering ? current.map((d) => ({ ...d, alpha: revealOf(d.ann) })) : current);
    return current;
  }
  const { from, t } = morph;
  const before = new Map(from.map((d) => [d.key, d]));
  const now = new Set(current.map((d) => d.key));
  const drawn = visibleItems([
    ...from.filter((d) => !now.has(d.key)).map((d) => ({ ...d, alpha: d.alpha * (1 - t) })),
    ...current.map((d) => ({ ...d, alpha: before.has(d.key) ? before.get(d.key)!.alpha + (1 - before.get(d.key)!.alpha) * t : t })),
  ]);
  stashChrome(surface, name, drawn);
  return drawn;
}

/** Entrance timing: reference marks draw in once the data has mostly arrived. */
function annotationReveal(surface: Surface, kind: Kind): number {
  const t = chromeEntrance(surface);
  if (t == null) return 1;
  return kind === 'point' ? revealAt(t, 0.6, 1) : revealAt(t, 0.35, 0.9);
}

/** Entrance timing for annotation labels: they arrive last. */
function labelReveal(surface: Surface): number {
  const t = chromeEntrance(surface);
  return t == null ? 1 : revealAt(t, 0.75, 1);
}

/** Resolve whether an annotation is a single line, a filled span, or a point. */
function kindOf(ann: Annotation): Kind {
  if (ann.type === 'point') return 'point';
  if (ann.type === 'line') return 'line';
  if (ann.type === 'band' || ann.type === 'zone') return 'band';
  return ann.value !== undefined ? 'line' : 'band';
}

/** Project an annotation value to its pixel on the given axis (or undefined). */
function toPixel(model: CartesianModel, axis: Axis, value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const px = axis === 'x' ? model.x.pixel(value) : model.y.pixel(value);
  return px != null && Number.isFinite(px) ? px : undefined;
}

/** Resolve a `point` annotation's (x, y) data coords to plot pixels. */
function pointPixels(model: CartesianModel, ann: Annotation): { px: number; py: number } | undefined {
  const cat = toPixel(model, 'x', ann.x);
  const val = toPixel(model, 'y', ann.y);
  if (cat === undefined || val === undefined) return undefined;
  const { x, y } = model.project(cat, val);
  return { px: x, py: y };
}

/**
 * Whether an annotation on the given data axis draws as a horizontal rule on
 * screen. In vertical charts the value (`y`) axis is horizontal; in horizontal
 * bar charts the axes swap, so the category (`x`) axis becomes the horizontal one.
 */
function drawsHorizontalRule(model: CartesianModel, axis: Axis): boolean {
  return model.orientation === 'horizontal' ? axis === 'x' : axis === 'y';
}

/**
 * Anchor pixel for an annotation's label: the line, or the middle of the part of
 * a band that shows. Undefined when a narrowed domain leaves it outside the plot.
 */
function anchorPixel(model: CartesianModel, ann: Annotation, axis: Axis, kind: Kind): number | undefined {
  const { plot } = model;
  const [start, end] = drawsHorizontalRule(model, axis) ? [plot.y, plot.y + plot.height] : [plot.x, plot.x + plot.width];
  if (kind === 'line') {
    const p = toPixel(model, axis, ann.value);
    return p !== undefined && p >= start - 1 && p <= end + 1 ? p : undefined;
  }
  const a = toPixel(model, axis, ann.from);
  const b = toPixel(model, axis, ann.to);
  if (a === undefined || b === undefined || Math.max(a, b) < start || Math.min(a, b) > end) return undefined;
  return (Math.max(start, Math.min(a, b)) + Math.min(end, Math.max(a, b))) / 2;
}

/** Explicit `spec.annotations` plus any auto-insight callouts (`spec.insights`). */
function annotationsOf(model: CartesianModel): Annotation[] {
  const spec = model.spec as { annotations?: Annotation[]; insights?: unknown };
  const explicit = Array.isArray(spec.annotations) ? spec.annotations : [];
  if (!spec.insights) return explicit;
  const auto = autoInsightAnnotations(model.spec as ChartSpec);
  return auto.length ? [...explicit, ...auto] : explicit;
}

/**
 * Paint reference lines and band/zone fills on the marks canvas, clipped to the
 * plot. Call after the chart's data marks so reference lines sit on top. While a
 * morph is drawing they move with the axes (see axes/morph.ts); during an
 * entrance rules draw across, bands open out from their middle, and points pop
 * in once the marks have mostly arrived.
 */
export function drawAnnotations(surface: Surface, model: CartesianModel): void {
  const drawn = drawnAnnotations(surface, annotationsOf(model), ANNOTATIONS, (ann) => annotationReveal(surface, kindOf(ann)));
  if (drawn.length === 0) return;

  const frame = morphedModel(surface, model);
  const ctx = surface.marks.ctx;
  const { plot, tokens } = frame;
  const x1 = plot.x + plot.width;
  const y1 = plot.y + plot.height;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();

  for (const { ann, alpha } of drawn) {
    const kind = kindOf(ann);
    const reveal = annotationReveal(surface, kind);
    const k = alpha * reveal;
    if (!(k > CHROME_VISIBLE)) continue;
    if (kind === 'point') {
      const pt = pointPixels(frame, ann);
      if (!pt) continue;
      const r = (ann.markerRadius ?? DEFAULT_MARKER_RADIUS) * (reveal < 1 ? reveal : 1);
      const dot = ann.color ?? tokens.color.text;
      ctx.save();
      // A background halo keeps the marker legible over data marks.
      ctx.fillStyle = tokens.color.background;
      ctx.globalAlpha = 0.9 * k;
      ctx.beginPath();
      ctx.arc(pt.px, pt.py, r + 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = k;
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(pt.px, pt.py, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    const axis: Axis = ann.axis === 'x' ? 'x' : 'y';
    const color = ann.color ?? tokens.color.textMuted;
    const ruleHorizontal = drawsHorizontalRule(frame, axis);

    if (kind === 'line') {
      const p = toPixel(frame, axis, ann.value);
      if (p === undefined) continue;
      ctx.save();
      if (k !== 1) ctx.globalAlpha = k;
      ctx.strokeStyle = color;
      ctx.lineWidth = ann.strokeWidth ?? 1.5;
      ctx.setLineDash(ann.strokeDash ?? DEFAULT_DASH);
      ctx.beginPath();
      // Entering rules draw across: left to right, or bottom to top.
      if (ruleHorizontal) {
        const y = crisp(p);
        ctx.moveTo(plot.x, y);
        ctx.lineTo(reveal < 1 ? plot.x + plot.width * reveal : x1, y);
      } else if (reveal < 1) {
        const x = crisp(p);
        ctx.moveTo(x, y1);
        ctx.lineTo(x, y1 - plot.height * reveal);
      } else {
        const x = crisp(p);
        ctx.moveTo(x, plot.y);
        ctx.lineTo(x, y1);
      }
      ctx.stroke();
      ctx.restore();
      continue;
    }

    // Band / zone: a filled span between `from` and `to`, with a faint border.
    const a = toPixel(frame, axis, ann.from);
    const b = toPixel(frame, axis, ann.to);
    if (a === undefined || b === undefined) continue;
    let lo = Math.min(a, b);
    let hi = Math.max(a, b);
    if (reveal < 1) {
      // Entering bands open out from their middle.
      const mid = (lo + hi) / 2;
      lo = mid + (lo - mid) * reveal;
      hi = mid + (hi - mid) * reveal;
    }

    ctx.save();
    ctx.globalAlpha = (ann.fillOpacity ?? DEFAULT_FILL_OPACITY) * k;
    ctx.fillStyle = color;
    if (ruleHorizontal) ctx.fillRect(plot.x, lo, plot.width, hi - lo);
    else ctx.fillRect(lo, plot.y, hi - lo, plot.height);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55 * k;
    ctx.lineWidth = 1;
    ctx.setLineDash(ann.strokeDash ?? [4, 4]);
    ctx.beginPath();
    if (ruleHorizontal) {
      ctx.moveTo(plot.x, crisp(lo));
      ctx.lineTo(x1, crisp(lo));
      ctx.moveTo(plot.x, crisp(hi));
      ctx.lineTo(x1, crisp(hi));
    } else {
      ctx.moveTo(crisp(lo), plot.y);
      ctx.lineTo(crisp(lo), y1);
      ctx.moveTo(crisp(hi), plot.y);
      ctx.lineTo(crisp(hi), y1);
    }
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

interface LabelBox {
  left: number;
  top: number;
  width?: number;
  align: 'left' | 'center' | 'right';
  transform: string;
}

/** Resolve the overlay box for a label given whether its rule is horizontal on
 * screen, the anchor pixel, and the requested position. */
function labelBox(
  model: CartesianModel,
  horizontalRule: boolean,
  pos: 'start' | 'middle' | 'end',
  p: number,
): LabelBox {
  const { plot } = model;
  const inset = 6;
  if (horizontalRule) {
    // Horizontal line/band: label sits just above the rule, anchored horizontally.
    // Anchor (rather than span a full-width box) so the backing pill hugs the text
    // instead of drawing a band across the whole plot.
    const top = p - 3;
    if (pos === 'start') {
      return { left: plot.x + inset, top, align: 'left', transform: 'translateY(-100%)' };
    }
    if (pos === 'middle') {
      return { left: plot.x + plot.width / 2, top, align: 'center', transform: 'translateX(-50%) translateY(-100%)' };
    }
    return { left: plot.x + plot.width - inset, top, align: 'right', transform: 'translateX(-100%) translateY(-100%)' };
  }
  // Vertical line/band: label anchored at top (end), bottom (start), or middle.
  const left = p;
  const transform = 'translateX(-50%)';
  if (pos === 'start') return { left, top: plot.y + plot.height - 16, align: 'center', transform };
  if (pos === 'middle') return { left, top: plot.y + plot.height / 2, align: 'center', transform };
  return { left, top: plot.y + 2, align: 'center', transform };
}

/**
 * Append annotation labels to the HTML overlay. Call after `drawOverlay` so the
 * labels layer on top of axis text. Returns the label elements (none when
 * headless) so an entrance can hold them back until their marks have drawn in.
 */
export function drawAnnotationLabels(surface: Surface, model: CartesianModel): HTMLElement[] {
  const drawn = drawnAnnotations(surface, annotationsOf(model), ANNOTATION_LABELS, () => labelReveal(surface));
  if (drawn.length === 0) return [];

  const frame = morphedModel(surface, model);
  const overlay = surface.overlay;
  const { tokens } = frame;
  const f = tokens.font;
  const font = fontString(f.size.small, f.family, f.weight.medium);
  const reveal = labelReveal(surface);
  const elements: HTMLElement[] = [];

  for (const { ann, alpha } of drawn) {
    if (!ann.label) continue;
    // Labels follow their marks: they fade with a morph, and arrive last on entrance.
    const opacity = alpha * reveal;
    if (!surface.headless && !(opacity > CHROME_VISIBLE)) continue;

    let box: LabelBox;
    if (kindOf(ann) === 'point') {
      const pt = pointPixels(frame, ann);
      if (!pt || !inPlot(frame.plot, pt.px, pt.py)) continue;
      const r = ann.markerRadius ?? DEFAULT_MARKER_RADIUS;
      const gap = r + 4;
      const textH = f.size.small;
      box = { left: pt.px, top: pointLabelTop(frame.plot, pt.py, gap, textH, ann.labelPosition === 'start'), align: 'center', transform: 'translateX(-50%)' };
    } else {
      const axis: Axis = ann.axis === 'x' ? 'x' : 'y';
      const p = anchorPixel(frame, ann, axis, kindOf(ann));
      if (p === undefined) continue;
      box = labelBox(frame, drawsHorizontalRule(frame, axis), ann.labelPosition ?? 'end', p);
    }

    const color = ann.color ?? tokens.color.text;
    const pill = { background: withAlpha(tokens.color.background, 0.72), radius: 3, padX: 3, padY: 1 };

    if (surface.headless) {
      paintCanvasText(
        surface.marks.ctx,
        overlayTextToCanvasCmd(
          {
            left: box.left,
            top: box.top,
            width: box.width ?? undefined,
            text: ann.label,
            color,
            size: f.size.small,
            align: box.align,
            transform: box.transform,
            pill,
          },
          font,
        ),
      );
      continue;
    }

    const el = document.createElement('div');
    el.textContent = ann.label;
    el.style.position = 'absolute';
    el.style.font = font;
    el.style.fontSize = `${f.size.small}px`;
    el.style.fontWeight = String(f.weight.medium);
    el.style.color = color;
    el.style.whiteSpace = 'nowrap';
    el.style.left = `${box.left}px`;
    el.style.top = `${box.top}px`;
    if (box.width != null) {
      el.style.width = `${box.width}px`;
      el.style.textAlign = box.align;
    }
    el.style.transform = box.transform;
    // A faint backing pill keeps the label legible over data marks.
    el.style.padding = '0 3px';
    el.style.borderRadius = '3px';
    el.style.background = pill.background;
    el.style.pointerEvents = 'none';
    if (opacity < 1) el.style.opacity = String(Math.max(0, opacity));
    overlay.appendChild(el);
    elements.push(el);
  }
  return elements;
}

/** Best-effort translucent background (handles #rgb/#rrggbb; falls back to the color). */
function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
