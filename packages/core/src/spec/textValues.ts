/**
 * Numbers and dates that arrived as text (`"$1,200"`, `"31/01/2024"`) or as Unix
 * seconds. Nothing can be drawn from them as they are, yet the whole column reads one
 * way, so the validator proposes the `parse` step that reads it.
 */

import type { Datum } from '../types';
import type { ParseKind } from './transform/types';
import { pointerSegment, type JsonPatchOp } from './jsonpatch';
import type { ValidationError } from './validate';
import { readableText } from './transform/parse';
import { accessor } from '../util/data';
import { countUsable } from '../util/profile';

type Fields = Record<string, unknown>;
type NumberOrDate = 'quantitative' | 'temporal';

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A place in a spec that needs numbers or dates from a column of `data`. */
export interface ColumnUse {
  path: string;
  field: string;
  type: NumberOrDate;
  /** Where the format of these values goes, when the spec leaves it open. */
  formatPath?: string;
}

/** 1990 to 2103 in seconds; as milliseconds they are a few weeks of early 1970. */
const UNIX_SECONDS = [6.3e8, 4.2e9] as const;

/** Whether a column holds Unix time, and in which unit. */
export function unixTime(rows: readonly Datum[], field: string): 'seconds' | 'milliseconds' | undefined {
  const read = accessor(field);
  const [from, to] = UNIX_SECONDS;
  let unit: 'seconds' | 'milliseconds' | undefined;
  for (const row of rows) {
    const value = read(row);
    if (value == null) continue;
    if (typeof value !== 'number') return undefined;
    const here = value >= from && value <= to ? 'seconds' : value >= from * 1000 && value <= to * 1000 ? 'milliseconds' : undefined;
    if (!here || (unit && here !== unit)) return undefined;
    unit = here;
  }
  return unit;
}

/** Calculations that take any kind of value. */
const PLAIN_OPS: readonly unknown[] = ['count', 'countDistinct', 'first', 'last', 'rowNumber', 'lag', 'lead'];

/** The columns that the first steps of a pipeline calculate with, up to the one that replaces the rows. */
function transformUses(transform: unknown): ColumnUse[] {
  const uses: ColumnUse[] = [];
  const written = new Set<unknown>();
  const need = (path: string, field: unknown, type: NumberOrDate = 'quantitative') => {
    if (typeof field === 'string' && field && !written.has(field)) uses.push({ path, field, type });
  };
  const compare = (path: string, predicate: unknown): void => {
    if (!isObject(predicate)) return;
    for (const key of ['and', 'or']) if (Array.isArray(predicate[key])) predicate[key].forEach((part, i) => compare(`${path}.${key}[${i}]`, part));
    if (predicate.not) compare(`${path}.not`, predicate.not);
    const bounds = [predicate.gt, predicate.gte, predicate.lt, predicate.lte, ...(Array.isArray(predicate.range) ? predicate.range : [])];
    if (bounds.some((bound) => typeof bound === 'number')) need(`${path}.field`, predicate.field);
  };
  const each = (path: string, list: unknown, visit: (path: string, item: Fields) => void) => {
    (Array.isArray(list) ? list : [list]).forEach((item, i) => {
      if (isObject(item)) visit(Array.isArray(list) ? `${path}[${i}]` : path, item);
    });
  };
  for (const [i, step] of (Array.isArray(transform) ? transform : []).entries()) {
    if (!isObject(step)) break;
    const at = `transform[${i}]`;
    if (step.aggregate) each(`${at}.aggregate`, step.aggregate, (path, { op, field }) => !PLAIN_OPS.includes(op) && need(`${path}.field`, field));
    if (step.window) each(`${at}.window`, step.window, (path, { op, field }) => !PLAIN_OPS.includes(op) && need(`${path}.field`, field));
    if (step.sort) each(`${at}.sort`, step.sort, (path, { field }) => need(`${path}.field`, field));
    if (step.filter) compare(`${at}.filter`, step.filter);
    if (Array.isArray(step.fold)) step.fold.forEach((field, j) => need(`${at}.fold[${j}]`, field));
    if (step.timeUnit) need(`${at}.field`, step.field, 'temporal');
    if (step.top) need(`${at}.by`, step.by);
    if (step.pivot) need(`${at}.value`, step.value);
    for (const key of ['bin', 'density', 'impute']) need(`${at}.${key}`, step[key]);
    if (step.aggregate || step.pivot || step.top || step.density || step.fold) break;
    if (isObject(step.parse)) Object.keys(step.parse).forEach((field) => written.add(field));
    for (const { as } of [step, ...(Array.isArray(step.window) ? step.window.filter(isObject) : [])]) [as].flat().forEach((name) => written.add(name));
  }
  return uses;
}

/** Patch operations that have `spec` read these columns before anything else looks at them. */
export function parseSteps(spec: { transform?: unknown }, columns: Readonly<Record<string, ParseKind>>): JsonPatchOp[] {
  const steps: readonly unknown[] = Array.isArray(spec.transform) ? spec.transform : [];
  if (isObject(steps[0]) && isObject(steps[0].parse)) {
    return Object.entries(columns).map(([field, kind]) => ({ op: 'add', path: `/transform/0/parse/${pointerSegment(field)}`, value: kind }));
  }
  const step = { parse: { ...columns } };
  return [steps.length ? { op: 'add', path: '/transform/0', value: step } : { op: 'add', path: '/transform', value: [step] }];
}

/** The columns a {@link parseSteps} patch reads. */
function parsedColumns(fix: readonly JsonPatchOp[]): Record<string, ParseKind> {
  return Object.assign({}, ...fix.map((op) => {
    if (op.op !== 'add' || !op.path.startsWith('/transform')) return {};
    const step: unknown = Array.isArray(op.value) ? op.value[0] : op.value;
    return isObject(step) ? step.parse : { [op.path.slice('/transform/0/parse/'.length).replace(/~1/g, '/').replace(/~0/g, '~')]: op.value };
  }));
}

export const TEXT_RULE = 'data-text-values';

/** The same finding for a view that inherits its page's rows: every view needs them read, so the page reads them. */
export function readOnPage(finding: ValidationError, page: { transform?: unknown }): { shared: JsonPatchOp[]; own: JsonPatchOp[] } {
  const fix = finding.fix ?? [];
  if (finding.rule !== TEXT_RULE) return { shared: [], own: fix };
  return { shared: parseSteps(page, parsedColumns(fix)), own: fix.filter(({ path }) => !path.startsWith('/transform')) };
}

/**
 * Findings for the columns of `spec.data` that are calculated with, or `drawn` from the
 * rows its transform makes, yet hold readable text or Unix seconds.
 */
export function textFindings(spec: { data?: unknown; transform?: unknown }, rows: readonly Datum[], drawn: readonly ColumnUse[]): ValidationError[] {
  const source = (Array.isArray(spec.data) ? spec.data : []) as Datum[];
  const columns: Record<string, ParseKind> = {};
  const found: { use: ColumnUse; message: string; format?: string }[] = [];
  const read = new Map<string, ReturnType<typeof columnText>>();
  const unread = drawn.filter((use) => rows === source || needsReading(rows, use));
  for (const use of [...unread, ...transformUses(spec.transform)]) {
    const key = `${use.type} ${use.field}`;
    if (!read.has(key)) read.set(key, needsReading(source, use) ? columnText(source, use) : undefined);
    const text = read.get(key);
    if (!text || (columns[use.field] ?? text.kind) !== text.kind) continue;
    columns[use.field] = text.kind;
    found.push({ use, message: text.message, format: text.format });
  }
  const steps = found.length ? parseSteps(spec, columns) : [];
  return found.map(({ use: { path, formatPath }, message, format }) => ({
    path, message, rule: TEXT_RULE, severity: 'warning', fixLevel: 'data',
    fix: [...steps, ...(format && formatPath !== undefined ? [{ op: 'add' as const, path: formatPath, value: format }] : [])],
  }));
}

/** Whether a column has values that cannot be used as they are. */
function needsReading(rows: readonly Datum[], { field, type }: ColumnUse): boolean {
  return countUsable(rows, field, type).invalid > 0 || (type === 'temporal' && unixTime(rows, field) === 'seconds');
}

function columnText(rows: readonly Datum[], { field, type }: ColumnUse): { kind: ParseKind; format?: string; message: string } | undefined {
  const step = (kind: ParseKind): string => `the transform ${JSON.stringify({ parse: { [field]: kind } })}`;
  if (type === 'temporal' && unixTime(rows, field) === 'seconds') {
    return { kind: 'date', message: `"${field}" holds Unix seconds, but a temporal number is milliseconds, so every value would land in early 1970. Read it with ${step('date')}, or send milliseconds.` };
  }
  const text = readableText(rows, field, type);
  if (!text) return undefined;
  const noun = type === 'temporal' ? (text.kind === 'dayFirst' ? 'dates written day first' : 'dates') : 'numbers';
  return { kind: text.kind, format: text.format, message: `"${field}" is text that reads as ${noun} (${JSON.stringify(text.example)}). Read it with ${step(text.kind)}, or send plain ${type === 'temporal' ? 'ISO dates' : 'numbers'}.` };
}
