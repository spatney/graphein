/** Reads a table that came as text: CSV, TSV, a Markdown table or JSON. */

import type { Datum } from '../types';

/** Rows plus what a reader should know about how the text was interpreted. */
export interface ParsedTable {
  /** Tidy rows. Blank and "NA" cells of number and date columns are null. */
  rows: Datum[];
  /** Judgement calls, e.g. a column kept as text because of one stray value. */
  notes: string[];
}

/** Error thrown when tabular text is malformed. */
export class TabularParseError extends Error {
  /** Create a parse error with a human-readable message. */
  constructor(message: string) {
    super(message);
    this.name = 'TabularParseError';
  }
}

const DELIMITERS = [',', '\t', ';', '|'] as const;
type Delimiter = (typeof DELIMITERS)[number];

/** The candidate that splits the header line most; commas win ties. */
function detectDelimiter(text: string): Delimiter {
  const counts = new Map<string, number>();
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  return DELIMITERS.reduce((best, delimiter) => ((counts.get(delimiter) ?? 0) > (counts.get(best) ?? 0) ? delimiter : best));
}

/**
 * Split text into records. A quote opens a quoted field only at its start
 * (spaces before it are allowed), so `5" pipe` stays literal.
 */
function parseRecords(text: string, delimiter: Delimiter): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  let quotedAtLine = 0;
  let line = 1;

  const endCell = (): void => {
    record.push(closed ? value : value.trim());
    value = '';
    closed = false;
  };
  const endRecord = (): void => {
    endCell();
    if (record.some((cell) => cell !== '')) records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') line++;
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === '"' && !closed && value.trim() === '') {
      value = '';
      quoted = true;
      quotedAtLine = line;
    } else if (ch === delimiter) endCell();
    else if (ch === '\n') endRecord();
    else if (ch === '\r') {
      if (text[i + 1] !== '\n') endRecord();
    } else if (!closed || !/\s/.test(ch)) value += ch;
  }
  if (quoted) throw new TabularParseError(`The quoted field that starts on line ${quotedAtLine} is never closed.`);
  if (value !== '' || record.length > 0) endRecord();
  return records;
}

/** Drop the outer pipes and the `|---|---|` rule of a Markdown table. */
function unwrapMarkdown(records: string[][]): string[][] {
  const framed = records.every((record) => record[0] === '');
  return records
    .filter((record) => !record.every((cell) => /^:?-*:?$/.test(cell)))
    .map((record) => (framed ? record.slice(1, record[record.length - 1] === '' ? -1 : undefined) : record));
}

/** Placeholders for "no value". Only a number or date column reads them so: elsewhere "NA" may well be Namibia. */
const MISSING = new Set(['', 'na', 'n/a', '#n/a', 'nan', 'null', 'none', '-', '—']);
const isMissing = (cell: string): boolean => MISSING.has(cell.toLowerCase());
const DATE_LIKE = /^\d{4}-\d{1,2}(?:-\d{1,2})?(?:[T ]|$)/;

/**
 * Read a cell as a number, or NaN. Accepts what spreadsheets write: thousands
 * separators, a currency symbol, a percent sign (12% is 0.12) and parentheses for
 * negatives. Codes stay text: leading zeros, and integers too long to be exact.
 */
function readNumber(cell: string, decimalComma: boolean): number {
  const negative = /^\(.*\)$/.test(cell);
  let text = (negative ? cell.slice(1, -1) : cell).replace(/^([-+]?)\s*\p{Sc}\s*/u, '$1').replace(/\s*\p{Sc}$/u, '');
  const percent = text.endsWith('%');
  if (percent) text = text.slice(0, -1).trim();
  if (decimalComma && /^[-+]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
  if (!/^[-+]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(text)) return NaN;
  const number = Number(text);
  if (!Number.isFinite(number) || (/^[-+]?\d+$/.test(text) && !Number.isSafeInteger(number))) return NaN;
  return (negative ? -number : number) / (percent ? 100 : 1);
}

/** Unique, non-empty column names; pandas writes its index under an empty one. */
function columnNames(header: string[], notes: string[]): string[] {
  const seen = new Set<string>();
  return header.map((cell, i) => {
    const base = cell || (i === 0 ? 'index' : `column_${i + 1}`);
    let name = base;
    for (let n = 2; seen.has(name); n++) name = `${base}_${n}`;
    seen.add(name);
    if (name !== cell) notes.push(`Column ${i + 1} ${cell ? `repeats "${cell}" and` : 'has no name and'} is called "${name}".`);
    return name;
  });
}

type CellReader = (cell: string) => unknown;

/** Type a column as a whole: a number when every value present is one, text otherwise. */
function columnReader(name: string, cells: readonly string[], semicolons: boolean, notes: string[]): CellReader {
  const text: CellReader = (cell) => (cell === '' ? null : cell);
  const present = cells.filter((cell) => !isMissing(cell));
  if (present.length === 0) return () => null;
  if (present.every((cell) => DATE_LIKE.test(cell))) return (cell) => (isMissing(cell) ? null : cell);
  // Semicolons usually separate fields where the comma is the decimal mark.
  const decimalComma = semicolons && present.some((cell) => /\d,\d+$/.test(cell));
  const strays = present.filter((cell) => Number.isNaN(readNumber(cell, decimalComma)));
  if (strays.length === 0) {
    if (present.some((cell) => cell.endsWith('%'))) notes.push(`Percentages in "${name}" are fractions (12% is 0.12); format them with ".0%".`);
    return (cell) => (isMissing(cell) ? null : readNumber(cell, decimalComma));
  }
  if (present.length > 2 && strays.length <= Math.max(1, present.length * 0.1)) {
    const kinds = [...new Set(strays)];
    notes.push(`"${name}" is text because of ${kinds.slice(0, 3).map((cell) => JSON.stringify(cell)).join(', ')}${kinds.length > 3 ? ', …' : ''}; its other values are numbers.`);
  }
  return text;
}

function toRows(records: string[][], names: string[], semicolons: boolean, notes: string[]): Datum[] {
  const readers = names.map((name, i) => columnReader(name, records.map((record) => record[i] ?? ''), semicolons, notes));
  return records.map((record) => Object.fromEntries(names.map((name, i) => [name, readers[i](record[i] ?? '')])));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Rows from parsed JSON: an array of records, column arrays, or an object wrapping either as `data` or `rows`. */
function rowsFromJson(value: unknown): Datum[] {
  if (Array.isArray(value)) {
    if (value.every(isRecord)) return value;
    const [header, ...rows] = value as unknown[];
    if (Array.isArray(header) && header.every((name) => typeof name === 'string') && rows.every(Array.isArray)) {
      return (rows as unknown[][]).map((row) => Object.fromEntries((header as string[]).map((name, i) => [name, row[i] ?? null])));
    }
  } else if (isRecord(value)) {
    const inner = value.data ?? value.rows ?? value.records;
    if (inner !== undefined) return rowsFromJson(inner);
    const columns = Object.entries(value);
    if (columns.length && columns.every(([, column]) => Array.isArray(column))) {
      const length = Math.max(...columns.map(([, column]) => (column as unknown[]).length));
      return Array.from({ length }, (_, i) => Object.fromEntries(columns.map(([name, column]) => [name, (column as unknown[])[i] ?? null])));
    }
  }
  throw new TabularParseError('JSON data must be an array of records, an array of rows after a header row, or an object of column arrays.');
}

function parseJson(text: string): Datum[] {
  try {
    return rowsFromJson(JSON.parse(text));
  } catch (error) {
    if (error instanceof TabularParseError) throw error;
    // Newline-delimited JSON is one record per line.
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    if (lines.length > 1 && lines.every((line) => line.trim().startsWith('{'))) {
      try {
        return rowsFromJson(lines.map((line) => JSON.parse(line)));
      } catch {
        // Report the original failure, which points at the real position.
      }
    }
    throw new TabularParseError(`The data looks like JSON but does not parse: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Parse CSV, TSV, semicolon- or pipe-delimited text (Markdown tables included)
 * with a header row, or JSON rows, into tidy records.
 */
export function parseTable(text: string): ParsedTable {
  const source = text.replace(/^\uFEFF/, '').replace(/^(?:[ \t]*\r?\n)+/, '');
  if (/^\s*[[{]/.test(source)) return { rows: parseJson(source), notes: [] };

  const notes: string[] = [];
  const delimiter = detectDelimiter(source);
  let records = parseRecords(source, delimiter);
  if (delimiter === '|') records = unwrapMarkdown(records);
  if (records.length === 0) return { rows: [], notes };

  const [header, ...body] = records;
  // A trailing delimiter on every line leaves an unnamed, empty last column.
  while (header.length > 1 && header[header.length - 1] === '' && body.every((record) => !record[header.length - 1])) header.pop();
  for (const [i, record] of body.entries()) {
    const extra = record.slice(header.length).filter((cell) => cell !== '');
    if (extra.length) throw new TabularParseError(`Row ${i + 2} has ${record.length} cells but the header has ${header.length}. Quote values that contain "${delimiter === '\t' ? 'a tab' : delimiter}".`);
  }
  const short = body.filter((record) => record.length < header.length).length;
  if (short) notes.push(`${short === 1 ? '1 row has' : `${short} rows have`} fewer cells than the header; the missing ones are null.`);
  return { rows: toRows(body, columnNames(header, notes), delimiter === ';', notes), notes };
}
