/**
 * Focus veils — the dependency-free half of hover focus. A veil is a
 * translucent wash of the chart background painted on the interaction layer
 * over a plot area, receding every mark beneath it; a cutout veil leaves the
 * hovered mark's own shape unveiled so it stays at full strength.
 */

import type { Rect } from '../types';

/** Veil opacity at full focus: unfocused marks keep roughly 40% of their ink. */
export const FOCUS_VEIL = 0.6;

/** Whether hover focus is on for a spec. `tooltip: { focus: false }` opts out, and
 * hand-drawn (sketch) charts keep their classic highlight because rough marks
 * can't be repainted stroke-for-stroke. */
export function hoverFocusEnabled(spec: { tooltip?: unknown; sketch?: unknown }): boolean {
  if (spec.sketch) return false;
  const tooltip = spec.tooltip;
  return !(tooltip && typeof tooltip === 'object' && (tooltip as { focus?: unknown }).focus === false);
}

/** Recede `rect` behind a veil of `color` at `strength` (0..1). */
export function paintFocusVeil(ctx: CanvasRenderingContext2D, rect: Rect, color: string, strength: number): void {
  if (!(strength > 0)) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, strength);
  ctx.fillStyle = color;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.restore();
}

/**
 * Recede `rect` behind a veil everywhere except inside the shape `trace` adds
 * to the current path — the hovered mark stays untouched at full strength, so
 * charts with bespoke mark geometry get focus without repainting anything.
 */
export function paintCutoutVeil(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  color: string,
  strength: number,
  trace: (ctx: CanvasRenderingContext2D) => void,
): void {
  if (!(strength > 0)) return;
  ctx.save();
  // Clip to the veil: a cutout reaching past it (say, a bar cut off by a fixed
  // domain) must not flip into painted area under the even-odd rule.
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.globalAlpha = Math.min(1, strength);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  trace(ctx);
  ctx.fill('evenodd');
  ctx.restore();
}
