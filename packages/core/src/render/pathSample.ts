/**
 * Path sampling — evaluate a drawn path at an x position.
 *
 * Curve generators write into a {@link PathSink}; this sink records the
 * segments instead of drawing them, so animation code can find exactly where an
 * x-monotone path (a line chart's stroke under any curve interpolation) passes
 * a given x — e.g. to ride a marker along the leading edge of a draw-on reveal.
 */

import type { PathSink } from '../shape/sink';

type Segment =
  | { kind: 'line'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'cubic'; x0: number; y0: number; c1x: number; c1y: number; c2x: number; c2y: number; x1: number; y1: number }
  | { kind: 'quad'; x0: number; y0: number; cx: number; cy: number; x1: number; y1: number };

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function quadAt(p0: number, p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * p1 + t * t * p2;
}

/** Bisect the parameter where a monotone segment's x reaches `x`. */
function solve(xAt: (t: number) => number, x: number, increasing: boolean): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    if (xAt(mid) < x === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export class PathSampler implements PathSink {
  private readonly segments: Segment[] = [];
  private x = NaN;
  private y = NaN;

  moveTo(x: number, y: number): void {
    this.x = x;
    this.y = y;
  }

  lineTo(x: number, y: number): void {
    this.segments.push({ kind: 'line', x0: this.x, y0: this.y, x1: x, y1: y });
    this.x = x;
    this.y = y;
  }

  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    this.segments.push({ kind: 'cubic', x0: this.x, y0: this.y, c1x, c1y, c2x, c2y, x1: x, y1: y });
    this.x = x;
    this.y = y;
  }

  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    this.segments.push({ kind: 'quad', x0: this.x, y0: this.y, cx, cy, x1: x, y1: y });
    this.x = x;
    this.y = y;
  }

  arc(): void {
    // Arcs never appear in x-monotone series paths.
  }

  arcTo(_x1: number, _y1: number, x: number, y: number): void {
    this.lineTo(x, y);
  }

  closePath(): void {
    // Open paths only.
  }

  /** The path's y where it crosses `x`, or undefined when no segment spans it. */
  yAt(x: number): number | undefined {
    for (const s of this.segments) {
      if (!Number.isFinite(s.x0) || x < Math.min(s.x0, s.x1) || x > Math.max(s.x0, s.x1)) continue;
      const increasing = s.x1 >= s.x0;
      if (s.kind === 'line') {
        const span = s.x1 - s.x0;
        return span === 0 ? s.y1 : s.y0 + ((x - s.x0) / span) * (s.y1 - s.y0);
      }
      if (s.kind === 'cubic') {
        const t = solve((u) => cubicAt(s.x0, s.c1x, s.c2x, s.x1, u), x, increasing);
        return cubicAt(s.y0, s.c1y, s.c2y, s.y1, t);
      }
      const t = solve((u) => quadAt(s.x0, s.cx, s.x1, u), x, increasing);
      return quadAt(s.y0, s.cy, s.y1, t);
    }
    return undefined;
  }
}
