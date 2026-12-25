/** What the editor suggests while you type, and what it says about the place you are at. */
import { applyTransforms, categoricalSchemes, divergingSchemes, inferFieldType, sequentialSchemes, themes, type Datum, type Transform } from 'graphein';
import { valueAt, type Path } from '../lib/json';
import { isShared } from '../reference/entries';
import { choose, descriptionOf, propertiesAt, resolve, schemasAt, typeOf, valuesOf, variants, type Schema } from '../reference/schema';
import { cursorAt } from './cursor';

/** Properties that hold a column's name, or a list of them. */
const COLUMN = /^(?:.*field|groupby|fold|rows|columns|levels|key)$/i;

/** Values the schema only calls "text", although the library has a list of them. */
const NAMED: Record<string, string[]> = {
  theme: Object.keys(themes),
  base: Object.keys(themes),
  palette: Object.keys(categoricalSchemes),
  scheme: [...Object.keys(sequentialSchemes), ...Object.keys(divergingSchemes)],
};

interface Column {
  name: string;
  kind: string;
}

/** The columns at hand at `path`: those of the closest data, and whatever transforms add to them. */
function columnsAt(document: unknown, path: Path): Column[] {
  const transforms: unknown[] = [];
  for (let depth = path.length; depth >= 0; depth--) {
    const holder = valueAt(document, path.slice(0, depth)) as { data?: unknown; transform?: unknown } | undefined;
    if (Array.isArray(holder?.transform)) transforms.unshift(...holder.transform);
    if (!Array.isArray(holder?.data)) continue;
    let rows = holder.data.slice(0, 200) as Datum[];
    try {
      rows = [...rows.slice(0, 20), ...applyTransforms(transforms as Transform[], rows)];
    } catch {
      // A transform that is still being typed adds nothing yet.
    }
    return [...new Set(rows.flatMap((row) => Object.keys(row ?? {})))].map((name) => ({ name, kind: inferFieldType(rows, name) }));
  }
  return [];
}

/** The selections a spec publishes, for `param` to refer to. */
function params(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) params(item, found);
  else if (value && typeof value === 'object') {
    const { params: own, param, field, type } = value as Record<string, unknown>;
    if (Array.isArray(own)) for (const { name } of own as { name?: string }[]) if (name) found.add(name);
    if (['dropdown', 'list', 'search', 'range', 'dateRange'].includes(type as string)) found.add(String(param ?? field));
    for (const [key, item] of Object.entries(value)) if (key !== 'data' && key !== 'geo') params(item, found);
  }
  return found;
}

export interface Suggestion {
  label: string;
  /** What the property takes, or what the column holds. */
  detail: string;
  description: string;
  /** The text to put in place of what is there. */
  insert: string;
  /** Where the cursor goes, counted from the start of `insert`. */
  cursor: number;
  /** Lower comes first. */
  rank: number;
  /** Whether another list, of its values, comes next. */
  continues: boolean;
}

interface Suggestions {
  from: number;
  to: number;
  typed: string;
  /** Where a comma is missing before the new property, if one is. */
  commaAt: number | null;
  items: Suggestion[];
}

/** A property with the beginnings of its value: quotes around the cursor, an open brace, or the likely word. */
function starterFor(name: string, schema: Schema): Pick<Suggestion, 'insert' | 'cursor' | 'continues'> {
  // Where several kinds of value fit, the types list the usual one first.
  const first = variants(schema)[0]?.type;
  const before = `${JSON.stringify(name)}: `;
  const around = (open: string, close: string, continues = true) => ({ insert: before + open + close, cursor: before.length + open.length, continues });
  if (first === 'boolean') return { insert: `${before}true`, cursor: before.length + 4, continues: false };
  if (first === 'object') return around('{ ', ' }');
  if (first === 'array') return around('[', ']', false);
  if (first === 'string') return around('"', '"');
  return { insert: before, cursor: before.length, continues: false };
}

/** Descriptions mark code with backticks, which a tooltip would show as they are. */
const readable = (description: string) => description.replace(/`/g, '');
const summary = (description: string) => readable(description.length > 240 ? `${description.slice(0, description.lastIndexOf(' ', 240))}…` : description);

export function suggestionsAt(text: string, document: unknown, position: number): Suggestions | null {
  const { expects, path, from, to, typed, names, needsComma } = cursorAt(text, position);

  if (expects === 'name') {
    const present = new Set([...names, ...Object.keys((valueAt(document, path) as object | undefined) ?? {})]);
    if (text[to - 1] === '"') present.delete(text.slice(from + 1, to - 1));
    // A name that already has a value keeps it.
    const hasValue = /^\s*:/.test(text.slice(to, to + 40));
    const follows = /^\s*"/.test(text.slice(to, to + 400));
    const items = [...propertiesAt(document, path)]
      .filter(([name]) => !present.has(name))
      .map(([name, { schema, required }], index): Suggestion => {
        const starter = hasValue ? { insert: JSON.stringify(name), cursor: name.length + 2, continues: false } : starterFor(name, schema);
        return {
          label: name,
          detail: required ? 'required' : typeOf(schema).slice(0, 40),
          description: summary(descriptionOf(schema)),
          ...starter,
          insert: starter.insert + (follows && !hasValue ? ',' : ''),
          // What any chart can have comes after what is special to this one.
          rank: index + (required ? 0 : path.length === 0 && isShared(name) ? 200 : 100),
        };
      });
    return items.length ? { from, to, typed, commaAt: needsComma ? text.slice(0, from).trimEnd().length : null, items } : null;
  }

  if (expects === 'value') {
    const name = [...path].reverse().find((step) => typeof step === 'string') ?? '';
    const schemas = schemasAt(document, path);
    const plain = (value: string | number | boolean, detail = '', rank = 0): Suggestion => {
      const insert = JSON.stringify(value);
      return { label: String(value), detail, description: '', insert, cursor: insert.length, rank, continues: false };
    };
    const texts = schemas.some((schema) => variants(schema).some((kind) => kind.type === 'string' && !kind.enum));
    const items = [
      ...schemas.flatMap(valuesOf).map((value, index) => plain(value, '', index)),
      ...(texts && COLUMN.test(name) ? columnsAt(document, path).map((column, index) => plain(column.name, column.kind, index)) : []),
      ...(texts && name === 'param' ? [...params(document)].map((param, index) => plain(param, 'selection', index)) : []),
      ...(NAMED[name] ?? []).map((value, index) => plain(value, '', index)),
    ];
    return items.length ? { from, to, typed, commaAt: null, items } : null;
  }
  return null;
}

export interface Help {
  /** The property the cursor is at, such as `encoding.x.type`. */
  path: Path;
  name: string;
  type: string;
  description: string;
  /** Its entry in the reference. */
  link: string;
}

/** What the property under the cursor is for. */
export function helpAt(text: string, document: unknown, position: number): Help | null {
  const { expects, path, from, to } = cursorAt(text, position);
  const word = expects === 'name' ? text.slice(from, to).replace(/^"|"$/g, '') : null;
  const steps = [...(word ? [...path, word] : path)];
  while (typeof steps[steps.length - 1] === 'number') steps.pop();
  const property = steps[steps.length - 1];
  if (property === undefined || steps.includes('data')) return null;
  const [schema] = schemasAt(document, steps);
  if (!schema) return null;

  // A view's spec is documented under its own type.
  const start = steps.lastIndexOf('spec') + 1;
  const type = (valueAt(document, steps.slice(0, start)) as { type?: string } | undefined)?.type ?? '';
  return {
    path: steps,
    name: String(property),
    type: typeOf(schema),
    description: readable(descriptionOf(schema) || descriptionOf(resolve(choose([schema], valueAt(document, steps))[0] ?? schema))),
    link: `/reference/${type}/${steps.slice(start).filter((step) => typeof step === 'string').join('.')}`,
  };
}
