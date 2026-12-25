/**
 * Gantt renderer.
 *
 * A custom renderer that owns its layout: it resolves a {@link GanttModel}, paints
 * alternating lane bands and the shared axis chrome (time gridlines and ticks,
 * task names in the left gutter, titles, the group legend, annotations) via
 * `drawAxesUnderlay` / `drawOverlay`, then one rounded bar per row — its
 * completed share in full color over a lighter track of the same hue — and a
 * diamond per milestone. Bar labels carry the detail the gutter does not (the
 * completed share, the duration, a milestone's date), or the task name itself
 * when the task axis is hidden. Bars grow from their start on entrance, glide
 * between datasets on update, and stay vivid under the pointer while the rest of
 * the plan recedes.
 */

import type { Surface } from '../render/surface';
import type { Rect, RGBA, Size } from '../types';
import type { ChartSpec, GanttSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Emphasis, InteractionModel, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { contrastRatio, parseColor, rgbaToCss, withAlpha } from '../color';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { TICK_SIZE } from '../layout';
import { fontString, measureText } from '../render/text';
import { staggerProgress } from '../animation/stagger';
import { backOut } from '../animation/easing';
import {
  buildGanttModel,
  ganttDuration,
  ganttInstant,
  ganttLabelSize,
  ganttLabelText,
  lowerBound,
  type GanttModel,
  type GanttTask,
} from '../runtime/gantt';
import type { RenderContext } from './index';
import { drawAnnotationLabels, drawAnnotations } from './annotations';
import { addOverlayText, drawTitleBlock } from './chrome';
import { addHaloText } from './haloText';
import { drawNoData } from './noData';
import { rowAlpha } from './emphasis';
import { compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';
import { lerp, lerpRect, mixColor, morphInput, morphKeyed, stashMorphFrame, switchAt, type MorphPlan } from './morphFrame';
import { formatNumber, word } from '../format';

/** A bar or milestone as drawn, in pixels — what update morphs carry between datasets. */
interface GanttMark {
  /** Task key; repeated tasks pair by occurrence. */
  key: string;
  /** Lane (task) the mark sits in. */
  lane: string;
  /** Lane index, top to bottom: the entrance wave's order. */
  laneIndex: number;
  milestone: boolean;
  /** Bar rect, or the milestone diamond's bounding box. */
  rect: Rect;
  laneY: number;
  laneH: number;
  /** Whether the lane carries a band (so labels beside the bar sit on it). */
  striped: boolean;
  /** Completed-work (full) color. */
  color: string;
  /** Remaining-work track: the same hue, lighter. Equal to `color` for solid marks. */
  track: string;
  /** Share of the bar painted in full color (1 for a solid bar). */
  progress: number;
  /** Whether the row encodes progress (sketches cross-hatch the completed share). */
  tracked: boolean;
  /** Bar label ('' for none). */
  text: string;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for marks arriving or leaving mid-morph. */
  alpha: number;
}

/** An alternating lane band. */
interface GanttBand {
  key: string;
  rect: Rect;
  alpha: number;
}

/** What one frame drew: stashed so the next update can travel from it. */
interface GanttFrame {
  marks: GanttMark[];
  bands: GanttBand[];
}

interface GanttPaints {
  backdrop: RGBA | null;
  /** Lane band color, composited over the backdrop when it is known. */
  stripe: RGBA | null;
  stripeCss: string;
  /** Ring around milestones that separates them from bars and rules. */
  halo: string;
  veil: string;
  /** Hand-drawn marks are hatched rather than filled. */
  sketch: boolean;
  trackOf(color: string): string;
}

const MORPH_TYPE = 'gantt';
/** Share of an entrance spread across the lanes as a top-to-bottom wave. */
const ENTRANCE_STAGGER = 0.45;
/** Milestones pop in over the tail of their lane's wave. */
const MILESTONE_POP_START = 0.55;
const TEXT_CONTRAST = 4.5;
/** Remaining-work tracks keep at least this contrast so the whole task stays visible. */
const TRACK_CONTRAST = 1.6;
const TRACK_MIX = 0.62;
const LABEL_PAD = 6;
const LABEL_GAP = 5;
const MIN_BAND_LANE = 8;

/* ------------------------------------------------------------------ */
/* Frame construction                                                  */
/* ------------------------------------------------------------------ */

function trackColorFor(color: string, backdrop: RGBA | null): string {
  const parsed = parseColor(color);
  if (!parsed) return color;
  if (!backdrop) return withAlpha(color, Math.min(parsed.a, 0.38));
  const solid = compositeOver(parsed, 1, backdrop);
  for (let mix = TRACK_MIX; mix > 0.02; mix -= 0.04) {
    const tint = {
      r: solid.r + (backdrop.r - solid.r) * mix,
      g: solid.g + (backdrop.g - solid.g) * mix,
      b: solid.b + (backdrop.b - solid.b) * mix,
      a: 1,
    };
    if (contrastRatio(tint, backdrop) >= TRACK_CONTRAST) return rgbaToCss(tint);
  }
  return rgbaToCss(solid);
}

function ganttPaints(model: GanttModel, surface: Surface): GanttPaints {
  const { tokens, spec } = model;
  const backdrop = knownBackdrop(surface, tokens);
  const ink = parseColor(tokens.color.text);
  const stripeAlpha = tokens.dark ? 0.035 : 0.028;
  const stripe = backdrop && ink ? compositeOver(ink, stripeAlpha, backdrop) : null;
  const tracks = new Map<string, string>();
  return {
    backdrop,
    stripe,
    stripeCss: stripe ? rgbaToCss(stripe) : withAlpha(tokens.color.text, stripeAlpha),
    halo: spec.background ?? tokens.color.background,
    veil: spec.background ?? tokens.color.background,
    sketch: model.sketch !== null,
    trackOf: (color) => {
      let track = tracks.get(color);
      if (track === undefined) tracks.set(color, (track = trackColorFor(color, backdrop)));
      return track;
    },
  };
}


/** Bars in data order, then milestones on top — the static paint order. */
function paintOrder(model: GanttModel): GanttTask[] {
  return [...model.tasks.filter((task) => !task.milestone), ...model.tasks.filter((task) => task.milestone)];
}

/** Left edge of the lane bands: under the task names too, so each name reads across to its bars. */
function bandsLeft(model: GanttModel): number {
  const { plot, frame } = model;
  return model.laneAxis ? Math.max(frame.originX, plot.x - frame.yLabelMaxWidth - TICK_SIZE - 6) : plot.x;
}

function finalFrame(model: GanttModel, tasks: readonly GanttTask[], emphasis: Emphasis | null, paints: GanttPaints): GanttFrame {
  const banded = model.lanes.length > 1 && model.laneHeight >= MIN_BAND_LANE;
  const marks = tasks.map((task): GanttMark => {
    const lane = model.lanes[task.lane];
    const progress = task.milestone ? 1 : task.progress ?? 1;
    return {
      key: task.key,
      lane: task.key,
      laneIndex: task.lane,
      milestone: task.milestone,
      rect: { ...task.rect },
      laneY: lane.center,
      laneH: lane.height,
      striped: banded && lane.index % 2 === 1,
      color: task.color,
      track: progress < 1 ? paints.trackOf(task.color) : task.color,
      progress,
      tracked: !task.milestone && task.progress !== undefined,
      text: model.showLabels ? ganttLabelText(model, task) : '',
      emph: rowAlpha(emphasis, task.row),
      alpha: 1,
    };
  });
  const { plot } = model;
  const left = bandsLeft(model);
  const bands = banded
    ? model.lanes.filter((lane) => lane.index % 2 === 1).map((lane): GanttBand => ({
        key: `band:${lane.index}`,
        rect: { x: left, y: lane.top, width: plot.x + plot.width - left, height: lane.height },
        alpha: 1,
      }))
    : [];
  return { marks, bands };
}

/* ------------------------------------------------------------------ */
/* Motion                                                              */
/* ------------------------------------------------------------------ */

/** `mark` at fraction `k` of its extent: bars from their start edge, diamonds about their center. */
function grownMark(mark: GanttMark, k: number, alpha: number): GanttMark {
  const { rect } = mark;
  if (mark.milestone) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    const width = rect.width * k;
    const height = rect.height * k;
    return { ...mark, rect: { x: cx - width / 2, y: cy - height / 2, width, height }, alpha };
  }
  return { ...mark, rect: { ...rect, width: rect.width * k }, alpha };
}

const MARK_MORPH: MorphPlan<GanttMark> = {
  lerp: (a, b, t) => ({
    ...b,
    lane: switchAt(a.lane, b.lane, t),
    milestone: switchAt(a.milestone, b.milestone, t),
    rect: lerpRect(a.rect, b.rect, t),
    laneY: lerp(a.laneY, b.laneY, t),
    laneH: lerp(a.laneH, b.laneH, t),
    striped: switchAt(a.striped, b.striped, t),
    color: mixColor(a.color, b.color, t),
    track: mixColor(a.track, b.track, t),
    progress: lerp(a.progress, b.progress, t),
    tracked: switchAt(a.tracked, b.tracked, t),
    text: switchAt(a.text, b.text, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => grownMark(b, t, t),
  exit: (a, t) => grownMark(a, 1 - t, a.alpha * (1 - t)),
};

const BAND_MORPH: MorphPlan<GanttBand> = {
  lerp: (a, b, t) => ({ key: b.key, rect: lerpRect(a.rect, b.rect, t), alpha: lerp(a.alpha, b.alpha, t) }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

function isFrame(value: unknown): value is GanttFrame {
  const frame = value as GanttFrame | null;
  return !!frame && Array.isArray(frame.marks) && Array.isArray(frame.bands);
}

/** Entrance: bars extend from their start, lane by lane top to bottom; milestones pop in last. */
function enteringMarks(marks: readonly GanttMark[], t: number, laneCount: number): GanttMark[] {
  return marks.map((mark) => {
    const k = staggerProgress(t, mark.laneIndex, laneCount, ENTRANCE_STAGGER);
    if (!mark.milestone) return grownMark(mark, k, mark.alpha);
    const pop = Math.max(0, Math.min(1, (k - MILESTONE_POP_START) / (1 - MILESTONE_POP_START)));
    return grownMark(mark, backOut(pop), Math.min(1, pop * 2));
  });
}

/* ------------------------------------------------------------------ */
/* Painting                                                            */
/* ------------------------------------------------------------------ */

function diamondPath(ctx: CanvasRenderingContext2D, rect: Rect, pad = 0): void {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const rx = rect.width / 2 + pad;
  const ry = rect.height / 2 + pad;
  ctx.moveTo(cx, cy - ry);
  ctx.lineTo(cx + rx, cy);
  ctx.lineTo(cx, cy + ry);
  ctx.lineTo(cx - rx, cy);
  ctx.closePath();
}

function paintBands(surface: Surface, bands: readonly GanttBand[], color: string): void {
  if (bands.length === 0) return;
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.fillStyle = color;
  for (const band of bands) {
    const { x, y, width, height } = band.rect;
    if (!(band.alpha > 0) || !(width > 0) || !(height > 0)) continue;
    ctx.globalAlpha = band.alpha;
    ctx.fillRect(x, y, width, height);
  }
  ctx.restore();
}

function paintBar(ctx: CanvasRenderingContext2D, mark: GanttMark, radius: number, pen: RoughPen | null): void {
  const { x, y, width, height } = mark.rect;
  const done = Math.max(0, Math.min(1, mark.progress));
  if (pen) {
    // Completed work is cross-hatched so it reads apart from the hatched remaining track.
    const tracked = mark.tracked && done > 0;
    const outline = { stroke: mark.color, fill: done < 1 ? mark.track : mark.color };
    pen.rect(x, y, width, height, tracked && done >= 1 ? { ...outline, fillStyle: 'cross-hatch' } : outline);
    if (tracked && done < 1) pen.rect(x, y, width * done, height, { fill: mark.color, fillStyle: 'cross-hatch' });
    return;
  }
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  roundedRect(ctx, x, y, width, height, r);
  if (done >= 1) {
    ctx.fillStyle = mark.color;
    ctx.fill();
    return;
  }
  ctx.fillStyle = mark.track;
  ctx.fill();
  if (done > 0) {
    // The completed share fills from the start edge inside the bar's own rounded outline.
    ctx.save();
    ctx.clip();
    ctx.fillStyle = mark.color;
    ctx.fillRect(x, y, width * done, height);
    ctx.restore();
  }
}

function paintMilestone(ctx: CanvasRenderingContext2D, mark: GanttMark, pen: RoughPen | null, halo: string): void {
  const { rect } = mark;
  if (pen) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    pen.polygon(
      [
        { x: cx, y: rect.y },
        { x: rect.x + rect.width, y: cy },
        { x: cx, y: rect.y + rect.height },
        { x: rect.x, y: cy },
      ],
      { stroke: mark.color, fill: mark.color },
    );
    return;
  }
  ctx.save();
  ctx.beginPath();
  diamondPath(ctx, rect);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = halo;
  ctx.stroke();
  ctx.fillStyle = mark.color;
  ctx.fill();
  ctx.restore();
}

/** Paint bars and diamonds (clipped to `clip`), recording each as a logical mark. */
function paintMarks(surface: Surface, marks: readonly GanttMark[], clip: Rect, model: GanttModel, paints: GanttPaints): void {
  if (marks.length === 0) return;
  const ctx = surface.marks.ctx;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  for (const mark of marks) {
    const { x, y, width, height } = mark.rect;
    const alpha = mark.emph * mark.alpha;
    if (!(width > 0) || !(height > 0) || !(alpha > 0)) continue;
    surface.evidence?.mark(
      mark.milestone ? 'point' : 'bar',
      x,
      y,
      width,
      height,
      mark.progress < 1 ? mark.track : mark.color,
      alpha,
      clip,
      1,
      undefined,
      mark.emph < 1,
    );
    ctx.globalAlpha = alpha;
    if (mark.milestone) paintMilestone(ctx, mark, pen, paints.halo);
    else paintBar(ctx, mark, model.cornerRadius, pen);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

interface LabelSpot {
  box: Rect;
  color: string;
  background?: string;
  /** The one paint beneath the label, which sets it off from gridlines and rules crossing it. */
  halo?: string;
}

function overlaps(a: Rect, b: Rect, gap = 1): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height && b.y < a.y + a.height;
}

const BIN = 32;
/** Marks up to this wide are found by a binary search on x; the few wider ones are scanned. */
const NARROW = BIN * 4;

interface LabelBin {
  /** Narrow marks sorted by left edge, with those edges in `xs`. */
  narrow: GanttMark[];
  xs: number[];
  /** The widest narrow mark, which bounds how far left of a box an overlapping one can start. */
  reach: number;
  wide: GanttMark[];
}

/**
 * What a label must keep clear of: every other mark it would cross (in its own
 * lane, or any lane passing through mid-morph) and the labels already placed.
 * Marks are binned by height, and within a bin narrow marks are sorted by x, so
 * a dense lane of thousands of tasks stays cheap to check.
 */
class LabelField {
  private readonly bins = new Map<number, LabelBin>();
  private readonly placed: Rect[] = [];

  constructor(marks: readonly GanttMark[]) {
    for (const mark of marks) {
      if (!(mark.alpha > 0)) continue;
      const { x, y, width, height } = mark.rect;
      // Marks without a finite box can never overlap a label.
      if (!Number.isFinite(x) || !Number.isFinite(width) || !Number.isFinite(y) || !Number.isFinite(height)) continue;
      const first = Math.floor(y / BIN);
      const last = Math.min(first + 64, Math.floor((y + height) / BIN));
      for (let bin = first; bin <= last; bin++) {
        let entry = this.bins.get(bin);
        if (!entry) this.bins.set(bin, (entry = { narrow: [], xs: [], reach: 0, wide: [] }));
        if (width <= NARROW) {
          entry.narrow.push(mark);
          entry.reach = Math.max(entry.reach, width);
        } else entry.wide.push(mark);
      }
    }
    for (const entry of this.bins.values()) {
      entry.narrow.sort((a, b) => a.rect.x - b.rect.x);
      entry.xs = entry.narrow.map((mark) => mark.rect.x);
    }
  }

  blocked(box: Rect, self: GanttMark): boolean {
    const first = Math.floor(box.y / BIN);
    const last = Math.floor((box.y + box.height) / BIN);
    for (let bin = first; bin <= last; bin++) {
      const entry = this.bins.get(bin);
      if (!entry) continue;
      for (const other of entry.wide) {
        if (other !== self && overlaps(other.rect, box)) return true;
      }
      // A narrow mark reaching the box (with the 1px gap) starts at most `reach + 1` to its left.
      const end = box.x + box.width + 1;
      for (let i = lowerBound(entry.xs, box.x - entry.reach - 1); i < entry.xs.length && entry.xs[i] < end; i++) {
        const other = entry.narrow[i];
        if (other !== self && overlaps(other.rect, box)) return true;
      }
    }
    return this.placed.some((rect) => overlaps(rect, box));
  }

  place(box: Rect): void {
    this.placed.push(box);
  }
}

function under(color: string, alpha: number, behind: RGBA | null): RGBA | null {
  const parsed = parseColor(color);
  if (!parsed) return null;
  return behind ? compositeOver(parsed, alpha, behind) : { ...parsed, a: 1 };
}

/** The ink that best reads across every paint under the label, if any reaches AA. */
function inkAcross(paints: readonly RGBA[], tokens: ThemeTokens): { color: string; background: RGBA } | null {
  let best: { color: string; background: RGBA; ratio: number } | null = null;
  for (const color of new Set(paints.map((paint) => inkOn(paint, tokens, TEXT_CONTRAST)))) {
    const ink = parseColor(color);
    if (!ink) continue;
    let worst = { ratio: Infinity, paint: paints[0] };
    for (const paint of paints) {
      const ratio = contrastRatio(ink, paint);
      if (ratio < worst.ratio) worst = { ratio, paint };
    }
    if (!best || worst.ratio > best.ratio) best = { color, background: worst.paint, ratio: worst.ratio };
  }
  return best && best.ratio >= TEXT_CONTRAST ? best : null;
}

function laneBackdrop(mark: GanttMark, paints: GanttPaints): RGBA | null {
  return mark.striped && paints.stripe ? paints.stripe : paints.backdrop;
}

/** A label inside the (visible part of the) bar, inked against the paint(s) it actually covers. */
function insideSpot(mark: GanttMark, width: number, size: number, plot: Rect, tokens: ThemeTokens, paints: GanttPaints): LabelSpot | null {
  const { rect } = mark;
  const height = size * 1.2;
  const left = Math.max(rect.x, plot.x);
  const right = Math.min(rect.x + rect.width, plot.x + plot.width);
  if (rect.height < height + 1 || width + LABEL_PAD * 2 > right - left) return null;
  const box = { x: left + LABEL_PAD, y: mark.laneY - height / 2, width, height };
  const behind = laneBackdrop(mark, paints);
  const doneEnd = rect.x + rect.width * Math.max(0, Math.min(1, mark.progress));
  const alpha = mark.emph * mark.alpha;
  const covered: RGBA[] = [];
  const add = (paint: RGBA | null) => {
    if (paint) covered.push(paint);
  };
  // Hand-drawn bars are hatched, not filled: their text reads against the lane itself.
  if (paints.sketch) add(behind);
  else {
    if (box.x < doneEnd) add(under(mark.color, alpha, behind));
    if (box.x + box.width > doneEnd) add(under(mark.track, alpha, behind));
  }
  if (covered.length === 0) return null;
  const ink = inkAcross(covered, tokens);
  if (!ink) return null;
  const background = rgbaToCss(ink.background);
  return { box, color: ink.color, background, halo: covered.length === 1 ? background : undefined };
}

/** A label beside the mark (right, or left of a milestone) on the lane's own background. */
function besideSpot(mark: GanttMark, width: number, size: number, plot: Rect, side: 'right' | 'left', tokens: ThemeTokens, paints: GanttPaints): LabelSpot | null {
  const height = size * 1.2;
  if (mark.laneH < height + 1) return null;
  const { rect } = mark;
  const gap = mark.milestone ? 4 : LABEL_GAP;
  const x = side === 'right' ? rect.x + rect.width + gap : rect.x - gap - width;
  if (x < plot.x + 1 || x + width > plot.x + plot.width - 1) return null;
  const behind = laneBackdrop(mark, paints);
  const color = behind
    ? toneForContrast(tokens.color.textMuted, contrastTarget(behind, tokens), behind, TEXT_CONTRAST + 0.1)
    : tokens.color.textMuted;
  const background = behind ? rgbaToCss(behind) : undefined;
  return { box: { x, y: mark.laneY - height / 2, width, height }, color, background, halo: background };
}

function labelSize(mark: GanttMark, tokens: ThemeTokens): number {
  return ganttLabelSize(tokens, mark.milestone ? mark.laneH : mark.rect.height);
}

/** Try one mark's spots in preference order; null when none is free. */
function spotFor(mark: GanttMark, field: LabelField, model: GanttModel, paints: GanttPaints): { spot: LabelSpot; size: number } | null {
  const { tokens, plot } = model;
  const size = labelSize(mark, tokens);
  const font = fontString(size, tokens.font.family, tokens.font.weight.medium);
  const width = measureText(mark.text, font).width;
  const candidates: Array<() => LabelSpot | null> = mark.milestone
    ? [() => besideSpot(mark, width, size, plot, 'right', tokens, paints), () => besideSpot(mark, width, size, plot, 'left', tokens, paints)]
    : [() => insideSpot(mark, width, size, plot, tokens, paints), () => besideSpot(mark, width, size, plot, 'right', tokens, paints)];
  for (const candidate of candidates) {
    const spot = candidate();
    if (spot && !field.blocked(spot.box, mark)) return { spot, size };
  }
  return null;
}

/**
 * Bar labels: inside the bar where they fit (ink chosen against the paint they
 * cover), else just past its end when the lane is clear up to the next mark or
 * the plot edge, else omitted and disclosed — never truncated or overlapping.
 * Without a task axis the label is the task's name, placed once per lane.
 */
function drawBarLabels(surface: Surface, model: GanttModel, marks: readonly GanttMark[], paints: GanttPaints): void {
  const { tokens } = model;
  const field = new LabelField(marks);
  const draw = (mark: GanttMark, spot: LabelSpot, size: number): void => {
    field.place(spot.box);
    const text = {
      left: spot.box.x,
      top: mark.laneY,
      text: mark.text,
      color: spot.color,
      size,
      weight: tokens.font.weight.medium,
      transform: 'translateY(-50%)',
      background: spot.background,
      role: 'data-label' as const,
      path: '/labels',
    };
    if (spot.halo) addHaloText(surface, tokens, text, spot.halo);
    else addOverlayText(surface, tokens, text);
  };
  const omit = (mark: GanttMark, required: boolean): void =>
    surface.labels?.omit({ role: 'data-label', reason: 'space', required, example: mark.text, path: '/labels' });
  const labelled = marks.filter((mark) => mark.text && mark.alpha >= 0.5);

  if (!model.laneAxis) {
    const lanes = new Map<string, GanttMark[]>();
    for (const mark of labelled) {
      const lane = lanes.get(mark.lane);
      if (lane) lane.push(mark);
      else lanes.set(mark.lane, [mark]);
    }
    for (const lane of lanes.values()) {
      const ordered = lane.slice().sort((a, b) => a.rect.x - b.rect.x);
      let named = false;
      for (const mark of ordered) {
        const at = spotFor(mark, field, model, paints);
        if (!at) continue;
        draw(mark, at.spot, at.size);
        named = true;
        break;
      }
      if (!named) omit(ordered[0], true);
    }
    return;
  }
  for (const mark of labelled) {
    const at = spotFor(mark, field, model, paints);
    if (at) draw(mark, at.spot, at.size);
    else omit(mark, false);
  }
}
/* ------------------------------------------------------------------ */
/* Interaction                                                         */
/* ------------------------------------------------------------------ */

function traceMark(ctx: CanvasRenderingContext2D, mark: GanttMark, radius: number, pad: number): void {
  const { x, y, width, height } = mark.rect;
  if (mark.milestone) {
    diamondPath(ctx, mark.rect, pad + 1);
    return;
  }
  roundedRect(ctx, x - pad, y - pad, width + pad * 2, height + pad * 2, Math.min(radius + pad, (height + pad * 2) / 2));
}

function tooltipRows(model: GanttModel, task: GanttTask): TooltipRow[] {
  const enc = model.spec.encoding;
  const rows: TooltipRow[] = [];
  if (task.groupLabel !== undefined && enc.group) {
    rows.push({ swatch: task.color, label: enc.group.title ?? enc.group.field, value: task.groupLabel });
  }
  const swatch = model.grouped ? undefined : task.color;
  if (task.milestone) {
    rows.push({ swatch, label: enc.start.title ?? word('Date'), value: ganttInstant(model, task.start, 'start') });
  } else {
    rows.push({ swatch, label: enc.start.title ?? word('Start'), value: ganttInstant(model, task.start, 'start') });
    rows.push({ label: enc.end.title ?? word('End'), value: ganttInstant(model, task.end, 'end') });
    rows.push({ label: word('Duration'), value: ganttDuration(model, task).long, muted: true });
  }
  if (task.progress !== undefined) rows.push({ label: enc.progress?.title ?? word('Progress'), value: formatNumber(task.progress, '.0%') });
  return rows;
}

function ganttInteraction(model: GanttModel, tasks: readonly GanttTask[], marks: readonly GanttMark[], paints: GanttPaints): InteractionModel {
  const { plot, spec } = model;
  const hit = (px: number, py: number): number => {
    for (let i = marks.length - 1; i >= 0; i--) {
      const { rect, milestone } = marks[i];
      if (milestone) {
        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        if (Math.abs(px - cx) + Math.abs(py - cy) <= rect.width / 2 + 3) return i;
        continue;
      }
      // Very short tasks get a slightly wider target than their sliver.
      const padX = Math.max(1, (8 - rect.width) / 2);
      if (px >= rect.x - padX && px <= rect.x + rect.width + padX && py >= rect.y - 1 && py <= rect.y + rect.height + 1) return i;
    }
    return -1;
  };
  const focusEnabled = hoverFocusEnabled(spec);
  // The veil spans the lane bands too (task names sit above it in the overlay), so no band seam shows.
  const left = bandsLeft(model);
  const veiled = { x: left, y: plot.y, width: plot.x + plot.width - left, height: plot.height };
  const focus = (ictx: CanvasRenderingContext2D, mark: GanttMark, strength: number): void => {
    if (!focusEnabled) return;
    paintCutoutVeil(ictx, veiled, paints.veil, FOCUS_VEIL * strength, (c) => traceMark(c, mark, model.cornerRadius, 1));
  };
  const field = spec.encoding.task.field;
  return {
    region: { x: plot.x, y: plot.y, width: plot.width, height: plot.height },
    hitTest: (px, py) => {
      const i = hit(px, py);
      if (i < 0) return null;
      const mark = marks[i];
      const task = tasks[i];
      // Anchor on the visible part of a bar that a fixed time window cuts off.
      const x0 = Math.max(mark.rect.x, plot.x);
      const x1 = Math.min(mark.rect.x + mark.rect.width, plot.x + plot.width);
      return {
        key: `${task.sourceIndex}`,
        anchorX: x1 >= x0 ? (x0 + x1) / 2 : mark.rect.x + mark.rect.width / 2,
        anchorY: mark.rect.y,
        content: { title: task.label, rows: tooltipRows(model, task) },
        paint: (ictx, state) => focus(ictx, mark, state.focus),
        draw: (ictx) => focus(ictx, mark, 1),
      };
    },
    pick: (px, py) => {
      const i = hit(px, py);
      return i < 0 ? null : { kind: 'point', fields: [field], tuples: [[tasks[i].raw]] };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/** No drawable rows: marks that were on screen leave, then the title and an empty-state note. */
function drawEmptyGantt(
  surface: Surface,
  model: GanttModel,
  size: Size,
  morph: { from: GanttFrame; t: number } | null,
  paints: GanttPaints,
): void {
  const marks = morph ? morphKeyed(morph.from.marks, [], morph.t, MARK_MORPH).exits : [];
  const bands = morph ? morphKeyed(morph.from.bands, [], morph.t, BAND_MORPH).exits : [];
  stashMorphFrame(surface, MORPH_TYPE, { marks, bands });
  paintBands(surface, bands, paints.stripeCss);
  paintMarks(surface, marks, { x: 0, y: 0, width: size.width, height: size.height }, model, paints);
  const content = drawTitleBlock(surface, model.tokens, size, model.spec.title, model.spec.padding);
  const rows = Array.isArray(model.spec.data) ? model.spec.data.length : 0;
  drawNoData(surface, model.tokens, content, rows > 0 ? 'No values' : 'No data');
}

export function drawGantt(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  const gantt = spec as GanttSpec;
  const model = buildGanttModel(gantt, tokens, { width: size.width, height: size.height, colorSource: context?.sourceData });
  surface.evidence?.data(model.tasks.length, 'rows');
  const paints = ganttPaints(model, surface);
  const input = morphInput<GanttFrame>(context);
  const morph = input && isFrame(input.from) ? input : null;
  if (model.tasks.length === 0) {
    drawEmptyGantt(surface, model, size, morph, paints);
    return;
  }

  const tasks = paintOrder(model);
  const target = finalFrame(model, tasks, context?.emphasis ?? null, paints);
  // Update morph: marks travel from the ones on screen (new tasks grow out of
  // their start, removed ones shrink back into theirs and fade) over the final
  // axes; a changed highlight fades rather than snapping.
  const movedMarks = morph ? morphKeyed(morph.from.marks, target.marks, morph.t, MARK_MORPH) : null;
  const movedBands = morph ? morphKeyed(morph.from.bands, target.bands, morph.t, BAND_MORPH) : null;
  const entrance = context?.entranceProgress;
  const entering = !morph && entrance != null && entrance < 1;
  const shown: GanttFrame = movedMarks && movedBands
    ? { marks: [...movedMarks.exits, ...movedMarks.items], bands: [...movedBands.exits, ...movedBands.items] }
    : entering
      ? { marks: enteringMarks(target.marks, Math.max(0, entrance), model.lanes.length), bands: target.bands }
      : target;
  stashMorphFrame(surface, MORPH_TYPE, shown);

  paintBands(surface, shown.bands, paints.stripeCss);
  drawAxesUnderlay(surface, model.base);
  paintMarks(surface, shown.marks, model.plot, model, paints);
  drawAnnotations(surface, model.base);
  // Bar text arrives with the finished bars; mid-morph it rides the marks still mostly on screen.
  if (model.showLabels && !entering) drawBarLabels(surface, model, shown.marks, paints);
  drawOverlay(surface, model.base);
  drawAnnotationLabels(surface, model.base);
  return ganttInteraction(model, tasks, target.marks, paints);
}
