/**
 * Names for circles — map bubbles, network nodes. The largest are named first:
 * inside when the name fits (in contrast-aware ink), else beside, above or below
 * with a halo, clear of other labels, other circles and the edge of the chart.
 * Whatever doesn't fit is recorded as omitted.
 */

import { parseColor, rgbaToCss } from '../color';
import { boxesOverlap, fitLabel } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import type { ThemeTokens } from '../theme';
import type { Rect, RGBA } from '../types';
import { pointGrid } from '../util/pointGrid';
import { addOverlayText } from './chrome';
import { addHaloText } from './haloText';
import { compositeOver, inkOn } from './legibility';

const LABEL_GAP = 3;
const GRID_CELL = 16;

export interface LabelledCircle {
  x: number;
  y: number;
  r: number;
  fill: string;
  /** Drawn as a ring, with no fill for a label to sit on. */
  hollow?: boolean;
  /** '' for none. */
  label: string;
  /** Highlight and transition opacity; circles less than half there go unnamed. */
  emph: number;
  alpha: number;
}

export type LabelSide = 'right' | 'left' | 'above' | 'below';

export interface CircleLabelOptions {
  /** Where labels may go. */
  area: Rect;
  /** Places already taken, such as a legend. */
  obstacles?: readonly Rect[];
  /** Most circles to try. */
  budget: number;
  /** How many of the largest are worth naming even over much smaller circles, when nowhere is clear. */
  insist?: number;
  /** Widest a name may be before it is shortened (default 160). */
  maxWidth?: number;
  opacity?: number;
  halo: string;
  /** What the circles are painted on, when known. */
  backdrop: RGBA | null;
  fillAlpha: number;
  /** Where the labels come from in the spec. */
  path: string;
  /** Where a circle's name may go outside it, best first (default: any side, starting with the right). */
  sidesOf?(index: number): readonly LabelSide[];
}

/** Every side of a circle, most conventional first. */
export const LABEL_SIDES: readonly LabelSide[] = ['right', 'left', 'above', 'below'];

export function drawCircleLabels(surface: Surface, tokens: ThemeTokens, circles: readonly LabelledCircle[], options: CircleLabelOptions): void {
  const { area, obstacles = [], budget, insist = 0, opacity = 1, halo, backdrop, fillAlpha, path, sidesOf } = options;
  const size = tokens.font.size.small;
  const weight = tokens.font.weight.medium;
  const font = fontString(size, tokens.font.family, weight);
  const h = size * 1.2;
  const maxWidth = Math.max(24, Math.min(options.maxWidth ?? 160, area.width * 0.4));
  const within = (box: Rect): boolean =>
    box.x >= area.x + 1 && box.y >= area.y + 1 && box.x + box.width <= area.x + area.width - 1 && box.y + box.height <= area.y + area.height - 1;
  const placed: Rect[] = [...obstacles];
  const omit = (reason: 'collision' | 'unreadable', example: string): void =>
    surface.labels?.omit({ role: 'data-label', reason, required: false, example, path });
  const grid = pointGrid(circles.map((c) => c.x), circles.map((c) => c.y), area, GRID_CELL);
  const reach = circles.reduce((r, c) => Math.max(r, c.r), 0);
  /** Whether a label would hide part of another circle, leaving aside ones up to `ignored` in radius. */
  const covers = (box: Rect, self: number, ignored: number): boolean =>
    grid.some(box.x - reach, box.y - reach, box.x + box.width + reach, box.y + box.height + reach, (j) => {
      const o = circles[j];
      if (j === self || !(o.r > ignored)) return false;
      const dx = Math.max(box.x - o.x, 0, o.x - (box.x + box.width));
      const dy = Math.max(box.y - o.y, 0, o.y - (box.y + box.height));
      return dx * dx + dy * dy < Math.max(0, o.r - 1) ** 2 || (dx === 0 && dy === 0);
    });
  const order = circles
    .map((_, i) => i)
    .filter((i) => circles[i].label !== '' && circles[i].r > 0 && circles[i].emph * circles[i].alpha >= 0.5)
    .sort((a, b) => circles[b].r - circles[a].r || a - b);
  order.slice(0, budget).forEach((index, rank) => {
    const c = circles[index];
    const fitted = fitLabel(c.label, maxWidth, font);
    if (!fitted.text || (fitted.truncated && fitted.text.length < c.label.length * 0.5)) {
      omit('unreadable', c.label);
      return;
    }
    const w = measureText(fitted.text, font).width;
    const beside = { y: c.y - h / 2, level: true, inside: false };
    // A name above or below may slide sideways to stay in the area, though not off its circle.
    const slid = Math.min(Math.max(c.x - w / 2, area.x + 1), area.x + area.width - 1 - w);
    const centered = { x: Math.abs(slid + w / 2 - c.x) <= c.r ? slid : c.x - w / 2, level: false, inside: false };
    const places = {
      right: { ...beside, x: c.x + c.r + LABEL_GAP },
      left: { ...beside, x: c.x - c.r - LABEL_GAP - w },
      above: { ...centered, y: c.y - c.r - LABEL_GAP + 1 - h },
      below: { ...centered, y: c.y + c.r + LABEL_GAP - 1 },
    };
    const spots = (sidesOf?.(index) ?? LABEL_SIDES).map((side) => places[side]);
    if (!c.hollow && Math.hypot(w / 2, h / 2) <= c.r - 1.5) spots.unshift({ ...beside, x: c.x - w / 2, inside: true });
    const open = spots.filter((s) => {
      const box = { x: s.x, y: s.y, width: w, height: h };
      return within(box) && !placed.some((p) => boxesOverlap(p, box, -1));
    });
    const clear = (ignored: number) => open.find((s) => !covers({ x: s.x, y: s.y, width: w, height: h }, index, ignored));
    const spot = clear(0) ?? (rank < insist ? clear(c.r * 0.6) : undefined);
    if (!spot) {
      omit('collision', c.label);
      return;
    }
    placed.push({ x: spot.x, y: spot.y, width: w, height: h });
    let color = tokens.color.text;
    let background = halo;
    if (spot.inside) {
      const fill = parseColor(c.fill);
      const under = fill && backdrop ? compositeOver(fill, fillAlpha * c.emph * c.alpha, backdrop) : null;
      if (under) {
        color = inkOn(under, tokens);
        background = rgbaToCss(under);
      }
    }
    const text = {
      left: spot.x, ...(spot.level ? { top: c.y, transform: 'translateY(-50%)' } : { top: spot.y }), text: c.label, maxWidth,
      color, size, weight, opacity: opacity < 1 ? opacity : undefined, role: 'data-label' as const, background, path,
    };
    if (spot.inside) addOverlayText(surface, tokens, text);
    else addHaloText(surface, tokens, text, halo);
  });
  if (order.length > budget) {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, count: order.length - budget, example: circles[order[budget]].label, path });
  }
}
