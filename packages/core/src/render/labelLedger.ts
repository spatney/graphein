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
import { overlayTextToCanvasCmd, type OverlayTextOpts, type CanvasTextCmd } from './overlayText';
import { parseColor } from '../color';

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
  color?: string;
  opacity?: number;
  /** Known background behind this label, not a guessed universal theme token. */
  background?: string;
  /** JSON Pointer into the effective spec, when the label has a config origin. */
  path?: string;
  clip?: Rect;
}

export interface SuppressedLabel {
  role: LabelRole;
  reason: 'space' | 'collision' | 'unreadable' | 'static-viewport' | 'frame';
  /** Identifying text (axes, category names, titles) versus optional value labels. */
  required: boolean;
  count: number;
  example?: string;
  axis?: 'x' | 'y';
  path?: string;
}

/** Text taller than its font size by this factor — the CSS line box. */
const LINE_HEIGHT = 1.2;

/** Collects label records for a single render pass. */
export class LabelLedger {
  readonly records: LabelRecord[] = [];
  readonly suppressed: SuppressedLabel[] = [];

  add(record: LabelRecord): void {
    this.records.push(record);
  }

  /** One aggregate per reason/role/path, never an allocation for every omitted tick. */
  omit(record: Omit<SuppressedLabel, 'count'> & { count?: number }): void {
    const count = record.count ?? 1;
    if (count <= 0) return;
    const existing = this.suppressed.find(
      (r) =>
        r.role === record.role &&
        r.reason === record.reason &&
        r.required === record.required &&
        r.axis === record.axis &&
        r.path === record.path,
    );
    if (existing) existing.count += count;
    else this.suppressed.push({ ...record, count });
  }

  clear(): void {
    this.records.length = 0;
    this.suppressed.length = 0;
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

/** Record text painted by a native canvas helper that does not use overlay chrome. */
export function recordCanvasLabel(
  ledger: LabelLedger | undefined,
  command: CanvasTextCmd,
  options: {
    role?: LabelRole;
    background?: string;
    fullText?: string;
    budget?: number;
    path?: string;
    clip?: Rect;
  } = {},
): void {
  if (!ledger || !command.text) return;
  const width = measureText(command.text, command.font).width;
  const height = command.size * LINE_HEIGHT;
  const x =
    command.align === 'right' || command.align === 'end'
      ? command.x - width
      : command.align === 'center'
        ? command.x - width / 2
        : command.x;
  const y =
    command.baseline === 'middle'
      ? command.y - height / 2
      : command.baseline === 'alphabetic' || command.baseline === 'bottom'
        ? command.y - height
        : command.y;
  ledger.add({
    role: options.role ?? 'data-label',
    text: command.text,
    fullText: options.fullText ?? command.text,
    truncated: options.fullText != null && command.text !== options.fullText,
    box: { x, y, width, height },
    angle: ((command.rotate ?? 0) * 180) / Math.PI,
    size: command.size,
    color: command.color,
    opacity: command.opacity ?? 1,
    background:
      command.pill && (command.opacity ?? 1) < 1
        ? undefined
        : (command.pill?.background ?? options.background),
    budget: options.budget,
    path: options.path,
    clip: options.clip,
  });
}

function outsideScrollViewport(rect: DOMRect, origin: { x: number; y: number }, viewport?: Rect): boolean {
  return !!viewport && (
    rect.left - origin.x < viewport.x ||
    rect.right - origin.x > viewport.x + viewport.width ||
    rect.top - origin.y < viewport.y ||
    rect.bottom - origin.y > viewport.y + viewport.height
  );
}

interface DomPaintContext {
  background?: string;
  opacity: number;
  behindScroll: boolean;
  clip?: Rect;
}

function scanDomPaintContext(
  el: HTMLElement,
  host: HTMLElement,
  style: CSSStyleDeclaration,
  rect: DOMRect,
  origin: { x: number; y: number },
  background?: string,
): DomPaintContext {
  let actualBackground = background;
  let opacity = 1;
  let foundBackground = false;
  let behindScroll = false;
  let clip: Rect | undefined;
  for (let current: HTMLElement | null = el; current; current = current.parentElement) {
    const computed = current === el ? style : getComputedStyle(current);
    const alpha = parseFloat(computed.opacity);
    if (Number.isFinite(alpha)) opacity *= alpha;
    if (!foundBackground) {
      const paint = parseColor(computed.backgroundColor);
      if (paint && paint.a > 0) {
        actualBackground = paint.a === 1 ? computed.backgroundColor : undefined;
        foundBackground = true;
      }
    }
    const overflow = [computed.overflow, computed.overflowX, computed.overflowY];
    const scrolling = overflow.some((v) => v === 'auto' || v === 'scroll');
    const clips = overflow.some((v) => v === 'hidden' || v === 'clip');
    if (scrolling || clips) {
      const bounds = current.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0) {
        behindScroll ||= scrolling && (rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom);
        if (clips) clip = intersectClip(clip, bounds, origin);
      }
    }
    if (current === host) break;
  }
  return { background: opacity < 1 ? undefined : actualBackground, opacity, behindScroll, clip };
}

function intersectClip(clip: Rect | undefined, bounds: DOMRect, origin: { x: number; y: number }): Rect {
  const x = Math.max(clip?.x ?? -Infinity, bounds.left - origin.x);
  const y = Math.max(clip?.y ?? -Infinity, bounds.top - origin.y);
  const right = Math.min(clip ? clip.x + clip.width : Infinity, bounds.right - origin.x);
  const bottom = Math.min(clip ? clip.y + clip.height : Infinity, bounds.bottom - origin.y);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function textRangeBox(node: Node): DOMRect | undefined {
  const range = document.createRange();
  range.selectNode(node);
  const ink = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined;
  range.detach();
  return ink;
}

/**
 * Snapshot already-mounted DOM text; no retained nodes. Missing DOM layout
 * (e.g. jsdom) returns false rather than inventing measured text geometry.
 */
export function recordDomLabels(
  ledger: LabelLedger | undefined,
  host: HTMLElement,
  origin: { x: number; y: number },
  background?: string,
  role: LabelRole = 'data-label',
  path?: string,
  scrollViewport?: Rect,
): boolean {
  if (!ledger) return false;
  let measurable = true;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const el = node.parentElement;
    if (!text || !el || ['STYLE', 'SCRIPT'].includes(el.tagName)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      measurable = false;
      continue;
    }
    if (outsideScrollViewport(rect, origin, scrollViewport)) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const size = parseFloat(style.fontSize) || 12;
    const font = style.font || `${size}px ${style.fontFamily}`;
    const budget = Math.max(
      0,
      rect.width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0),
    );
    // The canvas measures without letter spacing, which large numbers tighten.
    const spacing = (parseFloat(style.letterSpacing) || 0) * text.length;
    const fitted =
      style.textOverflow === 'ellipsis' ? fitLabel(text, budget - spacing, font) : { text, truncated: false };
    const width = Math.min(rect.width, measureText(fitted.text, font).width);
    const paint = scanDomPaintContext(el, host, style, rect, origin, background);
    if (paint.behindScroll) continue;
    const ink = textRangeBox(node);
    if (!ink) measurable = false;
    ledger.add({
      role,
      text: fitted.text,
      fullText: text,
      truncated: fitted.truncated,
      box: {
        x: (ink?.left ?? rect.left + (parseFloat(style.paddingLeft) || 0)) - origin.x,
        y: (ink?.top ?? rect.top) - origin.y,
        width: fitted.truncated ? width : (ink?.width ?? width),
        height: ink?.height ?? Math.min(rect.height, size * LINE_HEIGHT),
      },
      angle: 0,
      size,
      color: style.color,
      opacity: paint.opacity,
      background: paint.background,
      budget,
      path,
      clip: paint.clip,
    });
  }
  return measurable;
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
  const x =
    cmd.align === 'right' ? cmd.x - width : cmd.align === 'center' ? cmd.x - width / 2 : cmd.x;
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

/** Test the text rectangles, not just the overlapping envelopes of rotated labels. */
export function labelsOverlap(a: LabelRecord, b: LabelRecord, tolerance = 0): boolean {
  if (!String(a.text).trim() || !String(b.text).trim() || !boxesOverlap(a.box, b.box, tolerance)) return false;
  if (a.angle === 0 && b.angle === 0) return true;
  const oriented = (label: LabelRecord) => {
    const angle = (label.angle * Math.PI) / 180;
    const x = { x: Math.cos(angle), y: Math.sin(angle) };
    const y = { x: -x.y, y: x.x };
    const height = label.angle === 0 ? label.box.height : label.size * LINE_HEIGHT;
    const width =
      label.angle === 0
        ? label.box.width
        : Math.max(
            0,
            Math.abs(x.x) >= Math.abs(x.y)
              ? (label.box.width - height * Math.abs(x.y)) / Math.abs(x.x)
              : (label.box.height - height * Math.abs(x.x)) / Math.abs(x.y),
          );
    return {
      cx: label.box.x + label.box.width / 2,
      cy: label.box.y + label.box.height / 2,
      x,
      y,
      width: width / 2,
      height: height / 2,
    };
  };
  const first = oriented(a);
  const second = oriented(b);
  for (const axis of [first.x, first.y, second.x, second.y]) {
    const radius = (rect: ReturnType<typeof oriented>) =>
      rect.width * Math.abs(rect.x.x * axis.x + rect.x.y * axis.y) +
      rect.height * Math.abs(rect.y.x * axis.x + rect.y.y * axis.y);
    const distance = Math.abs((second.cx - first.cx) * axis.x + (second.cy - first.cy) * axis.y);
    if (distance >= radius(first) + radius(second) - tolerance) return false;
  }
  return true;
}
