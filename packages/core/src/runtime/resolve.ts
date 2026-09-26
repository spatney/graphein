import type { Datum } from '../types';
import type { FieldDef, ScaleConfig } from '../spec/types';
import { accessor, extent, toDate, toNumber } from '../util/data';
import { niceDomain, ticks as numericTicks } from '../ticks';
import { logScale } from '../scales';

export interface ContinuousDomainArgs {
  data: readonly Datum[];
  field: string;
  scale?: ScaleConfig;
  rawDomain?: [number, number] | null;
  zeroDefault?: boolean;
  niceDefault?: boolean;
  tickCount?: number;
  explicitTicks?: readonly number[] | null;
  sharedDomain?: [number, number];
  temporal?: boolean;
}

function constantDomain(value: number): [number, number] {
  if (value === 0) return [-1, 1];
  const pad = Math.max(Number.MIN_VALUE, Math.abs(value) * 0.05);
  const lo = value - pad;
  const hi = value + pad;
  return [Number.isFinite(lo) ? lo : value, Number.isFinite(hi) ? hi : value];
}

export function positiveLogDomain(
  requested: [number, number],
  data: readonly Datum[],
  field: string,
  base: number,
): [number, number] {
  let lo = requested[0];
  let hi = requested[1];
  if (!(lo > 0) || !(hi > 0)) {
    const read = accessor(field);
    let pmin = Infinity;
    let pmax = -Infinity;
    for (const row of data) {
      const value = toNumber(read(row));
      if (!Number.isFinite(value) || value <= 0) continue;
      pmin = Math.min(pmin, value);
      pmax = Math.max(pmax, value);
    }
    if (pmin === Infinity) pmin = 1;
    if (pmax === -Infinity) pmax = base;
    if (!(lo > 0)) lo = pmin;
    if (!(hi > 0)) hi = pmax;
  }
  if (hi < lo) [lo, hi] = [hi, lo];
  if (lo === hi) {
    const factor = base < 1 ? 1 / base : base;
    const upper = lo * factor;
    if (Number.isFinite(upper)) hi = upper;
    else lo = hi / factor;
  }
  return [lo, hi];
}

function explicitNumericDomain(scale: ScaleConfig | undefined, temporal: boolean): [number, number] | null {
  const domain = scale?.domain;
  if (!domain || domain.length !== 2) return null;
  if (temporal) {
    const start = toDate(domain[0]);
    const stop = toDate(domain[1]);
    return start && stop ? [start.getTime(), stop.getTime()] : null;
  }
  return typeof domain[0] === 'number' && typeof domain[1] === 'number'
    ? [domain[0], domain[1]]
    : null;
}

export function resolveContinuousDomain(args: ContinuousDomainArgs): {
  domain: [number, number];
  tickValues: number[];
  explicit: boolean;
  log: boolean;
} {
  const scale = args.scale;
  const isLog = scale?.type === 'log';
  const base = scale?.base ?? 10;
  const explicit = explicitNumericDomain(scale, args.temporal === true);
  let domain: [number, number] = args.sharedDomain ?? explicit ?? args.rawDomain ?? extent(args.data, args.field) ?? [0, 1];
  const hasExplicit = !!args.sharedDomain || !!explicit;

  if (!hasExplicit && !isLog && (scale?.zero ?? args.zeroDefault) === true) {
    domain = [Math.min(0, domain[0]), Math.max(0, domain[1])];
  }
  if (isLog) {
    domain = positiveLogDomain(explicit ?? domain, args.data, args.field, base);
  } else if (!hasExplicit && domain[0] === domain[1]) {
    domain = (scale?.zero ?? args.zeroDefault) ? [0, 1] : constantDomain(domain[0]);
  }

  const tickCount = args.tickCount ?? 6;
  let tickValues: number[];
  if (isLog) {
    const lo = Math.min(domain[0], domain[1]);
    const hi = Math.max(domain[0], domain[1]);
    tickValues = (args.explicitTicks?.slice() ??
      logScale({ domain, range: [0, 1], base }).ticks(tickCount))
      .filter((v) => v > 0 && v >= lo - 1e-9 && v <= hi + 1e-9);
  } else if (args.explicitTicks?.length) {
    if (hasExplicit) {
      const lo = Math.min(domain[0], domain[1]);
      const hi = Math.max(domain[0], domain[1]);
      tickValues = args.explicitTicks.filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9);
    } else {
      tickValues = args.explicitTicks.slice();
      domain = [Math.min(domain[0], ...tickValues), Math.max(domain[1], ...tickValues)];
    }
  } else if (hasExplicit || scale?.nice === false || args.niceDefault === false) {
    const lo = Math.min(domain[0], domain[1]);
    const hi = Math.max(domain[0], domain[1]);
    tickValues = numericTicks(domain[0], domain[1], tickCount).filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9);
  } else {
    tickValues = numericTicks(domain[0], domain[1], tickCount);
    if (tickValues.length >= 2) {
      domain = [Math.min(tickValues[0], domain[0]), Math.max(tickValues[tickValues.length - 1], domain[1])];
    } else {
      domain = niceDomain(domain[0], domain[1], tickCount);
    }
  }
  if (domain[0] === domain[1]) domain = [domain[0], domain[0] + 1];
  return { domain, tickValues, explicit: hasExplicit, log: isLog };
}

export function unionExtentForFields(
  layers: readonly { encoding: { y: FieldDef } }[],
  data: readonly Datum[],
): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const layer of layers) {
    const ext = extent(data, layer.encoding.y.field);
    if (!ext) continue;
    lo = Math.min(lo, ext[0]);
    hi = Math.max(hi, ext[1]);
  }
  return lo === Infinity ? null : [lo, hi];
}
