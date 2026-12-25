/** Reads the spec's JSON Schema: what can stand where, what it means, and what looks misspelled. */
import source from '../../../../docs/chart-spec.schema.json';
import { valueAt, type Path } from '../lib/json';

export interface Schema {
  $ref?: string;
  /** The definition a reference led to. */
  name?: string;
  type?: string;
  const?: unknown;
  enum?: unknown[];
  format?: string;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  additionalProperties?: boolean | Schema;
}

export const root = source as unknown as Schema & { $defs: Record<string, Schema> };

const resolved = new WeakMap<Schema, Schema>();

/** Follows a reference. A description where the reference stands beats the definition's own. */
export function resolve(schema: Schema): Schema {
  if (!schema.$ref) return schema;
  let found = resolved.get(schema);
  if (!found) {
    const name = schema.$ref.slice('#/$defs/'.length);
    const target = resolve(root.$defs[name]);
    resolved.set(schema, (found = { ...target, name: target.name ?? name, description: schema.description ?? target.description }));
  }
  return found;
}

/** The plain schemas behind a choice between several. */
export function variants(schema: Schema): Schema[] {
  const whole = resolve(schema);
  return (whole.anyOf ?? whole.oneOf)?.flatMap(variants) ?? [whole];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function fits(schema: Schema, value: unknown): boolean {
  if (schema.const !== undefined) return value === schema.const;
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === 'array') return Array.isArray(value);
  if (schema.type !== 'object') return typeof value === schema.type;
  if (!isRecord(value)) return false;
  // `type: 'line'` and the like say which of several objects is meant.
  return Object.entries(schema.properties ?? {}).every(([key, property]) => {
    const { const: fixed } = resolve(property);
    return fixed === undefined || value[key] === undefined || value[key] === fixed;
  });
}

/** Which of the choices a value seems to be. All of them while there is too little to tell. */
export function choose(schemas: Schema[], value: unknown): Schema[] {
  const all = schemas.flatMap(variants);
  if (value === undefined) return all;
  const fitting = all.filter((schema) => fits(schema, value));
  if (!isRecord(value) || fitting.length < 2) return fitting;
  const known = (schema: Schema) => Object.keys(value).filter((key) => schema.properties?.[key]).length;
  const most = Math.max(...fitting.map(known));
  return fitting.filter((schema) => known(schema) === most);
}

const childOf = (schema: Schema, step: string | number): Schema | undefined =>
  typeof step === 'number' ? schema.items : (schema.properties?.[step] ?? (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined));

/** What may stand at `path`, given the rest of the document. */
export function schemasAt(document: unknown, path: Path): Schema[] {
  let schemas: Schema[] = [root];
  path.forEach((step, depth) => {
    schemas = choose(schemas, valueAt(document, path.slice(0, depth))).flatMap((schema) => childOf(schema, step) ?? []);
  });
  return schemas;
}

/** The properties the object at `path` can have. */
export function propertiesAt(document: unknown, path: Path): Map<string, { schema: Schema; required: boolean }> {
  const found = new Map<string, { schema: Schema; required: boolean }>();
  for (const schema of choose(schemasAt(document, path), valueAt(document, path) ?? {})) {
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      if (!found.has(name)) found.set(name, { schema: property, required: schema.required?.includes(name) ?? false });
    }
  }
  return found;
}

type Value = string | number | boolean;

/** The values a schema lists one by one. */
export function valuesOf(schema: Schema): Value[] {
  return [
    ...new Set(
      variants(schema).flatMap((option): Value[] => {
        if (option.const !== undefined) return [option.const as Value];
        if (option.type === 'boolean') return [true, false];
        return (option.enum as Value[] | undefined) ?? [];
      }),
    ),
  ];
}

export const descriptionOf = (schema: Schema): string => plain(resolve(schema).description ?? '');

/** Descriptions are written for TypeScript's readers. This takes out what only makes sense there. */
export const plain = (description: string): string =>
  description
    .replace(/\{@link\s+([^}|\s]+)(?:[|\s][^}]*)?\}/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    // Single line breaks are only where a comment wrapped. Blank lines and lists are meant.
    .replace(/(?<!\n)[ \t]*\n(?!\n|\s*-)[ \t]*/g, ' ')
    .trim();

const WORDS: Record<string, string> = { string: 'text', number: 'number', boolean: 'true or false', object: 'object', null: 'null' };

function wordFor(schema: Schema): string {
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' or ');
  if (schema.format === 'date-time') return 'date';
  if (schema.type === 'array') return schema.items ? `list of ${typeOf(schema.items)}` : 'list';
  return WORDS[schema.type ?? ''] ?? 'anything';
}

/** "text", "number or list of text", `"left" or "right"`. */
export function typeOf(schema: Schema): string {
  const words = [...new Set(variants(schema).map(wordFor))];
  // Sorting out thirty chart types word by word helps nobody.
  return words.length > 8 ? (resolve(schema).name ?? 'object') : words.join(' or ');
}

/* ---- Spelling ------------------------------------------------------------------------- */

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The names closest to a misspelled one, best first. */
export function nearest(word: string, names: readonly string[]): string[] {
  const wanted = word.toLowerCase();
  return names
    .map((name) => ({ name, far: distance(wanted, name.toLowerCase()) }))
    .filter(({ name, far }) => far <= Math.max(1, Math.floor(wanted.length / 3)) || (wanted.length > 3 && name.toLowerCase().startsWith(wanted)))
    .sort((a, b) => a.far - b.far)
    .slice(0, 3)
    .map(({ name }) => name);
}

export interface Misspelling {
  path: Path;
  /** Whether it is the property's name or its value. */
  what: 'name' | 'value';
  message: string;
  candidates: string[];
}

const listed = (names: readonly unknown[]) => (names.length > 10 ? '' : ` It can be ${names.map((name) => JSON.stringify(name)).join(', ')}.`);

/**
 * Names and values the schema has never heard of. Rendering ignores most of them, so a chart
 * that looks fine can still be missing what its author asked for.
 */
export function misspellings(document: unknown): Misspelling[] {
  const found: Misspelling[] = [];
  const visit = (value: unknown, schemas: Schema[], path: Path) => {
    const all = schemas.flatMap(variants);
    const chosen = choose(schemas, value);
    if (typeof value === 'string' && chosen.length === 0) {
      const names = schemas.flatMap(valuesOf).filter((name) => typeof name === 'string');
      if (names.length > 0 && all.every((schema) => schema.enum || schema.const !== undefined || schema.type !== 'string')) {
        found.push({ path, what: 'value', message: `“${value}” is not a value this takes.${listed(names)}`, candidates: nearest(value, names) });
      }
    } else if (Array.isArray(value)) {
      const items = chosen.flatMap((schema) => schema.items ?? []);
      if (items.length > 0) value.forEach((item, index) => visit(item, items, [...path, index]));
    } else if (isRecord(value) && chosen.length > 0) {
      const closed = chosen.every((schema) => schema.additionalProperties === false || (schema.properties && schema.additionalProperties === undefined));
      const names = [...new Set(chosen.flatMap((schema) => Object.keys(schema.properties ?? {})))];
      for (const [key, item] of Object.entries(value)) {
        if (key === 'data' || key === 'geo') continue;
        const next = chosen.flatMap((schema) => childOf(schema, key) ?? []);
        if (next.length > 0) visit(item, next, [...path, key]);
        else if (closed) found.push({ path: [...path, key], what: 'name', message: `“${key}” is not an option here, so it has no effect.`, candidates: nearest(key, names) });
      }
    }
  };
  // Without a known chart type there is nothing to compare with, and validation says so already.
  if (isRecord(document) && choose([root], document).length === 1) visit(document, [root], []);
  return found;
}
