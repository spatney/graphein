/** Shared by stable screenshot assertions and the read-only full comparison sweep. */
export const PIXEL_TOLERANCE = {
  maxDiffPixelRatio: 0.003,
  threshold: 0.2,
} as const;
