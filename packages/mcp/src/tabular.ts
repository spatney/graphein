import { parseTable, type Datum } from 'graphein';

export { parseTable, TabularParseError, type ParsedTable } from 'graphein';

/** A tidy row parsed from CSV, TSV or JSON text. Blank and "NA" cells are null. */
export type TabularRow = Datum;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** {@link parseTable} without its notes. */
export function parseTabularText(text: string): TabularRow[] {
  return parseTable(text).rows;
}

/** Rewrite one `data` value; `pointer` is its JSON Pointer in the spec. Returning undefined drops it. */
export type DataMapper = (data: unknown, pointer: string) => unknown;

/**
 * Copy a spec with `map` applied wherever a spec may hold data: its root,
 * dashboard views, and `lookup` tables. Rows are never searched, so a column
 * called "data" is safe.
 */
export function mapSpecData(spec: unknown, map: DataMapper, pointer = ''): unknown {
  if (!isRecord(spec)) return spec;
  const mapped = (owner: Record<string, unknown>, path: string): Record<string, unknown> => {
    if (owner.data === undefined) return owner;
    const { data, ...rest } = owner;
    const next = map(data, `${path}/data`);
    return next === undefined ? rest : next === data ? owner : { ...owner, data: next };
  };
  const out = { ...mapped(spec, pointer) };
  if (Array.isArray(out.transform)) {
    out.transform = out.transform.map((step: unknown, i) =>
      (isRecord(step) && isRecord(step.from) ? { ...step, from: mapped(step.from, `${pointer}/transform/${i}/from`) } : step));
  }
  if (Array.isArray(out.views)) {
    out.views = out.views.map((view: unknown, i) =>
      (isRecord(view) && isRecord(view.spec) ? { ...view, spec: mapSpecData(view.spec, map, `${pointer}/views/${i}/spec`) } : view));
  }
  return out;
}

/** Return a copy of a spec whose `data` texts (CSV, TSV, JSON, …) are parsed into rows. */
export function parseInlineData(spec: unknown): unknown {
  return mapSpecData(spec, (data) => (typeof data === 'string' ? parseTabularText(data) : data));
}
