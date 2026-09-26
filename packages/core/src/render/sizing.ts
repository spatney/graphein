/**
 * Pure sizing math for hi-DPI canvases (no DOM — unit testable).
 */

export interface BackingSize {
  /** Logical CSS pixel width. */
  cssWidth: number;
  /** Logical CSS pixel height. */
  cssHeight: number;
  /** Backing-store (device) pixel width. */
  pixelWidth: number;
  /** Backing-store (device) pixel height. */
  pixelHeight: number;
  /** Effective device pixel ratio used. */
  dpr: number;
  /** Device pixel ratio originally requested by the caller/environment. */
  requestedDpr: number;
  /** True when the effective DPR was lowered to keep the backing store safe. */
  clamped: boolean;
}

/** Browsers commonly fail or blank canvases above this backing-store side. */
export const MAX_BACKING_STORE_SIDE = 16384;
/** Keep total backing-store pixels bounded as well as each side. */
export const MAX_BACKING_STORE_AREA = MAX_BACKING_STORE_SIDE * MAX_BACKING_STORE_SIDE;

/**
 * Compute the backing-store pixel size for a canvas of the given CSS size at a
 * device pixel ratio. Backing dimensions are at least 1px and are capped by
 * conservative browser-safe side/area limits; when necessary the effective DPR
 * is lowered rather than changing the logical CSS size.
 */
export function computeBackingSize(width: number, height: number, dpr: number): BackingSize {
  const requestedDpr = dpr > 0 ? dpr : 1;
  const cssWidth = Math.max(0, width);
  const cssHeight = Math.max(0, height);
  let d = requestedDpr;
  if (cssWidth > 0 && cssHeight > 0) {
    d = Math.min(
      d,
      MAX_BACKING_STORE_SIDE / cssWidth,
      MAX_BACKING_STORE_SIDE / cssHeight,
      Math.sqrt(MAX_BACKING_STORE_AREA / (cssWidth * cssHeight)),
    );
  } else if (cssWidth > 0) {
    d = Math.min(d, MAX_BACKING_STORE_SIDE / cssWidth);
  } else if (cssHeight > 0) {
    d = Math.min(d, MAX_BACKING_STORE_SIDE / cssHeight);
  }
  d = Math.max(0, d);
  return {
    cssWidth,
    cssHeight,
    pixelWidth: Math.max(1, Math.min(MAX_BACKING_STORE_SIDE, Math.round(cssWidth * d))),
    pixelHeight: Math.max(1, Math.min(MAX_BACKING_STORE_SIDE, Math.round(cssHeight * d))),
    dpr: d,
    requestedDpr,
    clamped: d < requestedDpr,
  };
}
