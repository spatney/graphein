import type { Path } from '../lib/json';

/** Where the cursor is in a piece of JSON that may not be finished. */
export interface Cursor {
  /** Whether a property's name or a value belongs here. `null` between the two. */
  expects: 'name' | 'value' | null;
  /** The object or list for a name, the value itself for a value. */
  path: Path;
  /** The word or quoted text under the cursor. */
  from: number;
  to: number;
  /** What there is of it before the cursor, without its quote. */
  typed: string;
  /** Names the object has already, up to here. */
  names: string[];
  /** A comma has to go in before whatever is written here. */
  needsComma: boolean;
}

interface Level {
  isObject: boolean;
  name: string | null;
  index: number;
  names: string[];
  expects: 'name' | 'colon' | 'value' | 'comma';
}

const WORD = /[\w.+-]/;

export function cursorAt(text: string, position: number): Cursor {
  const levels: Level[] = [];
  const top = () => levels[levels.length - 1];
  const valueDone = () => {
    if (top()) top().expects = 'comma';
  };
  const place = (from: number, to: number, typed: string): Cursor => {
    const level = top();
    const steps = levels.map(({ isObject, name, index }) => (isObject ? name : index));
    const missingComma = level?.isObject === true && level.expects === 'comma' && text.slice(0, from).trimEnd().length < from && /\n\s*$/.test(text.slice(0, from));
    const expects = level?.expects === 'name' || missingComma ? 'name' : level?.expects === 'value' ? 'value' : null;
    return {
      expects,
      path: (expects === 'name' ? steps.slice(0, -1) : steps).filter((step) => step !== null),
      from,
      to,
      typed,
      names: level?.names ?? [],
      needsComma: missingComma,
    };
  };

  for (let at = 0; at < position; ) {
    const char = text[at];
    if (char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
      const closed = text[end] === '"';
      if (closed) end++;
      if (position < end || (!closed && position <= end)) return place(at, end, text.slice(at + 1, position));
      const level = top();
      if (level?.expects === 'name') {
        level.name = text.slice(at + 1, end - 1);
        level.names.push(level.name);
        level.expects = 'colon';
      } else valueDone();
      at = end;
    } else if (char === '{' || char === '[') {
      levels.push({ isObject: char === '{', name: null, index: 0, names: [], expects: char === '{' ? 'name' : 'value' });
      at++;
    } else if (char === '}' || char === ']') {
      levels.pop();
      valueDone();
      at++;
    } else if (char === ',') {
      const level = top();
      if (level) {
        level.expects = level.isObject ? 'name' : 'value';
        level.name = null;
        level.index++;
      }
      at++;
    } else if (char === ':') {
      if (top()) top().expects = 'value';
      at++;
    } else if (WORD.test(char)) {
      let end = at + 1;
      while (end < text.length && WORD.test(text[end])) end++;
      if (position <= end) return place(at, end, text.slice(at, position));
      valueDone();
      at = end;
    } else at++;
  }
  return place(position, position, '');
}
