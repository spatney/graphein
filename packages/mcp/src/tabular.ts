/** A tidy row parsed from CSV/TSV text. */
export type TabularRow = Record<string, number | string>;

/** Error thrown when CSV/TSV text is malformed. */
export class TabularParseError extends Error {
  /** Create a parse error with a human-readable message. */
  constructor(message: string) {
    super(message);
    this.name = 'TabularParseError';
  }
}

interface Cell {
  value: string;
}

function detectDelimiter(text: string): ',' | '\t' {
  let comma = 0;
  let tab = 0;
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (ch === '\n' || ch === '\r')) {
      break;
    } else if (!quoted && ch === ',') {
      comma++;
    } else if (!quoted && ch === '\t') {
      tab++;
    }
  }

  return tab > comma ? '\t' : ',';
}

function coerceLosslessNumber(value: string): number | string {
  const trimmed = value.trim();
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return value;
}

function coerceColumns(records: Cell[][], headers: string[]): TabularRow[] {
  const columnsAsNumbers = headers.map((_, i) =>
    records.every((record) => typeof coerceLosslessNumber(record[i].value) === 'number'),
  );
  return records.map((record) => {
    const row: TabularRow = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = columnsAsNumbers[i] ? coerceLosslessNumber(record[i].value) : record[i].value;
    }
    return row;
  });
}

function parseRecords(text: string, delimiter: ',' | '\t'): Cell[][] {
  const records: Cell[][] = [];
  let record: Cell[] = [];
  let value = '';
  let quoted = false;
  let afterQuote = false;

  const pushCell = () => {
    record.push({ value });
    value = '';
    afterQuote = false;
  };
  const pushRecord = () => {
    pushCell();
    records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        value += ch;
      }
      continue;
    }

    if (afterQuote && ch !== delimiter && ch !== '\n' && ch !== '\r') {
      if (/\s/.test(ch)) continue;
      throw new TabularParseError(`Unexpected character '${ch}' after closing quote.`);
    }

    if (ch === '"') {
      if (value.length > 0) throw new TabularParseError('Unexpected quote in an unquoted field.');
      quoted = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\n') {
      pushRecord();
    } else if (ch === '\r') {
      pushRecord();
      if (text[i + 1] === '\n') i++;
    } else {
      value += ch;
    }
  }

  if (quoted) throw new TabularParseError('Unclosed quoted field.');
  if (value.length > 0 || record.length > 0 || text.endsWith(String(delimiter))) pushRecord();
  return records.filter((r) => r.some((cell) => cell.value.length > 0));
}

/**
 * Parse CSV or TSV text with a header row into tidy data rows. Handles quoted
 * fields, escaped quotes, embedded delimiters, and embedded newlines.
 */
export function parseTabularText(text: string): TabularRow[] {
  const trimmed = text.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(trimmed);
  const records = parseRecords(trimmed, delimiter);
  if (records.length === 0) return [];

  const headers = records[0].map((cell) => cell.value.trim());
  if (headers.some((h) => h.length === 0)) {
    throw new TabularParseError('CSV/TSV header row must not contain empty column names.');
  }
  if (new Set(headers).size !== headers.length) {
    throw new TabularParseError('CSV/TSV header row must not contain duplicate column names.');
  }

  const dataRecords = records.slice(1);
  for (const [rowIndex, record] of dataRecords.entries()) {
    if (record.length !== headers.length) {
      throw new TabularParseError(
        `Row ${rowIndex + 2} has ${record.length} cells, expected ${headers.length}.`,
      );
    }
  }
  return coerceColumns(dataRecords, headers);
}

/**
 * Return a copy of a spec-like value with any `data: "csv/tsv..."` properties
 * parsed into tidy rows. Non-spec values are returned unchanged.
 */
export function parseInlineData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(parseInlineData);
  if (typeof value !== 'object' || value === null) return value;

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = key === 'data' && typeof child === 'string' ? parseTabularText(child) : parseInlineData(child);
  }
  return out;
}
