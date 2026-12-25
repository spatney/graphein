const SQRT_2 = Math.sqrt(2);
const SQRT_10 = Math.sqrt(10);
const SQRT_50 = Math.sqrt(50);

function normalizeCount(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

function decimalPlaces(step: number): number {
  if (!Number.isFinite(step) || step === 0) {
    return 0;
  }

  const exponent = Math.floor(Math.log10(Math.abs(step)));
  return Math.max(0, -exponent + 1);
}

function roundToStep(value: number, step: number): number {
  if (value === 0 || !Number.isFinite(value)) return value === 0 ? 0 : value;
  const places = decimalPlaces(step);
  const precision = Math.max(1, Math.min(17, Math.floor(Math.log10(Math.abs(value))) + places + 1));
  const rounded =
    places > 15 ? Number(value.toPrecision(precision)) : Number(value.toFixed(places));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function boundaryIndex(value: number, step: number, direction: 'lower' | 'upper'): number {
  const quotient = value / step;
  const nearest = Math.round(quotient);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(quotient)) * 4;
  if (Math.abs(quotient - nearest) <= tolerance) return nearest;
  return direction === 'lower' ? Math.floor(quotient) : Math.ceil(quotient);
}

export function tickStep(start: number, stop: number, count: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start === stop) {
    return 0;
  }

  const desiredCount = normalizeCount(count);
  if (desiredCount === 0) {
    return stop > start ? Infinity : -Infinity;
  }

  const reverse = stop < start;
  const span = Math.abs(stop - start);
  const divided = Number.isFinite(span)
    ? span / desiredCount
    : Math.abs(stop / desiredCount - start / desiredCount);
  const rawStep = divided || span;
  const power = Math.floor(Math.log10(rawStep));
  const base = 10 ** power || Number.MIN_VALUE;
  const error = rawStep / base;
  const factor = error >= SQRT_50 ? 10 : error >= SQRT_10 ? 5 : error >= SQRT_2 ? 2 : 1;
  const step = factor === 10 ? 10 ** (power + 1) : factor * base;
  return reverse ? -step : step;
}

export function tickIncrement(start: number, stop: number, count: number): number {
  return tickStep(start, stop, count);
}

export function niceDomain(start: number, stop: number, count: number): [number, number] {
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start === stop) {
    return [start, stop];
  }

  const reverse = stop < start;
  const min = reverse ? stop : start;
  const max = reverse ? start : stop;
  const step = Math.abs(tickStep(min, max, count));

  if (!Number.isFinite(step) || step === 0) {
    return [start, stop];
  }

  const lower = roundToStep(boundaryIndex(min, step, 'lower') * step, step);
  const upper = roundToStep(boundaryIndex(max, step, 'upper') * step, step);
  const niceMin = Number.isFinite(lower) ? lower : min;
  const niceMax = Number.isFinite(upper) ? upper : max;
  return reverse ? [niceMax, niceMin] : [niceMin, niceMax];
}

/**
 * Round tick values covering [start, stop]. `minStep` (a power of ten) keeps them
 * at least that far apart: whole-number labels need whole-number ticks.
 */
export function ticks(start: number, stop: number, count: number, minStep = 0): number[] {
  if (!Number.isFinite(start) || !Number.isFinite(stop)) {
    return [];
  }

  if (start === stop) {
    return [start];
  }

  if (minStep > 0 && Math.abs(tickStep(start, stop, count)) < minStep) {
    const outward = stop < start ? (['upper', 'lower'] as const) : (['lower', 'upper'] as const);
    const first = boundaryIndex(start, minStep, outward[0]);
    const last = boundaryIndex(stop, minStep, outward[1]);
    return ticks(first * minStep, last * minStep, Math.abs(last - first));
  }

  const reverse = stop < start;
  const [niceStart, niceStop] = niceDomain(start, stop, count);
  const min = reverse ? niceStop : niceStart;
  const max = reverse ? niceStart : niceStop;
  const step = Math.abs(tickStep(min, max, count));

  if (!Number.isFinite(step) || step === 0) {
    return [start, stop];
  }

  const first = Math.round(min / step);
  const last = Math.round(max / step);
  const result: number[] = [];

  // An absolute index can exceed the safe-integer range, where index++ no longer
  // advances. Iterate a small relative offset and omit unrepresentable duplicates.
  for (let offset = 0; offset <= last - first; offset += 1) {
    const value = roundToStep((first + offset) * step, step);
    if (Number.isFinite(value) && result[result.length - 1] !== value) result.push(value);
  }

  if (result.length < 2) return [start, stop];
  return reverse ? result.reverse() : result;
}
