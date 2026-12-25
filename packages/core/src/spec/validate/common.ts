import type { ChartType } from '../types';
import { CHART_TYPES } from '../types';
import { chartDefinition } from '../chartDefinitions';
import { allowedValues } from '../shape';
import { closestName, suggestions, suggestNames } from '../suggest';
import { toPointer, type JsonPatchOp } from '../jsonpatch';

export interface ValidationError {
  /** JSON-path-ish location, e.g. "encoding.x.field". */
  path: string;
  message: string;
  /**
   * Stable rule id for lint findings (e.g. "pie-too-many-slices"), so agents can
   * recognize, suppress, or learn from a specific best-practice warning. Absent
   * on structural validation errors.
   */
  rule?: string;
  /**
   * Severity of a lint finding. Structural problems are reported via `errors`
   * (implicitly 'error'); lint findings in `warnings` are 'warning' or 'info'.
   */
  severity?: 'error' | 'warning' | 'info';
  /**
   * Safe, unambiguous JSON Patch (RFC 6902) operations that resolve this problem
   * — present only when a correction is clear (e.g. a misspelled enum or chart
   * type, or a temporal-looking field typed as a category). An agent can apply
   * these directly instead of regenerating; repairSpec applies them for you.
   * Absent when the right fix is ambiguous.
   */
  fix?: JsonPatchOp[];
  /**
   * `data` marks a `fix` that reads intent from the data (such as moving an
   * ignored `aggregate` into a transform): repairSpec applies it only at level
   * `data`, never as a safe repair.
   */
  fixLevel?: 'data';
  /**
   * "Did you mean" candidates, nearest first, for an unrecognized value. `kind`
   * names what is being suggested so an agent can react appropriately.
   */
  suggestion?: { kind: 'chartType' | 'enum' | 'field' | 'channel' | 'property'; candidates: string[] };
  /** A data/meaning choice, rather than a safe automatic correction. */
  requiresDecision?: boolean;
  /** Exact, inspected field counts for data-quality findings. */
  evidence?: { inspectedRows: number; present: number; missing: number; valid: number; invalid: number };
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}

export type Reporter = (path: string, message: string, extra?: Partial<ValidationError>) => void;
export type FieldChecker = (path: string, field: unknown) => void;
export type ValueRefChecker = (path: string, ref: unknown, label: string, required: boolean) => void;

/** Required field channels for encoding-based charts, derived from the registry. */
export const REQUIRED_CHANNELS = Object.freeze(Object.fromEntries(
  CHART_TYPES.map((chartType) => [chartType, chartDefinition(chartType).encodingChannels]),
) as { readonly [K in ChartType]: readonly string[] });

export const AGG_OPS: readonly string[] = /* @__PURE__ */ allowedValues('AggregateOp', 'op');
/** What a number has to be, beyond a number. */
export interface Limits {
  min?: number;
  max?: number;
  /** Greater than this, unlike `min`. */
  above?: number;
  whole?: boolean;
}

/** Report a number outside its limits. A value of another type is `validateShape`'s to report. */
export function checkNumber(path: string, value: unknown, { min = -Infinity, max = Infinity, above = -Infinity, whole = false }: Limits, err: Reporter): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  if (value >= min && value <= max && value > above && (!whole || Number.isInteger(value))) return;
  const kind = whole ? 'a whole number' : 'a number';
  const range = above > -Infinity ? `greater than ${above}` : max < Infinity ? `from ${min} to ${max}` : `of at least ${min}`;
  err(path, `"${path.split('.').pop()}" must be ${kind} ${range}.`);
}

/** True for plain records that can safely be inspected as spec fragments. */
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Build "did you mean" candidates plus, when the best match is unambiguous, an
 * auto-fix patch for an invalid enum-like value. `path` is the dotted validation
 * path (converted to a JSON Pointer for the patch).
 */
export function enumRepair(path: string, value: unknown, candidates: readonly string[]): Partial<ValidationError> {
  if (typeof value !== 'string' || value === '') return {};
  const out: Partial<ValidationError> = {};
  const cands = suggestNames(value, candidates);
  if (cands.length) out.suggestion = { kind: 'enum', candidates: cands };
  const best = closestName(value, candidates);
  if (best) out.fix = [{ op: 'replace', path: toPointer(path), value: best }];
  return out;
}

/** Build a field "did you mean" (suggestion only — never auto-fixed). */
export function fieldRepair(value: unknown, fields: ReadonlySet<string> | null): Partial<ValidationError> {
  if (typeof value !== 'string' || value === '' || !fields || fields.size === 0) return {};
  const cands = suggestions(value, [...fields]);
  return cands.length ? { suggestion: { kind: 'field', candidates: cands } } : {};
}
