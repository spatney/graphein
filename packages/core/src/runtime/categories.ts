import type { Datum } from '../types';
import { categorical, ordinalColorScale, parseColor, rgbaToCss } from '../color';
import { formatValue, smartDate } from '../format';
import { accessor, toDate, toKey } from '../util/data';
import type { ThemeTokens } from '../theme';

export interface CategoryRecord {
  key: string;
  label: string;
  raw: unknown;
}

function dateStep(values: readonly unknown[]): number {
  const dates = values
    .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()))
    .map((value) => value.getTime())
    .sort((a, b) => a - b);
  let step = Infinity;
  for (let i = 1; i < dates.length; i += 1) {
    const delta = dates[i] - dates[i - 1];
    if (delta > 0 && delta < step) step = delta;
  }
  return Number.isFinite(step) ? step : 86_400_000;
}

/**
 * Axis or legend text for a category. A `format` applies whatever the value's
 * type, so `"2024-01"` reads "Jan 2024" just like the equivalent Date.
 */
export function categoryLabel(value: unknown, format?: string, stepMs?: number): string {
  if (value instanceof Date && Number.isFinite(value.getTime()) && !format) return smartDate(value, stepMs ?? 86_400_000);
  return value instanceof Date && Number.isNaN(value.getTime()) ? String(value) : formatValue(value, format);
}

/** `temporal` labels date strings as dates; otherwise they read as they are written. */
export function categoryRecords(
  data: readonly Datum[],
  field: string,
  explicitDomain?: readonly unknown[],
  format?: string,
  temporal = false,
): CategoryRecord[] {
  const read = accessor(field);
  const rawValues = explicitDomain ? [...explicitDomain] : [];
  if (!explicitDomain) {
    const seen = new Set<string>();
    for (const row of data) {
      const raw = read(row);
      const key = toKey(raw);
      if (seen.has(key)) continue;
      seen.add(key);
      rawValues.push(raw);
    }
  }
  const shown = temporal ? rawValues.map((raw) => toDate(raw) ?? raw) : rawValues;
  const step = dateStep(shown);
  return rawValues.map((raw, i) => ({ key: toKey(raw), label: categoryLabel(shown[i], format, step), raw }));
}

const ORDERS = new WeakMap<readonly Datum[], Map<string, Map<string, number>>>();

/** Each category's place in a field's order of first appearance, remembered per data array. */
export function categoryOrder(rows: readonly Datum[], field: string): ReadonlyMap<string, number> {
  let byField = ORDERS.get(rows);
  if (!byField) ORDERS.set(rows, (byField = new Map()));
  let order = byField.get(field);
  if (!order) {
    byField.set(field, (order = new Map()));
    const read = accessor(field);
    for (const row of rows) {
      const key = toKey(read(row));
      if (!order.has(key)) order.set(key, order.size);
    }
  }
  return order;
}

/**
 * Palette color per category key. Colors are assigned over the unfiltered rows
 * (`source`, see RenderContext.sourceData) in first-seen order, so filtering a
 * category away never recolors the ones that remain.
 */
export function categoryColorOf(
  palette: unknown,
  tokens: ThemeTokens,
  field: string,
  rows: readonly Datum[],
  source: readonly Datum[] = rows,
): (key: string) => string {
  const read = accessor(field);
  const keys = new Set<string>();
  for (const row of source) keys.add(toKey(read(row)));
  if (source !== rows) for (const row of rows) keys.add(toKey(read(row)));
  const scale = ordinalColorScale({ domain: [...keys], palette: paletteFor(palette, tokens, [...keys]) });
  return (key) => rgbaToCss(scale.map(key));
}

/** Whether a palette names a color per value, rather than listing colors. */
export const isColorMap = (palette: unknown): palette is Record<string, string> => typeof palette === 'object' && palette !== null && !Array.isArray(palette);

/**
 * The palette to color categories with, given their keys in order. A map of colors
 * becomes one color for each: its own, else the next theme color the map doesn't use.
 */
export function paletteFor(palette: unknown, tokens: ThemeTokens, keys: readonly string[]): string[] {
  if (!isColorMap(palette) || keys.length === 0) return resolvePalette(palette, tokens);
  const own = new Map(Object.entries(palette).filter(([, color]) => typeof color === 'string' && parseColor(color)));
  const used = new Set([...own.values()].map((color) => color.toLowerCase()));
  const spare = tokens.color.palette.filter((color) => !used.has(color.toLowerCase()));
  const rest = ordinalColorScale({ domain: keys.filter((key) => !own.has(key)), palette: spare.length ? spare : tokens.color.palette });
  return keys.map((key) => own.get(key) ?? rgbaToCss(rest.map(key)));
}

/** A palette as a list of colors. A map of colors only says something about categories: see {@link paletteFor}. */
export function resolvePalette(
  palette: unknown,
  tokens: ThemeTokens,
): string[] {
  return Array.isArray(palette)
    ? palette
    : typeof palette === 'string'
      ? categorical(palette)
      : tokens.color.palette;
}
