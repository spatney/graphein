import type { PathSink } from './sink';

export interface ArcOptions {
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
  /**
   * Rounds the sector's four corners (two for a pie wedge). Clamped to half the
   * ring thickness and, for sectors narrower than a half-turn, to the circle that
   * fits between the two edges — so thin slices degrade to a smaller rounding
   * rather than self-intersecting. Full circles have no corners.
   */
  cornerRadius?: number;
  /**
   * Total angular gap between adjacent sectors. Each edge is offset by a constant
   * linear distance `padRadius · sin(padAngle / 2)`, giving parallel-sided gaps.
   */
  padAngle?: number;
  /** Radius at which `padAngle` is measured; defaults to √(inner² + outer²). */
  padRadius?: number;
}

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;
const EPSILON = 1e-12;

const asinSafe = (x: number): number => (x >= 1 ? HALF_PI : x <= -1 ? -HALF_PI : Math.asin(x));
const acosSafe = (x: number): number => (x >= 1 ? 0 : x <= -1 ? Math.PI : Math.acos(x));
const finiteOr = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
/** `angle` re-expressed within half a turn of `nominal`. */
const near = (angle: number, nominal: number): number => {
  const d = angle - nominal;
  return nominal + d - TAU * Math.round(d / TAU);
};

/** Intersection of the infinite lines (x0,y0)→(x1,y1) and (x2,y2)→(x3,y3). */
function intersect(
  x0: number, y0: number, x1: number, y1: number,
  x2: number, y2: number, x3: number, y3: number,
): [number, number] | null {
  const x10 = x1 - x0;
  const y10 = y1 - y0;
  const x32 = x3 - x2;
  const y32 = y3 - y2;
  const den = y32 * x10 - x32 * y10;
  if (!(den * den >= EPSILON)) return null;
  const t = (x32 * (y0 - y2) - y32 * (x0 - x2)) / den;
  return [x0 + t * x10, y0 + t * y10];
}

interface Corner {
  /** Corner-circle centre. */
  x: number;
  y: number;
  /** Tangent point on the side edge. */
  sideX: number;
  sideY: number;
  /** Tangent point on the ring. */
  ringX: number;
  ringY: number;
}

/**
 * The circle of radius `rc` tangent to the side edge through P (on `ring`) and
 * Q, lying on the sector's interior side `(wx, wy)` of that edge and touching the
 * ring — from inside for the outer ring, from outside for the inner ring.
 */
function corner(
  px: number, py: number, qx: number, qy: number,
  ring: number, rc: number, outer: boolean, wx: number, wy: number,
): Corner | null {
  const len = Math.hypot(qx - px, qy - py);
  const rho = outer ? ring - rc : ring + rc;
  if (!(len > EPSILON) || !(rho > EPSILON)) return null;
  const ux = (qx - px) / len;
  const uy = (qy - py) / len;
  let nx = -uy;
  let ny = ux;
  if (nx * wx + ny * wy < 0) {
    nx = -nx;
    ny = -ny;
  }
  // Centres lie on the edge shifted inward by rc, at distance rho from the origin.
  const sx = px + nx * rc;
  const sy = py + ny * rc;
  const b = sx * ux + sy * uy;
  const disc = b * b - (sx * sx + sy * sy - rho * rho);
  if (!(disc >= 0)) return null;
  const root = Math.sqrt(disc);
  const t = Math.abs(-b - root) < Math.abs(-b + root) ? -b - root : -b + root;
  const x = sx + ux * t;
  const y = sy + uy * t;
  const k = ring / rho;
  const result = { x, y, sideX: x - nx * rc, sideY: y - ny * rc, ringX: x * k, ringY: y * k };
  return Object.values(result).every(Number.isFinite) ? result : null;
}

/**
 * Creates a pie/donut path generator.
 *
 * Angles are radians with 0 at 12 o'clock and positive angles moving clockwise.
 * Padding and rounded corners follow the familiar d3-shape semantics: `padAngle`
 * insets both edges by a constant linear width (measured at `padRadius`), and
 * `cornerRadius` rounds each corner with a circle tangent to the edge and ring.
 */
export function arc(opts: ArcOptions): (sink: PathSink, cx: number, cy: number) => void {
  const r1 = Math.max(0, finiteOr(opts.outerRadius, 0));
  const r0 = Math.min(Math.max(0, finiteOr(opts.innerRadius, 0)), r1);
  const a0 = finiteOr(opts.startAngle, NaN) - HALF_PI;
  const a1 = finiteOr(opts.endAngle, NaN) - HALF_PI;
  const da = Math.abs(a1 - a0);
  const cw = a1 > a0;
  const dir = cw ? 1 : -1;
  const cornerRadius = Math.max(0, finiteOr(opts.cornerRadius, 0));
  const padAngle = Math.max(0, finiteOr(opts.padAngle, 0));
  const padRadius = opts.padRadius == null ? undefined : Math.max(0, finiteOr(opts.padRadius, 0));

  return (sink, cx, cy): void => {
    if (!(r1 > EPSILON) || !(da > EPSILON)) {
      sink.moveTo(cx, cy);
      sink.closePath();
      return;
    }

    if (da >= TAU - EPSILON) {
      // Two half-turns per ring: some canvas backends (Skia via @napi-rs/canvas)
      // silently drop a single full-turn arc that starts at 12 o'clock.
      const half = a0 + dir * Math.PI;
      sink.moveTo(cx + r1 * Math.cos(a0), cy + r1 * Math.sin(a0));
      sink.arc(cx, cy, r1, a0, half, !cw);
      sink.arc(cx, cy, r1, half, a0 + dir * TAU, !cw);
      if (r0 > EPSILON) {
        sink.moveTo(cx + r0 * Math.cos(a0), cy + r0 * Math.sin(a0));
        sink.arc(cx, cy, r0, a0 + dir * TAU, half, cw);
        sink.arc(cx, cy, r0, half, a0, cw);
      }
      sink.closePath();
      return;
    }

    // Angles of the outer (…1) and inner (…0) ring endpoints after padding.
    let a01 = a0;
    let a11 = a1;
    let a00 = a0;
    let a10 = a1;
    let da0 = da;
    let da1 = da;
    const ap = padAngle / 2;
    const rp = ap > EPSILON ? (padRadius ?? Math.sqrt(r0 * r0 + r1 * r1)) : 0;
    if (rp > EPSILON) {
      const p0 = asinSafe((rp / r0) * Math.sin(ap));
      const p1 = asinSafe((rp / r1) * Math.sin(ap));
      if ((da0 -= p0 * 2) > EPSILON) {
        a00 += dir * p0;
        a10 -= dir * p0;
      } else {
        da0 = 0;
        a00 = a10 = (a0 + a1) / 2;
      }
      if ((da1 -= p1 * 2) > EPSILON) {
        a01 += dir * p1;
        a11 -= dir * p1;
      } else {
        da1 = 0;
        a01 = a11 = (a0 + a1) / 2;
      }
    }

    const x01 = r1 * Math.cos(a01);
    const y01 = r1 * Math.sin(a01);
    const x11 = r1 * Math.cos(a11);
    const y11 = r1 * Math.sin(a11);
    const x00 = r0 * Math.cos(a00);
    const y00 = r0 * Math.sin(a00);
    const x10 = r0 * Math.cos(a10);
    const y10 = r0 * Math.sin(a10);

    const rc = Math.min((r1 - r0) / 2, cornerRadius);
    let rc0 = rc;
    let rc1 = rc;
    // Below a half-turn the two edges converge: cap each ring's corners at the
    // circle inscribed between the edges, so neighbouring corners never cross.
    if (rc > EPSILON && da < Math.PI) {
      const oc = intersect(x01, y01, x00, y00, x11, y11, x10, y10);
      if (oc) {
        const ax = x01 - oc[0];
        const ay = y01 - oc[1];
        const bx = x11 - oc[0];
        const by = y11 - oc[1];
        const kc = 1 / Math.sin(acosSafe((ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by))) / 2);
        const lc = Math.hypot(oc[0], oc[1]);
        rc0 = Math.min(rc, (r0 - lc) / (kc - 1));
        rc1 = Math.min(rc, (r1 - lc) / (kc + 1));
      } else {
        rc0 = rc1 = 0;
      }
    }
    if (!Number.isFinite(rc0)) rc0 = 0;
    if (!Number.isFinite(rc1)) rc1 = 0;

    // Interior directions at the start and end edges (toward the sector's middle).
    const startInX = -dir * Math.sin(a0);
    const startInY = dir * Math.cos(a0);
    const endInX = dir * Math.sin(a1);
    const endInY = -dir * Math.cos(a1);

    const outerStart = da1 > EPSILON && rc1 > EPSILON
      ? corner(x01, y01, x00, y00, r1, rc1, true, startInX, startInY) : null;
    const outerEnd = outerStart ? corner(x11, y11, x10, y10, r1, rc1, true, endInX, endInY) : null;

    if (!(da1 > EPSILON)) {
      sink.moveTo(cx + x01, cy + y01);
    } else if (outerStart && outerEnd) {
      const t0 = outerStart;
      const t1 = outerEnd;
      sink.moveTo(cx + t0.sideX, cy + t0.sideY);
      if (rc1 < rc) {
        // The two corners merged into one circle: round the whole outer end.
        sink.arc(cx + t0.x, cy + t0.y, rc1, Math.atan2(t0.sideY - t0.y, t0.sideX - t0.x),
          Math.atan2(t1.sideY - t0.y, t1.sideX - t0.x), !cw);
      } else {
        sink.arc(cx + t0.x, cy + t0.y, rc1, Math.atan2(t0.sideY - t0.y, t0.sideX - t0.x),
          Math.atan2(t0.ringY - t0.y, t0.ringX - t0.x), !cw);
        const from = near(Math.atan2(t0.ringY, t0.ringX), a01);
        const to = near(Math.atan2(t1.ringY, t1.ringX), a11);
        sink.arc(cx, cy, r1, from, (to - from) * dir > 0 ? to : from, !cw);
        sink.arc(cx + t1.x, cy + t1.y, rc1, Math.atan2(t1.ringY - t1.y, t1.ringX - t1.x),
          Math.atan2(t1.sideY - t1.y, t1.sideX - t1.x), !cw);
      }
    } else {
      sink.moveTo(cx + x01, cy + y01);
      sink.arc(cx, cy, r1, a01, a11, !cw);
    }

    const innerEnd = r0 > EPSILON && da0 > EPSILON && rc0 > EPSILON
      ? corner(x10, y10, x11, y11, r0, rc0, false, endInX, endInY) : null;
    const innerStart = innerEnd ? corner(x00, y00, x01, y01, r0, rc0, false, startInX, startInY) : null;

    if (!(r0 > EPSILON) || !(da0 > EPSILON)) {
      sink.lineTo(cx + x10, cy + y10);
    } else if (innerEnd && innerStart) {
      const t0 = innerEnd;
      const t1 = innerStart;
      sink.lineTo(cx + t0.sideX, cy + t0.sideY);
      if (rc0 < rc) {
        sink.arc(cx + t0.x, cy + t0.y, rc0, Math.atan2(t0.sideY - t0.y, t0.sideX - t0.x),
          Math.atan2(t1.sideY - t0.y, t1.sideX - t0.x), !cw);
      } else {
        sink.arc(cx + t0.x, cy + t0.y, rc0, Math.atan2(t0.sideY - t0.y, t0.sideX - t0.x),
          Math.atan2(t0.ringY - t0.y, t0.ringX - t0.x), !cw);
        const from = near(Math.atan2(t0.ringY, t0.ringX), a10);
        const to = near(Math.atan2(t1.ringY, t1.ringX), a00);
        sink.arc(cx, cy, r0, from, (from - to) * dir > 0 ? to : from, cw);
        sink.arc(cx + t1.x, cy + t1.y, rc0, Math.atan2(t1.ringY - t1.y, t1.ringX - t1.x),
          Math.atan2(t1.sideY - t1.y, t1.sideX - t1.x), !cw);
      }
    } else {
      sink.arc(cx, cy, r0, a10, a00, cw);
    }

    sink.closePath();
  };
}
