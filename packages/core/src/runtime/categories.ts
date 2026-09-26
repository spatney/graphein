import type { Datum } from '../types';
import { categorical } from '../color';
import { formatValue, smartDate } from '../format';
import { accessor, toKey } from '../util/data';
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

export function categoryLabel(value: unknown, format?: string, stepMs?: number): string {
  if (value == null) return '';
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return String(value);
    return format ? formatValue(value.getTime(), format) : smartDate(value, stepMs ?? 86_400_000);
  }
  return String(value);
}

export function categoryRecords(
  data: readonly Datum[],
  field: string,
  explicitDomain?: readonly unknown[],
  format?: string,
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
  const step = dateStep(rawValues);
  return rawValues.map((raw) => ({ key: toKey(raw), label: categoryLabel(raw, format, step), raw }));
}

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
