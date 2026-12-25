/**
 * Dumbbell / connected-dot model builder.
 *
 * The renderer owns chrome and pixel layout because dumbbells use a horizontal
 * quantitative axis plus vertical category bands. This builder stays pure: it
 * resolves tidy rows into category rows, group metadata, value extents, sorting,
 * formatting, and sketch settings.
 */

import type { ThemeTokens } from '../theme';
import type { DumbbellSpec } from '../spec/types';
import type { Datum } from '../types';
import { accessor, toKey, toNumber, extent } from '../util/data';
import { formatMeasure, tickFormat, word } from '../format';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { BuildOptions } from './cartesian';
import { categoryColorOf, categoryRecords } from './categories';
import { resolveContinuousDomain, tickNumbers } from './resolve';
import { choosesTicks, fitsAcross } from '../axes/tickFit';

export interface DumbbellGroup {
  key: string;
  label: string;
  color: string;
  rawValue: unknown;
}

export interface DumbbellDot {
  groupKey: string;
  value: number;
  rawGroupValue: unknown;
  rawRow: Datum;
}

export interface DumbbellRow {
  catKey: string;
  catLabel: string;
  catRawValue: unknown;
  dots: DumbbellDot[];
  min: number;
  max: number;
  mean: number;
}

export interface DumbbellModel {
  spec: DumbbellSpec;
  tokens: ThemeTokens;
  categories: string[];
  groups: DumbbellGroup[];
  rows: DumbbellRow[];
  valueDomain: [number, number];
  /** Labelled positions along the value axis. */
  valueTicks: { value: number; label: string }[];
  format?: string;
  sketch: ResolvedSketch | null;
}

function sortRows(rows: DumbbellRow[], groups: DumbbellGroup[], sort?: DumbbellSpec['sort']): DumbbellRow[] {
  const out = rows.slice();
  const primary = (row: DumbbellRow): number => {
    const firstGroup = groups[0]?.key;
    const first = firstGroup ? row.dots.find((dot) => dot.groupKey === firstGroup)?.value : undefined;
    return first ?? row.mean;
  };
  if (sort === 'ascending') out.sort((a, b) => primary(a) - primary(b));
  else if (sort === 'descending') out.sort((a, b) => primary(b) - primary(a));
  else if (sort === 'gap') out.sort((a, b) => b.max - b.min - (a.max - a.min));
  return out;
}

export interface DumbbellBuildOptions extends BuildOptions {
  /** Unfiltered rows, so cross-filtering never reassigns group colors. */
  colorSource?: readonly Datum[];
}

export function buildDumbbellModel(spec: DumbbellSpec, tokens: ThemeTokens, opts: DumbbellBuildOptions): DumbbellModel {
  const data = spec.data ?? [];
  const { category, value: valueDef, group } = spec.encoding;
  const readCategory = accessor(category.field);
  const readValue = accessor(valueDef.field);
  const readGroup = accessor(group.field);

  const colorOf = categoryColorOf(spec.palette, tokens, group.field, data, opts.colorSource);
  const groups: DumbbellGroup[] = categoryRecords(data, group.field, undefined, group.format)
    .map(({ key, label, raw }) => ({ key, label: label || word('(blank)'), color: colorOf(key), rawValue: raw }));

  const rowMap = new Map<string, DumbbellRow>();
  for (const { key, label, raw } of categoryRecords(data, category.field, undefined, category.format)) {
    rowMap.set(key, { catKey: key, catLabel: label || word('(blank)'), catRawValue: raw, dots: [], min: Infinity, max: -Infinity, mean: 0 });
  }
  for (const row of data) {
    const value = toNumber(readValue(row));
    if (!Number.isFinite(value)) continue;
    const item = rowMap.get(toKey(readCategory(row)))!;
    const rawGroupValue = readGroup(row);
    item.dots.push({ groupKey: toKey(rawGroupValue), value, rawGroupValue, rawRow: row });
    item.min = Math.min(item.min, value);
    item.max = Math.max(item.max, value);
    item.mean += (value - item.mean) / item.dots.length;
  }

  const rows = sortRows([...rowMap.values()].filter((row) => row.dots.length > 0), groups, spec.sort);
  const format = spec.format ?? valueDef.format;
  const axis = spec.axes?.x;
  const labelled = (values: readonly number[]): string[] => {
    const ticksAs = tickFormat(axis?.format, format, values);
    return values.map((value) => formatMeasure(value, ticksAs));
  };
  // Category names take up to a third of the width.
  const fits = fitsAcross(opts.width * 0.7, tokens);
  const { domain, tickValues } = resolveContinuousDomain({
    data,
    field: valueDef.field,
    scale: valueDef.scale,
    rawDomain: extent(data, valueDef.field),
    tickCount: axis?.ticks,
    explicitTicks: tickNumbers(axis?.tickValues),
    fits: choosesTicks(axis) ? (places, values) => fits(places, labelled(values)) : undefined,
  });

  const tickLabels = labelled(tickValues);
  return {
    spec,
    tokens,
    categories: rows.map((row) => row.catKey),
    groups,
    rows,
    valueDomain: domain,
    valueTicks: tickValues.map((value, i) => ({ value, label: tickLabels[i] })),
    format,
    sketch: resolveSketch(spec),
  };
}
