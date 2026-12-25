import { isBrushable, isSelectable } from '../selectionFields';
import { isObject, type FieldChecker, type Reporter } from './common';

const SELECTION_KINDS = ['point', 'set', 'range', 'text'];

/**
 * Validate the cross-visual interaction surface shared by every spec: the
 * `params` a visual publishes, and the `highlight` / `filter` it consumes. Shape
 * checks only — `highlight`/`filter` often reference params defined on *other*
 * visuals (cross-highlight/cross-filter), so an unknown param name is not an
 * error here. A literal filter names a column of this visual, which
 * `checkField` looks up.
 */
export function validateInteraction(spec: Record<string, unknown>, err: Reporter, warn: Reporter, checkField?: FieldChecker): void {
  validateParams(spec, err, warn);
  validateHighlight(spec.highlight, err, warn);
  validateFilterClauses(spec.filter, err, warn, checkField);
}

function validateParams(spec: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  const { params } = spec;
  if (params === undefined) return;
  if (!Array.isArray(params)) {
    err('params', '"params" must be an array of selection definitions.');
    return;
  }
  const seen = new Set<string>();
  params.forEach((p, i) => {
    if (!isObject(p)) {
      err(`params[${i}]`, 'Each param must be an object { name, select }.');
      return;
    }
    validateParamName(p, i, seen, err);
    validateParamSelect(p, i, err);
    if (isObject(p.select) && p.select.type === 'interval') warnWithoutBrush(spec, `params[${i}].select.type`, warn);
    if (p.value !== undefined && p.value !== null) validateSelectionValue(`params[${i}].value`, p.value, err);
  });
}

/** An `interval` needs a chart to drag across. A page's own params aren't drawn by a chart. */
function warnWithoutBrush({ type, facet }: Record<string, unknown>, path: string, warn: Reporter): void {
  const visual = { type, facet } as Parameters<typeof isBrushable>[0];
  if (type === 'dashboard' || !isSelectable(visual) || isBrushable(visual)) return;
  warn(path, `Dragging to select a range is not available on ${facet ? 'a chart with "facet"' : `a "${String(type)}"`}; a click selects a mark there, as with "point".`);
}

function validateParamName(p: Record<string, unknown>, i: number, seen: Set<string>, err: Reporter): void {
  if (typeof p.name !== 'string' || p.name === '') err(`params[${i}].name`, 'A param needs a non-empty "name".');
  else if (seen.has(p.name)) err(`params[${i}].name`, `Duplicate param name "${p.name}".`);
  else seen.add(p.name);
}

function validateParamSelect(p: Record<string, unknown>, i: number, err: Reporter): void {
  const select = p.select;
  const path = `params[${i}].select`;
  if (!isObject(select)) {
    err(path, 'A param needs a "select" with a "type".');
    return;
  }
  if (select.type === undefined) err(`${path}.type`, 'Expected "point" or "interval".');
  validateFieldList(`${path}.fields`, select.fields, err);
}

/** An optional list of column names. */
export function validateFieldList(path: string, fields: unknown, err: Reporter): void {
  if (fields === undefined) return;
  if (!Array.isArray(fields) || fields.some((field) => typeof field !== 'string' || field === '')) {
    err(path, `"${path.split('.').pop()}" must be an array of field names.`);
  }
}

function validateHighlight(highlight: unknown, err: Reporter, warn: Reporter): void {
  if (highlight === undefined) return;
  const configs = Array.isArray(highlight) ? highlight : [highlight];
  if (Array.isArray(highlight) && highlight.length === 0) warn('highlight', '"highlight" is an empty array — nothing will be emphasized.');
  configs.forEach((cfg, i) => {
    const path = Array.isArray(highlight) ? `highlight[${i}]` : 'highlight';
    if (!isObject(cfg) || typeof cfg.param !== 'string' || cfg.param === '') err(path, '"highlight" must be an object { param } (or an array of them).');
  });
}

function validateFilterClauses(filter: unknown, err: Reporter, warn: Reporter, checkField?: FieldChecker): void {
  if (filter === undefined) return;
  if (!Array.isArray(filter)) {
    err('filter', '"filter" must be an array of clauses (a { param } or a predicate).');
    return;
  }
  filter.forEach((clause, i) => validateFilterClause(`filter[${i}]`, clause, err, warn, checkField));
}

function validateFilterClause(path: string, clause: unknown, err: Reporter, warn: Reporter, checkField?: FieldChecker): void {
  if (!isObject(clause)) {
    err(path, 'Each filter clause must be an object.');
    return;
  }
  if (typeof clause.param === 'string') {
    if (clause.param === '') err(`${path}.param`, 'Param reference must be non-empty.');
    return;
  }
  if (typeof clause.field !== 'string' || clause.field === '') err(`${path}.field`, 'A literal filter clause needs a "field".');
  else checkField?.(`${path}.field`, clause.field);
  const forms = ['equals', 'oneOf', 'range', 'contains'].filter((k) => k in clause);
  if (forms.length === 0) err(path, 'A literal clause needs one of: equals, oneOf, range, contains.');
  else if (forms.length > 1) warn(path, `Multiple predicate forms (${forms.join(', ')}); the first is used.`);
  if ('oneOf' in clause && !Array.isArray(clause.oneOf)) err(`${path}.oneOf`, '"oneOf" must be an array of values.');
  if ('range' in clause && (!Array.isArray(clause.range) || clause.range.length !== 2)) err(`${path}.range`, '"range" must be a [min, max] pair.');
  if ('contains' in clause && typeof clause.contains !== 'string') err(`${path}.contains`, '"contains" must be a string.');
}

/** Validate a resolved selection value object (initial param values). */
function validateSelectionValue(path: string, value: unknown, err: Reporter): void {
  if (!isObject(value) || typeof value.kind !== 'string' || !SELECTION_KINDS.includes(value.kind)) {
    err(path, `Selection value "kind" must be one of: ${SELECTION_KINDS.join(', ')}.`);
    return;
  }
  if (value.kind === 'point') {
    if (!Array.isArray(value.fields)) err(`${path}.fields`, '"point" needs a "fields" array.');
    if (!Array.isArray(value.tuples)) err(`${path}.tuples`, '"point" needs a "tuples" array.');
  } else if (value.kind === 'set') {
    if (typeof value.field !== 'string') err(`${path}.field`, '"set" needs a "field".');
    if (!Array.isArray(value.values)) err(`${path}.values`, '"set" needs a "values" array.');
  } else if (value.kind === 'range') {
    if (typeof value.field !== 'string') err(`${path}.field`, '"range" needs a "field".');
  } else if (value.kind === 'text') {
    if (typeof value.field !== 'string') err(`${path}.field`, '"text" needs a "field".');
    if (typeof value.query !== 'string') err(`${path}.query`, '"text" needs a "query" string.');
  }
}
