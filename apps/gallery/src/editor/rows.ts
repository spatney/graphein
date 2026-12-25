/** Reads rows from the clipboard, however a spreadsheet, a file or a program wrote them. */
import { parseTable, type Datum, type ParsedTable } from 'graphein';
import { parseLiteral } from './literal';

/** Throws with a reason a reader can act on. */
export function readRows(text: string): ParsedTable {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return parseTable(trimmed);
  const value = parseLiteral(trimmed);
  const rows = Array.isArray(value) ? value : (value as { data?: unknown }).data;
  if (!Array.isArray(rows) || !rows.every((row) => row && typeof row === 'object' && !Array.isArray(row))) throw new Error('This is JSON, but not a list of rows such as [{ "month": "Jan", "sales": 12 }].');
  return { rows: rows as Datum[], notes: [] };
}

/** Whether text is a table rather than a word or a sentence. */
export function isTable(text: string): boolean {
  try {
    const { rows } = readRows(text);
    return rows.length > 1 && Object.keys(rows[0]).length > 1;
  } catch {
    return false;
  }
}
