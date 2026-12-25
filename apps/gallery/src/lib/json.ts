/** JSON as text: how the gallery writes it, what is wrong with it, and where things are in it. */

export type Path = readonly (string | number)[];

interface SyntaxProblem {
  message: string;
  from: number;
  to: number;
}

type Parsed = { ok: true; value: unknown } | { ok: false; problem: SyntaxProblem };

export function parseJson(text: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    // The engine knows that something is wrong, but not in words a reader can act on.
    return { ok: false, problem: findProblem(text) ?? { message: (error as Error).message, from: 0, to: 1 } };
  }
}

/* ---- Writing -------------------------------------------------------------------------- */

/** Fits the editor's pane on a laptop without wrapping. */
const WIDTH = 70;

/** Lists of rows. Each row takes one line, however long, so a dataset reads as a table. */
const ROWS = new Set(['data', 'features']);

interface Style {
  name(name: string): string;
  /** Lists with more rows than this are only counted. */
  most?: number;
}

const quoted = (name: string) => JSON.stringify(name);
const bare = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoted(name));

const isContainer = (value: unknown): value is object => typeof value === 'object' && value !== null && Object.keys(value).length > 0;

/** The value on one line, or `null` once that takes more than `room` characters. */
function onOneLine(value: unknown, room: number, nameOf = quoted): string | null {
  if (typeof value !== 'object' || value === null) {
    const text = JSON.stringify(value) ?? 'null';
    return text.length <= room ? text : null;
  }
  const isArray = Array.isArray(value);
  const parts: string[] = [];
  let left = room - 2;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined && !isArray) continue;
    const name = isArray ? '' : `${nameOf(key)}: `;
    const text = onOneLine(item, left - name.length, nameOf);
    if (text === null) return null;
    parts.push(name + text);
    left -= name.length + text.length + 2;
  }
  if (parts.length === 0) return isArray ? '[]' : '{}';
  return isArray ? `[${parts.join(', ')}]` : `{ ${parts.join(', ')} }`;
}

/** Lists of plain values flow like text, because one number per line says little. */
function flowing(items: unknown[], indent: string): string {
  const lines = [''];
  for (const [index, item] of items.entries()) {
    const text = JSON.stringify(item) + (index < items.length - 1 ? ',' : '');
    const line = lines[lines.length - 1];
    if (line && indent.length + line.length + text.length + 1 > WIDTH) lines.push(text);
    else lines[lines.length - 1] = line ? `${line} ${text}` : text;
  }
  return lines.map((line) => indent + line).join('\n');
}

function write(value: unknown, style: Style, indent = '', room = WIDTH, rows = false): string {
  if (!isContainer(value)) return onOneLine(value, Infinity)!;
  if (rows && Array.isArray(value) && value.length > (style.most ?? Infinity)) return `[ …${value.length.toLocaleString('en')} rows ]`;
  const nested = Object.values(value).filter(isContainer).length;
  // One container inside another is still easy to read across. Several side by side are not.
  if (indent && nested < 2) {
    const line = onOneLine(value, room, style.name);
    if (line) return line;
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (nested === 0) return `[\n${flowing(value, inner)}\n${indent}]`;
    const items = value.map((item) => inner + (rows ? onOneLine(item, Infinity, style.name)! : write(item, style, inner, WIDTH - inner.length)));
    return `[\n${items.join(',\n')}\n${indent}]`;
  }
  const members = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => {
      const name = `${inner}${style.name(key)}: `;
      return name + write(item, style, inner, WIDTH - name.length, ROWS.has(key));
    });
  return `{\n${members.join(',\n')}\n${indent}}`;
}

/** Small things on one line, one row of data per line, and nothing wider than it has to be. */
export const formatJson = (value: unknown): string => write(value, { name: quoted });

/** For reading, not for parsing: long lists of rows are only counted. */
export const briefJson = (value: unknown): string => write(value, { name: quoted, most: 8 });

/** The same as a JavaScript literal, without the quotes that names don't need there. */
export const formatLiteral = (value: unknown): string => write(value, { name: bare });

/* ---- Finding the problem -------------------------------------------------------------- */

class Found extends Error {
  constructor(readonly problem: SyntaxProblem) {
    super(problem.message);
  }
}

const LITERAL = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

/** Reads the text the way `JSON.parse` does, and says what a person should change where it stops. */
function findProblem(text: string): SyntaxProblem | null {
  let at = 0;
  const fail = (message: string, from = at, to = from + 1): never => {
    throw new Found({ message, from: Math.min(from, text.length), to: Math.min(to, text.length) });
  };
  const word = () => /^[\w$.+-]+/.exec(text.slice(at, at + 80))?.[0] ?? text[at];
  const space = () => {
    while (at < text.length && text.charCodeAt(at) <= 32) at++;
    if (text[at] === '/' && /[/*]/.test(text[at + 1])) fail('JSON has no comments. Remove this one.', at, at + 2);
  };
  const string = () => {
    const from = at++;
    while (at < text.length && text[at] !== '"' && text[at] !== '\n') at += text[at] === '\\' ? 2 : 1;
    if (text[at] !== '"') fail('The closing quote is missing.', from, at);
    at++;
    try {
      JSON.parse(text.slice(from, at));
    } catch {
      fail('A backslash or a control character here is not allowed in JSON.', from, at);
    }
  };
  const list = (open: number, close: string, item: () => void) => {
    let comma = -1;
    at++;
    for (;;) {
      space();
      if (at >= text.length) fail(`This ${text[open]} is never closed.`, open);
      if (text[at] === close) {
        if (comma >= 0) fail('Remove this comma. Nothing follows it.', comma);
        at++;
        return;
      }
      item();
      space();
      if (text[at] === ',') comma = at++;
      else if (text[at] === close) comma = -1;
      else if (at < text.length) fail('A comma is missing before this.', at, at + word().length);
    }
  };
  const value = () => {
    space();
    const first = text[at];
    if (first === '{') {
      list(at, '}', () => {
        if (text[at] !== '"') fail(/[\w$']/.test(text[at]) ? 'Property names need double quotes.' : 'A property name is missing here.', at, at + word().length);
        string();
        space();
        if (text[at] !== ':') fail('A colon is missing after the property name.');
        at++;
        value();
      });
    } else if (first === '[') list(at, ']', value);
    else if (first === '"') string();
    else if (first === "'") fail('Text needs double quotes.');
    else if (first === undefined || /[,:}\]]/.test(first)) fail('A value is missing here.');
    else {
      const text = word();
      if (!LITERAL.test(text)) fail(/^[A-Za-z_$]/.test(text) ? `Put double quotes around ${text}.` : `${text} is not something JSON can hold.`, at, at + text.length);
      at += text.length;
    }
  };
  try {
    value();
    space();
    if (at < text.length) fail('The spec has ended. Remove what follows.', at, text.length);
  } catch (error) {
    if (error instanceof Found) return error.problem;
    throw error;
  }
  return null;
}

/* ---- Finding a place ------------------------------------------------------------------ */

function endOfString(text: string, at: number): number {
  for (;;) {
    at = text.indexOf('"', at + 1);
    let slashes = 0;
    while (text[at - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return at + 1;
  }
}

/** The index after the value starting at `at`. Quick, because a chart's data can be most of the text. */
function endOfValue(text: string, at: number): number {
  const first = text[at];
  if (first === '"') return endOfString(text, at);
  if (first !== '{' && first !== '[') return at + /^[^\s,\]}]*/.exec(text.slice(at, at + 40))![0].length;
  for (let depth = 0; ; at++) {
    const code = text.charCodeAt(at);
    if (code === 34) at = endOfString(text, at) - 1;
    else if (code === 123 || code === 91) depth++;
    else if ((code === 125 || code === 93) && --depth === 0) return at + 1;
  }
}

export interface Place {
  from: number;
  to: number;
  /** Where the property's name is, for values that have one. */
  key?: { from: number; to: number };
}

/**
 * Where the value at `path` is written in `text`, which must be valid JSON. For a path
 * that leads nowhere, the deepest part of it that exists: that is where the rest is missing.
 */
export function locate(text: string, path: Path): Place {
  const start = text.search(/\S/);
  let place: Place = { from: start, to: endOfValue(text, start) };
  for (const step of path) {
    const next = childOf(text, place, step);
    if (!next) break;
    place = next;
  }
  return place;
}

function childOf(text: string, parent: Place, step: string | number): Place | null {
  const isObject = text[parent.from] === '{';
  if (!isObject && text[parent.from] !== '[') return null;
  const skipSpace = (at: number) => {
    while (text.charCodeAt(at) <= 32) at++;
    return at;
  };
  let at = skipSpace(parent.from + 1);
  for (let index = 0; text[at] !== '}' && text[at] !== ']'; index++) {
    let key: Place['key'];
    let name: string | number = index;
    if (isObject) {
      key = { from: at, to: endOfString(text, at) };
      name = JSON.parse(text.slice(key.from, key.to)) as string;
      at = skipSpace(skipSpace(key.to) + 1);
    }
    const to = endOfValue(text, at);
    if (String(name) === String(step)) return { from: at, to, key };
    at = skipSpace(to);
    if (text[at] === ',') at = skipSpace(at + 1);
  }
  return null;
}

/** `encoding.x.field` and `data[3]`, the way validation writes them, as steps. */
export const toPath = (dotted: string): Path =>
  [...dotted.matchAll(/[^.[\]]+/g)].map(([step]) => (/^\d+$/.test(step) ? Number(step) : step));

/** `/encoding/x/field`, the way patches write it, as steps. */
export const fromPointer = (pointer: string): Path =>
  pointer
    .split('/')
    .slice(1)
    .map((step) => (/^\d+$/.test(step) ? Number(step) : step.replace(/~1/g, '/').replace(/~0/g, '~')));

export const valueAt = (root: unknown, path: Path): unknown =>
  path.reduce<unknown>((value, step) => (value && typeof value === 'object' ? (value as Record<string | number, unknown>)[step] : undefined), root);

/* ---- Combining changes ---------------------------------------------------------------- */

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a).filter((key) => (a as Record<string, unknown>)[key] !== undefined);
  const others = Object.keys(b).filter((key) => (b as Record<string, unknown>)[key] !== undefined);
  return keys.length === others.length && keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Makes the change that leads from `before` to `after` in `current` instead. Parts of
 * `current` that already differ from `before` were edited by hand, and stay as they are.
 */
export function carryOver(current: unknown, before: unknown, after: unknown): unknown {
  if (same(before, after)) return current;
  if (same(current, before)) return after;
  if (Array.isArray(current) && Array.isArray(before) && Array.isArray(after) && current.length === before.length && before.length === after.length) {
    return current.map((item, index) => carryOver(item, before[index], after[index]));
  }
  if (!isObject(current) || !isObject(before) || !isObject(after)) return current;

  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(current)) {
    const next = key in before || key in after ? carryOver(value, before[key], after[key]) : value;
    if (next !== undefined) entries.push([key, next]);
  }
  // New properties go where they stand in `after`: behind the one they follow there.
  const wanted = Object.keys(after);
  for (const [index, key] of wanted.entries()) {
    if (after[key] === undefined || key in current || key in before) continue;
    const previous = entries.findIndex(([name]) => name === wanted[index - 1]);
    entries.splice(previous < 0 && index > 0 ? entries.length : previous + 1, 0, [key, after[key]]);
  }
  return Object.fromEntries(entries);
}
