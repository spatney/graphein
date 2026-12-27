/**
 * `createServer()` — builds the Graphein MCP server: the generate → validate →
 * repair → render → critique loop as tools, the schema + guides as resources,
 * and a `create_chart` prompt that teaches the workflow. Split from the stdio
 * entry point (`server.ts`) so it can be driven over any transport — including the
 * in-memory transport in tests.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RENDER_LIMITS } from '@graphein/node';
import { z } from 'zod';
import {
  critiqueChartHandler,
  getChartSchemaHandler,
  listChartTypesHandler,
  renderChartHandler,
  validateChartHandler,
  repairChartHandler,
  recommendChartHandler,
  recommendDashboardHandler,
  summarizeChartHandler,
  transformDataHandler,
} from './handlers.js';
import { resolveFileAccess, type FileAccess } from './files.js';
import { RESOURCES, readResourceFile } from './resources.js';
import { mcpToolMetadata } from './toolMetadata.js';

/** Package version, surfaced as the MCP server version. */
export const VERSION = '0.23.1';

const SERVER_INSTRUCTIONS = `Graphein is an agent-first data-visualization library: you describe a chart as one JSON ChartSpec ({ type, data, encoding, ... }) and it renders. This server lets you build correct charts without prior knowledge of the API.

Workflow:
1. Shape data as tidy rows — one row per observation, one column per variable. Rows can be a JSON array, CSV/TSV text with a header row, or a file: pass \`path\`, or write data: { "path": "sales.csv" } inside a spec. Prefer a file for more than a few dozen rows.
2. Pick a chart. recommend_chart profiles the data and returns ranked specs; list_chart_types shows every type with a starter spec. Inspect findings and status: needs-decision/no-candidate are not permission to guess aggregation, date roles, missing values, or geometry. For a whole page, recommend_dashboard composes one from the rows.
3. Call get_chart_schema for the exact fields of the type you chose instead of guessing option names. graphein://agent-guide explains concepts in depth.
4. Charts plot rows as they are. Group, bin, rank or compute with the spec's \`transform\` array, and preview it with transform_data.
5. Call render_chart for the image plus critique, or critique_chart for diagnostics only. Both validate, auto-repair safe mistakes, and render once. Unknown properties are ignored, so read the lint warnings. quality:true opts in to presentation-default improvements within three TOTAL whole-visual renders, including restoration; it never changes data or explicit settings.
6. If a spec is invalid, the tools return structured errors with JSON-Patch fixes. Apply them or call repair_chart; its level "data" also infers missing encodings and close field-name typos from the spec's own data.
Use summarize_chart for deterministic alt-text. Every type renders headlessly, including kpi, table, matrix, slicers and dashboard (static snapshots).`;

/** Models sometimes send a nested object as JSON text. */
function fromJsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * The arguments of a tool, carrying the JSON Schema clients are sent. Left to itself the
 * SDK generates that with whichever zod the host app has installed, and a version other
 * than ours drops the descriptions or throws.
 */
function toolInput<Shape extends z.ZodRawShape>(shape: Shape): z.ZodObject<Shape> {
  const schema = z.object(shape);
  const json = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
    // Unknown arguments are dropped, so tell the caller not to send any.
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'object') jsonSchema.additionalProperties ??= false;
    },
  });
  schema._zod.toJSONSchema = () => ({ ...json });
  return schema;
}

/**
 * An object with any keys. `z.record` would add `propertyNames` to the JSON Schema, a
 * keyword some model APIs refuse in tool definitions.
 */
const anyObject = z.looseObject({});

/** A permissive object schema for a Graphein spec — validateSpec does the real checking. */
const specSchema = z
  .preprocess(fromJsonText, anyObject)
  .describe(
    'A Graphein ChartSpec or DashboardSpec object, e.g. { "type": "line", "data": [...], "encoding": {...} }. Any data property may be tidy rows, CSV/TSV text with a header row, or a file reference { "path": "sales.csv" }. See get_chart_schema.',
  );

const pathSchema = z.string().optional()
  .describe('Read the rows from this .json, .csv or .tsv file instead of passing them inline. Relative to the server\'s data directory.');

const dataRowsSchema = z.union([
  z.array(anyObject),
  z.string().describe('CSV or TSV text with a header row; quoted delimiters, quotes, and newlines are supported.'),
]).optional().describe('Tidy rows. Pass either data or path.');

const intentSchema = z
  .enum(['trend', 'comparison', 'distribution', 'relationship', 'composition'])
  .optional()
  .describe(
    'Optional analytical intent used to rank recommendations: trend, comparison, distribution, relationship, or composition.',
  );

const qualitySchema = z.union([
  z.boolean(),
  z.object({
    maxPasses: z.literal([1, 2, 3]).optional()
      .describe('Total whole-visual render ceiling including initial and rollback passes (default 3).'),
  }).strict(),
]).optional().describe(
  'Opt in to bounded presentation-default improvement. Default false: one render. Never alters data, encodings, explicit palettes/domains, or other caller settings. Returns effectiveSpec and quality history. Mutable targets reserve a rollback pass.',
);

const repairLevelSchema = z.enum(['safe', 'data']).optional()
  .describe('Independent repair policy: safe (default), or explicitly opt in to data-aware field/encoding inference.');
const widthSchema = z.number().min(RENDER_LIMITS.minWidth).max(RENDER_LIMITS.maxWidth).optional()
  .describe(`Logical width in CSS px (default spec.dimensions.width, else 800, or 1200 for a dashboard; ${RENDER_LIMITS.minWidth}-${RENDER_LIMITS.maxWidth}).`);
const heightSchema = z.number().min(RENDER_LIMITS.minHeight).max(RENDER_LIMITS.maxHeight).optional()
  .describe(`Logical height in CSS px (default spec.dimensions.height, else 500, or what a dashboard needs; ${RENDER_LIMITS.minHeight}-${RENDER_LIMITS.maxHeight}).`);
const dprSchema = z.number().min(RENDER_LIMITS.minDpr).max(RENDER_LIMITS.maxDpr).optional()
  .describe(`Device pixel ratio for crisp output (default 2; ${RENDER_LIMITS.minDpr}-${RENDER_LIMITS.maxDpr}; total raster pixels capped at ${RENDER_LIMITS.maxPixels.toLocaleString('en-US')}).`);

const repairSchema = z.boolean().optional()
  .describe('Auto-apply safe repairs before rendering (default true).');

const renderInputs = {
  spec: specSchema,
  path: pathSchema,
  width: widthSchema,
  height: heightSchema,
  dpr: dprSchema,
  repair: repairSchema,
  repairLevel: repairLevelSchema,
  quality: qualitySchema,
};

/** Tools that only compute; clients may run them without asking. */
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const toolOptions = (name: string): { title: string; description: string } => {
  const { title, description } = mcpToolMetadata(name);
  return { title, description };
};

/** Options for {@link createServer}. */
export interface ServerOptions {
  /**
   * Directory (or directories) the tools may read data from and save charts to.
   * Defaults to GRAPHEIN_MCP_ROOT, else the working directory; `false` turns file
   * access off.
   */
  root?: string | readonly string[] | false;
}

/**
 * Build a fully-configured Graphein MCP server. The caller connects it to a
 * transport (`server.connect(transport)`).
 */
export function createServer(options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: 'graphein-mcp', version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const files = resolveFileAccess(options.root);
  registerRenderTools(server, files);
  registerSpecTools(server, files);
  registerDataTools(server, files);
  registerResources(server);
  registerCreateChartPrompt(server);
  return server;
}

// --- Tools: the runtime loop -------------------------------------------------

function registerRenderTools(server: McpServer, files: FileAccess): void {
  server.registerTool(
    'render_chart',
    {
      ...toolOptions('render_chart'),
      inputSchema: toolInput({
        ...renderInputs,
        format: z.enum(['png', 'svg']).optional()
          .describe('Image format; defaults to the extension of output_path, else png. SVG is returned as text unless saved.'),
        output_path: z.string().optional()
          .describe('Also save the image to this .png or .svg file inside the server\'s data directory.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => renderChartHandler(args, files),
  );

  server.registerTool(
    'critique_chart',
    { ...toolOptions('critique_chart'), inputSchema: toolInput(renderInputs), annotations: READ_ONLY },
    async (args) => critiqueChartHandler(args, files),
  );
}

function registerSpecTools(server: McpServer, files: FileAccess): void {
  server.registerTool(
    'validate_chart',
    { ...toolOptions('validate_chart'), inputSchema: toolInput({ spec: specSchema, path: pathSchema }), annotations: READ_ONLY },
    async (args) => validateChartHandler(args, files),
  );

  server.registerTool(
    'repair_chart',
    {
      ...toolOptions('repair_chart'),
      inputSchema: toolInput({
        spec: specSchema,
        path: pathSchema,
        level: z
          .enum(['safe', 'data'])
          .optional()
          .describe('Repair aggressiveness. "safe" is default; "data" also infers from the spec data.'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => repairChartHandler(args, files),
  );

  server.registerTool(
    'list_chart_types',
    {
      ...toolOptions('list_chart_types'),
      inputSchema: toolInput({
        details: z.boolean().optional()
          .describe('Include field roles, requirements, cardinality guidance and features of every type (long).'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => listChartTypesHandler(args),
  );

  server.registerTool(
    'get_chart_schema',
    {
      ...toolOptions('get_chart_schema'),
      inputSchema: toolInput({
        type: z.string()
          .describe('A chart type from list_chart_types, "dashboard", or a shared part such as "transform" or "theme".'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => getChartSchemaHandler(args),
  );

  server.registerTool(
    'summarize_chart',
    { ...toolOptions('summarize_chart'), inputSchema: toolInput({ spec: specSchema, path: pathSchema }), annotations: READ_ONLY },
    async (args) => summarizeChartHandler(args, files),
  );
}

function registerDataTools(server: McpServer, files: FileAccess): void {
  server.registerTool(
    'recommend_chart',
    {
      ...toolOptions('recommend_chart'),
      inputSchema: toolInput({
        data: dataRowsSchema,
        path: pathSchema,
        intent: intentSchema,
        maxResults: z.number().int().positive().optional(),
        targetSize: z.object({
          width: z.number().positive(),
          height: z.number().positive(),
        }).optional().describe('Optional target CSS-pixel size for layout guidance only; does not filter or group data.'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => recommendChartHandler(args, files),
  );

  server.registerTool(
    'recommend_dashboard',
    {
      ...toolOptions('recommend_dashboard'),
      inputSchema: toolInput({
        data: dataRowsSchema,
        path: pathSchema,
        title: z.string().optional().describe('Page title. Defaults to what the rows are about.'),
        theme: z.string().optional().describe('A built-in theme, such as "light" or "dark".'),
        table: z.boolean().optional().describe('Whether the page ends with a table of the rows (default true).'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => recommendDashboardHandler(args, files),
  );

  server.registerTool(
    'transform_data',
    {
      ...toolOptions('transform_data'),
      inputSchema: toolInput({
        data: dataRowsSchema,
        path: pathSchema,
        transform: z.preprocess(fromJsonText, z.array(anyObject))
          .describe('Steps applied in order, e.g. [{ "groupby": ["region"], "aggregate": [{ "op": "sum", "field": "sales", "as": "total" }] }, { "sort": { "field": "total", "order": "descending" } }]. See get_chart_schema with type "transform".'),
        limit: z.number().int().min(1).max(200).optional().describe('Rows to preview (default 20).'),
      }),
      annotations: READ_ONLY,
    },
    async (args) => transformDataHandler(args, files),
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
            }\nSteps:\n1. Shape the data as tidy rows — one row per observation, one column per variable. CSV/TSV text with a header row or a file path is accepted anywhere data rows are accepted.\n2. Choose a chart type with recommend_chart or list_chart_types, and call get_chart_schema for its exact fields.\n3. Write a single ChartSpec ({ type, data, encoding, title }). Charts plot rows as they are, so group or rank with a transform array first if needed (preview it with transform_data).\n4. Call critique_chart for report-only feedback or render_chart when you need the PNG too. Read the returned render report + lint to confirm it looks right.\n5. If it reports errors, apply each error.fix patch (or call repair_chart, using level "data" when field/encoding inference from data is useful) and render again — do not regenerate from scratch.`,
          },
        },
      ],
    }),
  );
}
