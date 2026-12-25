import { TRANSFORM_KINDS, checkExpression, expressionFields, transformKind, type ParseKind, type TransformKind } from '../transform';
import { allowedValues } from '../shape';
import { pointerSegment, toPointer } from '../jsonpatch';
import { closest, suggestions } from '../suggest';
import { AGG_OPS, enumRepair, fieldRepair, isObject, type Reporter } from './common';
import { validateBinParams } from './fieldDef';

const TIME_UNITS: readonly string[] = /* @__PURE__ */ allowedValues('TimeUnitTransform', 'timeUnit');
const WINDOW_OPS: readonly string[] = /* @__PURE__ */ allowedValues('WindowOp', 'op');
const PARSE_KINDS: readonly ParseKind[] = ['number', 'decimalComma', 'date', 'dayFirst'];

/**
 * Validate a declarative `transform` pipeline. Input fields are checked against
 * the columns that exist at that step; unknown ones warn rather than error,
 * mirroring the lenient field checks elsewhere. Returns the columns that remain
 * after the last step, or null when they cannot be known (no data, or a
 * `pivot`, whose columns come from values).
 */
export function validateTransform(transform: unknown, baseFields: ReadonlySet<string> | null, err: Reporter, warn: Reporter): ReadonlySet<string> | null {
  if (transform === undefined) return baseFields;
  if (!Array.isArray(transform)) {
    err('transform', '"transform" must be an array of transform steps.');
    return baseFields;
  }
  const ctx = makeTransformContext(baseFields, err, warn);
  transform.forEach((step, index) => validateStep(`transform[${index}]`, step, ctx));
  return ctx.columns();
}

type Step = Record<string, unknown>;

/** State shared while walking transform steps in pipeline order. */
interface TransformContext {
  columns(): ReadonlySet<string> | null;
  /** Check that a column exists at this step. */
  input(path: string, field: unknown): void;
  /** Check a list of columns; an absent optional list is fine. */
  inputs(path: string, fields: unknown, required?: boolean): void;
  /** Record a column this step writes. */
  output(path: string, name: unknown, fallback?: string): void;
  /** Forget every column except these: the step replaces the rows. */
  keepOnly(names: unknown): void;
  forgetColumns(): void;
  err: Reporter;
  warn: Reporter;
}

function makeTransformContext(baseFields: ReadonlySet<string> | null, err: Reporter, warn: Reporter): TransformContext {
  let available = baseFields && new Set(baseFields);
  const ctx: TransformContext = {
    err,
    warn,
    columns: () => available,
    input(path, field) {
      if (typeof field !== 'string' || field === '') err(path, 'Field reference must be a non-empty string.');
      else if (available && !available.has(field)) warn(path, `Field "${field}" was not found in the data at this step.`, fieldRepair(field, available));
    },
    inputs(path, fields, required = false) {
      if (fields === undefined && !required) return;
      const name = path.slice(path.lastIndexOf('.') + 1);
      if (!Array.isArray(fields) || (required && fields.length === 0)) err(path, `"${name}" must be ${required ? 'a non-empty' : 'an'} array of field names.`);
      else fields.forEach((field, i) => ctx.input(`${path}[${i}]`, field));
    },
    output(path, name, fallback) {
      if (typeof name === 'string' && name !== '') available?.add(name);
      else {
        err(path, '"as" must be a non-empty output field name.', fallback && name === undefined ? { fix: [{ op: 'add', path: toPointer(path), value: fallback }] } : {});
      }
    },
    keepOnly(names) {
      if (available) available = new Set((Array.isArray(names) ? names : []).filter((name): name is string => typeof name === 'string'));
    },
    forgetColumns() {
      available = null;
    },
  };
  return ctx;
}

function validateStep(p: string, step: unknown, ctx: TransformContext): void {
  if (!isObject(step)) {
    ctx.err(p, 'Each transform step must be an object.');
    return;
  }
  const kind = transformKind(step);
  if (!kind) {
    ctx.err(p, `Unknown transform. Expected one of: ${TRANSFORM_KINDS.join(', ')}.`);
    return;
  }
  // `sort` is also an option of `window`, so it only counts as an operator alone.
  const present = TRANSFORM_KINDS.filter((name) => name in step && (name !== 'sort' || kind === 'sort'));
  if (present.length > 1) {
    ctx.err(p, `A transform step must have exactly one operator; found: ${present.join(', ')}.`);
    return;
  }
  STEP_VALIDATORS[kind](p, step, ctx);
}

const STEP_VALIDATORS: Record<TransformKind, (p: string, step: Step, ctx: TransformContext) => void> = {
  aggregate: validateAggregateStep,
  bin: validateBinStep,
  filter: (p, step, ctx) => validateFilterPredicate(`${p}.filter`, step.filter, ctx.err, ctx.input),
  fold: validateFoldStep,
  timeUnit: validateTimeUnitStep,
  calculate: validateCalculateStep,
  sort: (p, step, ctx) => validateSort(`${p}.sort`, step.sort, ctx),
  limit: (p, step, ctx) => {
    checkCount(`${p}.limit`, step.limit, ctx.err);
    ctx.inputs(`${p}.groupby`, step.groupby);
  },
  top: validateTopStep,
  window: validateWindowStep,
  pivot: validatePivotStep,
  lookup: validateLookupStep,
  impute: validateImputeStep,
  density: validateDensityStep,
  parse: validateParseStep,
};

function checkCount(path: string, value: unknown, err: Reporter): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) err(path, `"${path.slice(path.lastIndexOf('.') + 1)}" must be a positive integer.`);
}

function checkOp(path: string, op: unknown, allowed: readonly string[], err: Reporter): void {
  if (typeof op !== 'string' || !allowed.includes(op)) err(path, `Expected "op" to be one of: ${allowed.join(', ')}.`, enumRepair(path, op, allowed));
}

function validateSort(path: string, sort: unknown, ctx: TransformContext): void {
  const keys = Array.isArray(sort) ? sort : [sort];
  keys.forEach((key, i) => {
    const at = Array.isArray(sort) ? `${path}[${i}]` : path;
    if (isObject(key)) ctx.input(`${at}.field`, key.field);
    else ctx.err(at, 'A sort key must be an object { field, order? }.');
  });
}

function validateAggregateStep(p: string, step: Step, ctx: TransformContext): void {
  const aggs = step.aggregate;
  ctx.inputs(`${p}.groupby`, step.groupby);
  const outputs: [string, Step][] = [];
  if (!Array.isArray(aggs) || aggs.length === 0) {
    ctx.err(`${p}.aggregate`, '"aggregate" must be a non-empty array of { op, field?, as }.');
  } else {
    aggs.forEach((agg, j) => {
      const ap = `${p}.aggregate[${j}]`;
      if (!isObject(agg)) {
        ctx.err(ap, 'Each aggregate must be an object { op, field?, as }.');
        return;
      }
      checkOp(`${ap}.op`, agg.op, AGG_OPS, ctx.err);
      if (agg.field !== undefined) ctx.input(`${ap}.field`, agg.field);
      else if (agg.op !== 'count') ctx.err(`${ap}.field`, `"${String(agg.op)}" requires a "field".`);
      outputs.push([`${ap}.as`, agg]);
    });
  }
  ctx.keepOnly(step.groupby);
  for (const [path, agg] of outputs) ctx.output(path, agg.as, typeof agg.field === 'string' ? agg.field : 'count');
}

function validateBinStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.input(`${p}.bin`, step.bin);
  const as = step.as;
  if (Array.isArray(as) && as.length === 2 && as.every((x) => typeof x === 'string' && x !== '')) as.forEach((name) => ctx.output(`${p}.as`, name));
  else if (typeof as === 'string' && as !== '') ctx.output(`${p}.as`, as);
  else ctx.err(`${p}.as`, '"as" must be an output field name or a [start, end] pair of names.');
  validateBinParams(p, step, ctx.err);
}

/** An optional pair of output names, such as fold's `[key, value]`. */
function outputPair(p: string, step: Step, defaults: readonly [string, string], ctx: TransformContext): void {
  const as = step.as ?? defaults;
  if (Array.isArray(as) && as.length === 2 && as.every((x) => typeof x === 'string' && x !== '')) as.forEach((name) => ctx.output(`${p}.as`, name));
  else ctx.err(`${p}.as`, `"as" must be a [${defaults.join(', ')}] pair of names.`);
}

function validateFoldStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.inputs(`${p}.fold`, step.fold, true);
  outputPair(p, step, ['key', 'value'], ctx);
}

function validateTimeUnitStep(p: string, step: Step, ctx: TransformContext): void {
  if (typeof step.timeUnit !== 'string' || !TIME_UNITS.includes(step.timeUnit)) {
    ctx.err(`${p}.timeUnit`, `Expected "timeUnit" to be one of: ${TIME_UNITS.join(', ')}.`, enumRepair(`${p}.timeUnit`, step.timeUnit, TIME_UNITS));
  }
  ctx.input(`${p}.field`, step.field);
  ctx.output(`${p}.as`, step.as, typeof step.timeUnit === 'string' ? step.timeUnit : undefined);
}

function validateCalculateStep(p: string, step: Step, ctx: TransformContext): void {
  if (typeof step.calculate !== 'string' || step.calculate.trim() === '') {
    ctx.err(`${p}.calculate`, '"calculate" must be a non-empty expression string.');
  } else {
    const syntax = checkExpression(step.calculate);
    if (syntax) {
      const at = syntax.pos === undefined ? '' : ` (at offset ${syntax.pos})`;
      ctx.err(`${p}.calculate`, `Invalid expression${at}: ${syntax.message}`);
    } else expressionFields(step.calculate).forEach((field) => ctx.input(`${p}.calculate`, field));
  }
  ctx.output(`${p}.as`, step.as);
}

function validateTopStep(p: string, step: Step, ctx: TransformContext): void {
  checkCount(`${p}.top`, step.top, ctx.err);
  ctx.input(`${p}.field`, step.field);
  if (step.op !== undefined) checkOp(`${p}.op`, step.op, AGG_OPS, ctx.err);
  if (step.by !== undefined) ctx.input(`${p}.by`, step.by);
  else if (step.op !== undefined && step.op !== 'count') ctx.err(`${p}.by`, `"${String(step.op)}" needs a "by" column to rank on.`);
  if (step.by !== undefined && step.by === step.field) ctx.err(`${p}.by`, '"by" must differ from "field"; leave it out to rank by the number of rows.');
  ctx.inputs(`${p}.groupby`, step.groupby);
  ctx.keepOnly([...(Array.isArray(step.groupby) ? step.groupby : []), step.field, step.by ?? 'count']);
}

function validateWindowStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.inputs(`${p}.groupby`, step.groupby);
  if (step.sort !== undefined) validateSort(`${p}.sort`, step.sort, ctx);
  if (!Array.isArray(step.window) || step.window.length === 0) {
    ctx.err(`${p}.window`, '"window" must be a non-empty array of { op, field?, as }.');
    return;
  }
  step.window.forEach((op, i) => validateWindowOp(`${p}.window[${i}]`, op, step.sort !== undefined, ctx));
}

function validateWindowOp(p: string, op: unknown, sorted: boolean, ctx: TransformContext): void {
  if (!isObject(op)) {
    ctx.err(p, 'Each window entry must be an object { op, field?, as }.');
    return;
  }
  checkOp(`${p}.op`, op.op, WINDOW_OPS, ctx.err);
  const ranks = op.op === 'rank' || op.op === 'denseRank';
  if (op.field !== undefined) ctx.input(`${p}.field`, op.field);
  else if (ranks && !sorted) ctx.err(`${p}.field`, `"${String(op.op)}" needs a "field" to rank, or a "sort" on the window.`);
  else if (!ranks && op.op !== 'rowNumber') ctx.err(`${p}.field`, `"${String(op.op)}" requires a "field".`);
  const frame = op.frame;
  const wholeFrom = (value: unknown, min: number): boolean => typeof value === 'number' && Number.isInteger(value) && value >= min;
  if (frame === undefined ? op.op === 'movingAverage' : !(Array.isArray(frame) ? frame.length === 2 && frame.every((n) => wholeFrom(n, 0)) : wholeFrom(frame, 1))) {
    ctx.err(`${p}.frame`, '"movingAverage" needs a "frame": the number of trailing rows (such as 7), or [rows before, rows after].');
  }
  if (op.offset !== undefined) checkCount(`${p}.offset`, op.offset, ctx.err);
  ctx.output(`${p}.as`, op.as);
}

function validatePivotStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.input(`${p}.pivot`, step.pivot);
  ctx.input(`${p}.value`, step.value);
  ctx.inputs(`${p}.groupby`, step.groupby, true);
  if (step.op !== undefined) checkOp(`${p}.op`, step.op, AGG_OPS, ctx.err);
  ctx.forgetColumns();
}

function validateLookupStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.input(`${p}.lookup`, step.lookup);
  const from = step.from;
  if (!isObject(from) || !Array.isArray(from.data) || !from.data.every(isObject)) {
    ctx.err(`${p}.from`, '"from" must be an object { data, key, fields } whose "data" is an array of records.');
    return;
  }
  const joined = makeTransformContext(new Set(from.data.flatMap((row) => Object.keys(row))), ctx.err, () => undefined);
  if (typeof from.key !== 'string' || from.key === '') ctx.err(`${p}.from.key`, '"key" must name the column of "from.data" to match.');
  else if (from.data.length && !joined.columns()!.has(from.key)) ctx.err(`${p}.from.key`, `"${from.key}" is not a column of "from.data".`, fieldRepair(from.key, joined.columns()));
  joined.inputs(`${p}.from.fields`, from.fields, true);
  const fields = Array.isArray(from.fields) ? from.fields : [];
  if (step.as !== undefined && (!Array.isArray(step.as) || step.as.length !== fields.length)) {
    ctx.err(`${p}.as`, '"as" must list one output name for each of "from.fields".');
  } else (Array.isArray(step.as) ? step.as : fields).forEach((name, i) => ctx.output(`${p}.as[${i}]`, name));
}

function validateImputeStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.input(`${p}.impute`, step.impute);
  ctx.input(`${p}.key`, step.key);
  ctx.inputs(`${p}.groupby`, step.groupby);
  // Filling with zero claims an observation, so the caller has to say so.
  if (step.value === undefined && (step.method === undefined || step.method === 'value')) {
    ctx.err(`${p}.value`, 'Say what to fill gaps with: a "value" (such as 0), or a "method" ("previous", "linear" or "mean").', { requiresDecision: true });
  }
}

function validateDensityStep(p: string, step: Step, ctx: TransformContext): void {
  ctx.input(`${p}.density`, step.density);
  ctx.inputs(`${p}.groupby`, step.groupby);
  if (step.bandwidth !== undefined && !(typeof step.bandwidth === 'number' && step.bandwidth > 0 && Number.isFinite(step.bandwidth))) {
    ctx.err(`${p}.bandwidth`, '"bandwidth" must be a finite positive number.');
  }
  if (step.steps !== undefined && !(typeof step.steps === 'number' && Number.isInteger(step.steps) && step.steps >= 2)) {
    ctx.err(`${p}.steps`, '"steps" must be an integer of at least 2.');
  }
  validateBinParams(p, { extent: step.extent }, ctx.err);
  ctx.keepOnly(step.groupby);
  outputPair(p, step, ['value', 'density'], ctx);
}

function validateParseStep(p: string, step: Step, ctx: TransformContext): void {
  if (!isObject(step.parse) || Object.keys(step.parse).length === 0) {
    ctx.err(`${p}.parse`, `"parse" must say how to read each column, as in { "price": "number" }. Expected one of: ${PARSE_KINDS.join(', ')}.`);
    return;
  }
  const available = ctx.columns();
  for (const [field, kind] of Object.entries(step.parse)) {
    const path = `${p}.parse.${field}`;
    const pointer = (name: string): string => `${toPointer(p)}/parse/${pointerSegment(name)}`;
    if (available && !available.has(field)) {
      const candidates = suggestions(field, [...available]);
      const column = closest(field, [...available]);
      ctx.warn(path, `Column "${field}" was not found in the data at this step.`, {
        ...(candidates.length ? { suggestion: { kind: 'property', candidates } } : {}),
        ...(column ? { fixLevel: 'data', fix: [{ op: 'add', path: pointer(column), value: kind }, { op: 'remove', path: pointer(field) }] } : {}),
      });
    }
    if ((PARSE_KINDS as readonly unknown[]).includes(kind)) continue;
    const { fix, ...repair } = enumRepair(path, kind, PARSE_KINDS);
    ctx.err(path, `Expected "${field}" to be read as one of: ${PARSE_KINDS.join(', ')}.`, { ...repair, ...(fix ? { fix: [{ ...fix[0], path: pointer(field) }] } : {}) });
  }
}

/** Validate a FilterPredicate tree (and/or/not + leaf comparisons); `input` looks up the columns it tests. */
export function validateFilterPredicate(path: string, pred: unknown, err: Reporter, input: TransformContext['input']): void {
  if (!isObject(pred)) {
    err(path, 'A filter predicate must be an object.');
    return;
  }
  if ('and' in pred || 'or' in pred) {
    validateBooleanPredicate(path, pred, err, input);
    return;
  }
  if ('not' in pred) {
    validateFilterPredicate(`${path}.not`, pred.not, err, input);
    return;
  }
  validateFilterLeaf(path, pred, err, input);
}

function validateBooleanPredicate(path: string, pred: Step, err: Reporter, input: TransformContext['input']): void {
  const key = 'and' in pred ? 'and' : 'or';
  const arr = pred[key];
  if (!Array.isArray(arr) || arr.length === 0) err(`${path}.${key}`, `"${key}" must be a non-empty array of predicates.`);
  else arr.forEach((clause, i) => validateFilterPredicate(`${path}.${key}[${i}]`, clause, err, input));
}

function validateFilterLeaf(path: string, pred: Step, err: Reporter, input: TransformContext['input']): void {
  if (typeof pred.field !== 'string' || pred.field === '') {
    err(`${path}.field`, 'A filter predicate needs a non-empty "field" (or use and/or/not).');
    return;
  }
  input(`${path}.field`, pred.field);
  const ops = ['equals', 'ne', 'oneOf', 'range', 'contains', 'gt', 'gte', 'lt', 'lte', 'valid'];
  const present = ops.filter((op) => op in pred);
  if (present.length === 0) err(path, `A filter on "${pred.field}" needs one of: ${ops.join(', ')}.`);
  // Runtime predicates choose the first comparison form; multiple comparison
  // operators in a single leaf are ambiguous, so require `range` or explicit
  // boolean composition instead of silently ignoring the rest.
  else if (present.length > 1) err(path, `A filter leaf on "${pred.field}" must use exactly one comparison operator; found: ${present.join(', ')}. Use "range" or wrap separate comparisons in "and".`);
  if ('oneOf' in pred && !Array.isArray(pred.oneOf)) err(`${path}.oneOf`, '"oneOf" must be an array of values.');
  if ('range' in pred && (!Array.isArray(pred.range) || pred.range.length !== 2)) err(`${path}.range`, '"range" must be a [min, max] pair.');
}
