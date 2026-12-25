/** Reads specs the way they turn up in code and in chat: fenced, commented, assigned to a variable. */
import { formatJson, parseJson } from '../lib/json';

const NAME = /[A-Za-z_$][\w$]*/y;
const NUMBER = /[+-]?(?:\d[\d_]*\.?[\d_]*|\.\d+)(?:[eE][+-]?\d+)?/y;
const WORDS: Record<string, unknown> = { true: true, false: false, null: null, undefined: undefined };

/**
 * The value of a JavaScript literal. Reads it only; nothing in it runs. Throws on anything
 * else, and on anything that follows unless `andMore` allows it.
 */
export function parseLiteral(text: string, { andMore = false } = {}): unknown {
  let at = 0;
  const skipTo = (end: string, extra: number) => {
    const found = text.indexOf(end, at);
    at = found < 0 ? text.length : found + extra;
  };
  const fail = (): never => {
    throw new Error(`There is something at “${text.slice(at, at + 16).trim() || 'the end'}” that is neither JSON nor a plain object.`);
  };
  const space = () => {
    for (;;) {
      while (/\s/.test(text[at] ?? '')) at++;
      if (text.startsWith('//', at)) skipTo('\n', 1);
      else if (text.startsWith('/*', at)) skipTo('*/', 2);
      else return;
    }
  };
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found) at += found.length;
    return found;
  };
  const string = () => {
    const quote = text[at++];
    let value = '';
    for (; text[at] !== quote; at++) {
      if (at >= text.length || (quote === '`' && text.startsWith('${', at))) fail();
      if (text[at] === '\\') {
        const next = text[++at];
        if (next === 'u') {
          value += String.fromCharCode(parseInt(text.slice(at + 1, at + 5), 16));
          at += 4;
        } else value += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\n': '' }[next] ?? next;
      } else value += text[at];
    }
    at++;
    return value;
  };
  const list = (close: string, item: () => void) => {
    at++;
    for (space(); text[at] !== close; space()) {
      item();
      space();
      if (text[at] === ',') at++;
      else if (text[at] !== close) fail();
    }
    at++;
  };
  const value = (): unknown => {
    space();
    const first = text[at];
    if (first === '{') {
      const object: Record<string, unknown> = {};
      list('}', () => {
        const name = /["']/.test(text[at]) ? string() : (take(NAME) ?? take(NUMBER) ?? fail());
        space();
        if (text[at] !== ':') fail();
        at++;
        object[name] = value();
      });
      return object;
    }
    if (first === '[') {
      const items: unknown[] = [];
      list(']', () => items.push(value()));
      return items;
    }
    if (first && /["'`]/.test(first)) return string();
    const number = take(NUMBER);
    if (number) return Number(number.replace(/_/g, ''));
    const start = at;
    const name = take(NAME);
    if (name && name in WORDS) return WORDS[name];
    at = start;
    return fail();
  };
  const result = value();
  space();
  if (at < text.length && !andMore) fail();
  return result;
}

export interface Pasted {
  text: string;
  /** It was a JavaScript object, and has been written out as JSON. */
  converted: boolean;
}

/** A spec from the clipboard, tidied up. `null` when the text isn't trying to be one. */
export function readSpec(clipboard: string): Pasted | null {
  const fenced = /```[\w-]*\n([^]*?)```/.exec(clipboard)?.[1] ?? clipboard;
  const text = fenced.trim();
  const parsed = parseJson(text);
  if (parsed.ok) return parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? { text: formatJson(parsed.value), converted: false } : null;

  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    // `const spec: ChartSpec = { … };` and the lines after it.
    return { text: formatJson(parseLiteral(text.slice(start), { andMore: true })), converted: true };
  } catch {
    // Broken JSON comes in as it is, for the editor to point at what is wrong.
    return text[0] === '{' ? { text, converted: false } : null;
  }
}
