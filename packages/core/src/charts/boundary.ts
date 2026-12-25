import type { MarkBoundary } from '../render/evidence';
import type { ThemeTokens } from '../theme';
import type { RoughPen } from '../rough';
import { roundedRect } from '../shape';

export function dataBoundary(tokens: ThemeTokens, opacity: number, width = 1): MarkBoundary {
  return { color: tokens.color.textMuted, opacity: opacity * 0.65, width };
}

/** Paint the same per-cell outline that the evidence records, inside its bounds. */
export function drawCellBoundary(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  tokens: ThemeTokens,
  opacity: number,
  pen?: RoughPen | null,
): MarkBoundary {
  const boundary = dataBoundary(tokens, opacity, Math.min(1, width / 2, height / 2));
  const inset = boundary.width / 2;
  // Restored by hand: save()/restore() per cell dominates a dense grid's draw time.
  const { globalAlpha, strokeStyle, lineWidth } = ctx;
  ctx.globalAlpha = boundary.opacity;
  ctx.strokeStyle = boundary.color;
  ctx.lineWidth = boundary.width;
  if (pen) {
    pen.rect(x + inset, y + inset, width - boundary.width, height - boundary.width, {
      stroke: boundary.color,
      strokeWidth: boundary.width,
    });
  } else {
    ctx.beginPath();
    roundedRect(
      ctx,
      x + inset,
      y + inset,
      width - boundary.width,
      height - boundary.width,
      Math.max(0, radius - inset),
    );
    ctx.stroke();
  }
  ctx.globalAlpha = globalAlpha;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  return boundary;
}
