/**
 * `createServer()` — builds the Graphein MCP server: the generate → validate →
 * repair → render → critique loop as four tools, the schema + guides as resources,
 * and a `create_chart` prompt that teaches the workflow. Split from the stdio
 * entry point (`server.ts`) so it can be driven over any transport — including the
 * in-memory transport in tests.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RENDER_LIMITS } from '@graphein/node';
import { z } from 'zod';
import {
  critiqueChartHandler,
  listChartTypesHandler,
  renderChartHandler,
  validateChartHandler,
  repairChartHandler,
  recommendChartHandler,
  summarizeChartHandler,
} from './handlers.js';
import { RESOURCES, readResourceFile } from './resources.js';
import { mcpToolMetadata } from './toolMetadata.js';

/** Package version, surfaced as the MCP server version. */
export const VERSION = '0.20.0';

const SERVER_INSTRUCTIONS = `Graphein is an agent-first data-visualization library: you describe a chart as one JSON ChartSpec ({ type, data, encoding, ... }) and it renders. This server lets you build correct charts without prior knowledge of the API.

Workflow:
1. Call list_chart_types to see every supported chart type with required channels, field roles, aggregation behavior, cardinality caveats, and starter specs; read graphein://agent-guide (and graphein://schema for exact fields) only when you need deeper detail.
2. Shape data as tidy rows — one row per observation, one column per variable. Tools that accept rows also accept CSV/TSV text with a header row.
3. Use recommend_chart when you want ranked specs from data, or start from a list_chart_types starter. Inspect profile, findings, and status: needs-decision/no-candidate are not permission to guess aggregation, date roles, missing values, or geometry.
4. Emit a ChartSpec and call critique_chart for report-only diagnostics, or render_chart when you need the PNG plus critique. Both validate, auto-repair safe mistakes, render headlessly once by default, and return lint/report feedback. Opt in with quality:true for presentation-default improvements within three TOTAL whole-visual renders, including restoration. Read effectiveSpec, quality history and unresolved diagnostics; the loop never changes data or explicit settings.
5. If a spec is invalid, validate_chart, critique_chart, and render_chart return structured errors with JSON-Patch fixes. Apply them or call repair_chart; use repair_chart level "data" to infer missing encodings or close field-name typos from the spec's own data.
Use summarize_chart for deterministic alt-text. Every type rasterizes headlessly, including kpi, table, matrix, slicers and dashboard (static canvas snapshots).`;

/** A permissive object schema for a Graphein spec — validateSpec does the real checking. */
const specSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'A Graphein ChartSpec or DashboardSpec object, e.g. { "type": "line", "data": [...], "encoding": {...} }. Any data property may be tidy rows or CSV/TSV text with a header row. See the graphein://schema and graphein://agent-guide resources.',
  );

const dataRowsSchema = z.union([
  z.array(z.record(z.string(), z.any())),
  z.string().describe('CSV or TSV text with a header row; quoted delimiters, quotes, and newlines are supported.'),
]);

const intentSchema = z
  .enum(['trend', 'comparison', 'distribution', 'relationship', 'composition'])
  .optional()
  .describe(
    'Optional analytical intent used to rank recommendations: trend, comparison, distribution, relationship, or composition.',
  );

const qualitySchema = z.union([
  z.boolean(),
  z.object({
    maxPasses: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional()
      .describe('Total whole-visual render ceiling including initial and rollback passes (default 3).'),
  }).strict(),
]).optional().describe(
  'Opt in to bounded presentation-default improvement. Default false: one render. Never alters data, encodings, explicit palettes/domains, or other caller settings. Returns effectiveSpec and quality history. Mutable targets reserve a rollback pass.',
);

const repairLevelSchema = z.enum(['safe', 'data']).optional()
  .describe('Independent repair policy: safe (default), or explicitly opt in to data-aware field/encoding inference.');
const widthSchema = z.number().min(RENDER_LIMITS.minWidth).max(RENDER_LIMITS.maxWidth).optional()
  .describe(`Logical width in CSS px (default 800; ${RENDER_LIMITS.minWidth}-${RENDER_LIMITS.maxWidth}).`);
const heightSchema = z.number().min(RENDER_LIMITS.minHeight).max(RENDER_LIMITS.maxHeight).optional()
  .describe(`Logical height in CSS px (default 500; ${RENDER_LIMITS.minHeight}-${RENDER_LIMITS.maxHeight}).`);
const dprSchema = z.number().min(RENDER_LIMITS.minDpr).max(RENDER_LIMITS.maxDpr).optional()
  .describe(`Device pixel ratio for crisp output (default 2; ${RENDER_LIMITS.minDpr}-${RENDER_LIMITS.maxDpr}; total raster pixels capped at ${RENDER_LIMITS.maxPixels.toLocaleString('en-US')}).`);

const toolOptions = (name: string): { title: string; description: string } => {
  const { title, description } = mcpToolMetadata(name);
  return { title, description };
};

/**
 * Build a fully-configured Graphein MCP server. The caller connects it to a
 * transport (`server.connect(transport)`).
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'graphein-mcp', version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerTools(server);
  registerResources(server);
  registerCreateChartPrompt(server);
  return server;
}

function registerTools(server: McpServer): void {
  // --- Tools: the runtime loop -------------------------------------------------
  registerRenderTools(server);
  registerSpecTools(server);
}

function registerRenderTools(server: McpServer): void {
  server.registerTool(
    'render_chart',
    {
      ...toolOptions('render_chart'),
      inputSchema: {
        spec: specSchema,
        width: widthSchema,
        height: heightSchema,
        dpr: dprSchema,
        repair: z
          .boolean()
          .optional()
          .describe('Auto-apply safe repairs before rendering when the spec is invalid (default true).'),
        repairLevel: repairLevelSchema,
        quality: qualitySchema,
      },
    },
    async (args) => renderChartHandler(args),
  );

  server.registerTool(
    'critique_chart',
    {
      ...toolOptions('critique_chart'),
      inputSchema: {
        spec: specSchema,
        width: widthSchema,
        height: heightSchema,
        dpr: dprSchema,
        repair: z
          .boolean()
          .optional()
          .describe('Auto-apply safe repairs before rendering when the spec is invalid (default true).'),
        repairLevel: repairLevelSchema,
        quality: qualitySchema,
      },
    },
    async (args) => critiqueChartHandler(args),
  );
}

function registerSpecTools(server: McpServer): void {
  server.registerTool(
    'validate_chart',
    {
      ...toolOptions('validate_chart'),
      inputSchema: { spec: specSchema },
    },
    async (args) => validateChartHandler(args),
  );

  server.registerTool(
    'recommend_chart',
    {
      ...toolOptions('recommend_chart'),
      inputSchema: {
        data: dataRowsSchema,
        intent: intentSchema,
        maxResults: z.number().int().positive().optional(),
        targetSize: z.object({
          width: z.number().positive(),
          height: z.number().positive(),
        }).optional().describe('Optional target CSS-pixel size for layout guidance only; does not filter or group data.'),
      },
    },
    async (args) => recommendChartHandler(args),
  );

  server.registerTool(
    'repair_chart',
    {
      ...toolOptions('repair_chart'),
      inputSchema: {
        spec: specSchema,
        level: z
          .enum(['safe', 'data'])
          .optional()
          .describe('Repair aggressiveness. "safe" is default; "data" also infers from the spec data.'),
      },
    },
    async (args) => repairChartHandler(args),
  );

  server.registerTool(
    'list_chart_types',
    {
      ...toolOptions('list_chart_types'),
      inputSchema: {},
    },
    async () => listChartTypesHandler(),
  );

  server.registerTool(
    'summarize_chart',
    {
      ...toolOptions('summarize_chart'),
      inputSchema: { spec: specSchema },
    },
    async (args) => summarizeChartHandler(args),
  );
}

function registerResources(server: McpServer): void {

  // --- Resources: deliver the API knowledge at runtime -------------------------
  for (const r of RESOURCES) {
    server.registerResource(
      r.name,
      r.uri,
      { title: r.title, description: r.description, mimeType: r.mimeType },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: r.mimeType, text: readResourceFile(r.file) }],
      }),
    );
  }
}

function registerCreateChartPrompt(server: McpServer): void {

  // --- Prompt: teach the workflow ---------------------------------------------
  server.registerPrompt(
    'create_chart',
    {
      title: 'Create a Graphein chart',
      description:
        'Scaffold the workflow for building a validated Graphein chart from a goal (and optional data).',
      argsSchema: {
        goal: z.string().describe('What the chart should show, e.g. "monthly active users over the last year".'),
        data: z
          .string()
          .optional()
          .describe('Optional: the data as a JSON array, or a description of the columns available.'),
      },
    },
    ({ goal, data }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Build a Graphein chart for this goal:\n\n${goal}\n${
              data ? `\nData:\n${data}\n` : ''
            }\nSteps:\n1. Call list_chart_types for available chart families and starter specs; read graphein://agent-guide or graphein://schema only for deeper details.\n2. Shape the data as tidy rows — one row per observation, one column per variable. CSV/TSV text with a header row is accepted anywhere data rows are accepted.\n3. Choose a chart type (or call recommend_chart) and write a single ChartSpec ({ type, data, encoding, title }).\n4. Call critique_chart for report-only feedback or render_chart when you need the PNG too. Read the returned render report + lint to confirm it looks right.\n5. If it reports errors, apply each error.fix patch (or call repair_chart, using level "data" when field/encoding inference from data is useful) and render again — do not regenerate from scratch.`,
          },
        },
      ],
    }),
  );
}
