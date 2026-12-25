import type { Datum, FieldType } from '../types';
import { readableColumn } from '../spec/transform/parse';
import { namesIdentifier } from './columnFormat';
import { accessor, hasField, inferType, looksTemporal, toKey, toNumber, toTime } from './data';

/** The original, compact column profile contract. */
export interface ColumnProfile {
  field: string;
  type: FieldType;
  /** Distinct existing grouping keys, including the shared null/undefined/"" key. */
  cardinality: number;
}

export interface NumericEvidence {
  /** Non-missing values accepted by the existing numeric coercion. */
  valid: number;
  /** Non-missing values not accepted by numeric coercion. */
  invalid: number;
  numbers: number;
  numericStrings: number;
  booleans: number;
  dates: number;
  nonFinite: number;
  negative: number;
  zero: number;
  positive: number;
  range: [number, number] | null;
}

export interface TemporalEvidence {
  /** Includes numeric epochs and supported date strings, not just inferred dates. */
  valid: number;
  invalid: number;
  dateObjects: number;
  strings: number;
  numericEpochs: number;
  /** Epoch milliseconds; uses the same local-date parsing as rendering. */
  range: [number, number] | null;
}

export type TypeAmbiguity =
  | 'mixed-types'
  | 'numeric-identifier'
  | 'numeric-date'
  | 'date-order'
  | 'invalid-temporal';

export interface DetailedColumnProfile extends ColumnProfile {
  /** All counts describe inspected rows, not estimates of uninspected rows. */
  inspectedRows: number;
  /** Presence counts keys even when their value is null or undefined. */
  present: number;
  absent: number;
  /** Absent, null, undefined, and blank strings (never numeric zero). */
  missing: number;
  /** Non-missing values usable under `type`, or the explicitly requested type. */
  valid: number;
  invalid: number;
  /** Objects/arrays are structural containers, not scalar chart values. */
  structured: number;
  expectedType?: FieldType;
  nonMissingCardinality: number;
  quantitative: NumericEvidence;
  temporal: TemporalEvidence;
  /** Counts are exact, but legacy type inference inspects at most 200 values. */
  inference: { inspectedValues: number; exact: boolean };
  ambiguity: TypeAmbiguity[];
}

export interface ProfileField {
  field: string;
  /** An explicit encoding type affects validity evidence, never inferred `type`. */
  type?: FieldType;
}

export interface ProfileEncoding {
  /** Fields that jointly identify an encoded position, cell, or comparison pair. */
  keys: readonly (string | ProfileField)[];
  /** Required values at that position; omitted types use the inferred type. */
  values?: readonly (string | ProfileField)[];
  /** Ask about missing combinations of observed keys; never infers a time cadence. */
  complete?: boolean;
}

export interface ProfileOptions {
  /** Defaults to all discovered fields, including nested/dotted paths. */
  fields?: readonly (string | ProfileField)[];
  /** Optional deterministic, evenly spaced row sample. Default: inspect all rows. */
  sampleSize?: number;
  encoding?: ProfileEncoding;
}

export interface DataFinding {
  code: string;
  severity: 'info' | 'warning';
  message: string;
  fields?: string[];
  count?: number;
  /** Meaning-affecting choices are disclosed, never applied by profiling. */
  requiresDecision: boolean;
}

export interface EncodingProfile {
  keys: string[];
  /** Rows with usable key fields, independent of their measure validity. */
  keyRows: number;
  /** Distinct observed key combinations, including those with unusable measures. */
  observedKeys: number;
  usableRows: number;
  /** Missing takes precedence over invalid so these row counts are disjoint. */
  missingRows: number;
  invalidRows: number;
  /** Distinct keys with a complete, usable observation. */
  distinctKeys: number;
  /** Number of encoded key groups with more than one usable observation. */
  duplicateKeys: number;
  /** Additional usable observations beyond the first at each key. */
  duplicateRows: number;
  /** Only supplied for exact evidence and an explicit `complete` request. */
  possibleCombinations?: number;
  missingCombinations?: number;
}

export interface DatasetProfile {
  rowCount: number;
  invalidRows: number;
  sampling: { mode: 'exact' | 'sampled'; inspectedRows: number; totalRows: number };
  columns: DetailedColumnProfile[];
  encoding?: EncodingProfile;
  findings: DataFinding[];
}

function isRow(value: unknown): value is Datum {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

/** Discover keys across rows without mistaking a missing first-row key for absence. */
export function dataFields(data: readonly Datum[]): string[] {
  const fields = new Set<string>();
  const ancestors = new Set<object>();
  let previous: string[] = [];
  /** Rows almost always repeat the last row's flat columns; those add nothing new. */
  const repeats = (row: Datum): boolean => {
    const keys = Object.keys(row);
    const same = keys.length === previous.length && keys.every((key, i) => key === previous[i] && !isRow(row[key]));
    previous = keys;
    return same;
  };
  const visit = (row: Datum, prefix: string) => {
    if (ancestors.has(row)) return;
    ancestors.add(row);
    for (const key of Object.keys(row)) {
      const path = prefix ? `${prefix}.${key}` : key;
      fields.add(path);
      const value = row[key];
      if (isRow(value)) visit(value, path);
    }
    ancestors.delete(row);
  };
  for (const row of data) if (isRow(row) && !repeats(row)) visit(row, '');
  return [...fields];
}

/** Missingness is evidence only; no caller rows or values are changed. */
export function isMissingValue(value: unknown): boolean {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

/** Whether a value can be drawn as `type`. */
export function usable(value: unknown, type: FieldType): boolean {
  if (isMissingValue(value)) return false;
  if (type === 'quantitative') return Number.isFinite(toNumber(value));
  if (type === 'temporal') return !Number.isNaN(toTime(value));
  if (typeof value === 'number') return Number.isFinite(value);
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return typeof value === 'string' || typeof value === 'boolean';
}

/** How many rows carry a column, and how many of its values read as `type`: the core of a full profile, in one cheap pass. */
export function countUsable(
  rows: readonly Datum[], field: string, type: FieldType,
): Pick<DetailedColumnProfile, 'inspectedRows' | 'present' | 'missing' | 'valid' | 'invalid'> {
  const read = accessor(field);
  let present = 0;
  let missing = 0;
  let valid = 0;
  for (const row of rows) {
    const value = read(row);
    if (value !== undefined || hasField(row, field)) present++;
    if (isMissingValue(value)) missing++;
    else if (typeof value === 'number' ? (type === 'temporal' ? !Number.isNaN(toTime(value)) : Number.isFinite(value)) : usable(value, type)) valid++;
  }
  return { inspectedRows: rows.length, present, missing, valid, invalid: rows.length - missing - valid };
}

function addRange(range: [number, number] | null, value: number): [number, number] {
  if (!range) return [value, value];
  if (value < range[0]) range[0] = value;
  if (value > range[1]) range[1] = value;
  return range;
}

function profileColumn(rows: readonly Datum[], ref: ProfileField): DetailedColumnProfile {
  const { field } = ref;
  const type = inferType(rows, field);
  const q: NumericEvidence = {
    valid: 0, invalid: 0, numbers: 0, numericStrings: 0, booleans: 0, dates: 0,
    nonFinite: 0, negative: 0, zero: 0, positive: 0, range: null,
  };
  const t: TemporalEvidence = { valid: 0, invalid: 0, dateObjects: 0, strings: 0, numericEpochs: 0, range: null };
  const missingKeys = new Set<string>();
  const nonMissingKeys = new Set<string>();
  const signals = new Set<FieldType>();
  const ambiguity = new Set<TypeAmbiguity>();
  let present = 0;
  let missing = 0;
  let valid = 0;
  let structured = 0;
  let inferable = 0;
  const identifierName = namesIdentifier(field);
  const read = accessor(field);
  for (const row of rows) {
    const value = read(row);
    if (value !== undefined || hasField(row, field)) present++;
    if (value != null && value !== '') inferable++;
    if (isMissingValue(value)) {
      missing++;
      missingKeys.add(toKey(value));
      continue;
    }
    nonMissingKeys.add(toKey(value));
    if (typeof value === 'object' && !(value instanceof Date)) structured++;
    if (usable(value, ref.type ?? type)) valid++;
    const n = toNumber(value);
    if (Number.isFinite(n)) {
      q.valid++;
      q.range = addRange(q.range, n);
      if (n < 0) q.negative++;
      else if (n === 0) q.zero++;
      else q.positive++;
      if (typeof value === 'number') q.numbers++;
      else if (typeof value === 'string') q.numericStrings++;
      else if (typeof value === 'boolean') q.booleans++;
      else if (value instanceof Date) q.dates++;
      if (identifierName || (typeof value === 'string' && /^\s*[-+]?0\d/.test(value))) ambiguity.add('numeric-identifier');
    } else {
      q.invalid++;
      if (typeof value === 'number' ||
        (typeof value === 'string' && (
          /^[+-]?(?:Infinity|NaN)$/i.test(value.trim()) ||
          (!Number.isNaN(Number(value)) && !Number.isFinite(Number(value)))
        ))) q.nonFinite++;
    }
    const time = toTime(value);
    const date = !Number.isNaN(time);
    if (date) {
      t.valid++;
      t.range = addRange(t.range, time);
      if (value instanceof Date) t.dateObjects++;
      else if (typeof value === 'string') t.strings++;
      else if (typeof value === 'number') t.numericEpochs++;
    } else t.invalid++;

    if (value instanceof Date) {
      if (date) signals.add('temporal');
      else ambiguity.add('invalid-temporal');
    } else if (typeof value === 'number') {
      if (Number.isFinite(n)) signals.add('quantitative');
    } else if (typeof value === 'string') {
      if (Number.isFinite(n)) {
        signals.add('quantitative');
        if (/^\d{4}$/.test(value) && date) ambiguity.add('numeric-date');
      } else if (looksTemporal(value)) signals.add('temporal');
      else {
        signals.add('nominal');
        if (/^\d{4}[-/]\d{1,2}|^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(value) && !date) {
          ambiguity.add('invalid-temporal');
        }
      }
      const slash = value.includes('/') ? /^(\d{1,2})\/(\d{1,2})\/\d{2,4}$/.exec(value) : null;
      if (slash && +slash[1] <= 12 && +slash[2] <= 12 && slash[1] !== slash[2]) ambiguity.add('date-order');
    } else signals.add('nominal');
  }
  if (signals.size > 1) ambiguity.add('mixed-types');
  return {
    field, type, cardinality: nonMissingKeys.size + missingKeys.size, inspectedRows: rows.length,
    present, absent: rows.length - present, missing, valid, invalid: rows.length - missing - valid, structured,
    ...(ref.type ? { expectedType: ref.type } : {}),
    nonMissingCardinality: nonMissingKeys.size, quantitative: q, temporal: t,
    inference: { inspectedValues: Math.min(200, inferable), exact: inferable <= 200 },
    ambiguity: [...ambiguity],
  };
}

function asField(ref: string | ProfileField): ProfileField {
  return typeof ref === 'string' ? { field: ref } : ref;
}

export function profileEncoding(
  rows: readonly Datum[], encoding: ProfileEncoding, columns: DetailedColumnProfile[], exact: boolean,
): EncodingProfile {
  const types = new Map(columns.map((column) => [column.field, column.type]));
  const keys = encoding.keys.map(asField);
  const refs = [...keys, ...(encoding.values ?? []).map(asField)]
    .map((ref) => ({ read: accessor(ref.field), type: ref.type ?? types.get(ref.field) ?? 'nominal' }));
  const counts = new Map<string, number>();
  const observed = new Set<string>();
  const domains = keys.map(() => new Set<string>());
  const out: EncodingProfile = {
    keys: keys.map((key) => key.field), keyRows: 0, observedKeys: 0, usableRows: 0, missingRows: 0, invalidRows: 0,
    distinctKeys: 0, duplicateKeys: 0, duplicateRows: 0,
  };
  const parts = new Array<string>(keys.length);
  for (const row of rows) {
    let missing = false;
    let invalid = false;
    let keyed = keys.length > 0;
    for (let i = 0; i < refs.length; i++) {
      const { read, type } = refs[i];
      const value = read(row);
      const absent = isMissingValue(value);
      const readable = !absent && usable(value, type);
      if (absent) missing = true;
      else if (!readable) invalid = true;
      if (i >= keys.length) continue;
      if (!readable) keyed = false;
      else parts[i] = toKey(type === 'temporal' ? toTime(value) : type === 'quantitative' ? toNumber(value) : value);
    }
    let id: string | undefined;
    if (keyed) {
      // Lengths keep the parts apart whatever characters they contain.
      id = '';
      for (let i = 0; i < parts.length; i++) {
        domains[i].add(parts[i]);
        id += `${parts[i].length}:${parts[i]}`;
      }
      observed.add(id);
      out.keyRows++;
    }
    if (missing) out.missingRows++;
    else if (invalid) out.invalidRows++;
    else {
      out.usableRows++;
      if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  out.observedKeys = observed.size;
  out.distinctKeys = counts.size;
  for (const count of counts.values()) {
    if (count > 1) {
      out.duplicateKeys++;
      out.duplicateRows += count - 1;
    }
  }
  if (encoding.complete && exact && keys.length > 1) {
    const possible = domains.reduce((product, domain) => product * domain.size, 1);
    if (Number.isSafeInteger(possible)) {
      out.possibleCombinations = possible;
      out.missingCombinations = possible - observed.size;
    }
  }
  return out;
}

/**
 * Inspect data without cleaning, grouping, inferring units, or changing types.
 * Numeric/date evidence uses the same coercions as rendering. Explicit encoding
 * keys opt into duplicate/completeness evidence; no grid or cadence is invented.
 */
export function profileData(data: readonly Datum[], options: ProfileOptions = {}): DatasetProfile {
  const size = options.sampleSize;
  const limit = typeof size === 'number' && Number.isFinite(size) && size > 0
    ? Math.max(1, Math.floor(size)) : data.length;
  const rows = limit < data.length
    ? Array.from({ length: limit }, (_, i) => data[limit === 1 ? 0 : Math.floor(i * (data.length - 1) / (limit - 1))])
    : data;
  const exact = rows.length === data.length;
  const fields = (options.fields ?? dataFields(rows)).map(asField);
  for (const ref of [...(options.encoding?.keys ?? []), ...(options.encoding?.values ?? [])].map(asField)) {
    const index = fields.findIndex((field) => field.field === ref.field);
    if (index < 0) fields.push(ref);
    else if (ref.type && !fields[index].type) fields[index] = { ...fields[index], type: ref.type };
  }
  const columns = fields.map((field) => profileColumn(rows, field));
  const findings: DataFinding[] = [];
  const invalidRows = rows.reduce((count, row) => count + (isRow(row) ? 0 : 1), 0);
  if (invalidRows) findings.push({
    code: 'invalid-rows', severity: 'warning', count: invalidRows, requiresDecision: true,
    message: `${invalidRows} inspected rows are not records; choose how to represent them.`,
  });
  if (!exact) findings.push({
    code: 'sampled-data', severity: 'info', count: rows.length, requiresDecision: false,
    message: `Evidence covers ${rows.length} of ${data.length} rows; uninspected rows may differ.`,
  });
  for (const column of columns) {
    if (column.missing) findings.push({
      code: 'missing-values', severity: 'info', fields: [column.field], count: column.missing,
      requiresDecision: false, message: `"${column.field}" is absent or missing in ${column.missing} inspected rows; missing is not zero.`,
    });
    const invalid = column.invalid - (column.expectedType ? 0 : column.structured);
    if (invalid) findings.push({
      code: 'invalid-values', severity: 'warning', fields: [column.field], count: invalid,
      requiresDecision: true, message: `"${column.field}" has ${invalid} non-missing values unusable as ${column.expectedType ?? column.type}.`,
    });
    const text = column.type === 'nominal' && column.valid && !column.expectedType ? readableColumn(rows, column.field) : undefined;
    if (text) findings.push({
      code: 'text-values', severity: 'info', fields: [column.field], requiresDecision: false,
      message: `"${column.field}" is text that reads as ${text.kind === 'number' || text.kind === 'decimalComma' ? 'numbers' : 'dates'} (${JSON.stringify(text.example)}) with the transform ${JSON.stringify({ parse: { [column.field]: text.kind } })}.`,
    });
    if (column.structured && !column.expectedType) findings.push({
      code: 'structured-values', severity: 'info', fields: [column.field], count: column.structured,
      requiresDecision: false, message: `"${column.field}" contains structured values; use its nested scalar paths for chart encodings.`,
    });
    if (column.quantitative.nonFinite) findings.push({
      code: 'nonfinite-values', severity: 'warning', fields: [column.field], count: column.quantitative.nonFinite,
      requiresDecision: true, message: `"${column.field}" contains non-finite numeric values; they cannot define numeric extents or totals.`,
    });
    if (column.ambiguity.length) findings.push({
      code: 'ambiguous-type', severity: 'info', fields: [column.field], requiresDecision: true,
      message: `"${column.field}" needs a type/role decision (${column.ambiguity.join(', ')}); its inferred type remains "${column.type}".`,
    });
  }
  const encoding = options.encoding ? profileEncoding(rows, options.encoding, columns, exact) : undefined;
  if (encoding?.duplicateRows) findings.push({
    code: 'duplicate-keys', severity: 'warning', fields: encoding.keys, count: encoding.duplicateRows,
    requiresDecision: true,
    message: `${encoding.duplicateRows} additional observations share encoded keys; choose a series, an explicit aggregate transform, or a row-preserving display.`,
  });
  if (encoding?.missingCombinations) findings.push({
    code: 'sparse-combinations', severity: 'info', fields: encoding.keys, count: encoding.missingCombinations,
    requiresDecision: true,
    message: `${encoding.missingCombinations} combinations of observed keys are absent; they are not inferred zero observations.`,
  });
  return {
    rowCount: data.length, invalidRows,
    sampling: { mode: exact ? 'exact' : 'sampled', inspectedRows: rows.length, totalRows: data.length },
    columns, ...(encoding ? { encoding } : {}), findings,
  };
}

/** Backward-compatible column list with additive, detailed evidence. */
export function profileColumns(data: readonly Datum[], options: ProfileOptions = {}): DetailedColumnProfile[] {
  return profileData(data, options).columns;
}
