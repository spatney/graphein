/**
 * Reader for the generated property table (`shape.generated.ts`): which
 * properties each object of a spec has, and what they accept.
 */

import { SPEC_SHAPE } from './shape.generated';

export interface PropertyShape {
  /** Accepted types; see {@link typeOptions}. */
  token: string;
  required: boolean;
}

export type ObjectShape = ReadonlyMap<string, PropertyShape>;

let lines: Map<string, string> | undefined;
const shapes = new Map<string, ObjectShape>();

function lineOf(name: string): string | undefined {
  lines ??= new Map(SPEC_SHAPE.split('\n').map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]));
  return lines.get(name);
}

/** The properties of a named object: a chart `type`, `"<type>.encoding"`, or a spec type such as `AxisConfig`. */
export function objectShape(name: string): ObjectShape | undefined {
  const known = shapes.get(name);
  const line = known ? undefined : lineOf(name);
  if (line === undefined) return known;
  const shape = new Map<string, PropertyShape>();
  for (const part of line.split(' ')) {
    if (part[0] === '<') {
      for (const [key, property] of objectShape(part.slice(1)) ?? []) shape.set(key, property);
      continue;
    }
    const colon = part.lastIndexOf(':');
    for (const key of part.slice(colon + 1).split(',')) {
      const required = key.endsWith('!');
      shape.set(required ? key.slice(0, -1) : key, { token: part.slice(0, colon), required });
    }
  }
  shapes.set(name, shape);
  return shape;
}

/**
 * The members of a type: `s` string, `n` number, `b` boolean, `d` date, `0`
 * null, `*` anything, `=a/b` allowed values, `[t]` or `[t]2` arrays, `{s}` a map of
 * strings, or an object name for {@link objectShape}. Named unions are expanded.
 */
export function typeOptions(token: string): string[] {
  const members = token.match(/(?:\[[^\]]*\]\d*|[^|])+/g) ?? [];
  return members.flatMap((member) => (member[0] === '@' ? typeOptions(lineOf(member)!) : [member]));
}

/** The literal values among a type's members. */
export function literalValues(options: readonly string[]): string[] {
  return options.filter((option) => option[0] === '=').flatMap((option) => option.slice(1).split('/'));
}

/** Allowed values of one property, e.g. `allowedValues('AggregateOp', 'op')`. */
export function allowedValues(objectName: string, property: string): readonly string[] {
  return literalValues(typeOptions(objectShape(objectName)!.get(property)!.token));
}
