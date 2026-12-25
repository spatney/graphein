import { EXACT_WIDEST_LIMIT, fontString, measureText, widestText } from '../render/text';
import { fitLabel, labelBox, labelsOverlap, type LabelRecord } from '../render/labelLedger';
import type { Frame } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';

/** Clear space (px) between labels of different widths. */
const NEIGHBOUR_GAP = 8;

/** Whether every tick label clears the next one. */
function neighboursClear(ticks: CartesianModel['xTicks'], { font }: CartesianModel['tokens']): boolean {
  const css = fontString(font.size.small, font.family, font.weight.normal);
  const widths = ticks.map(({ label }) => measureText(label, css).width);
  return ticks.every(({ pos }, i) => i === 0 || Math.abs(pos - ticks[i - 1].pos) >= (widths[i] + widths[i - 1]) / 2 + NEIGHBOUR_GAP);
}

/** Thin out x tick labels that would overlap, keeping a readable subset. */
export function thinXTicks(model: CartesianModel, avgCharPx: number): typeof model.xTicks {
  const ticks = model.xTicks;
  // More labels than this never fit, and take a while to measure.
  if (ticks.length <= 1 || (ticks.length <= 60 && neighboursClear(ticks, model.tokens))) return ticks;
  const longest = ticks.reduce((m, t) => Math.max(m, t.label.length), 0);
  const needed = longest * avgCharPx + 10;
  const available = model.plot.width / ticks.length;
  if (available >= needed) return ticks;
  const stride = Math.ceil(needed / available);
  return (model.x.kind === 'time' && calendarMonths(ticks, stride)) || ticks.filter((_, i) => i % stride === 0);
}

/** Month steps that divide a year, or are whole years. */
const MONTH_STEPS = [1, 2, 3, 4, 6, 12, 24, 36, 60, 120];

/**
 * Of ticks that are all month starts, those at least `stride` apart in steps a calendar
 * has: January and July rather than January and June. Null for any other ticks.
 */
function calendarMonths(ticks: CartesianModel['xTicks'], stride: number): CartesianModel['xTicks'] | null {
  const dates = ticks.map(({ value }) => new Date(value));
  if (!dates.every((date) => date.getDate() === 1 && date.getHours() === 0)) return null;
  const months = dates.map((date) => date.getFullYear() * 12 + date.getMonth());
  const closest = Math.min(...months.slice(1).map((month, i) => Math.abs(month - months[i])));
  const step = MONTH_STEPS.find((candidate) => candidate >= stride * closest);
  if (!step) return null;
  const every = (from: number): CartesianModel['xTicks'] => ticks.filter((_, i) => (months[i] - from) % step === 0);
  const aligned = every(0);
  return aligned.length > 1 ? aligned : every(months[0]);
}

/**
 * Thin gutter (left-axis) tick labels that would overlap vertically.
 *
 * Unlike the x axis — where label widths vary and a measured sweep decides what
 * to drop — gutter ticks are evenly spaced and all one line tall, so a stride
 * yields a readable, regularly-spaced subset. The final tick is re-added when
 * there is room, so the axis still shows the top of its range.
 */
export function thinGutterTicks<T extends { pos: number }>(ticks: T[], fontSize: number): T[] {
  if (ticks.length <= 2) return ticks;
  const minGap = fontSize * 1.35;
  const span = Math.abs(ticks[ticks.length - 1].pos - ticks[0].pos);
  const gap = span / (ticks.length - 1);
  if (gap >= minGap) return ticks;
  const stride = Math.ceil(minGap / Math.max(gap, 1e-6));
  const kept = ticks.filter((_, i) => i % stride === 0);
  const last = ticks[ticks.length - 1];
  const tail = kept[kept.length - 1];
  if (tail !== last && Math.abs(last.pos - tail.pos) >= minGap) kept.push(last);
  return kept;
}

interface PlacedLabel {
  text: string;
  /** The tick value the label names (lets a morph re-project it through another scale). */
  value: CartesianModel['xTicks'][number]['value'];
  pos: number;
  left: number;
  transform: string;
}

/**
 * Resolve thinned x ticks into non-overlapping label boxes. Each label is
 * centered on its tick, except the first/last which are clamped to the surface
 * edges. A left→right sweep then drops any label whose box would collide with
 * the previous kept label or with the final label, so the right-edge label is
 * always preserved without overlap (fixes "Aug 2023Sep 2023" style run-ons).
 */
export function placeXLabels(
  ticks: CartesianModel['xTicks'],
  originX: number,
  frameWidth: number,
  font: string,
): PlacedLabel[] {
  const edgePad = 2;
  const minGap = 6;
  const loEdge = originX + edgePad;
  const hiEdge = originX + frameWidth - edgePad;
  // The sweep runs left to right, which on a reversed axis is from the highest value down.
  const boxes = [...ticks].sort((a, b) => a.pos - b.pos).map((t) => {
    const w = measureText(t.label, font).width;
    const half = w / 2;
    let left = t.pos;
    let transform = 'translateX(-50%)';
    let bl = t.pos - half;
    let br = t.pos + half;
    if (bl < loEdge) {
      left = loEdge;
      transform = 'none';
      bl = loEdge;
      br = loEdge + w;
    } else if (br > hiEdge) {
      left = hiEdge;
      transform = 'translateX(-100%)';
      br = hiEdge;
      bl = br - w;
    }
    return { text: t.label, value: t.value, pos: t.pos, left, transform, bl, br };
  });
  if (boxes.length <= 1) return boxes;

  const n = boxes.length;
  const last = boxes[n - 1];
  const keep = new Array<boolean>(n).fill(false);
  keep[n - 1] = true;
  let prevBr = -Infinity;
  for (let i = 0; i < n - 1; i += 1) {
    const b = boxes[i];
    if (b.bl < prevBr + minGap) continue; // overlaps the previous kept label
    if (b.br + minGap > last.bl) break; // would overlap the final label
    keep[i] = true;
    prevBr = b.br;
  }
  return boxes.filter((_, i) => keep[i]);
}

export function flatLabelBounds(frame: Frame): { originX: number; width: number } {
  let left = frame.originX;
  let right = frame.originX + frame.width;
  if (frame.legendRect && frame.legendPosition === 'left') {
    left = Math.max(left, frame.legendRect.x + frame.legendRect.width);
  } else if (frame.legendRect && frame.legendPosition === 'right') {
    right = Math.min(right, frame.legendRect.x);
  }
  return { originX: left, width: Math.max(0, right - left) };
}

/** Widest tick label after fitting each to `budget`. */
function widestFitted(ticks: CartesianModel['xTicks'], budget: number, font: string): number {
  if (ticks.length > EXACT_WIDEST_LIMIT) {
    const widest = widestText(ticks.map((tick) => tick.label), font);
    return budget > 0 ? Math.min(widest, budget) : widest;
  }
  let widest = 0;
  for (const tick of ticks) {
    widest = Math.max(widest, measureText(fitLabel(tick.label, budget, font).text, font).width);
  }
  return widest;
}

/** Rotation still needs a readable perpendicular gap and finite edge budgets. */
export function placeRotatedXLabels(model: CartesianModel, angle: number, font: string): PlacedLabel[] {
  const size = model.tokens.font.size.small;
  const radians = (angle * Math.PI) / 180;
  const widest = widestFitted(model.xTicks, model.frame.xLabelMaxWidth, font);
  const spacing = Math.min(size / Math.sin(radians), (widest + 6) / (Math.cos(radians) * 1.35));
  const ticks = thinGutterTicks(model.xTicks, spacing);
  const lo = model.frame.originX + 1;
  const hi = model.frame.originX + model.frame.width - 1;
  const transform = `translateX(-100%) rotate(-${angle}deg)`;
  const placed: PlacedLabel[] = [];
  let previous: LabelRecord | undefined;
  for (const tick of ticks) {
    const fitted = fitLabel(tick.label, model.frame.xLabelMaxWidth, font);
    const geometry = labelBox(
      { left: tick.pos, top: 0, text: fitted.text, color: '', size, transform },
      font,
    );
    const { box } = geometry;
    const shift = box.x < lo ? lo - box.x : Math.min(0, hi - box.x - box.width);
    const record: LabelRecord = {
      role: 'axis-label',
      text: fitted.text,
      fullText: tick.label,
      truncated: fitted.truncated,
      size,
      box: { ...box, x: box.x + shift },
      angle: geometry.angle,
    };
    if (previous && labelsOverlap(previous, record, 2)) continue;
    placed.push({ text: tick.label, value: tick.value, pos: tick.pos, left: tick.pos + shift, transform });
    previous = record;
  }
  return placed;
}

/** Placement depends only on the (per-frame) model, and every animation frame repaints it. */
const PLACED = new WeakMap<CartesianModel, PlacedLabel[]>();

/** Compute readable placed x labels for a model. Shared by the gridline/tick underlay and
 * the label overlay so they stay perfectly aligned. */
export function resolveXLabels(model: CartesianModel): PlacedLabel[] {
  let placed = PLACED.get(model);
  if (!placed) PLACED.set(model, (placed = computeXLabels(model)));
  return placed;
}

function computeXLabels(model: CartesianModel): PlacedLabel[] {
  const f = model.tokens.font;
  const angle = model.frame.xLabelAngle;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  if (angle > 0) return placeRotatedXLabels(model, angle, smallFont);
  const thinned = thinXTicks(model, f.size.small * 0.58);
  const bounds = flatLabelBounds(model.frame);
  return placeXLabels(thinned, bounds.originX, bounds.width, smallFont);
}

