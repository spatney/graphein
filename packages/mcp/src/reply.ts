/** How tool results are shaped: compact JSON a model can afford to read. */
import { formatValue, type DatasetProfile, type DetailedColumnProfile, type ValidationError } from 'graphein';

/** A subset of MCP content blocks the handlers emit. */
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; text: string } };

/**
 * The shape every handler returns — assignable to the SDK's `CallToolResult`
 * (which is an open/passthrough type, hence the index signature).
 */
export interface ToolResult {
  content: McpContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

export function text(value: string): McpContent {
  return { type: 'text', text: value };
}

export function json(value: unknown): McpContent {
  return text(JSON.stringify(value));
}

/** A result readable as text by models and as structured content by programs. */
export function reply(payload: Record<string, unknown>, { isError = false, media = [] as McpContent[] } = {}): ToolResult {
  return { isError, content: [...media, json(payload)], structuredContent: payload };
}

/** A tool error that names the stage it happened in. */
export function failure(stage: string, error: unknown, extra: Record<string, unknown> = {}): ToolResult {
  return reply({ ok: false, stage, message: error instanceof Error ? error.message : String(error), ...extra }, { isError: true });
}

/** Slim a validation error for an agent payload (drops nothing useful). */
export function tidyError(e: ValidationError): Record<string, unknown> {
  const out: Record<string, unknown> = { path: e.path, message: e.message };
  if (e.rule) out.rule = e.rule;
  if (e.severity) out.severity = e.severity;
  if (e.fix) out.fix = e.fix;
  if (e.fixLevel) out.fixLevel = e.fixLevel;
  if (e.suggestion) out.suggestion = e.suggestion;
  if (e.evidence) out.evidence = e.evidence;
  if (e.requiresDecision !== undefined) out.requiresDecision = e.requiresDecision;
  return out;
}

/** A date as text that reads back as the same moment: "2024-05-01", with the time only when there is one. */
export function dateText(date: Date): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  const midnight = date.getHours() + date.getMinutes() + date.getSeconds() + date.getMilliseconds() === 0;
  return formatValue(date, midnight ? '%Y-%m-%d' : '%Y-%m-%dT%H:%M:%S');
}

function columnRange({ type, quantitative, temporal }: DetailedColumnProfile): unknown {
  if (type === 'quantitative') return quantitative.range ?? undefined;
  return type === 'temporal' ? temporal.range?.map((ms) => dateText(new Date(ms))) : undefined;
}

/** What picking fields takes: types, gaps and ranges, without the per-type parse counts. */
export function briefProfile({ rowCount, invalidRows, sampling, columns }: DatasetProfile): Record<string, unknown> {
  return {
    rowCount,
    ...(invalidRows ? { invalidRows } : {}),
    sampling,
    columns: columns.map((column) => ({
      field: column.field,
      type: column.type,
      cardinality: column.cardinality,
      present: column.present,
      missing: column.missing,
      ...(column.invalid ? { invalid: column.invalid } : {}),
      range: columnRange(column),
      ...(column.ambiguity.length ? { ambiguity: column.ambiguity } : {}),
    })),
  };
}
