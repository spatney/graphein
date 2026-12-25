/**
 * Vega expressions in the expression language used here, and as filter predicates
 * where they only compare columns with values. Both languages read rows through
 * `datum`, so most expressions need nothing but a few functions renamed.
 */

import { checkExpression, parse, type Node } from '../transform/expr';
import type { FilterPredicate } from '../transform/types';

/** Functions by another name, or that need a little arithmetic: `$` stands for the arguments. */
const CALLS: Record<string, string> = {
  toNumber: 'number($)', parseFloat: 'number($)', parseInt: 'trunc($)', toString: 'str($)', toDate: '$', slice: 'substring($)',
  isNumber: 'isFinite($)', isValid: '($ != null)', timeFormat: 'format($)', date: 'day($)',
  // Vega counts months and weekdays from zero, and its week starts on Sunday.
  month: '(month($) - 1)', day: '(weekday($) % 7)',
};

/** Names for the number of a month or weekday: `monthAbbrevFormat(month(datum.date))`. */
const NAMED: Record<string, string> = { monthFormat: '%B', monthAbbrevFormat: '%b', dayFormat: '%A', dayAbbrevFormat: '%a' };

/** Text as a literal of the expression language. */
export const quote = (value: string): string => `'${value.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n')}'`;

/** How an expression reads a column. */
export const columnCode = (field: string): string => (/^[a-z_]\w*(?:\.[a-z_]\w*)*$/i.test(field) ? `datum.${field}` : `datum[${quote(field)}]`);

const hasOperator = ({ type }: Node): boolean => type === 'binary' || type === 'logical' || type === 'ternary';

/** Constants an expression can name besides columns, such as the value of a slider. */
export type Constants = ReadonlyMap<string, unknown>;

class Rewriter {
  /** Whether anything had to change; otherwise the original text will do. */
  changed = false;
  constructor(private readonly constants: Constants) {}

  print(node: Node): string {
    switch (node.type) {
      case 'num':
      case 'lit':
        return String(node.value);
      case 'str':
        return quote(node.value);
      case 'datum':
        return 'datum';
      case 'field': {
        if (!this.constants.has(node.name)) return node.name;
        this.changed = true;
        const value = this.constants.get(node.name);
        return typeof value === 'string' ? quote(value) : String(value);
      }
      case 'unary':
        return node.op + this.operand(node.arg);
      case 'binary':
      case 'logical':
        return `${this.operand(node.left)} ${node.op} ${this.operand(node.right)}`;
      case 'ternary':
        return `${this.operand(node.test)} ? ${this.operand(node.then)} : ${this.operand(node.alt)}`;
      case 'member':
        return node.computed || node.prop.type !== 'str' ? `${this.print(node.obj)}[${this.print(node.prop)}]` : `${this.print(node.obj)}.${node.prop.value}`;
      case 'call':
        return this.call(node.callee, node.args);
    }
  }

  private operand(node: Node): string {
    return hasOperator(node) ? `(${this.print(node)})` : this.print(node);
  }

  private call(name: string, args: readonly Node[]): string {
    const [first] = args;
    const pattern = NAMED[name];
    if (pattern && first?.type === 'call' && first.args.length === 1) {
      this.changed = true;
      return `format(${this.print(first.args[0])}, '${pattern}')`;
    }
    if (name === 'datetime' && args.length > 1 && args.every(({ type }) => type === 'num')) {
      this.changed = true;
      const [year, month, day = 1] = args.map((arg) => Number(this.print(arg)));
      return quote(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
    const template = Object.prototype.hasOwnProperty.call(CALLS, name) ? CALLS[name] : undefined;
    if (template === undefined) return `${name}(${args.map((arg) => this.print(arg)).join(', ')})`;
    this.changed = true;
    // Outside a call of its own, an argument with operators needs its parentheses.
    return template.replace('$', () => args.map((arg) => (/\w\(\$/.test(template) ? this.print(arg) : this.operand(arg))).join(', '));
  }
}
/** Two idioms the parser has no syntax for, a range test with a list and a substring test by position. */
const plainer = (source: string): string => source
  .replace(/\binrange\(\s*([^,]+?)\s*,\s*\[\s*([^,\]]+?)\s*,\s*([^,\]]+?)\s*\]\s*\)/g, '($1 >= $2 && $1 <= $3)')
  .replace(/\bindexof\(([^()]*)\)\s*(?:>=\s*0|>\s*-1|!==?\s*-1)/g, 'contains($1)');

function parsed(source: string): Node | undefined {
  try {
    return parse(plainer(source));
  } catch {
    return undefined;
  }
}

/** `source` in the language used here; undefined when it calls something this one doesn't have. */
export function translateExpression(source: string, constants: Constants): string | undefined {
  const node = parsed(source);
  if (!node) return undefined;
  const rewriter = new Rewriter(constants);
  const printed = rewriter.print(node);
  const text = rewriter.changed ? printed : plainer(source).trim();
  return checkExpression(text) ? undefined : text;
}

/** The column that `datum.a`, `datum['a b']` or `datum.a.b` reads. */
function columnOf(node: Node): string | undefined {
  if (node.type !== 'member' || node.prop.type !== 'str') return undefined;
  const above = node.obj.type === 'datum' ? '' : columnOf(node.obj);
  return above === undefined ? undefined : above ? `${above}.${node.prop.value}` : node.prop.value;
}

const COMPARISONS: Record<string, [forwards: string, backwards: string]> = {
  '==': ['equals', 'equals'], '===': ['equals', 'equals'], '!=': ['ne', 'ne'], '!==': ['ne', 'ne'],
  '>': ['gt', 'lt'], '<': ['lt', 'gt'], '>=': ['gte', 'lte'], '<=': ['lte', 'gte'],
};

function valueOf(node: Node, constants: Constants): { value: unknown } | undefined {
  if (node.type === 'num' || node.type === 'str' || node.type === 'lit') return { value: node.value };
  if (node.type === 'unary' && node.op === '-' && node.arg.type === 'num') return { value: -node.arg.value };
  if (node.type === 'field' && constants.has(node.name)) return { value: constants.get(node.name) };
  if (node.type === 'call' && node.callee === 'datetime') return { value: new Rewriter(constants).print(node).slice(1, -1) };
  return undefined;
}

function predicateOf(node: Node, constants: Constants): FilterPredicate | undefined {
  if (node.type === 'logical') {
    const [left, right] = [predicateOf(node.left, constants), predicateOf(node.right, constants)];
    if (!left || !right) return undefined;
    const key = node.op === '&&' ? 'and' : 'or';
    // `a && b && c` nests to the left; one list reads better.
    const parts = [left, right].flatMap((part) => (key in part ? (part as Record<string, FilterPredicate[]>)[key] : [part]));
    return { [key]: parts } as unknown as FilterPredicate;
  }
  if (node.type === 'unary' && node.op === '!') {
    const inner = predicateOf(node.arg, constants);
    return inner && { not: inner };
  }
  if (node.type === 'call' && node.callee === 'isValid') {
    const field = columnOf(node.args[0]);
    return field === undefined ? undefined : { field, valid: true };
  }
  if (node.type !== 'binary' || !COMPARISONS[node.op]) return undefined;
  const backwards = columnOf(node.left) === undefined;
  const field = columnOf(backwards ? node.right : node.left);
  const other = valueOf(backwards ? node.left : node.right, constants);
  if (field === undefined || !other) return undefined;
  const operator = COMPARISONS[node.op][backwards ? 1 : 0];
  if (other.value === null) return operator === 'equals' || operator === 'ne' ? { field, valid: operator === 'ne' } : undefined;
  return { field, [operator]: other.value } as unknown as FilterPredicate;
}

/** The predicate an expression amounts to when it only compares columns with values. */
export function expressionPredicate(source: string, constants: Constants): FilterPredicate | undefined {
  const node = parsed(source);
  return node && predicateOf(node, constants);
}

/** Whether `source` divides the column `part` by the column `whole`. */
export function isShare(source: unknown, part: string, whole: string): boolean {
  const node = typeof source === 'string' ? parsed(source) : undefined;
  return node?.type === 'binary' && node.op === '/' && columnOf(node.left) === part && columnOf(node.right) === whole;
}
