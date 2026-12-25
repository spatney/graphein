/**
 * `aggregate` on an encoding: `y: { field: 'sales', aggregate: 'sum' }` over raw
 * rows means one mark per group, not one per row.
 *
 * Rows are grouped by every channel that doesn't aggregate (and the facet field),
 * and each aggregating channel reads its result. That is an ordinary aggregate
 * step, so this only works out which one; the runtime applies it to the rows a
 * chart's filters leave, so a slicer on a column the chart doesn't show still
 * narrows what is counted.
 */

import { PICKS_A_VALUE, type AggOp } from '../pivot';
import type { ChartSpec, ComboSpec, Encoding, FieldDef } from './types';
import type { AggregateTransform, Transform } from './transform/types';

/** Distributions, which are drawn from raw observations. A pie combines its rows itself. */
const SUMMARIZES_ROWS: ReadonlySet<ChartSpec['type']> = new Set<ChartSpec['type']>(['histogram', 'box', 'violin', 'pie']);

export interface EncodingAggregate {
  /** Turns the chart's rows into one per mark. */
  steps: Transform[];
  /** The spec with its aggregating channels pointed at the results. */
  spec: ChartSpec;
  /** Whether the results add up to a whole, as sums and counts do. */
  additive: boolean;
}

const NAMES: Partial<Record<AggOp, string>> = {
  mean: 'Average',
  avg: 'Average',
  min: 'Minimum',
  max: 'Maximum',
  median: 'Median',
  mode: 'Most common',
  range: 'Range of',
  stdev: 'Std. dev. of',
  variance: 'Variance of',
  p10: '10th percentile of',
  p25: '25th percentile of',
  p75: '75th percentile of',
  p90: '90th percentile of',
  p95: '95th percentile of',
  p99: '99th percentile of',
  countDistinct: 'Distinct',
  first: 'First',
  last: 'Last',
};

/** What an aggregated channel is called when it has no title. A sum still reads as the column it adds up. */
export function measureTitle({ title, field, aggregate }: FieldDef): string | undefined {
  if (title !== undefined || aggregate === 'sum' || !aggregate) return title;
  return aggregate === 'count' ? 'Count' : `${NAMES[aggregate] ?? aggregate} ${field}`;
}

/** The grouping a spec's encodings ask for, or null when they plot rows as they are. */
export function encodingAggregate(spec: ChartSpec): EncodingAggregate | null {
  return spec.type === 'combo' ? comboAggregate(spec) : SUMMARIZES_ROWS.has(spec.type) ? null : channelAggregate(spec);
}

/** Collects measures under names that can't collide with a grouping column or each other. */
class Step {
  readonly aggregate: AggregateTransform['aggregate'] = [];
  constructor(readonly groupby: string[]) {}

  /** Add a channel's measure and return the channel that reads it. */
  measure(def: FieldDef): FieldDef {
    const { aggregate: op = 'sum', ...rest } = def;
    // `count` needs no column, whatever the type says.
    const field = def.field as string | undefined;
    const known = this.aggregate.find((agg) => agg.op === op && agg.field === field);
    const as = known?.as ?? this.free(field ?? op, op);
    if (!known) this.aggregate.push({ op, field, as });
    const title = measureTitle(def);
    return { ...rest, field: as, ...(PICKS_A_VALUE.has(op) ? {} : { type: 'quantitative' }), ...(title === undefined ? {} : { title }) };
  }

  private free(field: string, op: AggOp): string {
    const taken = (name: string): boolean => this.groupby.includes(name) || this.aggregate.some((agg) => agg.as === name);
    let name = taken(field) ? `${op}_${field}` : field;
    while (taken(name)) name = `_${name}`;
    return name;
  }

  get additive(): boolean {
    return this.aggregate.every(({ op }) => op === 'sum' || op === 'count');
  }

  get transform(): AggregateTransform {
    return { aggregate: this.aggregate, groupby: this.groupby };
  }
}

/** What tells one mark from another: the channels that don't aggregate, the panel, and a hierarchy's levels. */
function groupFields(defs: ReadonlyArray<FieldDef | undefined>, spec: ChartSpec): string[] {
  const { facet, levels } = spec as { facet?: { field?: string }; levels?: string[] };
  const fields = defs.flatMap((def) => (def?.field && !def.aggregate ? [def.field] : []));
  return [...new Set([...(Array.isArray(levels) ? levels : []), ...fields, ...(facet?.field ? [facet.field] : [])])];
}

function channelAggregate(spec: ChartSpec): EncodingAggregate | null {
  const encoding = (spec as { encoding?: Encoding }).encoding;
  if (!encoding) return null;
  const channels = Object.entries(encoding) as Array<[keyof Encoding, FieldDef | undefined]>;
  if (!channels.some(([, def]) => def?.aggregate)) return null;
  const step = new Step(groupFields(channels.map(([, def]) => def), spec));
  const measured = Object.fromEntries(channels.map(([channel, def]) => [channel, def?.aggregate ? step.measure(def) : def]));
  // A calendar has one cell per day, whatever the time of its rows.
  const date = spec.type === 'calendarHeatmap' ? spec.encoding.date?.field : undefined;
  const byDay: Transform[] = date ? [{ timeUnit: 'day', field: date, as: date }] : [];
  return { steps: [...byDay, step.transform], spec: { ...spec, encoding: measured } as ChartSpec, additive: step.additive };
}

/** A combo's layers share one x, so they can share one grouping as long as each of them aggregates. */
function comboAggregate(spec: ComboSpec): EncodingAggregate | null {
  const layers = spec.layers ?? [];
  if (layers.length === 0 || !layers.every((layer) => layer.encoding?.y?.aggregate)) return null;
  const others = layers.flatMap((layer) => Object.entries(layer.encoding).flatMap(([channel, def]) => (channel === 'y' ? [] : [def as FieldDef])));
  // A layer split into series needs finer groups than its neighbours, which one table can't give both.
  if (others.length > 0) return null;
  const step = new Step(groupFields([spec.encoding.x], spec));
  const measured = layers.map((layer) => ({ ...layer, encoding: { ...layer.encoding, y: step.measure(layer.encoding.y) } }));
  return { steps: [step.transform], spec: { ...spec, layers: measured }, additive: step.additive };
}
