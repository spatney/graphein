/**
 * Label ledger — a record of every text label a chart actually drew.
 *
 * Both text chokepoints push here as they render: `axes/draw.ts` for cartesian
 * charts and `charts/chrome.ts` for every other visual. That gives the render
 * report one chart-type-agnostic source of truth for text diagnostics — a pie's
 * callouts, a sankey's node names and a bar chart's tick labels all land in the
 * same ledger — so clipping and collision checks work everywhere instead of only
 * where a `CartesianModel` happens to exist.
 */

import type { Rect } from '../types';
import { measureText, ellipsize } from './text';
import { overlayTextToCanvasCmd, type OverlayTextOpts } from './overlayText';

/** What a recorded label is for, so diagnostics can name it meaningfully. */
export type LabelRole =
  | 'axis-label'
  | 'axis-title'
  | 'title'
  | 'subtitle'
  | 'legend'
  | 'data-label'
  | 'annotation'
  | 'other';

/** One label as drawn, with the box it occupies and the budget it was given. */
export interface LabelRecord {
  role: LabelRole;
  /** The string actually painted (already shortened when it did not fit). */
  text: string;
  /** The full string before any truncation. */
  fullText: string;
  /** True when `text` had to be shortened to fit `budget`. */
  truncated: boolean;
  /** Axis-aligned bounding box in CSS pixels, relative to the surface. */
  box: Rect;
  /** Rotation in degrees; 0 for upright text. */
  angle: number;
  /** Font pixel size — the box includes line-box leading, this is the ink height. */
  size: number;
  /** The width the caller allowed, when it declared one. */
  budget?: number;
  /** The axis a tick label belongs to. */
  axis?: 'x' | 'y';
}

/** Text taller than its font size by this factor — the CSS line box. */
const LINE_HEIGHT = 1.2;

/** Collects label records for a single render pass. */
export class LabelLedger {
  readonly records: LabelRecord[] = [];

  add(record: LabelRecord): void {
    this.records.push(record);
  }

  clear(): void {
    this.records.length = 0;
  }

  /** Records matching any of `roles`. */
  byRole(...roles: LabelRole[]): LabelRecord[] {
    return this.records.filter((r) => roles.includes(r.role));
  }
}

/**
 * Record a label when a ledger is present.
 *
 * Renderers reach the ledger through a `Surface`, and some callers (headless
 * targets, unit-test doubles) hand-roll a partial surface object, so the ledger
 * is treated as best-effort: diagnostics degrade rather than the render failing.
 */
export function recordLabel(ledger: LabelLedger | undefined, record: LabelRecord): void {
  ledger?.add(record);
}

/**
 * Shorten `text` so it fits `budget` pixels, reporting whether it had to be cut.
 * A missing or non-positive budget means "unconstrained" — the caller had no
 * room to declare, so the text is left intact rather than blanked.
 */
export function fitLabel(
  text: string,
  budget: number | undefined,
  font: string,
): { text: string; truncated: boolean } {
  if (budget == null || budget <= 0) return { text, truncated: false };
  if (measureText(text, font).width <= budget) return { text, truncated: false };
  return { text: ellipsize(text, budget, font), truncated: true };
}

/**
 * Resolve an overlay text node's layout into an axis-aligned bounding box.
 *
 * Reuses {@link overlayTextToCanvasCmd} so the box lands exactly where the glyphs
 * do, including the `translateX(-50%)` / `translateY(-50%)` / `rotate(-45deg)`
 * transform vocabulary the DOM path uses.
 */
export function labelBox(o: OverlayTextOpts, font: string): { box: Rect; angle: number } {
  const cmd = overlayTextToCanvasCmd(o, font);
  const width = measureText(o.text, font).width;
  const height = o.size * LINE_HEIGHT;
  const x = cmd.align === 'right' ? cmd.x - width : cmd.align === 'center' ? cmd.x - width / 2 : cmd.x;
  const y =
    cmd.baseline === 'middle'
      ? cmd.y - height / 2
      : cmd.baseline === 'alphabetic'
        ? cmd.y - height
        : cmd.y;

  const radians = cmd.rotate ?? 0;
  if (!radians) return { box: { x, y, width, height }, angle: 0 };

  // Rotation happens about the paint anchor, so spin the four corners around it
  // and take the enclosing upright box.
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [
    [x, y],
    [x + width, y],
    [x, y + height],
    [x + width, y + height],
  ]) {
    const dx = px - cmd.x;
    const dy = py - cmd.y;
    xs.push(cmd.x + dx * cos - dy * sin);
    ys.push(cmd.y + dx * sin + dy * cos);
  }
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    box: { x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY },
    angle: (radians * 180) / Math.PI,
  };
}

/** True when two boxes overlap by more than `tolerance` pixels on both axes. */
export function boxesOverlap(a: Rect, b: Rect, tolerance = 0): boolean {
  return (
    a.x + a.width - tolerance > b.x &&
    b.x + b.width - tolerance > a.x &&
    a.y + a.height - tolerance > b.y &&
    b.y + b.height - tolerance > a.y
  );
}
