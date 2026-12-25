/** Runs the MCP server's tools: on the development server when there is one, else in the page. */
import { renderToSVG, type AnyRenderReport, type AnySpec } from 'graphein';
import type { ToolResult } from '../../../../packages/mcp/src/handlers';
import { MCP_TOOL_METADATA, type McpToolMetadata } from '../../../../packages/mcp/src/toolMetadata';
import { renderChart } from './browser-renderer';

export const tools: readonly McpToolMetadata[] = MCP_TOOL_METADATA;

let server: Promise<boolean> | undefined;

/**
 * `npm run gallery` comes with a small backend, which marks every answer it gives. A copy on
 * static hosting has none. Asking for the page itself avoids an error in the console there.
 */
const hasServer = (): Promise<boolean> =>
  (server ??= fetch('./', { method: 'HEAD' })
    .then((response) => response.headers.has('x-graphein-backend'))
    .catch(() => false));

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? response.statusText);
  return answer;
}

/** `render_chart` is handled by `renderChartHandler`, and so on. */
const handlerName = (tool: string) => `${tool.replace(/_(\w)/g, (_match, letter: string) => letter.toUpperCase())}Handler`;

async function runHere(tool: string, input: unknown): Promise<ToolResult> {
  const handlers = (await import('../../../../packages/mcp/src/handlers')) as unknown as Record<string, (input: unknown, files: { roots: string[] }) => ToolResult>;
  return handlers[handlerName(tool)](input, { roots: [] });
}

export interface Run {
  input: unknown;
  result: ToolResult;
  onServer: boolean;
  /** How long the reader waited, in milliseconds. */
  took: number;
}

export async function runTool(tool: string, input: unknown): Promise<Run> {
  const onServer = await hasServer();
  const started = performance.now();
  const result = await (onServer ? post<ToolResult>(`/api/mcp/${tool}`, input) : runHere(tool, input));
  return { input, result, onServer, took: Math.round(performance.now() - started) };
}

export type ImageFormat = 'png' | 'svg';

export interface Drawing {
  /** The image, as a data URL. */
  src: string;
  bytes: number;
  report: AnyRenderReport;
  took: number;
  onServer: boolean;
}

const base64Size = (src: string) => Math.round((src.length - src.indexOf(',') - 1) * 0.75);

export async function drawImage(spec: AnySpec, format: ImageFormat, size: { width: number; height: number }): Promise<Drawing> {
  if (await hasServer()) return { ...(await post<Omit<Drawing, 'onServer'>>('/api/draw', { spec, format, ...size })), onServer: true };
  const started = performance.now();
  if (format === 'svg') {
    const { svg, report } = renderToSVG(spec, size);
    return { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, bytes: new Blob([svg]).size, report, took: Math.round(performance.now() - started), onServer: false };
  }
  const { png, report } = renderChart(spec, size);
  const src = `data:image/png;base64,${png.toString()}`;
  return { src, bytes: base64Size(src), report, took: Math.round(performance.now() - started), onServer: false };
}
