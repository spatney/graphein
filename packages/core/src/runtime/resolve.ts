import type { Datum } from '../types';
import type { AxisConfig, FieldDef, ScaleConfig } from '../spec/types';
import { accessor, extent, extentOf, toNumber, toTime } from '../util/data';
import { formatStep } from '../format';
import { niceDomain, ticks as numericTicks, timeTicks } from '../ticks';
import { continuousScale, logScale } from '../scales';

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
  /** The tick label format: ticks never sit closer together than it can show. */
  format?: string;
  /** Whether automatic ticks have room at their places, from 0 to 1; the axis asks for fewer until they do. */
  fits?: (places: readonly number[], ticks: readonly number[]) => boolean;
}

export interface ResolvedContinuousDomain {
  /** Always ascending; {@link reverse} carries the direction. */
  domain: [number, number];
  tickValues: number[];
  /** Where the ticks sit along the axis, from 0 to 1. */
  places: number[];
  /** Pinned by `scale.domain` or a shared facet domain. */
  explicit: boolean;
  log: boolean;
  /** Pass to `continuousScale({ reverse })`: set by `scale.reverse` or a descending explicit domain (both cancel out). */
  reverse: boolean;
}

/** Share of a log axis kept below the smallest value, so a bar there still has a height. */
const LOG_BASELINE_SHARE = 0.08;
const HALF_DAY = 43_200_000;

function constantDomain(value: number, temporal: boolean): [number, number] {
  if (temporal) return [value - HALF_DAY, value + HALF_DAY];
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
    const start = toTime(domain[0]);
    const stop = toTime(domain[1]);
    return Number.isNaN(start) || Number.isNaN(stop) ? null : [start, stop];
  }
  return typeof domain[0] === 'number' && typeof domain[1] === 'number'
    ? [domain[0], domain[1]]
    : null;
}

function dataExtent({ data, field, temporal }: ContinuousDomainArgs): [number, number] | null {
  if (!temporal) return extent(data, field);
  const read = accessor(field);
  return extentOf(data.map((row) => toTime(read(row))));
}

/** An axis's requested ticks as scale values: on a time axis, dates in any form become epoch milliseconds. */
export function tickNumbers(ticks: AxisConfig['tickValues'], temporal = false): number[] | undefined {
  const values = ticks?.map(temporal ? toTime : toNumber).filter(Number.isFinite);
  return values?.length ? values : undefined;
}

/**
 * The domain and tick values of a continuous axis. They are derived together so
 * an automatic domain starts and ends exactly on a tick.
 */
export function resolveContinuousDomain(args: ContinuousDomainArgs): ResolvedContinuousDomain {
  let count = args.tickCount ?? 6;
  const resolved = resolveWith(args, count);
  const { scale, temporal } = args;
  const unit = continuousScale({ ...scale, type: temporal || scale?.type === 'time' ? 'linear' : scale?.type, domain: resolved.domain, range: [0, 1], reverse: false });
  const place = (values: readonly number[]): number[] => values.map((value) => unit.map(value));
  let { tickValues } = resolved;
  while (args.fits && !args.explicitTicks?.length && count > 1 && !args.fits(place(tickValues), tickValues)) {
    // The domain stays what it is at any size, so a small chart doesn't squeeze its data.
    const fewer = resolveWith({ ...args, sharedDomain: resolved.domain }, --count).tickValues;
    // One tick gives no sense of scale, however little room there is.
    if (fewer.length < 2) break;
    tickValues = fewer;
  }
  return { ...resolved, tickValues, places: place(tickValues) };
}

function resolveWith(args: ContinuousDomainArgs, tickCount: number): Omit<ResolvedContinuousDomain, 'places'> {
  const { data, field, scale, temporal = false } = args;
  const type = temporal ? 'time' : scale?.type;
  const requested = explicitNumericDomain(scale, temporal);
  const descending = requested !== null && requested[0] > requested[1];
  const pinned = args.sharedDomain ?? (descending ? ([requested[1], requested[0]] as [number, number]) : requested);
  const fromZero = !temporal && (scale?.zero ?? args.zeroDefault) === true;
  let domain: [number, number] = pinned ?? args.rawDomain ?? dataExtent(args) ?? [0, 1];

  if (type === 'log') {
    domain = positiveLogDomain(domain, data, field, scale?.base ?? 10);
    if (!pinned && fromZero) domain = [domain[0] * (domain[0] / domain[1]) ** LOG_BASELINE_SHARE || domain[0], domain[1]];
    if (!pinned && scale?.nice === true) domain = [...logScale({ domain, range: [0, 1], base: scale.base }).nice().domain];
  } else if (!pinned) {
    if (fromZero) domain = [Math.min(0, domain[0]), Math.max(0, domain[1])];
    if (domain[0] === domain[1]) domain = fromZero ? [0, 1] : constantDomain(domain[0], temporal);
  }

  const within = (value: number): boolean => {
    const slack = (domain[1] - domain[0]) * 1e-9;
    return value >= domain[0] - slack && value <= domain[1] + slack;
  };
  let tickValues: number[];
  if (args.explicitTicks?.length) {
    if (!pinned && type !== 'log') {
      for (const value of args.explicitTicks) domain = [Math.min(domain[0], value), Math.max(domain[1], value)];
    }
    tickValues = args.explicitTicks.filter((value) => within(value) && (type !== 'log' || value > 0));
  } else if (type === 'log' || type === 'symlog') {
    const { base, constant } = scale!;
    tickValues = continuousScale({ type, domain, range: [0, 1], base, constant }).ticks(tickCount).filter(within);
  } else if (temporal) {
    tickValues = timeTicks(domain[0], domain[1], tickCount);
    if (!pinned && scale?.nice === true) domain = [tickValues[0], tickValues[tickValues.length - 1]];
    tickValues = tickValues.filter(within);
  } else {
    const labelStep = args.format ? formatStep(args.format) : 0;
    // Data finer than its format can express keeps its shape; stretching the axis to a whole step would flatten it.
    tickValues = numericTicks(domain[0], domain[1], tickCount, labelStep <= domain[1] - domain[0] ? labelStep : 0);
    if (pinned || scale?.nice === false || args.niceDefault === false) tickValues = tickValues.filter(within);
    else if (tickValues.length >= 2) {
      domain = [Math.min(tickValues[0], domain[0]), Math.max(tickValues[tickValues.length - 1], domain[1])];
    } else domain = niceDomain(domain[0], domain[1], tickCount);
  }
  if (domain[0] === domain[1]) domain = [domain[0], domain[0] + 1];
  return {
    domain,
    tickValues,
    explicit: pinned !== null,
    log: type === 'log',
    reverse: (scale?.reverse === true) !== descending,
  };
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
