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

/** Package version, surfaced as the MCP server version. */
export const VERSION = '0.19.0';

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

/**
 * Build a fully-configured Graphein MCP server. The caller connects it to a
 * transport (`server.connect(transport)`).
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'graphein-mcp', version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  // --- Tools: the runtime loop -------------------------------------------------

  server.registerTool(
    'render_chart',
    {
      title: 'Render a Graphein chart',
      description:
        'The one-call loop: validate a ChartSpec, auto-repair safe mistakes, render it to a PNG, and return the image plus a vision-free critique (render report, lint warnings, repairs applied). If the spec cannot be made valid, returns structured errors with JSON-Patch fixes instead of an image. Every type rasterizes headlessly — kpi, table, matrix, slicers and dashboard render static canvas snapshots.',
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
      title: 'Critique a Graphein chart without an image',
      description:
        'Validate a ChartSpec, auto-repair safe mistakes, render it headlessly, and return only the RenderReport, deterministic summary, lint warnings, and repairs applied — no base64 PNG. Use this when you need diagnostics but not an image.',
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

  server.registerTool(
    'validate_chart',
    {
      title: 'Validate a Graphein chart spec',
      description:
        'Validate a ChartSpec without rendering. Returns structural errors (each with a JSON-Patch `fix` when unambiguous, plus "did you mean" suggestions) and best-practice lint warnings. Fast feedback before rendering.',
      inputSchema: { spec: specSchema },
    },
    async (args) => validateChartHandler(args),
  );

  server.registerTool(
    'recommend_chart',
    {
      title: 'Recommend Graphein chart specs',
      description:
        'Profile tidy rows and return ranked ChartSpecs with rationale, profile evidence, alternatives, and explicit needs-decision/no-candidate findings. Use this before guessing a chart type or encoding; no supplied data is changed.',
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
      title: 'Repair a Graphein chart spec',
      description:
        'Apply Graphein repairs and return the corrected spec, JSON Patch ops, per-patch rationales, and whether it is now valid. The default safe level applies validator-provided fixes; level "data" may infer missing encodings and field-name typo fixes from the spec\'s own data.',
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
      title: 'List Graphein chart types',
      description:
        'Return every supported chart type with purpose, required channels/properties, field roles, aggregation semantics, cardinality guidance, supported features, and a minimal runnable starter. Use this before reading the full schema.',
      inputSchema: {},
    },
    async () => listChartTypesHandler(),
  );

  server.registerTool(
    'summarize_chart',
    {
      title: 'Summarize a Graphein chart',
      description:
        'Return a deterministic, plain-English description of what the chart\'s data shows (e.g. "Users grew 46% over six months, peaking in June"). Doubles as alt-text; needs no LLM.',
      inputSchema: { spec: specSchema },
    },
    async (args) => summarizeChartHandler(args),
  );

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

  return server;
}
