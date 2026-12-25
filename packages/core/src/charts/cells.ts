/**
 * Colored cells, the marks a heatmap and a calendar share: painting them at any
 * size, recoloring and gliding them when an update arrives, and ringing the one
 * under the pointer.
 */

import type { Surface } from '../render/surface';
import type { RoughPen } from '../rough';
import { roundedRect } from '../shape';
import type { ThemeTokens } from '../theme';
import type { Rect } from '../types';
import { dataBoundary, drawCellBoundary } from './boundary';
import type { RenderContext } from './index';
import { lerp, lerpRect, mixFill, morphInput, morphKeyed, stashMorphFrame, type MorphPlan, type RampFill } from './morphFrame';

/**
 * Below this side length (px) rounding and outlines would outweigh a cell's
 * color: cells are plain fills, and a {@link frameField} bounds them all.
 */
export const FIELD_MAX_CELL = 6;

/** A cell as drawn, keyed so an update can carry it to its new place and color. */
export interface CellMark extends RampFill {
  key: string;
  rect: Rect;
  radius: number;
  /** A place in the grid without a value: painted, but not a data mark. */
  empty?: boolean;
  /** Highlight opacity, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for cells arriving or leaving mid-morph. */
  alpha: number;
}

const CELL_MORPH: MorphPlan<CellMark> = {
  lerp: (a, b, t) => ({
    ...b,
    rect: lerpRect(a.rect, b.rect, t),
    radius: lerp(a.radius, b.radius, t),
    ...mixFill(a, b, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

/**
 * The cells to paint for this frame, remembered for the next update to start
 * from. Mid-morph, cells recolor and glide from the ones on screen, new ones fade
 * in, and leaving ones fade out beneath the rest.
 */
export function morphCells(surface: Surface, chart: string, cells: CellMark[], context: RenderContext | undefined): CellMark[] {
  const morph = morphInput<CellMark[]>(context);
  const moved = morph && morphKeyed(morph.from, cells, morph.t, CELL_MORPH);
  const frame = moved ? [...moved.exits, ...moved.items] : cells;
  stashMorphFrame(surface, chart, frame);
  return frame;
}

/** Paint cells at their highlight × fade opacity, inside `clip` when given. */
export function paintCells(surface: Surface, cells: readonly CellMark[], tokens: ThemeTokens, pen: RoughPen | null, clip?: Rect): void {
  const ctx = surface.marks.ctx;
  const scale = ctx.getTransform?.()?.a || 1;
  const snap = (v: number): number => Math.round(v * scale) / scale;
  ctx.save();
  if (clip) {
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.width, clip.height);
    ctx.clip();
  }
  for (const cell of cells) {
    const { x, y, width, height } = cell.rect;
    const alpha = cell.emph * cell.alpha;
    ctx.globalAlpha = alpha;
    const field = !pen && Math.min(width, height) < FIELD_MAX_CELL;
    if (pen) {
      pen.rect(x, y, width, height, { fill: cell.fill, fillStyle: 'solid' });
    } else {
      ctx.fillStyle = cell.fill;
      if (field) {
        // Whole device pixels, so neighbors meet without a seam and none vanishes.
        const left = snap(x);
        const top = snap(y);
        ctx.fillRect(left, top, Math.max(1 / scale, snap(x + width) - left), Math.max(1 / scale, snap(y + height) - top));
      } else {
        ctx.beginPath();
        roundedRect(ctx, x, y, width, height, Math.min(cell.radius, width / 2, height / 2));
        ctx.fill();
      }
    }
    const boundary = field ? dataBoundary(tokens, alpha) : drawCellBoundary(ctx, x, y, width, height, cell.radius, tokens, alpha, pen);
    if (!cell.empty) surface.evidence?.mark('cell', x, y, width, height, cell.fill, alpha, clip, 1, undefined, alpha < 1, boundary);
  }
  ctx.restore();
}

/** The perimeter that keeps the pale cells of a {@link FIELD_MAX_CELL} field identifiable. */
export function frameField(ctx: CanvasRenderingContext2D, field: Rect, tokens: ThemeTokens): void {
  const boundary = dataBoundary(tokens, 1);
  ctx.save();
  ctx.globalAlpha = boundary.opacity;
  ctx.strokeStyle = boundary.color;
  ctx.lineWidth = boundary.width;
  ctx.strokeRect(field.x - 0.5, field.y - 0.5, field.width + 1, field.height + 1);
  ctx.restore();
}

/** Outline the hovered cell: a background halo, then a crisp ink ring. */
export function ringCell(ctx: CanvasRenderingContext2D, rect: Rect, radius: number, tokens: ThemeTokens): void {
  ctx.save();
  for (const [width, color] of [[3, tokens.color.background], [1.5, tokens.color.text]] as const) {
    ctx.beginPath();
    roundedRect(ctx, rect.x, rect.y, rect.width, rect.height, radius);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.restore();
}
