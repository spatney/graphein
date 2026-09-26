export function interpolateNumber(a: number, b: number): (t: number) => number {
  const delta = b - a;
  return (t: number) => {
    if (t === 0) {
      return a;
    }
    if (t === 1) {
      return b;
    }
    return a + delta * t;
  };
}

/** Interpolate arrays by index; destination-only entries appear and source-only entries are gone at t=1. */
export function interpolateArray(a: number[], b: number[]): (t: number) => number[] {
  const length = Math.max(a.length, b.length);
  const interpolators = Array.from({ length }, (_, index) => {
    if (index in a && index in b) return interpolateNumber(a[index], b[index]);
    if (index in b) return () => b[index];
    return () => a[index];
  });
  return (t: number) => {
    if (t === 0) return a.slice();
    if (t === 1) return b.slice();
    return interpolators.map((interpolate) => interpolate(t));
  };
}

/** Interpolate numeric object keys; the exact endpoints preserve added/removed destination shape. */
export function interpolateObject<T extends Record<string, number>>(a: T, b: T): (t: number) => T {
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])) as (keyof T)[];
  const interpolators = keys.map((key) => {
    if (key in a && key in b) return [key, interpolateNumber(a[key], b[key])] as const;
    if (key in b) return [key, () => b[key]] as const;
    return [key, () => a[key]] as const;
  });

  return (t: number) => {
    if (t === 0) return { ...a };
    if (t === 1) return { ...b };
    const out = {} as T;
    for (const [key, interpolate] of interpolators) {
      out[key] = interpolate(t) as T[typeof key];
    }
    return out;
  };
}

export function interpolateNumberArray(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): (t: number) => number[] {
  const length = Math.max(a.length, b.length);
  const interpolators = Array.from({ length }, (_, index) => {
    if (index < a.length && index < b.length) return interpolateNumber(a[index], b[index]);
    if (index < b.length) return () => b[index];
    return () => a[index];
  });
  return (t: number) => {
    if (t === 0) return Array.from(a);
    if (t === 1) return Array.from(b);
    return interpolators.map((interpolate) => interpolate(t));
  };
}
