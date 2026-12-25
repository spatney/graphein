/**
 * Which params a visual publishes, and the data fields that key them. This is the
 * one place dashboard wiring, validation, the filter bar and `setSelection` learn
 * what a click selects, so each rule must mirror its chart's `pick()`.
 */

import type { Datum } from '../types';
import type { BaseSlicerSpec, ChartSpec, ChartType, FieldDef, SlicerType, TableColumn, TableSpec } from './types';
import { SLICER_TYPES } from './types';
import type { SelectionParam } from './selection';
import { chartDefinition } from './chartDefinitions';
import { applyTransforms } from './transform';
import { inferType } from '../util/data';

/** Reads a channel's field; `'split'` is the series, else a categorical color. */
type Channel = (name: string) => string | undefined;

interface KeyRule<S extends ChartSpec = ChartSpec> {
  /** The fields a click selects on, in tuple order. */
  fields: (channel: Channel, spec: S, data: readonly Datum[]) => readonly (string | undefined)[];
  /** One click may use only some of them (a ring, a collapsed group). */
  partial?: true;
  /** The click selects a span (a bin) instead of exact values. */
  range?: true;
  /** Dragging across the plot can select a stretch of it. */
  brush?: true;
}

const xAndSplit: KeyRule = { fields: (at) => [at('x'), at('split')], brush: true };
const byX: KeyRule = { fields: (at) => [at('x')] };
const byStage: KeyRule = { fields: (at) => [at('stage')] };
const byCategory: KeyRule = { fields: (at) => [at('category')] };
// Clicking a node selects every link it has a part in, by both of their ends.
const byEnds: KeyRule = { fields: (at) => [at('source'), at('target')] };

/** Chart types missing here have nothing to click (a single value) or are slicers. */
const KEY_RULES: { [T in ChartType]?: KeyRule<Extract<ChartSpec, { type: T }>> } = {
  line: xAndSplit,
  area: xAndSplit,
  bar: xAndSplit,
  box: xAndSplit,
  violin: xAndSplit,
  scatter: { fields: (at) => (at('split') ? [at('split')] : [at('x'), at('y')]), brush: true },
  combo: { ...byX, brush: true },
  candlestick: { ...byX, brush: true },
  histogram: { ...byX, range: true, brush: true },
  pie: { fields: (at) => [at('color')] },
  heatmap: { fields: (at) => [at('x'), at('y')] },
  treemap: { fields: (at) => [at('category'), at('group')] },
  funnel: byStage,
  waterfall: byStage,
  dumbbell: byCategory,
  radialBar: byCategory,
  radar: { fields: (at) => [at('series') ?? at('category')] },
  slope: { fields: (at) => [at('series')] },
  gantt: { fields: (at) => [at('task')] },
  calendarHeatmap: { fields: (at) => [at('date')] },
  choropleth: { fields: (at) => [at('key')] },
  sankey: byEnds,
  network: byEnds,
  bubbleMap: { fields: (at) => [at('label'), at('longitude'), at('latitude')], partial: true },
  sunburst: { fields: (_, spec) => list(spec.levels), partial: true },
  matrix: { fields: (_, spec) => [...list(spec.rows), ...list(spec.columns)], partial: true },
  table: { fields: (_, spec, data) => tableKey(spec, data) },
};

/** Rows sampled to tell a table's category columns from its measures. */
const TYPE_SAMPLE = 200;

/** Specs reach the validator before anything guarantees their shape. */
function list(value: readonly string[] | undefined): readonly string[] {
  return Array.isArray(value) ? value : [];
}

export function isSlicerType(type: ChartSpec['type']): type is SlicerType {
  return (SLICER_TYPES as readonly string[]).includes(type);
}

type Interactive = Pick<ChartSpec, 'type'> & { facet?: { field?: unknown } };

/** The field a chart is split into panels by, which a click in a panel selects as well. */
function facetField({ type, facet }: Interactive): string | undefined {
  return typeof facet?.field === 'string' && chartDefinition(type).facetable ? facet.field : undefined;
}

/** Whether clicking this visual can publish a selection. */
export function isSelectable({ type }: Pick<ChartSpec, 'type'>): boolean {
  return KEY_RULES[type] !== undefined;
}

/** Whether dragging across this visual can select a stretch of it. Panels don't support that yet. */
export function isBrushable(spec: Interactive): boolean {
  return KEY_RULES[spec.type]?.brush === true && !facetField(spec);
}

/** The field(s) a click on this visual selects. `data` is what the spec inherits when it has none. */
export function keyFields(spec: ChartSpec, data?: readonly Datum[]): string[] {
  const rule = KEY_RULES[spec.type] as KeyRule | undefined;
  if (!rule) return [];
  const rows = spec.data ?? data ?? [];
  const fields = [...rule.fields(channelReader(spec, rows), spec, rows), facetField(spec)];
  return [...new Set(fields.filter((field): field is string => typeof field === 'string' && field !== ''))];
}

function channelReader(spec: ChartSpec, data: readonly Datum[]): Channel {
  const encoding = (spec as { encoding?: Record<string, FieldDef | undefined> }).encoding ?? {};
  const read = (name: string): string | undefined => {
    const field = encoding[name]?.field;
    return typeof field === 'string' ? field : undefined;
  };
  return (name) => {
    if (name !== 'split') return read(name);
    const color = read('color');
    const measured = color && (encoding.color?.type ?? inferType(data, color)) === 'quantitative';
    return read('series') ?? (measured ? undefined : color);
  };
}

/** `selectBy`, else the first visible column holding categories or dates. */
function tableKey(spec: TableSpec, data: readonly Datum[]): string[] {
  if (spec.selectBy?.length) return [spec.selectBy].flat();
  const rows = sampleRows(spec, data);
  const columns: TableColumn[] = spec.columns ?? Object.keys(rows[0] ?? {}).map((field) => ({ field }));
  const key = columns.find((column) =>
    !column.hidden && !column.sparkline && (column.type ?? inferType(rows, column.field)) !== 'quantitative');
  return key ? [key.field] : [];
}

/** A few rows as the table shows them; a broken transform is the renderer's to report. */
function sampleRows(spec: TableSpec, data: readonly Datum[]): Datum[] {
  const rows = data.slice(0, TYPE_SAMPLE);
  if (!spec.transform?.length) return rows;
  try {
    return applyTransforms(spec.transform, rows);
  } catch {
    return rows;
  }
}

/** The param a slicer publishes to (explicit `param`, else its field). */
export function slicerParamName(spec: BaseSlicerSpec): string {
  return spec.param ?? spec.field;
}

export interface PublishedParam {
  name: string;
  /** The fields its value constrains. */
  fields: string[];
  /** One value may use only some of the `fields`. */
  partial: boolean;
  via: 'slicer' | 'click' | 'brush' | 'legend';
  /** The value shape it publishes; bare values passed to `setSelection` become this. */
  kind: 'set' | 'range' | 'text';
}

/** How bare values handed to `setSelection` become the selection of param `name`. */
export function selectionShape(published: readonly PublishedParam[], name: string): Pick<PublishedParam, 'kind'> & { field: string } {
  const param = published.find((candidate) => candidate.name === name);
  return { kind: param?.kind ?? 'set', field: param?.fields[0] ?? name };
}

const SLICER_KINDS: Record<SlicerType, PublishedParam['kind']> = {
  dropdown: 'set',
  list: 'set',
  search: 'text',
  range: 'range',
  dateRange: 'range',
};

/** What a click on this visual publishes as `name`, or null when nothing on it can be clicked. */
export function clickSource(spec: ChartSpec, name: string, fields?: string[], data?: readonly Datum[]): PublishedParam | null {
  if (!isSelectable(spec)) return null;
  const rule = KEY_RULES[spec.type];
  const key = fields?.length ? fields : keyFields(spec, data);
  if (!key.length) return null;
  return { name, fields: key, partial: !fields?.length && rule?.partial === true, via: 'click', kind: rule?.range ? 'range' : 'set' };
}

/** The param an interactive legend hides and shows series through. */
export function legendSource(spec: ChartSpec, data?: readonly Datum[]): PublishedParam | null {
  const legend = spec.legend;
  if (typeof legend !== 'object' || legend.interactive !== true || chartDefinition(spec.type).family !== 'cartesian') return null;
  const field = channelReader(spec, spec.data ?? data ?? [])('split');
  return field ? { name: legend.param ?? field, fields: [field], partial: false, via: 'legend', kind: 'set' } : null;
}

/** The declared param that dragging across this visual updates. */
export function brushParam(spec: ChartSpec): SelectionParam | undefined {
  return isBrushable(spec) ? spec.params?.find((param) => param.select?.type === 'interval') : undefined;
}

/** What a brush publishes: a range of a continuous axis, or the categories it covers. */
export function brushSource(spec: ChartSpec, data?: readonly Datum[]): PublishedParam | null {
  const param = brushParam(spec);
  if (!param) return null;
  const { x, y } = (spec as { encoding?: Record<string, FieldDef | undefined> }).encoding ?? {};
  const onValues = y?.field !== undefined && y.field !== x?.field && param.select.fields?.[0] === y.field;
  const field = onValues ? y.field : x?.field;
  if (!field) return null;
  const type = x?.type ?? inferType(spec.data ?? data ?? [], field);
  const continuous = onValues || spec.type === 'histogram' || (!hasBands(spec) && (type === 'quantitative' || type === 'temporal'));
  return { name: param.name, fields: [field], partial: false, via: 'brush', kind: continuous ? 'range' : 'set' };
}

/** Whether marks sit side by side on a slot per x value, whatever the type of x. */
function hasBands(spec: ChartSpec): boolean {
  return spec.type === 'combo' ? spec.layers?.some(({ mark }) => mark === 'bar') : spec.type === 'bar' || spec.type === 'box' || spec.type === 'violin';
}

/** The declared params a click updates: every `point` one, or whatever comes first when there is none. */
export function clickParams(spec: ChartSpec): SelectionParam[] {
  const params = spec.params ?? [];
  const points = params.filter((param) => param.select?.type === 'point');
  const brush = brushParam(spec);
  return points.length ? points : params.filter((param) => param !== brush).slice(0, 1);
}

/** Every param this visual writes to: its slicer value, its declared click params and its legend. */
export function publishedParams(spec: ChartSpec, data?: readonly Datum[]): PublishedParam[] {
  if (isSlicerType(spec.type)) {
    const slicer = spec as BaseSlicerSpec;
    return [{ name: slicerParamName(slicer), fields: [slicer.field], partial: false, via: 'slicer', kind: SLICER_KINDS[spec.type] }];
  }
  const clicks = clickParams(spec).map(({ name, select }) => clickSource(spec, name, select?.fields, data));
  return [...clicks, brushSource(spec, data), legendSource(spec, data)].filter((param) => param !== null);
}
