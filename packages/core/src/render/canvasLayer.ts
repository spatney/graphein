import { computeBackingSize } from './sizing';
import { getDevicePixelRatio } from './env';
import type { BackingStoreEvidence } from './evidence';

/**
 * A single hi-DPI Canvas2D layer. Drawing is done in CSS pixels — the context
 * transform is scaled by the device pixel ratio so output stays crisp.
 */
export class CanvasLayer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  /** Logical (CSS px) width. */
  width = 0;
  /** Logical (CSS px) height. */
  height = 0;
  dpr = 1;
  requestedDpr = 1;
  backingStoreClamped = false;

  constructor(canvas?: HTMLCanvasElement) {
    this.canvas = canvas ?? document.createElement('canvas');
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Graphein: 2D canvas context is unavailable in this environment.');
    }
    this.ctx = ctx;
  }

  /** Resize the layer to a CSS size; updates the backing store + DPR transform. */
  resize(width: number, height: number, dpr: number = getDevicePixelRatio()): void {
    const b = computeBackingSize(width, height, dpr);
    this.width = b.cssWidth;
    this.height = b.cssHeight;
    this.dpr = b.dpr;
    this.requestedDpr = b.requestedDpr;
    this.backingStoreClamped = b.clamped;
    if (this.canvas.width !== b.pixelWidth) this.canvas.width = b.pixelWidth;
    if (this.canvas.height !== b.pixelHeight) this.canvas.height = b.pixelHeight;
    this.canvas.style.width = `${b.cssWidth}px`;
    this.canvas.style.height = `${b.cssHeight}px`;
    this.ctx.setTransform(b.dpr, 0, 0, b.dpr, 0, 0);
  }

  backingStoreEvidence(): BackingStoreEvidence {
    return {
      requestedDpr: this.requestedDpr,
      effectiveDpr: this.dpr,
      pixelWidth: this.canvas.width,
      pixelHeight: this.canvas.height,
      clamped: this.backingStoreClamped,
    };
  }

  /** Clear the backing store and restore the base DPR transform/default state. */
  clear(): void {
    const { ctx, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    this.resetDrawingState();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private resetDrawingState(): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if ('filter' in ctx) ctx.filter = 'none';
    ctx.imageSmoothingEnabled = true;
    ctx.lineCap = 'butt';
    ctx.lineDashOffset = 0;
    ctx.lineJoin = 'miter';
    ctx.lineWidth = 1;
    ctx.miterLimit = 10;
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'rgba(0, 0, 0, 0)';
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#000000';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
    if ('direction' in ctx) ctx.direction = 'inherit';
    ctx.setLineDash([]);
  }
}
