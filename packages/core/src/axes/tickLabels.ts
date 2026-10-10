import { fontString, measureText } from '../render/text';
import { fitLabel, labelBox, labelsOverlap, type LabelRecord } from '../render/labelLedger';
import type { Frame } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';

/** Thin out x tick labels that would overlap, keeping a readable subset. */
export function thinXTicks(model: CartesianModel, avgCharPx: number): typeof model.xTicks {
  const ticks = model.xTicks;
  if (ticks.length <= 1) return ticks;
  const longest = ticks.reduce((m, t) => Math.max(m, t.label.length), 0);
  const needed = longest * avgCharPx + 10;
  const available = model.plot.width / ticks.length;
  if (available >= needed) return ticks;
  const stride = Math.ceil(needed / available);
  return ticks.filter((_, i) => i % stride === 0);
}

/**
 * Thin gutter (left-axis) tick labels that would overlap vertically.
 *
 * Unlike the x axis â€” where label widths vary and a measured sweep decides what
 * to drop â€” gutter ticks are evenly spaced and all one line tall, so a stride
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
 * edges. A leftâ†’right sweep then drops any label whose box would collide with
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
  const boxes = ticks.map((t) => {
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

/** Rotation still needs a readable perpendicular gap and finite edge budgets. */
export function placeRotatedXLabels(model: CartesianModel, angle: number, font: string): PlacedLabel[] {
  const size = model.tokens.font.size.small;
  const radians = (angle * Math.PI) / 180;
  let widest = 0;
  for (const tick of model.xTicks) {
    const text = fitLabel(tick.label, model.frame.xLabelMaxWidth, font).text;
    widest = Math.max(widest, measureText(text, font).width);
  }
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

/** Compute readable placed x labels for a model. Shared by the gridline/tick underlay and
 * the label overlay so they stay perfectly aligned. */
export function resolveXLabels(model: CartesianModel): PlacedLabel[] {
  const f = model.tokens.font;
  const angle = model.frame.xLabelAngle;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  if (angle > 0) return placeRotatedXLabels(model, angle, smallFont);
  const thinned = thinXTicks(model, f.size.small * 0.58);
  const bounds = flatLabelBounds(model.frame);
  return placeXLabels(thinned, bounds.originX, bounds.width, smallFont);
}

