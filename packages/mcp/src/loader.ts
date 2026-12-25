/**
 * Loads the data a tool call refers to, and shrinks specs for the reply. Rows go
 * into a model's context both ways, so a file is echoed as its reference and large
 * tables are not echoed at all.
 */
import { readInputFile, type FileAccess } from './files.js';
import { isRecord, mapSpecData, parseTable, type TabularRow } from './tabular.js';

/** Stands for rows wherever a spec holds `data`. */
export interface FileReference {
  path: string;
}

/** Tool arguments that carry rows: inline, as text, or in a file. */
export interface DataArgs {
  data?: unknown;
  path?: string;
}

/** A spec for a reply, with a sentence about any rows left out of it. */
export interface EchoedSpec {
  spec: unknown;
  dataOmitted?: string;
}

/** Rows times columns; about 1-2k tokens. */
const MAX_ECHOED_VALUES = 200;
/** The same for rows the caller doesn't have, because translating a spec from another library made them. */
const MAX_DERIVED_VALUES = 2000;

const isFileReference = (data: unknown): data is FileReference => isRecord(data) && typeof data.path === 'string';

/** One per tool call: remembers which rows came from which file. */
export class DataLoader {
  /** Judgement calls made while parsing, prefixed with their source. */
  readonly notes: string[] = [];
  private readonly rowsByPath = new Map<string, TabularRow[]>();
  private readonly references = new Map<unknown, FileReference>();
  /** Rows that came with the call. */
  private readonly given = new Set<unknown>();

  constructor(private readonly files: FileAccess) {}

  /** Resolve every `data` in a spec to rows. A `path` supplies the data the spec lacks. */
  spec(spec: unknown, path?: string): unknown {
    if (path !== undefined && isRecord(spec)) {
      if (spec.data !== undefined) throw new Error('Pass the rows once: either `path` or `spec.data`.');
      spec = { ...spec, data: { path } };
    }
    return mapSpecData(spec, (data, pointer) => this.rows(data, pointer));
  }

  /** The rows of a tool that takes data without a spec. */
  table({ data, path }: DataArgs): Record<string, unknown>[] {
    if ((data === undefined) === (path === undefined)) throw new Error('Pass the rows either as `data` or as a file `path`.');
    const rows = this.rows(path === undefined ? data : { path }, 'data');
    if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('`data` must be an array of row objects, or CSV/TSV/JSON text.');
    return rows;
  }

  /** A copy to send back: files as references, and no table above {@link MAX_ECHOED_VALUES} values. */
  echo(spec: unknown): EchoedSpec {
    const omitted: string[] = [];
    const echoed = mapSpecData(spec, (data, pointer) => {
      const reference = this.references.get(data);
      if (reference) return reference;
      if (!Array.isArray(data)) return data;
      const columns = Object.keys(data[0] ?? {});
      const derived = !this.given.has(data);
      if (data.length * columns.length <= (derived ? MAX_DERIVED_VALUES : MAX_ECHOED_VALUES)) return data;
      omitted.push(`${data.length} rows at ${pointer}${derived ? ` with the columns ${columns.join(', ')}` : ''}`);
      return undefined;
    });
    // Leaving rows out is safer than shortening them, which would chart wrongly without an error.
    return { spec: echoed, ...(omitted.length ? { dataOmitted: `${omitted.join(', ')} left out to keep this short; put your data back there before using this spec.` } : {}) };
  }

  private rows(data: unknown, pointer: string): unknown {
    if (typeof data === 'string') return this.parse(data, pointer);
    if (!isFileReference(data)) {
      this.given.add(isRecord(data) ? data.values : data);
      return data;
    }
    let rows = this.rowsByPath.get(data.path);
    if (!rows) {
      rows = this.parse(readInputFile(data.path, this.files), data.path);
      this.rowsByPath.set(data.path, rows);
      this.references.set(rows, { path: data.path });
    }
    return rows;
  }

  private parse(text: string, source: string): TabularRow[] {
    const { rows, notes } = parseTable(text);
    this.notes.push(...notes.map((note) => `${source}: ${note}`));
    this.given.add(rows);
    return rows;
  }
}
