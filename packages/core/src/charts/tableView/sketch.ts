import type { ResolvedSketch } from '../../spec/sketch';
import type { ThemeTokens } from '../../theme';
import type { Rect } from '../../types';
import { getDevicePixelRatio } from '../../render/env';
import { RoughPen } from '../../rough';
import { BuildTableOptions, ViewColumn, densityMetrics, setStyles } from './types';
export interface SketchGridOverlay {
  sketch: ResolvedSketch;
  tokens: ThemeTokens;
  rect: Rect;
  dpr: number;
  columns: readonly ViewColumn[];
  widths: readonly number[];
  rowCount: number;
  headerRowCount: number;
  hasFooter: boolean;
  rowHeaderSpan?: number;
  density?: BuildTableOptions['density'];
  scrollLeft: number;
  scrollTop: number;
}

/**
 * Create a DPR-scaled overlay `<canvas>` positioned exactly over the table
 * rect. It lives as a sibling of the scroll host (`pointer-events: none`) so it
 * survives the host's `replaceChildren()` and lets scroll/click pass through.
 */
export function createSketchGridCanvas(rect: Rect): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  dpr: number;
} {
  const dpr = getDevicePixelRatio();
  const w = Math.max(0, rect.width);
  const h = Math.max(0, rect.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  setStyles(canvas, {
    position: 'absolute',
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${w}px`,
    height: `${h}px`,
    pointerEvents: 'none',
  });
  return { canvas, ctx: canvas.getContext('2d'), dpr };
}

/**
 * Draw the hand-drawn frame + column/row separators + header rule onto a
 * viewport-pinned overlay canvas. Vertical separators track horizontal scroll;
 * body row separators track vertical scroll and are clipped to the body band so
 * they never bleed over the sticky header/footer. Every line is seeded from its
 * own index so the wobble stays stable across scroll frames.
 */
export function paintSketchGridOverlay(ctx: CanvasRenderingContext2D, o: SketchGridOverlay): void {
  const w = Math.max(0, o.rect.width);
  const h = Math.max(0, o.rect.height);
  ctx.save();
  ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const metrics = densityMetrics(o.density);
  const headerHeight = o.headerRowCount * metrics.headerHeight;
  const footerHeight = o.hasFooter ? metrics.rowHeight : 0;
  const bodyTop = headerHeight;
  const bodyBottom = Math.max(bodyTop, h - footerHeight);
  const border = o.tokens.color.border;
  const base = o.sketch.seed >>> 0;
  const stroke = (x1: number, y1: number, x2: number, y2: number, seed: number): void => {
    const pen = new RoughPen(ctx, { ...o.sketch, seed: seed >>> 0 });
    pen.polyline(
      [
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ],
      { stroke: border, strokeWidth: 1 },
    );
  };

  // Vertical separators (internal column boundaries). Sticky row-header columns
  // stay pinned; scrolling columns shift with the horizontal scroll offset.
  let cursor = 0;
  for (let i = 0; i < o.columns.length - 1; i += 1) {
    cursor += o.widths[i] ?? 0;
    const pinned = i < (o.rowHeaderSpan ?? 0);
    const x = pinned ? cursor : cursor - o.scrollLeft;
    if (x <= 0 || x >= w) continue;
    stroke(x, 0, x, h, base ^ Math.imul(i + 1, 2246822519));
  }

  // Body row separators — clipped to the body band, shifted by vertical scroll.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, bodyTop, w, Math.max(0, bodyBottom - bodyTop));
  ctx.clip();
  const firstRow = Math.max(0, Math.floor(o.scrollTop / metrics.rowHeight) - 1);
  for (let r = firstRow; r < o.rowCount; r += 1) {
    const y = bodyTop + (r + 1) * metrics.rowHeight - o.scrollTop;
    if (y <= bodyTop) continue;
    if (y >= bodyBottom) break;
    stroke(0, y, w, y, base ^ Math.imul(r + 1, 3266489917));
  }
  ctx.restore();

  // Pinned header rule + footer top border.
  if (headerHeight > 0 && headerHeight < h) stroke(0, headerHeight, w, headerHeight, (base ^ 0x9e3779b9) >>> 0);
  if (footerHeight > 0 && bodyBottom > bodyTop) stroke(0, bodyBottom, w, bodyBottom, (base ^ 0x85ebca6b) >>> 0);

  // Wobbly frame (inset so its outer wobble isn't clipped at the canvas edge).
  const framePen = new RoughPen(ctx, { ...o.sketch, seed: base });
  framePen.rect(1.5, 1.5, Math.max(0, w - 3), Math.max(0, h - 3), { stroke: border, strokeWidth: 1 });

  ctx.restore();
}
