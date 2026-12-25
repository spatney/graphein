/**
 * Pure layout engine for pie / donut slice labels.
 *
 * Decides, per slice, whether a label sits **inside** the wedge or becomes an
 * **outside callout** with a leader line, then lays the outside labels out into
 * two collision-free columns (left / right) and reserves horizontal room for
 * them by shrinking / recentring the pie. No DOM, no canvas — every output is a
 * plain number so the result is deterministic and unit-testable.
 *
 * Angle convention matches `pie.ts`: 0 rad points up (12 o'clock) and angles
 * increase clockwise, so a point at radius `r` and angle `a` is
 * `(cx + r·sin a, cy − r·cos a)`.
 */

import { formatNumber } from '../format';

export type PieLabelContent =
  | 'percent'
  | 'value'
  | 'category'
  | 'category-percent'
  | 'category-value';

export interface PieLabelInput {
  /** Caller-side identity so the result can be mapped back to a slice. */
  index: number;
  label: string;
  value: number;
  /** Fraction of the whole, 0..1. */
  share: number;
  startAngle: number;
  endAngle: number;
}

export interface PlannedInsideLabel {
  index: number;
  text: string;
  /** Width budget for ellipsizing the label before it reaches another wedge edge. */
  maxWidth: number;
  /** Centre of the label (caller centres the text on this point). */
  x: number;
  y: number;
}

export interface PlannedOutsideLabel {
  index: number;
  text: string;
  /** The label in full, when `text` had to shorten the name in it. */
  fullText: string;
  /** The value on a line of its own, where `text` is only the name above it. The two are centered on `y`. */
  below?: string;
  /** Text anchor point (paired with `align`). */
  x: number;
  y: number;
  /** Width budget from the text anchor to the canvas edge. */
  maxWidth: number;
  align: 'left' | 'right';
  side: 'left' | 'right';
  /** Leader polyline: slice edge → radial elbow → label row. */
  points: Array<{ x: number; y: number }>;
}

interface PieGeometry {
  cx: number;
  cy: number;
  outerR: number;
  innerR: number;
}

/** The labels, and the geometry to draw the wedges with (may be shrunk/recentred). */
export interface PieLabelPlan extends PieGeometry {
  inside: PlannedInsideLabel[];
  outside: PlannedOutsideLabel[];
  /** Whether the outside labels sit in pills. Without them they are plain text next to the pie. */
  pills: boolean;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlanPieLabelsOptions extends PieGeometry {
  slices: PieLabelInput[];
  area: Rect;
  placement: 'inside' | 'outside' | 'auto';
  /** When omitted, defaults to 'percent' inside and 'category-percent' outside. */
  content?: PieLabelContent;
  minShare: number;
  lineHeight: number;
  /** Width of a label's text. The ones inside may be set in another weight. */
  measure: (text: string, place: 'inside' | 'outside') => number;
  formatValue: (value: number) => string;
}

/** How callouts are set. */
interface CalloutStyle {
  /** How far a leader leads away from the pie before it turns to its label, which stays that far away too. */
  elbow: number;
  /** What a label's pill adds to the width of its text. */
  pill: number;
  /** Whether a name goes above its value instead of beside it. */
  stacked: boolean;
}

const PILLS: CalloutStyle = { elbow: 12, pill: 14, stacked: false };
/** For charts so narrow that pills would leave little of the pie. */
const PLAIN_STYLES: readonly CalloutStyle[] = [{ elbow: 6, pill: 0, stacked: true }, { elbow: 6, pill: 0, stacked: false }];
/** The share of its full radius that a pie should keep with pills around it. */
const ENOUGH_PIE = 0.6;

const GAP = 6;
const INSIDE_PAD = 6;
/** How far a label inside a ring may stick out of it on either side; its pill keeps it readable there. */
const OVERHANG = 6;
/** The share of the width a callout is given at least; the pie shrinks for it. */
const CALLOUT_SHARE = 0.3;
const SMALLEST_PIE = 24;
/** Fewer letters of a name than this say nothing. */
const SHORTEST_NAME = 3;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Unit direction for an angle in the pie's "0 at top, clockwise" convention. */
function direction(angle: number): { x: number; y: number } {
  return { x: Math.sin(angle), y: -Math.cos(angle) };
}

/** Integer percentages reconciled with the largest-remainder method. */
export function reconcilePercents(values: number[]): number[] {
  const cleaned = values.map((value) => (Number.isFinite(value) && value > 0 ? value : 0));
  const total = cleaned.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return cleaned.map(() => 0);

  const exact = cleaned.map((value, index) => {
    const pct = (value / total) * 100;
    const floor = Math.floor(pct);
    return { index, floor, remainder: pct - floor };
  });
  let remaining = 100 - exact.reduce((sum, item) => sum + item.floor, 0);
  const out = exact.map((item) => item.floor);

  for (const item of [...exact].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (remaining <= 0) break;
    out[item.index]++;
    remaining--;
  }
  return out;
}

interface LabelParts {
  name?: string;
  value?: string;
}

const joined = ({ name, value }: LabelParts): string => [name, value].filter(Boolean).join(' · ');

/** The same label with only the start of its name, or null when that doesn't fit `budget` either. */
function shortened({ name = '', value }: LabelParts, budget: number, measure: (text: string) => number): string | null {
  const letters = Array.from(name);
  for (let length = letters.length - 1; length >= SHORTEST_NAME; length--) {
    const text = joined({ name: `${letters.slice(0, length).join('').trimEnd()}…`, value });
    if (measure(text) <= budget) return text;
  }
  return null;
}

/**
 * Positions at least `pitch` apart, each as near to where it is wanted as its
 * neighbours allow, between `top` and `bottom`.
 */
function spreadRows(wanted: readonly number[], pitch: number, top: number, bottom: number): number[] {
  const order = wanted.map((_, i) => i).sort((a, b) => wanted[a] - wanted[b]);
  // Without the room they need between them, rows that would touch share one position.
  const blocks: { sum: number; count: number }[] = [];
  order.forEach((i, rank) => {
    const block = { sum: wanted[i] - rank * pitch, count: 1 };
    for (let last = blocks[blocks.length - 1]; last && last.sum / last.count >= block.sum / block.count; last = blocks[blocks.length - 1]) {
      block.sum += last.sum;
      block.count += last.count;
      blocks.pop();
    }
    blocks.push(block);
  });
  const lowest = Math.max(top, bottom - (wanted.length - 1) * pitch);
  const rows = blocks.flatMap(({ sum, count }) => new Array<number>(count).fill(clamp(sum / count, top, lowest)));
  const out: number[] = [];
  order.forEach((i, rank) => { out[i] = rows[rank] + rank * pitch; });
  return out;
}

const middleOf = ({ startAngle, endAngle }: PieLabelInput): number => (startAngle + endAngle) / 2;
const insideRadius = ({ innerR, outerR }: PieGeometry): number => (innerR > 0 ? (innerR + outerR) / 2 : outerR * 0.62);

/** Whether a label in the middle of a slice stays clear of the slice's edges. */
function fitsInside(slice: PieLabelInput, { innerR, outerR }: PieGeometry, width: number, height: number): boolean {
  const mid = middleOf(slice);
  const dir = direction(mid);
  const r = insideRadius({ cx: 0, cy: 0, innerR, outerR });
  const [left, right] = [r * dir.x - width / 2, r * dir.x + width / 2];
  const [top, bottom] = [r * dir.y - height / 2, r * dir.y + height / 2];
  if (Math.hypot(clamp(0, left, right), clamp(0, top, bottom)) < innerR - OVERHANG) return false;
  const half = (slice.endAngle - slice.startAngle) / 2;
  return [[left, top], [right, top], [left, bottom], [right, bottom]].every(([x, y]) => {
    // From the middle of the slice, whichever way round is shorter.
    const turn = Math.abs(Math.atan2(x * dir.y - y * dir.x, x * dir.x + y * dir.y));
    return Math.hypot(x, y) <= outerR + OVERHANG && turn <= half;
  });
}

/** Whether the last stretch of a leader runs over the pie. */
function reachesInto({ cx, cy, outerR }: PieGeometry, from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const nearest = clamp(((cx - from.x) * dx + (cy - from.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(from.x + nearest * dx - cx, from.y + nearest * dy - cy) < outerR - 1;
}

interface OutsideCandidate {
  slice: PieLabelInput;
  parts: LabelParts;
  side: 'left' | 'right';
}

/** A callout's row, and how far beside the centre of the pie it starts. */
interface CalloutRow extends OutsideCandidate {
  y: number;
  beside: number;
}

class LabelPlanner {
  private readonly percents: Map<number, number>;
  /** Height of a callout. */
  private readonly height: number;
  /** Rows of callouts, with a little space between them. */
  private readonly pitch: number;
  private readonly top: number;
  private readonly bottom: number;

  constructor(private readonly options: PlanPieLabelsOptions, private readonly style: CalloutStyle) {
    const { slices, area, lineHeight, content = 'category-percent' } = options;
    const percents = reconcilePercents(slices.map((slice) => slice.value));
    this.percents = new Map(slices.map((slice, i) => [slice.index, percents[i]]));
    this.height = style.stacked && content.includes('-') ? lineHeight * 1.7 : lineHeight;
    this.pitch = this.height + 2;
    const margin = this.height / 2 + lineHeight / 4;
    this.top = area.y + margin;
    this.bottom = area.y + area.height - margin;
  }

  /** The plan, how many slices got no label, and how well it turned out: 1 for a pie at its full size with every label in place. */
  plan(): { plan: PieLabelPlan; missing: number; score: number } {
    const { options } = this;
    const { placement, lineHeight, measure } = options;
    const labelled = options.slices.filter((slice) => slice.share >= options.minShare);
    const outside = new Set(placement === 'outside' ? labelled : []);
    const fits = (slice: PieLabelInput): boolean => fitsInside(slice, geometry, measure(joined(this.parts(slice, 'inside')), 'inside') + INSIDE_PAD, lineHeight * 0.8);
    let geometry = this.fit(outside);
    // Callouts shrink the pie, after which more labels may not fit in it.
    for (let moved = placement === 'auto'; moved;) {
      const before = outside.size;
      for (const slice of labelled) if (!outside.has(slice) && !fits(slice)) outside.add(slice);
      moved = outside.size > before;
      if (moved) geometry = this.fit(outside);
    }
    // The pie takes back the room of callouts that didn't fit in it.
    let callouts = this.layOutside(this.callouts(outside), geometry);
    while (callouts.length < outside.size) {
      const kept = new Set(callouts.map(({ index }) => index));
      for (const slice of outside) if (!kept.has(slice.index)) outside.delete(slice);
      geometry = this.fit(outside);
      callouts = this.layOutside(this.callouts(outside), geometry);
    }
    const inside = placement === 'outside' ? [] : this.layInside(labelled.filter((slice) => !outside.has(slice) && (placement === 'inside' || fits(slice))), geometry);
    const missing = labelled.length - inside.length - callouts.length;
    const shortened = callouts.filter(({ text, fullText }) => text !== fullText).length;
    const crossing = callouts.filter(({ points: [, elbow, end] }) => reachesInto(geometry, elbow, end)).length;
    return {
      plan: { ...geometry, inside, outside: callouts, pills: this.style.pill > 0 },
      missing,
      score: geometry.outerR / this.options.outerR - (2 * missing + 0.4 * crossing + 0.2 * shortened) / Math.max(1, labelled.length),
    };
  }

  private parts({ index, label, value }: PieLabelInput, place: 'inside' | 'outside'): LabelParts {
    const content = this.options.content ?? (place === 'inside' ? 'percent' : 'category-percent');
    return {
      name: content.startsWith('category') ? label : undefined,
      value: content.endsWith('percent') ? formatNumber((this.percents.get(index) ?? 0) / 100, '.0%')
        : content.endsWith('value') ? this.options.formatValue(value) : undefined,
    };
  }

  /** The callouts there are rows for, the smallest slices going without first. */
  private callouts(outside: ReadonlySet<PieLabelInput>): OutsideCandidate[] {
    const all = [...outside].map((slice): OutsideCandidate => (
      { slice, parts: this.parts(slice, 'outside'), side: direction(middleOf(slice)).x >= 0 ? 'right' : 'left' }));
    const capacity = Math.max(1, Math.floor((this.bottom - this.top) / this.pitch) + 1);
    const kept = new Set((['left', 'right'] as const).flatMap((side) => all.filter((callout) => callout.side === side)
      .sort((a, b) => b.slice.value - a.slice.value || a.slice.index - b.slice.index).slice(0, capacity)));
    return all.filter((callout) => kept.has(callout));
  }

  /** The largest pie that leaves its callouts room, as near to the middle as they allow. */
  private fit(outside: ReadonlySet<PieLabelInput>): PieGeometry {
    const { cx, cy, outerR: fullR, innerR, area } = this.options;
    if (outside.size === 0) return { cx, cy, outerR: fullR, innerR };
    const callouts = this.callouts(outside);
    /** How far the pie and its callouts reach to one side of its centre. */
    const reach = (side: 'left' | 'right', outerR: number): number => Math.max(outerR, ...this.rows(callouts, side, cy, outerR)
      .map(({ beside, parts }) => beside + Math.min(this.width(parts), area.width * CALLOUT_SHARE)));
    const spare = (outerR: number): number => area.width - reach('left', outerR) - reach('right', outerR);
    let outerR = Math.max(Math.min(fullR, area.height * 0.46), Math.min(fullR, SMALLEST_PIE));
    if (spare(outerR) < 0) {
      let tooLarge = outerR;
      outerR = Math.min(fullR, SMALLEST_PIE);
      for (let step = 0; step < 8; step++) {
        const between = (outerR + tooLarge) / 2;
        if (spare(between) < 0) tooLarge = between;
        else outerR = between;
      }
    }
    const left = area.x + reach('left', outerR);
    return { cx: clamp(cx, left, Math.max(left, left + spare(outerR))), cy, outerR, innerR: fullR > 0 ? innerR * (outerR / fullR) : innerR };
  }

  private width(parts: LabelParts): number {
    const { measure } = this.options;
    const lines = this.style.stacked ? [parts.name ?? '', parts.value ?? ''] : [joined(parts)];
    return Math.max(...lines.map((line) => measure(line, 'outside'))) + this.style.pill;
  }

  /** Where the callouts of one side go around a pie of this size. */
  private rows(callouts: readonly OutsideCandidate[], side: 'left' | 'right', cy: number, outerR: number): CalloutRow[] {
    const elbowR = outerR + this.style.elbow;
    const group = callouts.filter((callout) => callout.side === side);
    const ys = spreadRows(group.map(({ slice }) => cy + elbowR * direction(middleOf(slice)).y), this.pitch, this.top, this.bottom);
    return group.map((callout, i) => {
      // Its neighbours may have moved a label along the pie, so what it must clear is the pie at its own height.
      const nearest = Math.max(0, Math.abs(ys[i] - cy) - this.height / 2);
      const pie = nearest < elbowR ? Math.sqrt(elbowR ** 2 - nearest ** 2) : 0;
      return { ...callout, y: ys[i], beside: Math.max(Math.abs(elbowR * direction(middleOf(callout.slice)).x), pie) + GAP };
    });
  }

  private layInside(slices: readonly PieLabelInput[], geometry: PieGeometry): PlannedInsideLabel[] {
    const { placement, measure } = this.options;
    const r = insideRadius(geometry);
    return slices.flatMap((slice) => {
      const dir = direction(middleOf(slice));
      const text = joined(this.parts(slice, 'inside'));
      const width = measure(text, 'inside');
      // `auto` only leaves labels here that fit; asked to stay inside, one may still not.
      const maxWidth = placement === 'auto' ? width : Math.max(8, (slice.endAngle - slice.startAngle) * r - INSIDE_PAD);
      return width <= maxWidth ? [{ index: slice.index, text, maxWidth, x: geometry.cx + r * dir.x, y: geometry.cy + r * dir.y }] : [];
    });
  }

  private layOutside(callouts: readonly OutsideCandidate[], { cx, cy, outerR }: PieGeometry): PlannedOutsideLabel[] {
    const { area } = this.options;
    const { elbow, pill, stacked } = this.style;
    const measure = (text: string): number => this.options.measure(text, 'outside');
    return (['left', 'right'] as const).flatMap((side) => this.rows(callouts, side, cy, outerR).flatMap(({ slice, parts, y, beside }): PlannedOutsideLabel[] => {
      const x = side === 'right' ? cx + beside : cx - beside;
      const maxWidth = (side === 'right' ? area.x + area.width - x : x - area.x) - pill;
      const below = stacked && parts.name ? parts.value : undefined;
      const line = below === undefined ? parts : { name: parts.name };
      const fullText = joined(line);
      const text = measure(fullText) <= maxWidth ? fullText : shortened(line, maxWidth, measure);
      if (text === null || (below !== undefined && measure(below) > maxWidth)) return [];
      const dir = direction(middleOf(slice));
      const at = (r: number): { x: number; y: number } => ({ x: cx + r * dir.x, y: cy + r * dir.y });
      return [{
        index: slice.index, text, fullText, ...(below === undefined ? {} : { below }), x, y, maxWidth, align: side === 'right' ? 'left' : 'right', side,
        points: [at(outerR), at(outerR + elbow), { x, y }],
      }];
    }));
  }
}

export function planPieLabels(options: PlanPieLabelsOptions): PieLabelPlan {
  let best = new LabelPlanner(options, PILLS).plan();
  if ((best.missing === 0 && best.score >= ENOUGH_PIE) || options.placement === 'inside') return best.plan;
  for (const style of PLAIN_STYLES) {
    const plan = new LabelPlanner(options, style).plan();
    if (plan.score > best.score) best = plan;
  }
  return best.plan;
}