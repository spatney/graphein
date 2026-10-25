import type { ResolvedSketch } from '../../spec/sketch';
import { getDevicePixelRatio } from '../../render/env';
import { RoughPen } from '../../rough';
import { setStyles } from './types';

/**
 * A hand-drawn data bar as an embedded canvas, vertically centered in its cell
 * like the clean `.gtv-bar`. A small pad keeps the outer wobble from clipping.
 */
export function buildSketchDataBar(
  sketch: ResolvedSketch,
  color: string,
  left: number,
  width: number,
  barHeight: number,
  seed: number,
): HTMLCanvasElement | null {
  if (width <= 0.5 || barHeight <= 0) return null;
  const pad = 3;
  const dpr = getDevicePixelRatio();
  const canvas = document.createElement('canvas');
  const cssW = width + pad * 2;
  const cssH = barHeight + pad * 2;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  setStyles(canvas, {
    position: 'absolute',
    left: `${left - pad}px`,
    top: '50%',
    marginTop: `${-cssH / 2}px`,
    width: `${cssW}px`,
    height: `${cssH}px`,
    pointerEvents: 'none',
  });
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);
  const pen = new RoughPen(ctx, { ...sketch, seed });
  pen.rect(pad, pad, width, barHeight, { stroke: color, fill: color, fillAlpha: 0.9, strokeAlpha: 0.9 });
  return canvas;
}
