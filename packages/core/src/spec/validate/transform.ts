import { TIME_UNITS, TRANSFORM_KINDS, checkExpression } from '../transform';
import { AGG_OPS, enumRepair, fieldRepair, isObject, type Reporter } from './common';
import { validateBinParams } from './fieldDef';

/**
 * Validate a declarative `transform` pipeline. Returns the set of output column
 * names the pipeline produces, so the caller can treat them as available fields
 * downstream. Input fields are checked against a running set (original columns +
 * prior steps' outputs); unknown inputs warn rather than error, mirroring the
 * lenient field-existence checks elsewhere.
 */
export function validateTransform(transform: unknown, baseFields: Set<string> | null, err: Reporter, warn: Reporter): Set<string> {
  const outputs = new Set<string>();
  if (transform === undefined) return outputs;
  if (!Array.isArray(transform)) {
    err('transform', '"transform" must be an array of transform steps.');
    return outputs;
  }
  const ctx = makeTransformContext(baseFields, outputs, err, warn);
  transform.forEach((step, index) => validateStep(`transform[${index}]`, step, ctx));
  return outputs;
}

/** State shared while walking transform steps in pipeline order. */
interface TransformContext {
  available: Set<string> | null;
  checkInput(path: string, field: unknown): void;
  addOutput(name: unknown): void;
  err: Reporter;
}

function makeTransformContext(baseFields: Set<string> | null, outputs: Set<string>, err: Reporter, warn: Reporter): TransformContext {
  const available = baseFields ? new Set(baseFields) : null;
  return {
    available,
    err,
    checkInput(path, field) {
      if (typeof field !== 'string' || field === '') {
        err(path, 'Field reference must be a non-empty string.');
        return;
      }
      if (available && !available.has(field)) warn(path, `Field "${field}" was not found in the data at this step.`, fieldRepair(field, available));
    },
    addOutput(name) {
      if (typeof name === 'string' && name !== '') {
        outputs.add(name);
        available?.add(name);
      }
    },
  };
}

function validateStep(p: string, step: unknown, ctx: TransformContext): void {
  if (!isObject(step)) {
    ctx.err(p, 'Each transform step must be an object.');
    return;
  }
  const present = TRANSFORM_KINDS.filter((kind) => kind in step);
  if (present.length === 0) {
    ctx.err(p, `Unknown transform. Expected one of: ${TRANSFORM_KINDS.join(', ')}.`);
    return;
  }
  if (present.length > 1) {
    ctx.err(p, `A transform step must have exactly one operator; found: ${present.join(', ')}.`);
    return;
  }
  const kind = present[0];
  // Transform steps are discriminated by their single operator key; dispatching
  // here keeps per-step validation focused without changing paths/messages.
  if (kind === 'aggregate') validateAggregateStep(p, step, ctx);
  else if (kind === 'bin') validateBinStep(p, step, ctx);
  else if (kind === 'filter') validateFilterPredicate(`${p}.filter`, step.filter, ctx.err);
  else if (kind === 'fold') validateFoldStep(p, step, ctx);
  else if (kind === 'timeUnit') validateTimeUnitStep(p, step, ctx);
  else validateCalculateStep(p, step, ctx);
}

function validateAggregateStep(p: string, step: Record<string, unknown>, ctx: TransformContext): void {
  const aggs = step.aggregate;
  if (!Array.isArray(aggs) || aggs.length === 0) {
    ctx.err(`${p}.aggregate`, '"aggregate" must be a non-empty array of { op, field?, as }.');
  } else {
    aggs.forEach((agg, j) => validateAggregateOp(`${p}.aggregate[${j}]`, agg, ctx));
  }
  if (step.groupby !== undefined) {
    if (!Array.isArray(step.groupby)) ctx.err(`${p}.groupby`, '"groupby" must be an array of field names.');
    else step.groupby.forEach((field, j) => { ctx.checkInput(`${p}.groupby[${j}]`, field); ctx.addOutput(field); });
  }
}

function validateAggregateOp(ap: string, agg: unknown, ctx: TransformContext): void {
  if (!isObject(agg)) {
    ctx.err(ap, 'Each aggregate must be an object { op, field?, as }.');
    return;
  }
  if (typeof agg.op !== 'string' || !AGG_OPS.includes(agg.op)) ctx.err(`${ap}.op`, `Expected "op" to be one of: ${AGG_OPS.join(', ')}.`, enumRepair(`${ap}.op`, agg.op, AGG_OPS));
  if (agg.op !== 'count' && agg.field === undefined) ctx.err(`${ap}.field`, `"${String(agg.op)}" requires a "field".`);
  if (agg.field !== undefined) ctx.checkInput(`${ap}.field`, agg.field);
  if (typeof agg.as !== 'string' || agg.as === '') ctx.err(`${ap}.as`, '"as" must be a non-empty output field name.');
  else ctx.addOutput(agg.as);
}

function validateBinStep(p: string, step: Record<string, unknown>, ctx: TransformContext): void {
  ctx.checkInput(`${p}.bin`, step.bin);
  const as = step.as;
  if (typeof as === 'string' && as !== '') ctx.addOutput(as);
  else if (Array.isArray(as) && as.length === 2 && as.every((x) => typeof x === 'string' && x !== '')) {
    ctx.addOutput(as[0]);
    ctx.addOutput(as[1]);
  } else {
    ctx.err(`${p}.as`, '"as" must be an output field name or a [start, end] pair of names.');
  }
  validateBinParams(p, step, ctx.err);
}

function validateFoldStep(p: string, step: Record<string, unknown>, ctx: TransformContext): void {
  if (!Array.isArray(step.fold) || step.fold.length === 0 || step.fold.some((x) => typeof x !== 'string' || x === '')) {
    ctx.err(`${p}.fold`, '"fold" must be a non-empty array of field names.');
  } else {
    step.fold.forEach((field, j) => ctx.checkInput(`${p}.fold[${j}]`, field));
  }
  const as = step.as;
  if (as === undefined) {
    ctx.addOutput('key');
    ctx.addOutput('value');
  } else if (Array.isArray(as) && as.length === 2 && as.every((x) => typeof x === 'string' && x !== '')) {
    ctx.addOutput(as[0]);
    ctx.addOutput(as[1]);
  } else ctx.err(`${p}.as`, '"as" must be a [key, value] pair of names.');
}

function validateTimeUnitStep(p: string, step: Record<string, unknown>, ctx: TransformContext): void {
  if (typeof step.timeUnit !== 'string' || !(TIME_UNITS as readonly string[]).includes(step.timeUnit)) {
    ctx.err(`${p}.timeUnit`, `Expected "timeUnit" to be one of: ${TIME_UNITS.join(', ')}.`, enumRepair(`${p}.timeUnit`, step.timeUnit, TIME_UNITS));
  }
  ctx.checkInput(`${p}.field`, step.field);
  if (typeof step.as !== 'string' || step.as === '') ctx.err(`${p}.as`, '"as" must be a non-empty output field name.');
  else ctx.addOutput(step.as);
}

function validateCalculateStep(p: string, step: Record<string, unknown>, ctx: TransformContext): void {
  if (typeof step.calculate !== 'string' || step.calculate.trim() === '') {
    ctx.err(`${p}.calculate`, '"calculate" must be a non-empty expression string.');
  } else {
    const syntax = checkExpression(step.calculate);
    if (syntax) {
      const at = syntax.pos === undefined ? '' : ` (at offset ${syntax.pos})`;
      ctx.err(`${p}.calculate`, `Invalid expression${at}: ${syntax.message}`);
    }
  }
  if (typeof step.as !== 'string' || step.as === '') ctx.err(`${p}.as`, '"as" must be a non-empty output field name.');
  else ctx.addOutput(step.as);
}

/** Validate a FilterPredicate tree (and/or/not + leaf comparisons). */
export function validateFilterPredicate(path: string, pred: unknown, err: Reporter): void {
  if (!isObject(pred)) {
    err(path, 'A filter predicate must be an object.');
    return;
  }
  if ('and' in pred || 'or' in pred) {
    validateBooleanPredicate(path, pred, err);
    return;
  }
  if ('not' in pred) {
    validateFilterPredicate(`${path}.not`, pred.not, err);
    return;
  }
  validateFilterLeaf(path, pred, err);
}

function validateBooleanPredicate(path: string, pred: Record<string, unknown>, err: Reporter): void {
  const key = 'and' in pred ? 'and' : 'or';
  const arr = pred[key];
  if (!Array.isArray(arr) || arr.length === 0) err(`${path}.${key}`, `"${key}" must be a non-empty array of predicates.`);
  else arr.forEach((clause, i) => validateFilterPredicate(`${path}.${key}[${i}]`, clause, err));
}

function validateFilterLeaf(path: string, pred: Record<string, unknown>, err: Reporter): void {
  if (typeof pred.field !== 'string' || pred.field === '') {
    err(`${path}.field`, 'A filter predicate needs a non-empty "field" (or use and/or/not).');
    return;
  }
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
