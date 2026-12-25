/**
 * Safe `calculate` expression engine — public surface.
 *
 * `compileExpression(src)` parses once and returns a pure `(row) => value`
 * function used by the calculate transform. No `eval`/`Function` is ever used;
 * see {@link evaluate} for the sandbox guarantees.
 */

import type { Datum } from '../../../types';
import { ExpressionError } from './error';
import { parse, MAX_EXPRESSION_DEPTH, type Node } from './parse';
import { evaluate, FUNCTION_NAMES } from './evaluate';
import { DATE_UNITS, dateUnit } from './dates';
import { closest } from '../../suggest';

export { ExpressionError } from './error';
export { parse, MAX_EXPRESSION_LENGTH, MAX_EXPRESSION_DEPTH, type Node } from './parse';
export { evaluate, FUNCTION_NAMES } from './evaluate';

const ARITY: Record<string, { min: number; max?: number }> = {
  abs: { min: 1, max: 1 },
  round: { min: 1, max: 2 },
  floor: { min: 1, max: 1 },
  ceil: { min: 1, max: 1 },
  trunc: { min: 1, max: 1 },
  sign: { min: 1, max: 1 },
  sqrt: { min: 1, max: 1 },
  exp: { min: 1, max: 1 },
  log: { min: 1, max: 1 },
  log10: { min: 1, max: 1 },
  log2: { min: 1, max: 1 },
  pow: { min: 2, max: 2 },
  min: { min: 1 },
  max: { min: 1 },
  number: { min: 1, max: 1 },
  isFinite: { min: 1, max: 1 },
  isNaN: { min: 1, max: 1 },
  str: { min: 1, max: 1 },
  lower: { min: 1, max: 1 },
  upper: { min: 1, max: 1 },
  trim: { min: 1, max: 1 },
  length: { min: 1, max: 1 },
  substring: { min: 2, max: 3 },
  replace: { min: 3, max: 3 },
  contains: { min: 2, max: 2 },
  startsWith: { min: 2, max: 2 },
  endsWith: { min: 2, max: 2 },
  concat: { min: 0 },
  coalesce: { min: 1 },
  if: { min: 3, max: 3 },
  year: { min: 1, max: 1 },
  month: { min: 1, max: 1 },
  day: { min: 1, max: 1 },
  hours: { min: 1, max: 1 },
  minutes: { min: 1, max: 1 },
  quarter: { min: 1, max: 1 },
  weekday: { min: 1, max: 1 },
  dateDiff: { min: 2, max: 3 },
  dateAdd: { min: 2, max: 3 },
  format: { min: 2, max: 2 },
};

/** Parse `src` once; returns a reusable, pure evaluator over a row. */
export function compileExpression(src: string): (row: Datum) => unknown {
  const ast = parse(src);
  validateAst(ast);
  return (row: Datum) => evaluate(ast, row);
}

/**
 * Validate an expression's syntax without evaluating it. Returns an error message
 * (and source offset) when the expression cannot be parsed, else `null`.
 */
export function checkExpression(src: string): { message: string; pos: number | undefined } | null {
  try {
    validateAst(parse(src));
    return null;
  } catch (e) {
    if (e instanceof ExpressionError) return { message: e.message, pos: e.pos };
    if (e instanceof RangeError) return { message: 'Expression is too deeply nested.', pos: undefined };
    return { message: 'Expression could not be parsed.', pos: undefined };
  }
}

/** Columns a syntactically valid expression reads, by their top-level name. */
export function expressionFields(src: string): string[] {
  const fields = new Set<string>();
  const visit = (node: Node): void => {
    switch (node.type) {
      case 'field':
        fields.add(node.name);
        break;
      case 'member':
        if (node.obj.type !== 'datum') visit(node.obj);
        else if (node.prop.type === 'str') fields.add(node.prop.value);
        if (node.computed) visit(node.prop);
        break;
      case 'unary':
        visit(node.arg);
        break;
      case 'binary':
      case 'logical':
        visit(node.left);
        visit(node.right);
        break;
      case 'ternary':
        [node.test, node.then, node.alt].forEach(visit);
        break;
      case 'call':
        node.args.forEach(visit);
        break;
    }
  };
  visit(parse(src));
  return [...fields];
}

function validateAst(node: Node, depth = 0): void {
  if (depth > MAX_EXPRESSION_DEPTH) {
    throw new ExpressionError(`Expression nesting exceeds ${MAX_EXPRESSION_DEPTH} levels.`);
  }
  switch (node.type) {
    case 'call': {
      const arity = ARITY[node.callee];
      if (!arity) {
        const suggestion = closest(node.callee, FUNCTION_NAMES);
        throw new ExpressionError(
          `Unknown function "${node.callee}".${suggestion ? ` Did you mean "${suggestion}"?` : ''}`,
        );
      }
      if (node.args.length < arity.min || (arity.max !== undefined && node.args.length > arity.max)) {
        const expected = arity.max === undefined ? `${arity.min}+` : arity.min === arity.max ? `${arity.min}` : `${arity.min}-${arity.max}`;
        throw new ExpressionError(`Function "${node.callee}" expects ${expected} argument(s), got ${node.args.length}.`);
      }
      const unit = node.callee === 'dateDiff' || node.callee === 'dateAdd' ? node.args[2] : undefined;
      if (unit?.type === 'str' && !dateUnit(unit.value)) {
        throw new ExpressionError(`Unknown date unit "${unit.value}". Use one of: ${DATE_UNITS.join(', ')}.`);
      }
      node.args.forEach((arg) => validateAst(arg, depth + 1));
      return;
    }
    case 'unary':
      validateAst(node.arg, depth + 1);
      return;
    case 'binary':
    case 'logical':
      validateAst(node.left, depth + 1);
      validateAst(node.right, depth + 1);
      return;
    case 'ternary':
      validateAst(node.test, depth + 1);
      validateAst(node.then, depth + 1);
      validateAst(node.alt, depth + 1);
      return;
    case 'member':
      validateAst(node.obj, depth + 1);
      validateAst(node.prop, depth + 1);
      return;
  }
}
